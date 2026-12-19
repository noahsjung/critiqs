import {
  type ConversationMessage,
  MOCKUP_AI,
  type MockupAnswer,
  type MockupCopy,
  type MockupEdit,
  mockupRequest,
  type MockupTurnInput,
  parseEdits,
} from "@critiqs/core";
import { CritiqsError, fail } from "../errors.ts";
import { editBytes, MOCKUP_RULES } from "../mockups.ts";
import { currentReviewer, requireThread, requireUser } from "../operations.ts";
import type { Identity, ProjectRecord, Store, ThreadRecord, UserRecord } from "../store.ts";
import { askPaid, type CreditSteps } from "./credits.ts";
import { accessCheck, type StructuredModel, toAiError } from "./model.ts";
import { type AiDeployment, checkLocalAiAllowed, type ChosenConnection, chooseConnection, type ResolvedConnection, resolveConnection } from "./settings.ts";

export {
  type ConversationMessage,
  MOCKUP_AI,
  type MockupAnswer,
  type MockupCopy,
  mockupRequest,
  type MockupTurnInput,
};

// Critiqs AI in a mockup thread: the model of the connection the project's AI
// usage rule chooses for the person asking reads the thread, the
// threads linked to the mockup, and the component's description of each page
// copy, and answers with a reply and changes to append to the mockup's
// latest version. Like search, the steps are separate transactions with the
// model called between them; saving refuses the answer if another version
// was saved meanwhile, rather than dropping someone's change.

/** The copies a request may describe: one to all of the mockup's, each once, within the description budget. */
export function checkDescriptions(snapshots: { snapshotId: string; description: string }[]): void {
  if (snapshots.length === 0 || snapshots.length > MOCKUP_RULES.snapshotsPerMockup) fail("invalid", "Describe one to six page copies.");
  if (new Set(snapshots.map((snapshot) => snapshot.snapshotId)).size !== snapshots.length) fail("invalid", "Describe each page copy once.");
  if (snapshots.some((snapshot) => snapshot.description.length > MOCKUP_AI.descriptionChars)) fail("invalid", "A page description is too long.");
  if (snapshots.reduce((sum, snapshot) => sum + snapshot.description.length, 0) > MOCKUP_AI.totalDescriptionChars) {
    fail("invalid", "The page descriptions are too long together.");
  }
}

/** What the first step found: who asks, in which mockup thread, and the connection chosen for them. */
export interface MockupTurnAccess {
  user: UserRecord;
  thread: ThreadRecord & { mockup: NonNullable<ThreadRecord["mockup"]> };
  project: ProjectRecord;
  /** The connection chosen for the person asking, keys still encrypted; server-side only. */
  connection: ChosenConnection;
}

/**
 * Checks the reviewer may ask Critiqs AI in this mockup thread, chooses the
 * connection the project's AI usage rule gives them, with the model they
 * name if any, counts the request against their per-minute limit, and
 * refuses with the reason when there is no AI for them: `setup-ai` when they
 * must set up Your AI first. Part of one transaction.
 */
export async function authorizeMockupTurn(
  store: Store,
  identity: Identity | null,
  args: { threadId: string; model?: string },
  deployment: AiDeployment,
  now: number,
): Promise<MockupTurnAccess> {
  const user = await requireUser(store, identity);
  const { thread, project } = await requireThread(store, user, args.threadId);
  const { mockup } = thread;
  if (mockup === undefined) fail("invalid", "Critiqs AI answers only in mockup threads.");
  if (!(await store.rateLimits.hit(`mockup-ai:${user._id}`, MOCKUP_AI.requestsPerMinute, 60_000, now))) {
    fail("limit", "That's a lot of Critiqs AI requests in a minute. Wait a moment and try again.");
  }
  const choice = chooseConnection(
    {
      projectId: project._id,
      project: await store.aiSettings.find(project._id),
      person: { userId: user._id, settings: await store.personalAiSettings.find(user._id) },
      ...(args.model === undefined ? {} : { model: args.model }),
    },
    deployment,
  );
  if (!choice.ok) fail(choice.code, choice.reason);
  return { user, thread: { ...thread, mockup }, project, connection: choice };
}

/**
 * Checks the reviewer may ask a Local AI model in this mockup thread, hits
 * their per-minute limit, and enforces project AI policy. Never chooses or
 * returns a server/project AI connection.
 */
export async function authorizeLocalMockupTurn(
  store: Store,
  identity: Identity | null,
  args: { threadId: string },
  now: number,
): Promise<{ user: UserRecord; thread: ThreadRecord & { mockup: NonNullable<ThreadRecord["mockup"]> }; project: ProjectRecord }> {
  const user = await requireUser(store, identity);
  const { thread, project } = await requireThread(store, user, args.threadId);
  const { mockup } = thread;
  if (mockup === undefined) fail("invalid", "Critiqs AI answers only in mockup threads.");
  if (!(await store.rateLimits.hit(`mockup-ai:${user._id}`, MOCKUP_AI.requestsPerMinute, 60_000, now))) {
    fail("limit", "That's a lot of Critiqs AI requests in a minute. Wait a moment and try again.");
  }
  const policy = checkLocalAiAllowed(await store.aiSettings.find(project._id));
  if (!policy.allowed) fail("unavailable", policy.reason);
  return { user, thread: { ...thread, mockup }, project };
}

const ANSWER_KEYS = ["reply", "summary", "edits", "remaining"];
const EDIT_GROUP_KEYS = ["snapshotId", "edits"];
const MAX_EDIT_GROUPS = 64;

/**
 * Validates and sanitizes an untrusted Local AI mockup answer before saving:
 * checks shape, length caps, allowed snapshot IDs, duplicate-copy merges, and
 * `parseEdits` HTML/CSS sanitization on every entry.
 */
