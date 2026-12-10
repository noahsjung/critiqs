import {
  buildTestWebhookPayload,
  buildWebhookEventPayload,
  cleanAgentName,
  cleanWebhookName,
  encodeBase64Url,
  isPrivateReviewAddress,
  matchesWebhookTriggers,
  MAX_PROJECT_AGENTS,
  MAX_PROJECT_WEBHOOKS,
  normalizeAgentHandle,
  normalizeWebhookTriggers,
  reviewLink,
  threadPageLink,
  validateWebhookUrl,
  WEBHOOK_SECRET_PREFIX,
  type AgentMentionView,
  type ProjectAgentInfo,
  type WebhookCreateInput,
  type WebhookDeliverySummary,
  type WebhookDeliveryView,
  type WebhookPayloadTicket,
  type WebhookSecretResult,
  type WebhookUpdateInput,
  type WebhookView,
} from "@critiqs/core";
import { encryptWebhookSecret, validEncryptionKey, webhookSecretBinding } from "../ai/secrets.ts";
import { fail } from "../errors.ts";
import { currentReviewer, requireProject, requireUser } from "../operations.ts";
import { isProjectDeleted, projectAccess } from "../organizations.ts";
import type {
  Identity,
  MessageRecord,
  ProjectAgentRecord,
  ProjectRecord,
  Store,
  ThreadRecord,
  UserRecord,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "../store.ts";
import { threadTags } from "../tags.ts";
import {
  KEEP_WEBHOOK_DELIVERY_DAYS,
  WEBHOOK_DELIVERY_LEASE_MS,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_RETRY_SECONDS,
  type WebhookSendResult,
} from "./send.ts";

const MAX_DELIVERY_LIST = 50;
const DEFAULT_DELIVERY_LIST = 20;

export interface WebhookUrlContext {
  /** Public Critiqs web origin (e.g. https://critiqs.app) for thread page URLs. */
  website?: string | null;
  /** Backend HTTP base URL for authenticated capture links (`/capture?threadId=...`). */
  captureBaseUrl?: string | null;
}

/** Generates a 256-bit random webhook signing secret with the `whsec_` prefix. */
export function generateWebhookSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `${WEBHOOK_SECRET_PREFIX}${encodeBase64Url(bytes)}`;
}

async function requireWebhookManager(store: Store, identity: Identity | null, projectId: string): Promise<{ user: UserRecord; project: ProjectRecord }> {
  const user = await requireUser(store, identity);
  const project = await requireProject(store, user, projectId);
  if ((await projectAccess(store, project, user._id)) !== "manage") {
    fail("forbidden", "Only the project's owners can manage webhooks and agents.");
  }
  return { user, project };
}

/** Read-only manager check for queries (never writes to `users` in Convex queries). */
async function requireWebhookManagerRead(store: Store, identity: Identity | null, projectId: string): Promise<{ user: UserRecord; project: ProjectRecord }> {
  const { user } = await currentReviewer(store, identity);
  if (user === null) fail("unauthenticated", "Sign in to manage webhooks and agents.");
  const project = await requireProject(store, user, projectId);
  if ((await projectAccess(store, project, user._id)) !== "manage") {
    fail("forbidden", "Only the project's owners can manage webhooks and agents.");
  }
  return { user, project };
}

