import { applyInterpretation, basicQuery, type LocalSearchPlan, MAX_TAG_LIST, type SearchQuery, type SearchResponse, type SearchResult, type SearchScope } from "@critiqs/core";
import { CritiqsError, fail } from "../errors.ts";
import { currentReviewer, MAX_BODY_LENGTH, requireProject, requireUser } from "../operations.ts";
import type { Identity, MessageRecord, Store, ThreadRecord } from "../store.ts";
import { MAX_GROUPS, threadTags } from "../tags.ts";
import { accessCheck, toAiError, type StructuredModel, type StructuredRequest } from "./model.ts";
import { fitCandidates, type InsightCandidate, insightsRequest, interpretRequest } from "./prompts.ts";
import { askPaid, type CreditSteps } from "./credits.ts";
import { type AiDeployment, checkLocalAiAllowed, type ChosenConnection, chooseConnection, type ResolvedConnection, resolveConnection } from "./settings.ts";

// Natural-language search over a project's feedback, with cited insights.
// No embeddings: the model of the connection the project's AI usage rule
// chooses for the searcher, when there is one, turns the question
// into words, tags, groups, status, dates, and screen; the backend then finds
// matching threads and replies with its own indexes, within fixed budgets.
// Without AI, or when the model fails, the same retrieval runs on the
// question's own words and #tags, labeled as basic search. Insights may cite
// only threads the search returned, and every thread is checked again for
// access and deletion just before the answer is returned. Mockup threads are
// never searched.

export const MAX_QUESTION = 500;
export const SEARCH_RESULTS = 50;
export const SEARCHES_PER_MINUTE = 20;
/** Messages and tagged threads each source reads at most. */
const MESSAGE_HITS = 120;
const TAG_HITS = 60;
const RECENT_THREADS = 100;
/** Threads one search loads at most, best evidence first. */
const CANDIDATE_THREADS = 200;
/** Tags one search looks up, after expanding groups; more make the results incomplete. */
const MAX_SEARCH_TAGS = 30;
/** Tags read to learn groups' members; a project with more may have groups only partly known. */
const GROUP_MEMBER_TAGS = 500;

export { basicQuery };

/** What search needs from the first step: who asks, the project's vocabulary, and whether AI may run. */
export interface SearchPlan {
  projectId: string;
  question: string;
  scope: SearchScope;
  tags: { key: string; label: string }[];
  groups: SearchGroup[];
  /** The connection chosen for the searcher, keys still encrypted; null when AI won't run. Server-side only. */
  connection: ChosenConnection | null;
  /** Why AI won't run, or null when it may. */
  aiUnavailable: string | null;
  /** `setup-ai` when AI won't run because the searcher must set up Your AI. */
  aiUnavailableCode?: "setup-ai";
}

/** A group's member tags, as search expands it. `partial` when not all its members could be read. */
export interface SearchGroup {
  id: string;
  name: string;
  tagKeys: string[];
  partial?: boolean;
}

/** Words and #tags from the question itself, for basic search (re-exported from @critiqs/core). */

async function beginSearch(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; question: string; scope: SearchScope },
  now: number,
) {
  const user = await requireUser(store, identity);
  const project = await requireProject(store, user, args.projectId);
  const question = args.question.trim();
  if (question === "") fail("invalid", "Type what to look for.");
  if (question.length > MAX_QUESTION) fail("invalid", `Searches are limited to ${MAX_QUESTION} characters.`);
  if (!(await store.rateLimits.hit(`search:${user._id}`, SEARCHES_PER_MINUTE, 60_000, now))) {
    fail("limit", "That's a lot of searches in a minute. Wait a moment and try again.");
  }
  return { user, project, question };
}

async function loadSearchVocabulary(store: Store, projectId: string): Promise<{ tags: { key: string; label: string }[]; groups: SearchGroup[] }> {
  const tags = await store.tags.list(projectId, 150);
  const groups = await store.tagGroups.list(projectId, MAX_GROUPS);
  const allTags = await store.tags.list(projectId, GROUP_MEMBER_TAGS);
  const partial = allTags.length >= GROUP_MEMBER_TAGS;
  return {
    tags: tags.map((tag) => ({ key: tag.key, label: tag.label })),
    groups: groups.map((group) => ({
      id: group._id,
      name: group.name,
      tagKeys: allTags.filter((tag) => tag.groupIds.includes(group._id)).map((tag) => tag.key),
      ...(partial ? { partial } : {}),
    })),
  };
}

