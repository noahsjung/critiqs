import {
  type AiTicketDraft,
  type AiTicketDraftInput,
  aiTicketText,
  EVERY_DESTINATION,
  type ExportPageLoader,
  type ExportThread,
  exportThread,
  loadExport,
  type LocalTicketDraftPlan,
  TICKET_AI,
  type TicketDraft,
  type TicketDraftAnswer,
  type TicketDraftOptions,
  ticketDraftRequest,
  type TicketDraftRequestInput,
  type TicketLabel,
  type TicketTemplateChoice,
  type TicketSettingsView,
  type TicketTemplateSettings,
  type TrackerId,
  type TrackerTemplateGroup,
  tagKey,
  templateTicketText,
  ticketOutline,
  ticketText,
  unresolvedText,
} from "@critiqs/core";
import { askPaid, type CreditSteps } from "../ai/credits.ts";
import { type StructuredModel, toAiError } from "../ai/model.ts";
import { type AiDeployment, checkLocalAiAllowed, type ChosenConnection, chooseConnection, type ResolvedConnection, resolveConnection } from "../ai/settings.ts";
import { CritiqsError, fail } from "../errors.ts";
import { currentReviewer, requireProject, requireThread, requireUser } from "../operations.ts";
import { projectAccess } from "../organizations.ts";
import type { Identity, Store, TicketSettingsRecord } from "../store.ts";
import { threadTags } from "../tags.ts";
import { requireOffered, type TicketsDeployment, ticketStore, trackerAdapter, trackerLabel } from "./accounts.ts";
import { type DraftContext, offeredTemplates, prepareTicketDraft, requireTrackerAccount, type ThreadPages, type TrackerPerson, type TrackerSteps } from "./links.ts";
import type { TrackerLabel, TrackerToken } from "./trackers/index.ts";

export { TICKET_AI, type TicketDraftAnswer, ticketDraftRequest, type TicketDraftRequestInput };

// A new ticket's draft: filled from the thread without AI, in Critiqs's
// standard format or a tracker template the project offers, or drafted by
// Critiqs AI; and the project's ticket templates, which its owners turn on.
// Templates are off until turned on, and read from the tracker each time a
// draft is made, so edits there apply without copying them into Critiqs.
// Drafting with AI follows the project's AI usage rule and counts credits
// like search and mockups; when it can't draft (AI off, out of credits, the
// provider failed), the draft is filled without AI and says why. Creating a
// ticket never depends on AI. See docs/tickets.md.

// Ticket drafting settings and prompts live in @critiqs/core (ai-requests.ts)
// and are re-exported above.

/** The most templates a project offers, across trackers and destinations. */
export const MAX_OFFERED_TEMPLATES = 50;
/** The most labels the Create dialog suggests from the thread's tags, well under the most a ticket is created with. */
export const MAX_SUGGESTED_LABELS = 5;
/** The longest template a project's owners paste for a tracker without its own templates (Jira). */
export const MAX_PASTED_TEMPLATE_LENGTH = 8_000;

const FALLBACK = "The draft is filled from the thread without AI.";

// ---------------------------------------------------------------------------
// A project's templates: its owners turn them on and choose which to offer.

const OWNERS_ONLY = "Only the person who set up this project can change its ticket templates.";

async function requireOwner(store: Store, identity: Identity | null, projectId: string) {
  const user = await requireUser(store, identity);
  const project = await requireProject(store, user, projectId);
  if ((await projectAccess(store, project, user._id)) !== "manage") fail("forbidden", OWNERS_ONLY);
  return { user, project };
}

function settingsOf(record: TicketSettingsRecord | null): TicketTemplateSettings {
  return { on: record?.templatesOn === true, templates: record?.templates ?? [] };
}

/** The project's ticket templates, for its owners. No settings saved means off. */
export async function getTicketTemplateSettings(store: Store, identity: Identity | null, args: { projectId: string }): Promise<TicketTemplateSettings> {
  const tickets = ticketStore(store);
  // A query: reads who is asking without saving their profile, as requireUser would.
  const { user } = await currentReviewer(store, identity);
  const project = await requireProject(store, user, args.projectId);
  if ((await projectAccess(store, project, user?._id ?? null)) !== "manage") fail("forbidden", OWNERS_ONLY);
  return settingsOf(await tickets.settings.find(project._id));
}