function agentInfo(record: ProjectAgentRecord): ProjectAgentInfo {
  return {
    _id: record._id,
    handle: record.handle,
    name: record.name,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function deliverySummary(record: WebhookDeliveryRecord): WebhookDeliverySummary {
  return {
    _id: record._id,
    event: record.event,
    status: record.status,
    httpStatus: record.httpStatus ?? null,
    attempts: record.attempts,
    maxAttempts: record.maxAttempts,
    error: record.error ?? null,
    durationMs: record.durationMs ?? null,
    createdAt: record.createdAt,
    finishedAt: record.finishedAt ?? null,
  };
}

export function webhookDeliveryView(record: WebhookDeliveryRecord): WebhookDeliveryView {
  return {
    ...deliverySummary(record),
    webhookId: record.webhookId,
    threadId: record.threadId,
    messageId: record.messageId,
    responseSnippet: record.responseSnippet ?? null,
    lastAttemptAt: record.lastAttemptAt ?? null,
    dueAt: record.dueAt,
  };
}

async function webhookView(store: Store, record: WebhookRecord): Promise<WebhookView> {
  const latest = await store.webhookDeliveries.latestForWebhook(record._id);
  return {
    _id: record._id,
    projectId: record.projectId,
    name: record.name,
    url: record.url,
    enabled: record.enabled,
    triggers: record.triggers,
    secretHint: record.secret.hint,
    secretRotatedAt: record.secretRotatedAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastDelivery: latest === null ? null : deliverySummary(latest),
  };
}

function requireEncryptionKey(encryptionKey: string | null | undefined): string {
  if (!validEncryptionKey(encryptionKey)) {
    fail("unavailable", "Webhook secret encryption is not configured on this backend (set CRITIQS_AI_ENCRYPTION_KEY).");
  }
  return encryptionKey;
}

// ---------------------------------------------------------------------------
// Project @agent handles
// ---------------------------------------------------------------------------

/** Lists the configured `@agent` handles for a project. Available to any reviewer who may review the project. */
export async function listProjectAgents(
  store: Store,
  identity: Identity | null,
  args: { projectId: string },
): Promise<ProjectAgentInfo[]> {
  const { user } = await currentReviewer(store, identity);
  const project = await requireProject(store, user, args.projectId);
  const agents = await store.projectAgents.list(project._id);
  return agents.map(agentInfo);
}

/** Creates a named `@agent` handle on a project. Project owners only. */
export async function createProjectAgent(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; handle: string; name: string },
  now = Date.now(),
): Promise<ProjectAgentInfo> {
  const { user, project } = await requireWebhookManager(store, identity, args.projectId);
  const handle = normalizeAgentHandle(args.handle);
  if (handle === null) {
    fail("invalid", "Agent handle must be 2 to 40 letters, numbers, hyphens, or underscores.");
  }
  const name = cleanAgentName(args.name);
  if (name === null) {
    fail("invalid", "Enter a display name for the agent (up to 60 characters).");
  }
  const existing = await store.projectAgents.list(project._id);
  if (existing.some((agent) => agent.handle === handle)) {
    fail("invalid", `An agent named @${handle} already exists in this project.`);
  }
  if (existing.length >= MAX_PROJECT_AGENTS) {
    fail("invalid", `A project can have up to ${MAX_PROJECT_AGENTS} configured agents.`);
  }
  const id = await store.projectAgents.insert({
    projectId: project._id,
    handle,
    name,
    createdBy: user._id,
    createdAt: now,
    updatedAt: now,
  });
  return { _id: id, handle, name, createdAt: now, updatedAt: now };
}

/** Updates a configured `@agent` handle or display name. Project owners only. */
export async function updateProjectAgent(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; agentId: string; handle?: string; name?: string },
  now = Date.now(),
): Promise<ProjectAgentInfo> {
  const { project } = await requireWebhookManager(store, identity, args.projectId);
  const agentId = store.normalizeId("projectAgents", args.agentId);
  const agent = agentId === null ? null : await store.projectAgents.get(agentId);
  if (agent === null || agent.projectId !== project._id) {
    fail("not-found", "This agent does not exist.");
  }
  const nextHandle = args.handle === undefined ? agent.handle : normalizeAgentHandle(args.handle);
  if (nextHandle === null) {
    fail("invalid", "Agent handle must be 2 to 40 letters, numbers, hyphens, or underscores.");
  }
  const nextName = args.name === undefined ? agent.name : cleanAgentName(args.name);
  if (nextName === null) {
    fail("invalid", "Enter a display name for the agent (up to 60 characters).");
  }
  if (nextHandle !== agent.handle) {
    const clash = await store.projectAgents.findByHandle(project._id, nextHandle);
    if (clash !== null && clash._id !== agent._id) {
      fail("invalid", `An agent named @${nextHandle} already exists in this project.`);
    }
    // Keep webhooks filtering on this agent's handle in sync on rename.
    const hooks = await store.webhooks.list(project._id);
    for (const hook of hooks) {
      if (hook.triggers.agentHandles.includes(agent.handle)) {
        const updatedHandles = [...new Set(hook.triggers.agentHandles.map((h) => (h === agent.handle ? nextHandle : h)))];
        await store.webhooks.patch(hook._id, {
          triggers: { ...hook.triggers, agentHandles: updatedHandles },
          updatedAt: now,
        });
      }
    }
  }
  await store.projectAgents.patch(agent._id, { handle: nextHandle, name: nextName, updatedAt: now });
  return { _id: agent._id, handle: nextHandle, name: nextName, createdAt: agent.createdAt, updatedAt: now };
}