/**
 * Checks the reviewer may search the project, counts the search against the
 * reviewer's per-minute limit, and gathers what interpreting it needs. One transaction.
 */
export async function prepareSearch(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; question: string; scope: SearchScope },
  deployment: AiDeployment,
  now: number,
): Promise<SearchPlan> {
  const { user, project, question } = await beginSearch(store, identity, args, now);
  const choice = chooseConnection(
    {
      projectId: project._id,
      project: await store.aiSettings.find(project._id),
      person: { userId: user._id, settings: await store.personalAiSettings.find(user._id) },
    },
    deployment,
  );
  const { tags, groups } = await loadSearchVocabulary(store, project._id);
  return {
    projectId: project._id,
    question,
    scope: args.scope,
    tags,
    groups,
    connection: choice.ok ? choice : null,
    aiUnavailable: choice.ok ? null : choice.reason,
    ...(!choice.ok && choice.code === "setup-ai" ? { aiUnavailableCode: "setup-ai" as const } : {}),
  };
}

/**
 * Checks the reviewer may search the project, hits their per-minute search
 * limit, enforces project AI policy for Local AI, and returns only the
 * project's vocabulary and policy flag — never any connection or secret.
 */
export async function prepareLocalSearch(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; question: string; scope: SearchScope },
  now: number,
): Promise<LocalSearchPlan> {
  const { project, question } = await beginSearch(store, identity, args, now);
  const policy = checkLocalAiAllowed(await store.aiSettings.find(project._id));
  const { tags, groups } = await loadSearchVocabulary(store, project._id);
  return {
    projectId: project._id,
    question,
    scope: args.scope,
    tags,
    groups,
    today: new Date(now).toISOString().slice(0, 10),
    allowed: policy.allowed,
    disabledReason: policy.allowed ? null : policy.reason,
  };
}

function plainObject(value: unknown, allowedKeys: readonly string[], label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail("invalid", `${label} must be an object.`);
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!allowedKeys.includes(key)) fail("invalid", `${label}.${key} is not expected.`);
  }
  return record;
}

function boundedStrings(value: unknown, maxItems: number, maxChars: number, label: string, nonEmpty = false): string[] {
  if (!Array.isArray(value) || value.length > maxItems) fail("invalid", `${label} must be a list of at most ${maxItems} strings.`);
  return value.map((item, index) => {
    if (typeof item !== "string" || item.length > maxChars || (nonEmpty && item.length === 0)) {
      fail("invalid", `${label}[${index}] must be valid text of at most ${maxChars} characters.`);
    }
    return item;
  });
}

function requireText(value: unknown, maxChars: number, label: string, nonEmpty = false): string {
  if (typeof value !== "string" || value.length > maxChars || (nonEmpty && value.length === 0)) {
    fail("invalid", `${label} must be valid text of at most ${maxChars} characters.`);
  }
  return value;
}

function requireNullableText(value: unknown, maxChars: number, label: string): string | null {
  return value === null ? null : requireText(value, maxChars, label);
}

function requireFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) fail("invalid", `${label} must be a number.`);
  return value;
}

function requireNullableFiniteNumber(value: unknown, label: string): number | null {
  return value === null ? null : requireFiniteNumber(value, label);
}

/** Validates an untrusted `SearchQuery` from a client before retrieval or finalization. */
export function validateLocalSearchQuery(value: unknown): SearchQuery {
  const raw = plainObject(value, ["terms", "tags", "groupIds", "status", "screen", "since", "until"], "query");
  const status = raw.status;
  if (status !== "open" && status !== "resolved" && status !== "all") fail("invalid", 'query.status must be "open", "resolved", or "all".');
  return {
    terms: boundedStrings(raw.terms, 16, 200, "query.terms"),
    tags: boundedStrings(raw.tags, 50, 100, "query.tags"),
    groupIds: boundedStrings(raw.groupIds, MAX_GROUPS, 200, "query.groupIds"),
    status,
    screen: requireNullableText(raw.screen, 500, "query.screen"),
    since: requireNullableFiniteNumber(raw.since, "query.since"),
    until: requireNullableFiniteNumber(raw.until, "query.until"),
  };
}

