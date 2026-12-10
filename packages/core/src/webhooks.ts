import { isPrivateHost } from "./local-host.ts";
import { hostOf } from "./host.ts";
import { tagKey } from "./tags.ts";
import type { TrackerId } from "./tickets.ts";
import type { Anchor, Revision, Scope, ThreadStatus, ViewState } from "./types.ts";

/** Most named `@agent` handles one project may configure. */
export const MAX_PROJECT_AGENTS = 25;
/** Most outgoing webhooks one project may configure. */
export const MAX_PROJECT_WEBHOOKS = 10;
/** Shortest valid `@agent` handle (without `@`). */
export const MIN_AGENT_HANDLE_LENGTH = 2;
/** Longest valid `@agent` handle (without `@`). */
export const MAX_AGENT_HANDLE_LENGTH = 40;
/** Longest display name for a project agent. */
export const MAX_AGENT_NAME_LENGTH = 60;
/** Longest name for an outgoing webhook. */
export const MAX_WEBHOOK_NAME_LENGTH = 80;
/** Longest endpoint URL for an outgoing webhook. */
export const MAX_WEBHOOK_URL_LENGTH = 2048;
/** Most tag filters on one webhook. */
export const MAX_WEBHOOK_FILTER_TAGS = 50;
/** Most explicit agent-handle filters on one webhook. */
export const MAX_WEBHOOK_FILTER_AGENTS = 25;

/** Prefix on generated webhook signing secrets. */
export const WEBHOOK_SECRET_PREFIX = "whsec_";
/** Signature scheme version in `X-Critiqs-Signature`. */
export const WEBHOOK_SIGNATURE_VERSION = "v1";
/** Default replay tolerance when verifying a webhook timestamp (5 minutes). */
export const WEBHOOK_SIGNATURE_TOLERANCE_SECONDS = 300;

export const WEBHOOK_HEADER_EVENT = "X-Critiqs-Event";
export const WEBHOOK_HEADER_DELIVERY = "X-Critiqs-Delivery";
export const WEBHOOK_HEADER_TIMESTAMP = "X-Critiqs-Timestamp";
export const WEBHOOK_HEADER_SIGNATURE = "X-Critiqs-Signature";

export type WebhookEventType = "comment.created" | "reply.created" | "webhook.test";

export type WebhookDeliveryStatus = "pending" | "sending" | "delivered" | "failed";

/** Capability advertised in `/critiqs/config` when outgoing agent webhooks are available. */
export interface WebhooksConfig {
  /** Self-hosted servers allow `http://localhost`, `127.0.0.1`, and LAN targets; Critiqs Cloud requires public HTTPS. */
  allowLocalUrls: boolean;
}