function parseChoices(templates: TicketTemplateChoice[]): TicketTemplateChoice[] {
  if (templates.length > MAX_OFFERED_TEMPLATES) fail("invalid", `A project offers at most ${MAX_OFFERED_TEMPLATES} templates.`);
  const seen = new Set<string>();
  const parsed: TicketTemplateChoice[] = [];
  for (const choice of templates) {
    requireOffered(choice.tracker);
    const [destinationId, templateId, name] = [choice.destinationId.trim(), choice.templateId.trim(), choice.name.replace(/\s+/g, " ").trim()];
    if (destinationId === "" || templateId === "" || name === "" || destinationId.length > 200 || templateId.length > 200) fail("invalid", "Choose templates from the list.");
    const key = `${choice.tracker}:${destinationId}:${templateId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // A tracker without templates of its own (Jira) takes the ones the owners paste; the others' are read from the tracker.
    const pasted = pastesTemplates(choice.tracker);
    const body = choice.body?.replace(/\r\n?/g, "\n") ?? "";
    if (pasted && body.trim() === "") fail("invalid", "Paste the template's text.");
    if (pasted && destinationId === EVERY_DESTINATION) fail("invalid", "Choose the project and issue type the template is for.");
    if (pasted && body.length > MAX_PASTED_TEMPLATE_LENGTH) fail("invalid", `Keep a template under ${MAX_PASTED_TEMPLATE_LENGTH.toLocaleString("en-US")} characters.`);
    if (!pasted && choice.body !== undefined) fail("invalid", "Choose templates from the list.");
    parsed.push({ tracker: choice.tracker, destinationId, templateId, name: name.slice(0, 200), ...(pasted ? { body } : {}) });
  }
  return parsed;
}

/** Whether a project's owners paste their templates into Critiqs for this tracker, which keeps none of its own (Jira). */
export const pastesTemplates = (tracker: TrackerId) => tracker === "jira";

/** Turns the project's templates on or off and sets which it offers; owners only. Turning them off keeps the choice for next time. One transaction. */
export async function saveTicketTemplateSettings(
  store: Store,
  identity: Identity | null,
  args: { projectId: string } & TicketTemplateSettings,
  now: number,
): Promise<TicketTemplateSettings> {
  const tickets = ticketStore(store);
  const { user, project } = await requireOwner(store, identity, args.projectId);
  const templates = parseChoices(args.templates);
  const existing = await tickets.settings.find(project._id);
  const changes = { templatesOn: args.on, templates, updatedBy: user._id, updatedAt: now };
  if (existing === null) await tickets.settings.insert({ projectId: project._id, resolveWhenDone: false, defaults: [], ...changes });
  else await tickets.settings.patch(existing._id, changes);
  return { on: args.on, templates };
}

// ---------------------------------------------------------------------------
// Where a project's new tickets go by default: its owners choose, per tracker.

/**
 * Saves where the project's new tickets go by default in a tracker, or that
 * they go nowhere in particular (null); owners only. The destination was
 * checked against the owner's own tracker (`setTicketDefaultDestination`).
 * One transaction.
 */
export async function saveTicketDefaultDestination(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; tracker: TrackerId; destination: { destinationId: string; name: string } | null },
  now: number,
): Promise<TicketSettingsView> {
  const tickets = ticketStore(store);
  const { user, project } = await requireOwner(store, identity, args.projectId);
  requireOffered(args.tracker);
  const existing = await tickets.settings.find(project._id);
  const defaults = [
    ...(existing?.defaults ?? []).filter((entry) => entry.tracker !== args.tracker),
    ...(args.destination === null ? [] : [{ tracker: args.tracker, destinationId: args.destination.destinationId, name: args.destination.name }]),
  ];
  if (existing === null) await tickets.settings.insert({ projectId: project._id, templates: [], resolveWhenDone: false, defaults, updatedBy: user._id, updatedAt: now });
  else await tickets.settings.patch(existing._id, { defaults, updatedBy: user._id, updatedAt: now });
  return { resolveWhenDone: existing?.resolveWhenDone ?? false, defaults };
}

/** The steps of choosing a project's default destination: the owner and their tracker account, their token, then the save. */
export interface DefaultDestinationSteps extends TrackerSteps {
  save(destination: { destinationId: string; name: string } | null): Promise<TicketSettingsView>;
}

/**
 * Sets where the project's new tickets go by default in a tracker: one of
 * the destinations the owner can create tickets in there, as the tracker
 * lists them now, so its ID and name are the tracker's; or none.
 */
export async function setTicketDefaultDestination(
  steps: DefaultDestinationSteps,
  deployment: TicketsDeployment,
  args: { tracker: TrackerId; destinationId: string | null },
  fetchFn: typeof fetch = fetch,
): Promise<TicketSettingsView> {
  const person = await steps.requirePerson();
  if (args.destinationId === null) return await steps.save(null);
  const destinations = await trackerAdapter(args.tracker, deployment, fetchFn).destinations(await steps.token(person));
  const chosen = destinations.find((destination) => destination.id === args.destinationId);
  if (chosen === undefined) fail("invalid", `Choose where tickets go from the ${trackerLabel(args.tracker)} list.`);
  return await steps.save({ destinationId: chosen.id, name: chosen.name });
}

/** Checks the person owns the project and has their own account in the tracker, to list its templates as them. One transaction. */
export async function requireTemplateOwner(store: Store, identity: Identity | null, args: { projectId: string; tracker: TrackerId }, now: number): Promise<TrackerPerson> {
  await requireOwner(store, identity, args.projectId);
  return await requireTrackerAccount(store, identity, { tracker: args.tracker }, now);
}

/** The templates of each destination the owner can see in the tracker, for choosing which the project offers. */
export async function listTrackerTemplates(steps: TrackerSteps, deployment: TicketsDeployment, args: { tracker: TrackerId }, fetchFn: typeof fetch = fetch): Promise<TrackerTemplateGroup[]> {
  const person = await steps.requirePerson();
  const adapter = trackerAdapter(args.tracker, deployment, fetchFn);
  if (adapter.templates === undefined) return [];
  return await adapter.templates(await steps.token(person));
}

// ---------------------------------------------------------------------------
// A draft's plan: who asks, the thread, and the template, if any.

/** What a draft needs, checked in one transaction before the tracker or a model is asked. */
export interface DraftPlan extends DraftContext {
  person: TrackerPerson;
  /** The thread's tags, as written. */
  tags: string[];
  /** The templates the project offers in the destination asked about; empty without one, or while templates are off. */
  offered: string[];
  /** Of those, the ones its owners pasted into Critiqs, with their text. */
  pasted: { id: string; name: string; body: string }[];
  /** The template to fill, checked as one the project offers there; null for Critiqs's standard format. */
  template: { destinationId: string; templateId: string } | null;
}

/**
 * Checks the person may draft a ticket from the thread in this tracker, with
 * the template they chose, if any, which must be one the project offers in
 * that destination. One transaction.
 */
export async function prepareDraft(
  store: Store,
  identity: Identity | null,
  args: { threadId: string; tracker: TrackerId; destinationId?: string | null; templateId?: string | null } & ThreadPages,
  now: number,
): Promise<DraftPlan> {
  const context = await prepareTicketDraft(store, identity, args, now);
  const person = await requireTrackerAccount(store, identity, args, now);
  const { thread } = await requireThread(store, await requireUser(store, identity), context.threadId);
  const destinationId = args.destinationId ?? null;
  const settings = await ticketStore(store).settings.find(context.projectId);
  const offered = destinationId === null ? [] : offeredTemplates(settings, args.tracker, destinationId);
  const pasted = (settings?.templates ?? []).flatMap((choice) =>
    choice.body !== undefined && choice.tracker === args.tracker && choice.destinationId === destinationId && offered.includes(choice.templateId)
      ? [{ id: choice.templateId, name: choice.name, body: choice.body }]
      : [],
  );
  const templateId = args.templateId ?? null;
  if (templateId !== null && (destinationId === null || !offered.includes(templateId))) {
    fail("invalid", "This project doesn't offer that template here. Choose another, or Critiqs's standard format.");
  }
  return { ...context, person, tags: threadTags(thread), offered, pasted, template: templateId === null ? null : { destinationId: destinationId!, templateId } };
}

/** What reading a draft from the tracker needs: its plan, and the person's token for the account it checked. */
export interface DraftSteps {
  prepare(): Promise<DraftPlan>;
  token(person: TrackerPerson): Promise<TrackerToken>;
}

/**
 * What the Create dialog offers for a destination: the templates the project
 * turned on there, by their current names in the tracker (none while
 * templates are off, and none the tracker no longer has), and the
 * destination's labels whose names match the thread's tags: one per name, one
 * per single-select group (an issue can't take two), and at most
 * `MAX_SUGGESTED_LABELS`, so the suggestion as it is always creates. Labels
 * are a suggestion: when the tracker can't list them, there are none.
 */
export async function ticketDraftOptions(steps: DraftSteps, deployment: TicketsDeployment, args: { tracker: TrackerId; destinationId: string }, fetchFn: typeof fetch = fetch): Promise<TicketDraftOptions> {
  const plan = await steps.prepare();
  const adapter = trackerAdapter(args.tracker, deployment, fetchFn);
  const keys = new Set(plan.tags.map(tagKey));
  const fromTracker = plan.offered.filter((id) => !plan.pasted.some((template) => template.id === id));
  const pasted = plan.pasted.map(({ id, name }) => ({ id, name }));
  if (fromTracker.length === 0 && keys.size === 0 && adapter.requiredFields === undefined) return { templates: pasted, labels: [] };
  const token = await steps.token(plan.person);
  const templates =
    fromTracker.length === 0 || adapter.templates === undefined
      ? pasted
      : [
          ...pasted,
          ...(await adapter.templates(token, args.destinationId))
            .flatMap((group) => (group.destination.id === args.destinationId || group.destination.id === EVERY_DESTINATION ? group.templates : []))
            .filter((template) => fromTracker.includes(template.id)),
        ];
  const labels = keys.size === 0 || adapter.labels === undefined ? [] : suggestLabels(await adapter.labels(token, args.destinationId).catch(() => []), keys);
  // The destination's required fields: unlike labels, never left out, since without them the tracker refuses the ticket.
  const required = adapter.requiredFields === undefined ? null : await adapter.requiredFields(token, args.destinationId);
  return { templates, labels, ...(required === null ? {} : { fields: required.fields, unsupportedFields: required.unsupported }) };
}

/** The labels to suggest for tags (by `tagKey`), in the tracker's order. */
function suggestLabels(all: TrackerLabel[], keys: Set<string>): TicketLabel[] {
  const [names, groups] = [new Set<string>(), new Set<string>()];
  const chosen: TicketLabel[] = [];
  for (const label of all) {
    const key = tagKey(label.name);
    if (chosen.length === MAX_SUGGESTED_LABELS) break;
    if (!keys.has(key) || names.has(key) || (label.exclusiveGroup !== null && groups.has(label.exclusiveGroup))) continue;
    names.add(key);
    if (label.exclusiveGroup !== null) groups.add(label.exclusiveGroup);
    chosen.push({ id: label.id, name: label.name });
  }
  return chosen;
}

/** The thread as its export reads it, with the thread's ticket link. */
async function draftThread(loadPage: ExportPageLoader, plan: DraftPlan): Promise<ExportThread> {
  const data = await loadExport(loadPage, plan.projectId, [plan.threadId], () => false);
  const [entry] = data.threads;
  if (entry === undefined) fail("unavailable", "This thread was deleted.");
  // The export's own links aren't in ticket text; only `plan.link` is.
  return exportThread(entry, () => plan.link ?? "");
}

/** The template a plan names, read fresh from the tracker; refused when the tracker no longer has it there. */
async function readTemplate(plan: DraftPlan, tracker: TrackerId, deployment: TicketsDeployment, fetchFn: typeof fetch, token: () => Promise<TrackerToken>) {
  if (plan.template === null) return null;
  const pasted = plan.pasted.find((template) => template.id === plan.template!.templateId);
  if (pasted !== undefined) return { ...pasted, destinationId: plan.template.destinationId };
  const adapter = trackerAdapter(tracker, deployment, fetchFn);
  const template = adapter.template === undefined ? null : await adapter.template(await token(), plan.template.templateId, plan.template.destinationId);
  if (template === null || template.destinationId !== plan.template.destinationId) {
    fail("not-found", `${trackerLabel(tracker)} no longer has this template. Choose another, or Critiqs's standard format.`);
  }
  return template;
}