/** Deletes a configured `@agent` handle from a project. Project owners only. */
export async function deleteProjectAgent(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; agentId: string },
): Promise<void> {
  const { project } = await requireWebhookManager(store, identity, args.projectId);
  const agentId = store.normalizeId("projectAgents", args.agentId);
  const agent = agentId === null ? null : await store.projectAgents.get(agentId);
  if (agent === null || agent.projectId !== project._id) {
    fail("not-found", "This agent does not exist.");
  }
  await store.projectAgents.delete(agent._id);
}

// ---------------------------------------------------------------------------
// Outgoing webhooks CRUD
// ---------------------------------------------------------------------------

/** Lists outgoing webhooks for a project (masked secret hints only). Project owners only. */
export async function listWebhooks(
  store: Store,
  identity: Identity | null,
  args: { projectId: string },
): Promise<WebhookView[]> {
  const { project } = await requireWebhookManagerRead(store, identity, args.projectId);
  const hooks = await store.webhooks.list(project._id);
  return await Promise.all(hooks.map((hook) => webhookView(store, hook)));
}

/** Lists recent deliveries for one webhook. Project owners only. */
export async function listWebhookDeliveries(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; webhookId: string; limit?: number },
): Promise<WebhookDeliveryView[]> {
  const { project } = await requireWebhookManagerRead(store, identity, args.projectId);
  const webhookId = store.normalizeId("webhooks", args.webhookId);
  const hook = webhookId === null ? null : await store.webhooks.get(webhookId);
  if (hook === null || hook.projectId !== project._id) {
    fail("not-found", "This webhook does not exist.");
  }
  const limit = Math.max(1, Math.min(args.limit ?? DEFAULT_DELIVERY_LIST, MAX_DELIVERY_LIST));
  const deliveries = await store.webhookDeliveries.listForWebhook(hook._id, limit);
  return deliveries.map(webhookDeliveryView);
}

/** Creates an outgoing webhook, returning its signing secret once. Project owners only. */
export async function createWebhook(
  store: Store,
  identity: Identity | null,
  args: WebhookCreateInput,
  options: { allowLocalUrls: boolean; encryptionKey: string | null | undefined; now?: number },
): Promise<WebhookSecretResult> {
  const { user, project } = await requireWebhookManager(store, identity, args.projectId);
  const key = requireEncryptionKey(options.encryptionKey);
  const name = cleanWebhookName(args.name);
  if (name === null) fail("invalid", "Enter a name for the webhook (up to 80 characters).");
  const urlCheck = validateWebhookUrl(args.url, { allowLocalUrls: options.allowLocalUrls });
  if (!urlCheck.ok) fail("invalid", urlCheck.message);
  const triggerCheck = normalizeWebhookTriggers(args.triggers);
  if (!triggerCheck.ok) fail("invalid", triggerCheck.message);
  const existing = await store.webhooks.list(project._id);
  if (existing.length >= MAX_PROJECT_WEBHOOKS) {
    fail("invalid", `A project can have up to ${MAX_PROJECT_WEBHOOKS} webhooks.`);
  }
  const now = options.now ?? Date.now();
  const secret = generateWebhookSecret();
  const secretId = crypto.randomUUID();
  const encrypted = await encryptWebhookSecret(key, webhookSecretBinding(project._id, secretId), secret);
  const enabled = args.enabled ?? true;
  const id = await store.webhooks.insert({
    projectId: project._id,
    name,
    url: urlCheck.url,
    enabled,
    triggers: triggerCheck.triggers,
    secretId,
    secret: encrypted,
    secretRotatedAt: now,
    createdBy: user._id,
    createdAt: now,
    updatedAt: now,
  });
  const record: WebhookRecord = {
    _id: id,
    projectId: project._id,
    name,
    url: urlCheck.url,
    enabled,
    triggers: triggerCheck.triggers,
    secretId,
    secret: encrypted,
    secretRotatedAt: now,
    createdBy: user._id,
    createdAt: now,
    updatedAt: now,
  };
  return { webhook: await webhookView(store, record), secret };
}