/** A named `@agent` handle configured on a project so reviewers can tag bots or agents. */
export interface ProjectAgentInfo {
  _id: string;
  handle: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

/** An `@agent` mention recorded on a message. Never mixed into human `MentionView` or email notifications. */
export interface AgentMentionView {
  _id: string;
  handle: string;
  name: string;
}

/**
 * Per-webhook trigger filter.
 *
 * - `commentCreated` / `replyCreated` select which lifecycle events can fire.
 * - `mode: "all"` delivers every enabled event in the project.
 * - `mode: "filtered"` delivers when any configured tag OR `@agent` mention matches.
 */
export interface WebhookTriggers {
  commentCreated: boolean;
  replyCreated: boolean;
  mode: "all" | "filtered";
  /** Normalized tag keys (via `tagKey`). */
  tags: string[];
  /** Deliver when a message mentions any project `@agent`. */
  anyAgent: boolean;
  /** Deliver when a message mentions any of these normalized agent handles (without `@`). */
  agentHandles: string[];
}

export interface WebhookDeliverySummary {
  _id: string;
  event: WebhookEventType;
  status: WebhookDeliveryStatus;
  httpStatus: number | null;
  attempts: number;
  maxAttempts: number;
  error: string | null;
  durationMs: number | null;
  createdAt: number;
  finishedAt: number | null;
}

export interface WebhookDeliveryView extends WebhookDeliverySummary {
  webhookId: string;
  threadId: string | null;
  messageId: string | null;
  responseSnippet: string | null;
  lastAttemptAt: number | null;
  dueAt: number;
}

/** Project-owner view of a webhook endpoint. Never includes the raw signing secret. */
export interface WebhookView {
  _id: string;
  projectId: string;
  name: string;
  url: string;
  enabled: boolean;
  triggers: WebhookTriggers;
  /** Last four characters of the signing secret, shown as `whsec_••••<hint>`. */
  secretHint: string;
  secretRotatedAt: number;
  createdAt: number;
  updatedAt: number;
  lastDelivery: WebhookDeliverySummary | null;
}

/** Returned once when creating a webhook or rotating its signing secret. */
export interface WebhookSecretResult {
  webhook: WebhookView;
  secret: string;
}

export interface WebhookCreateInput {
  projectId: string;
  name: string;
  url: string;
  enabled?: boolean;
  triggers: WebhookTriggers;
}

export interface WebhookUpdateInput {
  projectId: string;
  webhookId: string;
  name?: string;
  url?: string;
  enabled?: boolean;
  triggers?: WebhookTriggers;
}

export interface WebhookPayloadTicket {
  tracker: TrackerId;
  key: string;
  title: string;
  url: string;
  status: string;
}

export interface WebhookPayload {
  version: 1;
  event: WebhookEventType;
  deliveryId: string;
  timestamp: string;
  project: {
    id: string;
    name: string;
    slug: string;
    reviewUrl: string | null;
  };
  thread: {
    id: string;
    url: string | null;
    status: ThreadStatus;
    pageUrl: string | null;
    screen: string | null;
    anchor: {
      purposeId: string | null;
      tagName: string;
      role: string | null;
      label: string | null;
      path: string;
      scope: Scope;
      recordKey: string | null;
      viewState: ViewState;
      revision: Revision;
      persona: string | null;
    };
    tags: string[];
    tickets: WebhookPayloadTicket[];
    screenshotUrl: string | null;
  } | null;
  comment: {
    id: string;
    body: string;
    createdAt: string;
    author: {
      id: string;
      name: string;
    };
    via: "agent" | "ai" | null;
    hashtags: string[];
    mentionedAgents: Array<{
      handle: string;
      name: string;
    }>;
    mentionedPeople: Array<{
      id: string;
      name: string;
      label: string;
    }>;
  } | null;
}

const AGENT_HANDLE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,38}[a-z0-9]$/;
const AGENT_TOKEN_SCAN = /(^|[\s([{"'])@([a-zA-Z0-9][a-zA-Z0-9_-]{0,38}[a-zA-Z0-9])(?=$|[\s.,!?;:)\]}"'])/g;

/** Normalizes an `@agent` handle (lowercase, without leading `@`), or returns null when invalid. */
export function normalizeAgentHandle(raw: string): string | null {
  const stripped = raw.trim().replace(/^@/, "").toLowerCase();
  if (stripped.length < MIN_AGENT_HANDLE_LENGTH || stripped.length > MAX_AGENT_HANDLE_LENGTH) return null;
  if (!AGENT_HANDLE_PATTERN.test(stripped)) return null;
  return stripped;
}

/** Validates and trims an agent display name, or returns null when invalid. */
export function cleanAgentName(raw: string): string | null {
  const name = raw.trim();
  if (name === "" || name.length > MAX_AGENT_NAME_LENGTH || /[\r\n]/.test(name)) return null;
  return name;
}

/** Validates and trims a webhook display name, or returns null when invalid. */
export function cleanWebhookName(raw: string): string | null {
  const name = raw.trim();
  if (name === "" || name.length > MAX_WEBHOOK_NAME_LENGTH || /[\r\n]/.test(name)) return null;
  return name;
}

const CLOUD_ALLOWED_PORTS = new Set(["", "443", "8443"]);

function isLinkLocalMetadataHost(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(bare)) return true;
  if (bare === "metadata.google.internal" || bare.endsWith(".metadata.google.internal")) return true;
  if (/^fe[89ab][0-9a-f]:/.test(bare)) return true;
  if (bare.startsWith("::ffff:169.254.") || bare.startsWith("::ffff:a9fe:")) return true;
  return false;
}

function isDisallowedIpv6Literal(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!bare.includes(":")) return false;
  // Reject IPv4-compatible (::x:y), NAT64 (64:ff9b::), 6to4 (2002::), Teredo (2001::), documentation (2001:db8::),
  // and anything outside global unicast 2000::/3 (except 2002::/16 and 2001::/23 which are rejected above).
  if (bare.startsWith("::") || bare.startsWith("64:ff9b:") || bare.startsWith("2002:") || bare.startsWith("2001:db8:")) return true;
  const firstGroup = bare.split(":")[0] ?? "";
  if (firstGroup === "") return true;
  const parsed = Number.parseInt(firstGroup, 16);
  if (Number.isNaN(parsed)) return true;
  return (parsed & 0xe000) !== 0x2000;
}

/**
 * Validates a webhook destination URL at configuration time.
 *
 * - Cloud (`allowLocalUrls: false`): requires `https://` on port 443 or 8443, forbids credentials, and rejects private/local hostnames.
 * - Self-hosted (`allowLocalUrls: true`): allows `http://` and `https://`, including localhost and LAN addresses,
 *   while still blocking cloud metadata link-local hosts (`169.254.0.0/16`, `fe80::/10`), credentials, and malformed URLs.
 */
export function validateWebhookUrl(
  raw: string,
  options: { allowLocalUrls: boolean },
): { ok: true; url: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: false, message: "Enter a webhook endpoint URL." };
  if (trimmed.length > MAX_WEBHOOK_URL_LENGTH) {
    return { ok: false, message: `Webhook URL can have at most ${MAX_WEBHOOK_URL_LENGTH} characters.` };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, message: options.allowLocalUrls ? "Enter a valid http:// or https:// URL." : "Enter a valid https:// URL." };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, message: "Leave credentials out of the webhook URL." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, message: options.allowLocalUrls ? "Webhook URL must start with http:// or https://." : "Webhook URL must start with https://." };
  }
  const host = hostOf(parsed);
  if (host === null) {
    return { ok: false, message: "Enter a valid webhook URL." };
  }
  if (isLinkLocalMetadataHost(host)) {
    return { ok: false, message: "Link-local and cloud metadata addresses are not allowed." };
  }
  if (!options.allowLocalUrls) {
    if (parsed.protocol !== "https:") {
      return { ok: false, message: "Critiqs Cloud webhooks require an https:// URL." };
    }
    if (!CLOUD_ALLOWED_PORTS.has(parsed.port)) {
      return { ok: false, message: "Critiqs Cloud webhooks only allow ports 443 and 8443." };
    }
    if (isPrivateHost(host) || isDisallowedIpv6Literal(host)) {
      return { ok: false, message: "Webhook URL must point to a public internet host." };
    }
  }
  return { ok: true, url: parsed.toString() };
}