// Linear takes the capture into the issue's text, Jira as an attachment; GitHub can't take it.
const captureNote = (tracker: TrackerId) => (tracker === "linear" || tracker === "jira" ? "uploaded" : "link");

/**
 * A new ticket's title and text filled from the thread without AI, for the
 * person to edit: Critiqs's standard format, as the Markdown export reads the
 * thread, or the template they chose with the thread's summary and context in
 * its first section. The line saying it came from Critiqs isn't in the text:
 * creating the ticket adds it, as they choose.
 */
export async function ticketDraft(
  steps: DraftSteps & { loadPage: ExportPageLoader },
  deployment: TicketsDeployment,
  args: { tracker: TrackerId },
  fetchFn: typeof fetch = fetch,
): Promise<TicketDraft> {
  const plan = await steps.prepare();
  const thread = await draftThread(steps.loadPage, plan);
  const template = await readTemplate(plan, args.tracker, deployment, fetchFn, () => steps.token(plan.person));
  const { title, body } = plainDraft(thread, plan, args.tracker, template);
  return { title, body, createdFromCritiqs: plan.createdFromCritiqs, resumeSubmissionId: plan.resumeSubmissionId, projectDestinationId: plan.projectDestinationId };
}

function plainDraft(thread: ExportThread, plan: DraftContext, tracker: TrackerId, template: { name: string; body: string } | null) {
  const options = { link: plan.link, captureNote: captureNote(tracker) } as const;
  return template === null ? ticketText(thread, { ...options, attribution: null }) : templateTicketText(thread, template, options);
}