/** Updates an outgoing webhook's name, URL, enabled state, or trigger filters. Project owners only. */
export async function updateWebhook(
  store: Store,
  identity: Identity | null,
  args: WebhookUpdateInput,
  options: { allowLocalUrls: boolean; now?: number },
): Promise<WebhookView> {
  const { project } = await requireWebhookManager(store, identity, args.projectId);
  const webhookId = store.normalizeId("webhooks", args.webhookId);
  const hook = webhookId === null ? null : await store.webhooks.get(webhookId);
  if (hook === null || hook.projectId !== project._id) {
    fail("not-found", "This webhook does not exist.");
  }
  let name = hook.name;
  if (args.name !== undefined) {
    const clean = cleanWebhookName(args.name);
    if (clean === null) fail("invalid", "Enter a name for the webhook (up to 80 characters).");
    name = clean;
  }
  let url = hook.url;
  if (args.url !== undefined) {
    const urlCheck = validateWebhookUrl(args.url, { allowLocalUrls: options.allowLocalUrls });
    if (!urlCheck.ok) fail("invalid", urlCheck.message);
    url = urlCheck.url;
  }
  let triggers = hook.triggers;
  if (args.triggers !== undefined) {
    const triggerCheck = normalizeWebhookTriggers(args.triggers);
    if (!triggerCheck.ok) fail("invalid", triggerCheck.message);
    triggers = triggerCheck.triggers;
  }
  const enabled = args.enabled ?? hook.enabled;
  const now = options.now ?? Date.now();
  await store.webhooks.patch(hook._id, { name, url, enabled, triggers, updatedAt: now });
  return await webhookView(store, { ...hook, name, url, enabled, triggers, updatedAt: now });
}

/** Rotates a webhook's signing secret, returning the new secret once. Project owners only. */
export async function rotateWebhookSecret(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; webhookId: string },
  options: { encryptionKey: string | null | undefined; now?: number },
): Promise<WebhookSecretResult> {
  const { project } = await requireWebhookManager(store, identity, args.projectId);
  const key = requireEncryptionKey(options.encryptionKey);
  const webhookId = store.normalizeId("webhooks", args.webhookId);
  const hook = webhookId === null ? null : await store.webhooks.get(webhookId);
  if (hook === null || hook.projectId !== project._id) {
    fail("not-found", "This webhook does not exist.");
  }
  const now = options.now ?? Date.now();
  const secret = generateWebhookSecret();
  const secretId = crypto.randomUUID();
  const encrypted = await encryptWebhookSecret(key, webhookSecretBinding(project._id, secretId), secret);
  await store.webhooks.patch(hook._id, {
    secretId,
    secret: encrypted,
    secretRotatedAt: now,
    updatedAt: now,
  });
  return {
    webhook: await webhookView(store, { ...hook, secretId, secret: encrypted, secretRotatedAt: now, updatedAt: now }),
    secret,
  };
}

/** Deletes a webhook and cancels any pending deliveries for it. Project owners only. */
export async function deleteWebhook(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; webhookId: string },
  now = Date.now(),
): Promise<void> {
  const { project } = await requireWebhookManager(store, identity, args.projectId);
  const webhookId = store.normalizeId("webhooks", args.webhookId);
  const hook = webhookId === null ? null : await store.webhooks.get(webhookId);
  if (hook === null || hook.projectId !== project._id) {
    fail("not-found", "This webhook does not exist.");
  }
  await store.webhookDeliveries.cancelForWebhook(hook._id, now, "Webhook was deleted.");
  await store.webhooks.delete(hook._id);
}