/** Validates and normalizes a webhook's trigger filter configuration. */
export function normalizeWebhookTriggers(
  input: WebhookTriggers,
): { ok: true; triggers: WebhookTriggers } | { ok: false; message: string } {
  const commentCreated = Boolean(input.commentCreated);
  const replyCreated = Boolean(input.replyCreated);
  if (!commentCreated && !replyCreated) {
    return { ok: false, message: "Choose at least one event: new comments or replies." };
  }
  const mode = input.mode === "filtered" ? "filtered" : "all";
  const tags: string[] = [];
  const seenTags = new Set<string>();
  for (const rawTag of input.tags ?? []) {
    const key = tagKey(rawTag);
    if (key === "" || seenTags.has(key)) continue;
    seenTags.add(key);
    tags.push(key);
    if (tags.length > MAX_WEBHOOK_FILTER_TAGS) {
      return { ok: false, message: `Choose up to ${MAX_WEBHOOK_FILTER_TAGS} tags.` };
    }
  }
  const agentHandles: string[] = [];
  const seenHandles = new Set<string>();
  for (const rawHandle of input.agentHandles ?? []) {
    const handle = normalizeAgentHandle(rawHandle);
    if (handle === null) {
      return { ok: false, message: `Invalid agent handle: ${rawHandle}` };
    }
    if (seenHandles.has(handle)) continue;
    seenHandles.add(handle);
    agentHandles.push(handle);
    if (agentHandles.length > MAX_WEBHOOK_FILTER_AGENTS) {
      return { ok: false, message: `Choose up to ${MAX_WEBHOOK_FILTER_AGENTS} agent handles.` };
    }
  }
  const anyAgent = Boolean(input.anyAgent);
  if (mode === "filtered" && tags.length === 0 && !anyAgent && agentHandles.length === 0) {
    return { ok: false, message: "Select at least one tag or @agent filter, or deliver all comments and replies." };
  }
  return {
    ok: true,
    triggers: {
      commentCreated,
      replyCreated,
      mode,
      tags: mode === "filtered" ? tags : [],
      anyAgent: mode === "filtered" ? anyAgent : false,
      agentHandles: mode === "filtered" && !anyAgent ? agentHandles : [],
    },
  };
}