// ---------------------------------------------------------------------------
// Drafting with Critiqs AI.

/** A draft's plan with the AI connection the project's AI usage rule chooses for the person, or why there is none. */
export interface AiDraftPlan extends DraftPlan {
  ai: { ok: true; connection: ChosenConnection } | { ok: false; reason: string; code?: "setup-ai" };
}

/**
 * Checks the person may draft the ticket, as `prepareDraft`, counts the
 * request against their per-minute limit, and chooses the connection the
 * project's AI usage rule gives them, with the model they name, if any.
 * Doesn't refuse for want of AI: the plan says why, and the draft is filled
 * without it. One transaction.
 */
export async function prepareAiTicketDraft(store: Store, identity: Identity | null, args: AiTicketDraftInput & ThreadPages, deployment: AiDeployment, now: number): Promise<AiDraftPlan> {
  const plan = await prepareDraft(store, identity, args, now);
  if (!(await store.rateLimits.hit(`ticket-ai:${plan.person.userId}`, TICKET_AI.requestsPerMinute, 60_000, now))) {
    return { ...plan, ai: { ok: false, reason: "That's a lot of Critiqs AI drafts in a minute. Wait a moment and try again." } };
  }
  const choice = chooseConnection(
    {
      projectId: plan.projectId,
      project: await store.aiSettings.find(plan.projectId),
      person: { userId: plan.person.userId, settings: await store.personalAiSettings.find(plan.person.userId) },
      ...(args.model === undefined ? {} : { model: args.model }),
    },
    deployment,
  );
  if (!choice.ok) return { ...plan, ai: { ok: false, reason: choice.reason, ...(choice.code === "setup-ai" ? { code: "setup-ai" as const } : {}) } };
  return { ...plan, ai: { ok: true, connection: choice } };
}