/** Validates an untrusted list of search groups from a client before retrieval. */
export function validateLocalSearchGroups(value: unknown): Pick<SearchGroup, "id" | "tagKeys" | "partial">[] {
  if (!Array.isArray(value) || value.length > MAX_GROUPS) fail("invalid", `groups must be a list of at most ${MAX_GROUPS}.`);
  return value.map((entry, index) => {
    const label = `groups[${index}]`;
    const raw = plainObject(entry, ["id", "name", "tagKeys", "partial"], label);
    const id = requireText(raw.id, 200, `${label}.id`, true);
    if (raw.name !== undefined) requireText(raw.name, 200, `${label}.name`);
    const tagKeys = boundedStrings(raw.tagKeys, GROUP_MEMBER_TAGS, 100, `${label}.tagKeys`);
    if (raw.partial !== undefined && typeof raw.partial !== "boolean") fail("invalid", `${label}.partial must be true or false.`);
    return {
      id,
      tagKeys,
      ...(raw.partial === undefined ? {} : { partial: raw.partial }),
    };
  });
}

/** Validates an untrusted `SearchResponse` from a client before final visibility checks. */
export function validateLocalSearchResponse(value: unknown): SearchResponse {
  const raw = plainObject(value, ["mode", "notice", "noticeCode", "query", "results", "truncated", "insights", "insightNotice"], "response");
  const mode = raw.mode;
  if (mode !== "ai" && mode !== "basic") fail("invalid", 'response.mode must be "ai" or "basic".');
  if (raw.noticeCode !== undefined && raw.noticeCode !== "setup-ai") fail("invalid", 'response.noticeCode must be "setup-ai".');
  if (typeof raw.truncated !== "boolean") fail("invalid", "response.truncated must be true or false.");
  if (!Array.isArray(raw.results) || raw.results.length > SEARCH_RESULTS) {
    fail("invalid", `response.results must be a list of at most ${SEARCH_RESULTS}.`);
  }
  const results: SearchResult[] = raw.results.map((entry, index) => {
    const label = `response.results[${index}]`;
    const item = plainObject(entry, ["threadId", "status", "screen", "tags", "lastMessageAt", "messageCount", "preview", "matches"], label);
    const status = item.status;
    if (status !== "open" && status !== "resolved") fail("invalid", `${label}.status must be "open" or "resolved".`);
    const messageCount = item.messageCount;
    if (typeof messageCount !== "number" || !Number.isSafeInteger(messageCount) || messageCount < 0) {
      fail("invalid", `${label}.messageCount must be a non-negative integer.`);
    }
    let preview: SearchResult["preview"] = null;
    if (item.preview !== null) {
      const previewRaw = plainObject(item.preview, ["body", "authorName"], `${label}.preview`);
      preview = {
        body: requireText(previewRaw.body, MAX_BODY_LENGTH, `${label}.preview.body`),
        authorName: requireText(previewRaw.authorName, 200, `${label}.preview.authorName`),
      };
    }
    if (!Array.isArray(item.matches) || item.matches.length > 10) fail("invalid", `${label}.matches must be a list of at most 10.`);
    const matches = item.matches.map((matchEntry, matchIndex) => {
      const matchLabel = `${label}.matches[${matchIndex}]`;
      const matchRaw = plainObject(matchEntry, ["messageId", "excerpt"], matchLabel);
      return {
        messageId: requireText(matchRaw.messageId, 200, `${matchLabel}.messageId`),
        excerpt: requireText(matchRaw.excerpt, 1000, `${matchLabel}.excerpt`),
      };
    });
    return {
      threadId: requireText(item.threadId, 200, `${label}.threadId`, true),
      status,
      screen: requireText(item.screen, 500, `${label}.screen`),
      tags: boundedStrings(item.tags, MAX_TAG_LIST, 100, `${label}.tags`),
      lastMessageAt: requireFiniteNumber(item.lastMessageAt, `${label}.lastMessageAt`),
      messageCount,
      preview,
      matches,
    };
  });
  if (!Array.isArray(raw.insights) || raw.insights.length > 10) fail("invalid", "response.insights must be a list of at most 10.");
  const insights: SearchResponse["insights"] = raw.insights.map((entry, index) => {
    const label = `response.insights[${index}]`;
    const item = plainObject(entry, ["title", "detail", "threadIds"], label);
    return {
      title: requireText(item.title, 200, `${label}.title`),
      detail: requireText(item.detail, 1000, `${label}.detail`),
      threadIds: boundedStrings(item.threadIds, SEARCH_RESULTS, 200, `${label}.threadIds`),
    };
  });
  return {
    mode,
    notice: requireNullableText(raw.notice, 1000, "response.notice"),
    ...(raw.noticeCode === undefined ? {} : { noticeCode: raw.noticeCode }),
    query: validateLocalSearchQuery(raw.query),
    results,
    truncated: raw.truncated,
    insights,
    insightNotice: requireNullableText(raw.insightNotice, 1000, "response.insightNotice"),
  };
}