/**
 * Extracts `@agent` mentions from a message body against the project's configured agents.
 * Any span occupied by a human mention label is excluded so human mentions are never
 * mistaken for agents.
 */
export function extractAgentMentions(
  body: string,
  agents: readonly Pick<ProjectAgentInfo, "_id" | "handle" | "name">[],
  humanMentions: readonly { label: string }[] = [],
): AgentMentionView[] {
  if (agents.length === 0 || !body.includes("@")) return [];
  const byHandle = new Map<string, Pick<ProjectAgentInfo, "_id" | "handle" | "name">>();
  for (const agent of agents) byHandle.set(agent.handle.toLowerCase(), agent);

  const humanSpans: Array<[number, number]> = [];
  if (humanMentions.length > 0) {
    const labels = [...new Set(humanMentions.map((m) => `@${m.label}`))].sort((a, b) => b.length - a.length);
    for (const token of labels) {
      let from = 0;
      while (from < body.length) {
        const at = body.indexOf(token, from);
        if (at === -1) break;
        humanSpans.push([at, at + token.length]);
        from = at + token.length;
      }
    }
  }
  const overlapsHuman = (start: number, end: number) =>
    humanSpans.some(([hStart, hEnd]) => start < hEnd && end > hStart);

  const found: AgentMentionView[] = [];
  const seen = new Set<string>();
  AGENT_TOKEN_SCAN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = AGENT_TOKEN_SCAN.exec(body)) !== null) {
    const prefix = match[1] ?? "";
    const handle = (match[2] ?? "").toLowerCase();
    const tokenStart = match.index + prefix.length;
    const tokenEnd = tokenStart + 1 + handle.length;
    if (overlapsHuman(tokenStart, tokenEnd)) continue;
    const agent = byHandle.get(handle);
    if (agent === undefined || seen.has(agent.handle)) continue;
    seen.add(agent.handle);
    found.push({ _id: agent._id, handle: agent.handle, name: agent.name });
  }
  return found;
}

/** Evaluates whether a comment or reply event should be delivered to a webhook. */
export function matchesWebhookTriggers(
  triggers: WebhookTriggers,
  context: {
    event: "comment.created" | "reply.created";
    tags: readonly string[];
    mentionedAgentHandles: readonly string[];
  },
): boolean {
  if (context.event === "comment.created" && !triggers.commentCreated) return false;
  if (context.event === "reply.created" && !triggers.replyCreated) return false;
  if (triggers.mode === "all") return true;

  if (triggers.tags.length > 0 && context.tags.length > 0) {
    const eventTags = new Set(context.tags.map((tag) => tagKey(tag)).filter((key) => key !== ""));
    for (const wanted of triggers.tags) {
      if (eventTags.has(tagKey(wanted))) return true;
    }
  }
  if (context.mentionedAgentHandles.length > 0) {
    if (triggers.anyAgent) return true;
    if (triggers.agentHandles.length > 0) {
      const mentioned = new Set(context.mentionedAgentHandles.map((handle) => handle.toLowerCase()));
      for (const wanted of triggers.agentHandles) {
        if (mentioned.has(wanted.toLowerCase())) return true;
      }
    }
  }
  return false;
}

/** Derives a stable, URL-safe slug from a project name. */
export function projectSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug === "" ? "project" : slug;
}