// ---------------------------------------------------------------------------
// Outbox enqueueing, claiming, completing, test event & cleanup
// ---------------------------------------------------------------------------

function resolveThreadUrl(project: ProjectRecord, thread: ThreadRecord, website?: string | null): string | null {
  if (website && thread.pageKey) {
    const page = threadPageLink(website, thread.pageKey);
    if (page !== null) return page;
  }
  if (project.reviewUrl) {
    const link = reviewLink(project.reviewUrl, { threadId: thread._id, messageId: null });
    if (link !== null) return link;
  }
  const evidenceUrl = thread.anchor.evidence.url;
  if (evidenceUrl && !isPrivateReviewAddress(evidenceUrl)) {
    const link = reviewLink(evidenceUrl, { threadId: thread._id, messageId: null });
    if (link !== null) return link;
  }
  return null;
}

function resolveScreenshotUrl(thread: ThreadRecord, captureBaseUrl?: string | null): string | null {
  if (!captureBaseUrl || thread.capture.status === "failed") return null;
  const base = captureBaseUrl.replace(/\/+$/, "");
  return `${base}/capture?threadId=${encodeURIComponent(thread._id)}`;
}

async function resolveThreadTickets(store: Store, threadId: string): Promise<WebhookPayloadTicket[]> {
  if (store.tickets === undefined) return [];
  const links = await store.tickets.links.listForThread(threadId, "linked", 20);
  return links.map((link) => ({
    tracker: link.tracker,
    key: link.key,
    title: link.title,
    url: link.url,
    status: link.status?.label ?? "",
  }));
}

/**
 * Evaluates all enabled webhooks on a project and atomically enqueues durable
 * delivery rows for each matching webhook. Called inside `createThread` and `reply`.
 */
export async function enqueueWebhookEvents(
  store: Store,
  args: {
    event: "comment.created" | "reply.created";
    project: ProjectRecord;
    thread: ThreadRecord;
    message: Pick<MessageRecord, "_id" | "body" | "createdAt" | "mentions" | "hashtags" | "via">;
    author: Pick<UserRecord, "_id" | "name">;
    mentionedAgents: readonly AgentMentionView[];
    now: number;
    urlContext?: WebhookUrlContext;
  },
): Promise<string[]> {
  const hooks = await store.webhooks.list(args.project._id);
  const enabled = hooks.filter((hook) => hook.enabled);
  if (enabled.length === 0) return [];

  const allTags = threadTags(args.thread);
  const agentHandles = args.mentionedAgents.map((agent) => agent.handle);
  const matching = enabled.filter((hook) =>
    matchesWebhookTriggers(hook.triggers, {
      event: args.event,
      tags: allTags,
      mentionedAgentHandles: agentHandles,
    }),
  );
  if (matching.length === 0) return [];

  const mentionedPeople = await Promise.all(
    (args.message.mentions ?? []).map(async (mention) => {
      const person = await store.users.get(mention.userId);
      return { id: mention.userId, name: person?.name ?? mention.label, label: mention.label };
    }),
  );
  const tickets = await resolveThreadTickets(store, args.thread._id);
  const threadUrl = resolveThreadUrl(args.project, args.thread, args.urlContext?.website);
  const screenshotUrl = resolveScreenshotUrl(args.thread, args.urlContext?.captureBaseUrl);

  const deliveryIds: string[] = [];
  for (const hook of matching) {
    const id = await store.webhookDeliveries.insert({
      projectId: args.project._id,
      webhookId: hook._id,
      event: args.event,
      threadId: args.thread._id,
      messageId: args.message._id,
      status: "pending",
      attempts: 0,
      maxAttempts: WEBHOOK_MAX_ATTEMPTS,
      dueAt: args.now,
      payloadJson: "",
      createdAt: args.now,
    });
    const payload = buildWebhookEventPayload({
      event: args.event,
      deliveryId: id,
      timestampMs: args.now,
      project: { id: args.project._id, name: args.project.name, reviewUrl: args.project.reviewUrl ?? null },
      thread: {
        id: args.thread._id,
        url: threadUrl,
        status: args.thread.status,
        anchor: args.thread.anchor,
        tags: allTags,
        tickets,
        screenshotUrl,
      },
      comment: {
        id: args.message._id,
        body: args.message.body,
        createdAt: args.message.createdAt,
        author: { id: args.author._id, name: args.author.name },
        via: args.message.via ?? null,
        hashtags: args.message.hashtags ?? [],
        mentionedAgents: args.mentionedAgents,
        mentionedPeople,
      },
    });
    await store.webhookDeliveries.patch(id, { payloadJson: JSON.stringify(payload) });
    deliveryIds.push(id);
  }
  return deliveryIds;
}