/** A draft's plan with whether project AI policy and rate limits allow Local AI. */
export interface LocalAiDraftPlan extends DraftPlan {
  localAi: { allowed: true } | { allowed: false; reason: string };
}

/**
 * Checks the person may draft the ticket, hits their per-minute draft limit,
 * and checks project AI policy for Local AI. Never selects or returns any AI
 * connection or key.
 */
export async function prepareLocalAiTicketDraft(
  store: Store,
  identity: Identity | null,
  args: { threadId: string; tracker: TrackerId; destinationId?: string | null; templateId?: string | null } & ThreadPages,
  now: number,
): Promise<LocalAiDraftPlan> {
  const plan = await prepareDraft(store, identity, args, now);
  if (!(await store.rateLimits.hit(`ticket-ai:${plan.person.userId}`, TICKET_AI.requestsPerMinute, 60_000, now))) {
    return { ...plan, localAi: { allowed: false, reason: "That's a lot of Critiqs AI drafts in a minute. Wait a moment and try again." } };
  }
  const localAi = checkLocalAiAllowed(await store.aiSettings.find(plan.projectId));
  return { ...plan, localAi };
}

/** What preparing a Local AI ticket draft needs: the plan, tracker token, and thread pages. */
export interface LocalAiDraftSteps {
  prepare(): Promise<LocalAiDraftPlan>;
  token(person: TrackerPerson): Promise<TrackerToken>;
  loadPage: ExportPageLoader;
}

/**
 * Builds the sanitized thread context, fresh template, outline, fallback plain
 * draft, and Local AI policy flag without returning any tracker tokens or AI
 * keys.
 */