/** Builds the canonical JSON payload for a `comment.created` or `reply.created` webhook delivery. */
export function buildWebhookEventPayload(args: {
  event: "comment.created" | "reply.created";
  deliveryId: string;
  timestampMs: number;
  project: { id: string; name: string; reviewUrl: string | null };
  thread: {
    id: string;
    url: string | null;
    status: ThreadStatus;
    anchor: Anchor;
    tags: readonly string[];
    tickets: readonly WebhookPayloadTicket[];
    screenshotUrl: string | null;
  };
  comment: {
    id: string;
    body: string;
    createdAt: number;
    author: { id: string; name: string };
    via?: "agent" | "ai" | null;
    hashtags: readonly string[];
    mentionedAgents: readonly Pick<AgentMentionView, "handle" | "name">[];
    mentionedPeople: readonly { id: string; name: string; label: string }[];
  };
}): WebhookPayload {
  return {
    version: 1,
    event: args.event,
    deliveryId: args.deliveryId,
    timestamp: new Date(args.timestampMs).toISOString(),
    project: {
      id: args.project.id,
      name: args.project.name,
      slug: projectSlug(args.project.name),
      reviewUrl: args.project.reviewUrl,
    },
    thread: {
      id: args.thread.id,
      url: args.thread.url,
      status: args.thread.status,
      pageUrl: args.thread.anchor.evidence.url ?? null,
      screen: args.thread.anchor.screen ?? null,
      anchor: {
        purposeId: args.thread.anchor.target.purposeId,
        tagName: args.thread.anchor.target.clues.tagName,
        role: args.thread.anchor.target.clues.role,
        label: args.thread.anchor.target.clues.label,
        path: args.thread.anchor.target.clues.path,
        scope: args.thread.anchor.scope,
        recordKey: args.thread.anchor.target.recordKey,
        viewState: args.thread.anchor.viewState,
        revision: args.thread.anchor.evidence.revision,
        persona: args.thread.anchor.evidence.persona,
      },
      tags: [...args.thread.tags],
      tickets: args.thread.tickets.map((ticket) => ({ ...ticket })),
      screenshotUrl: args.thread.screenshotUrl,
    },
    comment: {
      id: args.comment.id,
      body: args.comment.body,
      createdAt: new Date(args.comment.createdAt).toISOString(),
      author: { ...args.comment.author },
      via: args.comment.via ?? null,
      hashtags: [...args.comment.hashtags],
      mentionedAgents: args.comment.mentionedAgents.map((agent) => ({ handle: agent.handle, name: agent.name })),
      mentionedPeople: args.comment.mentionedPeople.map((person) => ({ ...person })),
    },
  };
}

/** Builds a synthetic sample payload for the "Send test event" action. */
export function buildTestWebhookPayload(args: {
  deliveryId: string;
  timestampMs: number;
  project: { id: string; name: string; reviewUrl: string | null };
  actor: { id: string; name: string };
}): WebhookPayload {
  return {
    version: 1,
    event: "webhook.test",
    deliveryId: args.deliveryId,
    timestamp: new Date(args.timestampMs).toISOString(),
    project: {
      id: args.project.id,
      name: args.project.name,
      slug: projectSlug(args.project.name),
      reviewUrl: args.project.reviewUrl,
    },
    thread: null,
    comment: {
      id: "test_comment",
      body: "Test webhook event from Critiqs project settings.",
      createdAt: new Date(args.timestampMs).toISOString(),
      author: { ...args.actor },
      via: null,
      hashtags: [],
      mentionedAgents: [],
      mentionedPeople: [],
    },
  };
}

const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function fromHex(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
  return diff === 0;
}

async function hmacSha256(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
}

/**
 * Computes the `X-Critiqs-Signature` header value (`v1=<hex>`) over `${timestampSeconds}.${rawBody}`
 * using HMAC-SHA256.
 */
export async function signWebhookPayload(secret: string, timestampSeconds: number, rawBody: string): Promise<string> {
  const mac = await hmacSha256(secret, `${timestampSeconds}.${rawBody}`);
  return `${WEBHOOK_SIGNATURE_VERSION}=${toHex(mac)}`;
}

/**
 * Verifies `X-Critiqs-Signature` against `secret`, `X-Critiqs-Timestamp`, and the raw request body
 * using constant-time byte comparison and a replay window check (default 5 minutes).
 */
export async function verifyWebhookSignature(
  secret: string,
  timestamp: string | number,
  rawBody: string,
  signatureHeader: string,
  options: { nowSeconds?: number; toleranceSeconds?: number } = {},
): Promise<boolean> {
  const ts = typeof timestamp === "number" ? timestamp : /^\d+$/.test(timestamp.trim()) ? Number(timestamp.trim()) : Number.NaN;
  if (!Number.isSafeInteger(ts) || ts <= 0) return false;
  const tolerance = options.toleranceSeconds ?? WEBHOOK_SIGNATURE_TOLERANCE_SECONDS;
  if (tolerance > 0) {
    const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (Math.abs(now - ts) > tolerance) return false;
  }
  const trimmed = signatureHeader.trim();
  const prefix = `${WEBHOOK_SIGNATURE_VERSION}=`;
  if (!trimmed.startsWith(prefix)) return false;
  const provided = fromHex(trimmed.slice(prefix.length));
  if (provided === null) return false;
  const expected = await hmacSha256(secret, `${ts}.${rawBody}`);
  return timingSafeEqualBytes(expected, provided);
}