export function validateLocalMockupAnswer(
  raw: unknown,
  allowedSnapshotIds: ReadonlySet<string>,
  partial: boolean,
): MockupAnswer {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    fail("invalid", "Critiqs AI's answer must be an object.");
  }
  const answer = raw as Record<string, unknown>;
  for (const key of Object.keys(answer)) {
    if (!ANSWER_KEYS.includes(key)) fail("invalid", `answer.${key} is not expected.`);
  }
  if (typeof answer.reply !== "string" || typeof answer.summary !== "string" || typeof answer.remaining !== "boolean" || !Array.isArray(answer.edits)) {
    fail("invalid", "Critiqs AI's answer is missing required fields.");
  }
  if (answer.reply.length > MOCKUP_AI.replyChars) {
    fail("invalid", `Critiqs AI's reply is limited to ${MOCKUP_AI.replyChars} characters.`);
  }
  const reply = answer.reply.trim();
  if (reply === "") fail("invalid", "Critiqs AI's reply can't be empty.");
  if (answer.summary.length > MOCKUP_AI.summaryChars) {
    fail("invalid", `Mockup version summaries are limited to ${MOCKUP_AI.summaryChars} characters.`);
  }
  const summary = answer.summary.trim() || reply.slice(0, MOCKUP_AI.summaryChars);
  if (answer.edits.length > MAX_EDIT_GROUPS) {
    fail("invalid", "Too many page copy edit groups.");
  }
  const merged: { snapshotId: string; edits: MockupEdit[] }[] = [];
  for (const entry of answer.edits) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      fail("invalid", "Each edit group must be an object.");
    }
    const group = entry as Record<string, unknown>;
    for (const key of Object.keys(group)) {
      if (!EDIT_GROUP_KEYS.includes(key)) fail("invalid", `edit.${key} is not expected.`);
    }
    const { snapshotId, edits: rawEdits } = group;
    if (typeof snapshotId !== "string" || !allowedSnapshotIds.has(snapshotId)) {
      fail("invalid", "That page copy isn't in this mockup.");
    }
    const parsed = parseEdits(rawEdits);
    if (parsed === null) {
      fail("invalid", "Critiqs AI proposed a change that isn't allowed.");
    }
    const existing = merged.find((known) => known.snapshotId === snapshotId);
    if (existing === undefined) {
      merged.push({ snapshotId, edits: parsed });
    } else {
      const combined = parseEdits([...existing.edits, ...parsed]);
      if (combined === null) fail("invalid", "These changes exceed the per-copy mockup limit.");
      existing.edits = combined;
    }
  }
  const edits = merged.filter((entry) => entry.edits.length > 0);
  if (editBytes(edits) > MOCKUP_RULES.versionBytes) {
    fail("invalid", "These changes are too large for one mockup version.");
  }
  return {
    reply,
    summary,
    edits,
    remaining: answer.remaining && partial,
  };
}

/** A thread's latest messages, oldest first, as the model reads them. */
export async function conversationOf(store: Store, threadId: string, limit: number): Promise<ConversationMessage[]> {
  const messages = await store.messages.latest(threadId, limit);
  const names = new Map<string, string>();
  const result: ConversationMessage[] = [];
  for (const message of messages.reverse()) {
    if (!names.has(message.authorId)) names.set(message.authorId, (await store.users.get(message.authorId))?.name ?? "Unknown");
    result.push({ author: names.get(message.authorId)!, ai: message.via === "ai", body: message.body });
  }
  return result;
}

/**
 * Checks the reviewer may still ask in this mockup thread, right before each
 * attempt to send the request to the model, retries included: access can end
 * between preparing a turn, which reads the thread and its linked feedback,
 * and sending it, even while its credits are held. One transaction.
 */
export async function recheckMockupTurn(store: Store, identity: Identity | null, args: { threadId: string }): Promise<void> {
  const { user } = await currentReviewer(store, identity);
  const { thread } = await requireThread(store, user, args.threadId);
  if (thread.mockup === undefined) fail("invalid", "Critiqs AI answers only in mockup threads.");
}

/** What one turn needs from its backend: each step its own transaction, and a model for a connection. */
export interface MockupTurnSteps extends CreditSteps {
  prepare(): Promise<{ connection: ChosenConnection; input: MockupTurnInput; head: number }>;
  /** See `recheckMockupTurn`; throws when the reviewer may no longer ask. Runs before each attempt to send the request to the model. */
  authorize(): Promise<void>;
  /** Saves the reply and, when it has changes, the next version; refuses if the mockup's version is no longer `head`. */
  finalize(answer: MockupAnswer, head: number): Promise<{ messageId: string; version: number | null }>;
  model(connection: Extract<ResolvedConnection, { ready: true }>): StructuredModel;
  deployment: AiDeployment;
}

/** Runs one Critiqs AI turn: prepare, ask the model, save. A model failure saves nothing. */
export async function runMockupTurn(steps: MockupTurnSteps): Promise<{ messageId: string; version: number | null; remaining: boolean }> {
  const plan = await steps.prepare();
  const connection = await resolveConnection(plan.connection, steps.deployment);
  if (!connection.ready) fail("unavailable", connection.reason);
  const access = accessCheck(steps.authorize);
  let answer: MockupAnswer;
  try {
    ({ output: answer } = await askPaid(steps, plan.connection, steps.model(connection), { ...mockupRequest(plan.input), beforeSend: access.beforeSend }));
  } catch (error) {
    access.rethrow();
    if (error instanceof CritiqsError) throw error;
    fail("unavailable", `Critiqs AI couldn't answer. ${toAiError(error).message}`);
  }
  const saved = await steps.finalize(answer, plan.head);
  return { ...saved, remaining: answer.remaining };
}