export async function buildLocalTicketDraftPlan(
  steps: LocalAiDraftSteps,
  deployment: TicketsDeployment,
  args: { tracker: TrackerId },
  fetchFn: typeof fetch = fetch,
): Promise<LocalTicketDraftPlan> {
  const plan = await steps.prepare();
  const thread = await draftThread(steps.loadPage, plan);
  const template = await readTemplate(plan, args.tracker, deployment, fetchFn, () => steps.token(plan.person));
  const plain = plainDraft(thread, plan, args.tracker, template);
  const outline = ticketOutline(template?.body ?? null);
  return {
    source: draftSource(thread),
    template: template === null ? null : { id: plan.template!.templateId, name: template.name, body: template.body },
    outline,
    link: plan.link,
    plain: { title: plain.title, body: plain.body },
    allowed: plan.localAi.allowed,
    disabledReason: plan.localAi.allowed ? null : plan.localAi.reason,
  };
}

/** What drafting with AI needs from its backend: each step its own transaction, and a model for a connection. */
export interface AiDraftSteps extends CreditSteps {
  prepare(): Promise<AiDraftPlan>;
  token(person: TrackerPerson): Promise<TrackerToken>;
  loadPage: ExportPageLoader;
  model(connection: Extract<ResolvedConnection, { ready: true }>): StructuredModel;
  ai: AiDeployment;
}

/**
 * Drafts a ticket's title and text with Critiqs AI from the thread, in the
 * sections of the template the person chose, if any: prepare, read the thread
 * and the template, ask the model through the credits check for plain text
 * by section, and write it as Markdown under the template's headings, with
 * the thread's link. When the model can't be asked or fails, the draft is
 * filled without AI and says why; a failed request costs nothing.
 */
export async function draftTicketWithAi(
  steps: AiDraftSteps,
  deployment: TicketsDeployment,
  args: { tracker: TrackerId },
  fetchFn: typeof fetch = fetch,
): Promise<AiTicketDraft> {
  const plan = await steps.prepare();
  const thread = await draftThread(steps.loadPage, plan);
  const template = await readTemplate(plan, args.tracker, deployment, fetchFn, () => steps.token(plan.person));
  const plain = plainDraft(thread, plan, args.tracker, template);
  const fallback = (reason: string, code?: "setup-ai"): AiTicketDraft => ({ ...plain, drafted: "plain", notice: `${reason} ${FALLBACK}`, ...(code === undefined ? {} : { noticeCode: code }) });
  if (!plan.ai.ok) return fallback(plan.ai.reason, plan.ai.code);
  const connection = await resolveConnection(plan.ai.connection, steps.ai);
  if (!connection.ready) return fallback(connection.reason);
  const outline = ticketOutline(template?.body ?? null);
  try {
    const { output } = await askPaid(steps, plan.ai.connection, steps.model(connection), ticketDraftRequest({ thread: draftSource(thread), template, outline }));
    // The model writes plain text; the headings, its Markdown, and the thread's link are Critiqs's.
    // The title is plain text from reviewers' words: it mentions no one and references no issue (`unresolvedText`).
    return { title: unresolvedText(output.title), body: aiTicketText(output.sections, outline, plan.link), drafted: "ai", notice: null };
  } catch (error) {
    if (error instanceof CritiqsError) return fallback(error.message);
    return fallback(`Critiqs AI couldn't draft this ticket. ${toAiError(error).message}`);
  }
}

/** Text on one line, so it can't start a block of its own. */
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

/**
 * The thread as the model reads it, with only what drafting needs: each
 * message's author, time, and text, and the thread's tags, screen, target,
 * and scope. The page's address, the view state, and the thread's link are
 * left out: a prototype's address or view state can carry a sign-in token,
 * and the thread's link is built on the page's address when the project has
 * no review address. The link is added to the draft after it is written.
 */
export function draftSource(thread: ExportThread): string {
  const { label, purposeId } = thread.target;
  const target = [label === null ? null : `"${oneLine(label)}"`, purposeId === null ? null : `purpose ${oneLine(purposeId)}`].filter((part) => part !== null).join(", ");
  const lines = [
    `Tags: ${thread.tags.length > 0 ? thread.tags.map(oneLine).join(", ") : "none"}`,
    `Screen: ${oneLine(thread.screen)}`,
    `Target: ${target === "" ? "unknown" : target}`,
    `Scope: ${thread.scope === "shared" ? "shared across records" : "this record only"}`,
    "Messages, oldest first:",
  ];
  for (const message of thread.messages) {
    lines.push("", `${oneLine(message.author)}, ${new Date(message.createdAt).toISOString()}:`, ...message.body.split(/\r\n|\r|\n/).map((line) => `> ${line}`));
  }
  return lines.join("\n");
}