/** What retrieval found: results to show, and the text insights may draw on. */
export interface Retrieved {
  query: SearchQuery;
  results: SearchResult[];
  truncated: boolean;
  candidates: InsightCandidate[];
}

function excerpt(body: string, terms: string[]): string {
  const lower = body.toLowerCase();
  const at = terms.map((term) => lower.indexOf(term.toLowerCase())).filter((index) => index >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - 60);
  const text = body.slice(start, start + 160).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${text}${start + 160 < body.length ? "…" : ""}`;
}

/**
 * Finds threads matching a query, using the backend's message search and
 * thread-tag records, within fixed budgets. Deleted threads and other
 * projects never appear. One transaction (a query).
 */
export async function retrieveSearch(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; query: SearchQuery; groups: Pick<SearchGroup, "id" | "tagKeys" | "partial">[] },
): Promise<Retrieved> {
  const { user } = await currentReviewer(store, identity);
  const project = await requireProject(store, user, args.projectId);
  const { query } = args;
  let truncated = false;
  const matched = new Map<string, MessageRecord[]>();
  if (query.terms.length > 0) {
    const hits = await store.messages.search(project._id, query.terms, MESSAGE_HITS);
    if (hits.length >= MESSAGE_HITS) truncated = true;
    for (const message of hits) {
      if (message.projectId !== undefined && message.projectId !== project._id) continue;
      matched.set(message.threadId, [...(matched.get(message.threadId) ?? []), message]);
    }
  }
  const tagKeys = new Set(query.tags);
  for (const groupId of query.groupIds) {
    const group = args.groups.find((entry) => entry.id === groupId);
    if (group?.partial) truncated = true;
    for (const key of group?.tagKeys ?? []) tagKeys.add(key);
  }
  // Looking up only some of the tags asked for leaves results out.
  if (tagKeys.size > MAX_SEARCH_TAGS) truncated = true;
  const tagged = new Map<string, number>();
  for (const key of [...tagKeys].slice(0, MAX_SEARCH_TAGS)) {
    const rows = await store.threadTags.byKey(project._id, key, TAG_HITS);
    if (rows.length >= TAG_HITS) truncated = true;
    for (const row of rows) tagged.set(row.threadId, (tagged.get(row.threadId) ?? 0) + 1);
  }
  // Threads matching both words and tags first, then words, then tags.
  const ordered = [...new Set([...[...matched.keys()].filter((id) => tagged.has(id)), ...matched.keys(), ...tagged.keys()])];
  if (ordered.length > CANDIDATE_THREADS) truncated = true;
  const ids = ordered.slice(0, CANDIDATE_THREADS);
  const browsing = query.terms.length === 0 && tagKeys.size === 0;
  const threads: ThreadRecord[] = [];
  if (browsing) {
    const recent = await store.threads.recent(project._id, RECENT_THREADS);
    if (recent.length >= RECENT_THREADS) truncated = true;
    threads.push(...recent);
  } else {
    const found = await store.threads.getMany(ids);
    for (const id of ids) {
      const thread = found.get(id);
      if (thread !== undefined) threads.push(thread);
    }
  }
  const filtered = threads.filter((thread) => {
    if (thread.projectId !== project._id || thread.status === "deleted" || thread.mockup !== undefined) return false;
    // With words and tags both asked for, a thread matches either.
    if (query.status !== "all" && thread.status !== query.status) return false;
    const screen = thread.reattachment?.location.screen ?? thread.anchor.screen;
    if (query.screen !== null && screen.toLowerCase() !== query.screen.toLowerCase()) return false;
    if (query.since !== null && thread.lastMessageAt < query.since) return false;
    if (query.until !== null && thread.createdAt > query.until) return false;
    return true;
  });
  const score = (thread: ThreadRecord) => (matched.get(thread._id)?.length ?? 0) * 3 + (tagged.get(thread._id) ?? 0) * 2;
  filtered.sort((a, b) => score(b) - score(a) || b.lastMessageAt - a.lastMessageAt);
  if (filtered.length > SEARCH_RESULTS) truncated = true;
  const shown = filtered.slice(0, SEARCH_RESULTS);
  const quoted = (thread: ThreadRecord) => (matched.get(thread._id) ?? []).slice(0, 3);
  const firsts = await store.messages.firstForThreads(shown.map((thread) => thread._id));
  const authors = await store.users.getMany([...firsts.values(), ...shown.flatMap(quoted)].map((message) => message.authorId));
  const authorName = (message: MessageRecord) => authors.get(message.authorId)?.name ?? "Unknown";
  const results: SearchResult[] = [];
  const candidates: InsightCandidate[] = [];
  for (const thread of shown) {
    const first = firsts.get(thread._id);
    const hits = quoted(thread);
    const screen = thread.reattachment?.location.screen ?? thread.anchor.screen;
    const tags = threadTags(thread);
    results.push({
      threadId: thread._id,
      status: thread.status === "resolved" ? "resolved" : "open",
      screen,
      tags,
      lastMessageAt: thread.lastMessageAt,
      messageCount: thread.messageCount,
      preview: first === undefined ? null : { body: first.body, authorName: authorName(first) },
      matches: hits.map((message) => ({ messageId: message._id, excerpt: excerpt(message.body, query.terms) })),
    });
    const messages = [first, ...hits.filter((hit) => hit._id !== first?._id)].filter((message) => message !== undefined);
    candidates.push({ threadId: thread._id, status: thread.status, screen, tags, messages: messages.map((message) => ({ author: authorName(message), body: message.body })) });
  }
  return { query, results, truncated, candidates };
}

/**
 * Retrieves matching threads for a client-assisted Local AI search: checks
 * authentication and project access, applies the per-minute retrieval limit,
 * validates untrusted query and group shapes, and strips `candidates` when
 * the project's AI policy disallows Local AI.
 */
export async function retrieveLocalSearch(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; query: unknown; groups: unknown },
  now: number,
): Promise<Retrieved> {
  const user = await requireUser(store, identity);
  const project = await requireProject(store, user, args.projectId);
  if (!(await store.rateLimits.hit(`search-retrieve:${user._id}`, SEARCHES_PER_MINUTE, 60_000, now))) {
    fail("limit", "That's a lot of searches in a minute. Wait a moment and try again.");
  }
  const retrieved = await retrieveSearch(store, identity, {
    projectId: project._id,
    query: validateLocalSearchQuery(args.query),
    groups: validateLocalSearchGroups(args.groups),
  });
  const policy = checkLocalAiAllowed(await store.aiSettings.find(project._id));
  return policy.allowed ? retrieved : { ...retrieved, candidates: [] };
}

/**
 * Checks every result again just before answering: the reviewer still has
 * access, and each thread still exists in the project and isn't deleted.
 * Insights keep only citations of results still shown. One transaction.
 */
export async function finalizeSearch(store: Store, identity: Identity | null, args: { projectId: string; response: SearchResponse }): Promise<SearchResponse> {
  const { user } = await currentReviewer(store, identity);
  const project = await requireProject(store, user, args.projectId);
  const threadId = (result: SearchResult) => store.normalizeId("threads", result.threadId);
  const found = await store.threads.getMany(args.response.results.map(threadId).filter((id) => id !== null));
  const results: SearchResult[] = [];
  const shown = new Set<string>();
  for (const result of args.response.results) {
    const id = threadId(result);
    const thread = id === null ? undefined : found.get(id);
    if (thread === undefined || thread.projectId !== project._id || thread.status === "deleted" || thread.mockup !== undefined) continue;
    if (shown.has(thread._id)) continue;
    shown.add(thread._id);
    results.push({ ...result, threadId: thread._id, status: thread.status === "resolved" ? "resolved" : "open", tags: threadTags(thread) });
  }
  const insights = args.response.insights
    .map((insight) => ({ ...insight, threadIds: [...new Set(insight.threadIds.filter((id) => shown.has(id)))] }))
    .filter((insight) => insight.threadIds.length > 0);
  return { ...args.response, results, insights };
}

/**
 * Checks the reviewer may still search the project, right before each
 * attempt to send a request to the model, retries included: access can end
 * while a search runs, even while its credits are held, and the request
 * carries the project's tags, groups, and feedback. One transaction.
 */
export async function authorizeSearch(store: Store, identity: Identity | null, args: { projectId: string }): Promise<void> {
  const { user } = await currentReviewer(store, identity);
  await requireProject(store, user, args.projectId);
}

/** What a search needs from its backend: each step its own transaction, and a model for a connection. */
export interface SearchSteps extends CreditSteps {
  prepare(): Promise<SearchPlan>;
  /** See `authorizeSearch`; throws when the reviewer may no longer search the project. Runs before each attempt to send a request to the model. */
  authorize(): Promise<void>;
  retrieve(query: SearchQuery, groups: SearchGroup[]): Promise<Retrieved>;
  finalize(response: SearchResponse): Promise<SearchResponse>;
  model(connection: Extract<ResolvedConnection, { ready: true }>): StructuredModel;
  deployment: AiDeployment;
  now: number;
}

function refusalOrAiError(error: unknown): string {
  // Refusals other than an exhausted allowance, such as lost access, end the search.
  if (error instanceof CritiqsError && error.code !== "limit") throw error;
  return error instanceof CritiqsError && error.code === "limit" ? error.message : toAiError(error).message;
}

/** Runs a search: interpret with AI when available, retrieve, summarize with citations, and check access again. */
export async function runSearch(steps: SearchSteps): Promise<SearchResponse> {
  const plan = await steps.prepare();
  const access = accessCheck(steps.authorize);
  const basic = basicQuery(plan.question, plan.scope);
  let notice = plan.aiUnavailable;
  let ask: (<T>(request: StructuredRequest<T>) => Promise<T>) | null = null;
  const chosen = plan.connection;
  if (notice === null && chosen !== null) {
    const connection = await resolveConnection(chosen, steps.deployment);
    if (connection.ready) {
      const model = steps.model(connection);
      ask = async (request) => (await askPaid(steps, chosen, model, { ...request, beforeSend: access.beforeSend })).output;
    } else notice = connection.reason;
  }
  let query = basic;
  let mode: SearchResponse["mode"] = "basic";
  if (ask !== null) {
    try {
      const answer = await ask(
        interpretRequest({ question: plan.question, tags: plan.tags, groups: plan.groups, today: new Date(steps.now).toISOString().slice(0, 10) }),
      );
      query = applyInterpretation(answer, basic, plan.scope);
      mode = "ai";
    } catch (error) {
      // Lost access ends the search, whatever the model code made of it.
      access.rethrow();
      notice = refusalOrAiError(error);
      ask = null;
    }
  }
  const retrieved = await steps.retrieve(query, plan.groups);
  let insights: SearchResponse["insights"] = [];
  let insightNotice: string | null = null;
  if (ask !== null && retrieved.results.length > 0) {
    try {
      const answer = await ask(insightsRequest(plan.question, fitCandidates(retrieved.candidates)));
      insights = answer.findings;
      if (insights.length === 0) insightNotice = "The model found no finding it could support with these threads.";
    } catch (error) {
      access.rethrow();
      insightNotice = `No insights: ${refusalOrAiError(error)}`;
    }
  }
  return await steps.finalize({
    mode,
    notice: notice === null ? null : `AI unavailable: basic search. ${notice}`,
    ...(plan.aiUnavailableCode === undefined ? {} : { noticeCode: plan.aiUnavailableCode }),
    query: retrieved.query,
    results: retrieved.results,
    truncated: retrieved.truncated,
    insights,
    insightNotice,
  });
}