/** Claims due pending or lease-expired webhook deliveries for one worker run. */
export async function claimWebhookDeliveries(
  store: Store,
  args: { claimToken: string; limit: number; now?: number },
): Promise<string[]> {
  const now = args.now ?? Date.now();
  const due = await store.webhookDeliveries.due(now, args.limit);
  const claimed: string[] = [];
  for (const row of due) {
    if (row.attempts >= row.maxAttempts) {
      await store.webhookDeliveries.patch(row._id, {
        status: "failed",
        error: row.error ?? "Delivery timed out after maximum attempts.",
        finishedAt: now,
      });
      continue;
    }
    await store.webhookDeliveries.patch(row._id, {
      status: "sending",
      claimToken: args.claimToken,
      leaseUntil: now + WEBHOOK_DELIVERY_LEASE_MS,
      attempts: row.attempts + 1,
      lastAttemptAt: now,
    });
    claimed.push(row._id);
  }
  return claimed;
}

/** Loads a claimed delivery and its webhook if still valid, active, and owned by `claimToken`. */
export async function prepareWebhookDelivery(
  store: Store,
  args: { deliveryId: string; claimToken: string },
): Promise<
  | { kind: "ready"; delivery: WebhookDeliveryRecord; webhook: WebhookRecord }
  | { kind: "cancel"; reason: string }
  | { kind: "lost" }
> {
  const id = store.normalizeId("webhookDeliveries", args.deliveryId);
  const delivery = id === null ? null : await store.webhookDeliveries.get(id);
  if (delivery === null || delivery.status !== "sending" || delivery.claimToken !== args.claimToken) {
    return { kind: "lost" };
  }
  const project = await store.projects.get(delivery.projectId);
  if (project === null || isProjectDeleted(project)) {
    return { kind: "cancel", reason: "This project was deleted." };
  }
  const webhook = await store.webhooks.get(delivery.webhookId);
  if (webhook === null || webhook.projectId !== project._id) {
    return { kind: "cancel", reason: "Webhook was deleted." };
  }
  if (!webhook.enabled) {
    return { kind: "cancel", reason: "Webhook is disabled." };
  }
  return { kind: "ready", delivery, webhook };
}

export interface WebhookDeliveryOutcome {
  deliveryId: string;
  result: WebhookSendResult;
}

/** Applies send outcomes for claimed deliveries, scheduling retries with backoff when retryable. */
export async function completeWebhookDeliveries(
  store: Store,
  args: { claimToken: string; outcomes: readonly WebhookDeliveryOutcome[]; now?: number },
): Promise<void> {
  const now = args.now ?? Date.now();
  for (const { deliveryId, result } of args.outcomes) {
    const id = store.normalizeId("webhookDeliveries", deliveryId);
    const row = id === null ? null : await store.webhookDeliveries.get(id);
    if (row === null || row.status !== "sending" || row.claimToken !== args.claimToken) continue;

    if (result.ok) {
      await store.webhookDeliveries.patch(row._id, {
        status: "delivered",
        httpStatus: result.httpStatus,
        responseSnippet: result.responseSnippet,
        error: null,
        durationMs: result.durationMs,
        finishedAt: now,
      });
      continue;
    }

    const canRetry = result.retryable && row.attempts < row.maxAttempts;
    if (canRetry) {
      const retryIndex = Math.min(Math.max(0, row.attempts - 1), WEBHOOK_RETRY_SECONDS.length - 1);
      const delayMs = WEBHOOK_RETRY_SECONDS[retryIndex]! * 1000;
      await store.webhookDeliveries.patch(row._id, {
        status: "pending",
        dueAt: now + delayMs,
        httpStatus: result.httpStatus,
        responseSnippet: result.responseSnippet,
        error: result.error,
        durationMs: result.durationMs,
      });
      continue;
    }

    await store.webhookDeliveries.patch(row._id, {
      status: "failed",
      httpStatus: result.httpStatus,
      responseSnippet: result.responseSnippet,
      error: result.error ?? "Delivery failed.",
      durationMs: result.durationMs,
      finishedAt: now,
    });
  }
}

/** Creates an immediate single-attempt `webhook.test` delivery row for a project owner. */
export async function prepareTestWebhook(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; webhookId: string; now?: number },
): Promise<{ delivery: WebhookDeliveryRecord; webhook: WebhookRecord }> {
  const { user, project } = await requireWebhookManager(store, identity, args.projectId);
  const webhookId = store.normalizeId("webhooks", args.webhookId);
  const webhook = webhookId === null ? null : await store.webhooks.get(webhookId);
  if (webhook === null || webhook.projectId !== project._id) {
    fail("not-found", "This webhook does not exist.");
  }
  const now = args.now ?? Date.now();
  const allowed = await store.rateLimits.hit(`webhook-test:${project._id}`, 10, 60_000, now);
  if (!allowed) {
    fail("limit", "Too many test webhook events sent. Wait a minute and try again.");
  }
  const id = await store.webhookDeliveries.insert({
    projectId: project._id,
    webhookId: webhook._id,
    event: "webhook.test",
    threadId: null,
    messageId: null,
    status: "sending",
    attempts: 1,
    maxAttempts: 1,
    dueAt: now,
    claimToken: `test:${crypto.randomUUID()}`,
    leaseUntil: now + WEBHOOK_DELIVERY_LEASE_MS,
    payloadJson: "",
    createdAt: now,
    lastAttemptAt: now,
  });
  const payload = buildTestWebhookPayload({
    deliveryId: id,
    timestampMs: now,
    project: { id: project._id, name: project.name, reviewUrl: project.reviewUrl ?? null },
    actor: { id: user._id, name: user.name },
  });
  const payloadJson = JSON.stringify(payload);
  await store.webhookDeliveries.patch(id, { payloadJson });
  const delivery = (await store.webhookDeliveries.get(id))!;
  return { delivery, webhook };
}

/** Records the final result of a synchronous `webhook.test` delivery and returns its view. */
export async function finishTestWebhook(
  store: Store,
  args: { deliveryId: string; result: WebhookSendResult; now?: number },
): Promise<WebhookDeliveryView> {
  const now = args.now ?? Date.now();
  const id = store.normalizeId("webhookDeliveries", args.deliveryId);
  const row = id === null ? null : await store.webhookDeliveries.get(id);
  if (row === null) fail("not-found", "Test delivery was not found.");
  await store.webhookDeliveries.patch(row._id, {
    status: args.result.ok ? "delivered" : "failed",
    httpStatus: args.result.httpStatus,
    responseSnippet: args.result.responseSnippet,
    error: args.result.error,
    durationMs: args.result.durationMs,
    finishedAt: now,
  });
  return webhookDeliveryView((await store.webhookDeliveries.get(row._id))!);
}

/** Removes finished webhook deliveries older than 30 days. */
export async function cleanUpWebhookDeliveries(store: Store, now = Date.now(), limit = 200): Promise<number> {
  const cutoff = now - KEEP_WEBHOOK_DELIVERY_DAYS * 24 * 60 * 60 * 1000;
  return await store.webhookDeliveries.deleteFinishedBefore(cutoff, limit);
}
