import {
  signWebhookPayload,
  validateWebhookUrl,
  WEBHOOK_HEADER_DELIVERY,
  WEBHOOK_HEADER_EVENT,
  WEBHOOK_HEADER_SIGNATURE,
  WEBHOOK_HEADER_TIMESTAMP,
  type WebhookEventType,
} from "@critiqs/core";
import { acceptableAddress, resolvePublicAddress, type PublicWeb, type PublicWebPolicy } from "../public-web.ts";

/** Hard timeout for a single outgoing webhook HTTP request (DNS + connect + headers + body). */
export const WEBHOOK_TIMEOUT_MS = 10_000;
/** Maximum bytes read from a webhook receiver's HTTP response body. */
export const WEBHOOK_MAX_RESPONSE_BYTES = 4_096;
/** Maximum characters stored for response snippets or error summaries. */
export const WEBHOOK_SNIPPET_LIMIT = 512;
/** Lease duration while a worker is attempting a delivery (5 minutes, exceeding max batch window). */
export const WEBHOOK_DELIVERY_LEASE_MS = 5 * 60_000;
/** Maximum concurrent outbound webhook requests per worker batch. */
export const WEBHOOK_BATCH_CONCURRENCY = 5;
/** Maximum delivery attempts for queued events (initial + 5 retries). */
export const WEBHOOK_MAX_ATTEMPTS = 6;
/** Retry backoff intervals in seconds after attempt 1..5. */
export const WEBHOOK_RETRY_SECONDS = [30, 120, 600, 1800, 7200] as const;
/** How long finished webhook deliveries are retained before cleanup. */
export const KEEP_WEBHOOK_DELIVERY_DAYS = 30;

export interface WebhookSendResult {
  ok: boolean;
  retryable: boolean;
  httpStatus: number | null;
  responseSnippet: string | null;
  error: string | null;
  durationMs: number;
}

export type WebhookNetwork =
  | {
      mode: "cloud";
      publicWeb: PublicWeb;
      policy?: PublicWebPolicy;
    }
  | {
      mode: "self-hosted";
      fetch?: typeof fetch;
    };

function sanitizeSnippet(raw: string): string | null {
  const cleaned = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  if (cleaned === "") return null;
  return cleaned.length <= WEBHOOK_SNIPPET_LIMIT ? cleaned : `${cleaned.slice(0, WEBHOOK_SNIPPET_LIMIT - 1)}…`;
}

async function readIterableCapped(body: AsyncIterable<Uint8Array>, maxBytes: number): Promise<string> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of body) {
      if (total >= maxBytes) break;
      const remaining = maxBytes - total;
      const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= maxBytes) break;
    }
  } catch {
    // Keep whatever snippet was read before termination/abort once response headers arrived.
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

async function readStreamCapped(stream: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<string> {
  if (stream === null) return "";
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= maxBytes) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } catch {
    // Keep whatever snippet was read before termination/abort.
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

function classifyHttpStatus(status: number, snippet: string | null, durationMs: number): WebhookSendResult {
  if (status >= 200 && status < 300) {
    return { ok: true, retryable: false, httpStatus: status, responseSnippet: snippet, error: null, durationMs };
  }
  if (status >= 300 && status < 400) {
    return {
      ok: false,
      retryable: false,
      httpStatus: status,
      responseSnippet: snippet,
      error: `Webhook endpoint returned a redirect (HTTP ${status}); redirects are not followed.`,
      durationMs,
    };
  }
  const retryable = status === 429 || status >= 500;
  return {
    ok: false,
    retryable,
    httpStatus: status,
    responseSnippet: snippet,
    error: `Webhook endpoint returned HTTP ${status}.`,
    durationMs,
  };
}

/**
 * Sends one signed outgoing webhook HTTP POST with strict SSRF protection in Cloud mode
 * and localhost/LAN support in Self-Hosted mode. Redirects are never followed.
 */
export async function sendWebhookDelivery(args: {
  url: string;
  event: WebhookEventType;
  deliveryId: string;
  rawBody: string;
  secret: string;
  network: WebhookNetwork;
  nowMs?: number;
  timeoutMs?: number;
}): Promise<WebhookSendResult> {
  const startedAt = Date.now();
  const elapsed = () => Math.max(0, Date.now() - startedAt);
  const urlCheck = validateWebhookUrl(args.url, { allowLocalUrls: args.network.mode === "self-hosted" });
  if (!urlCheck.ok) {
    return {
      ok: false,
      retryable: false,
      httpStatus: null,
      responseSnippet: null,
      error: urlCheck.message,
      durationMs: elapsed(),
    };
  }
  const parsed = acceptableAddress(urlCheck.url);
  if (parsed === "malformed" || parsed === "scheme" || parsed === "credentials") {
    return {
      ok: false,
      retryable: false,
      httpStatus: null,
      responseSnippet: null,
      error: "Webhook URL is invalid or includes credentials.",
      durationMs: elapsed(),
    };
  }

  const timestampSeconds = Math.floor((args.nowMs ?? Date.now()) / 1000);
  const signature = await signWebhookPayload(args.secret, timestampSeconds, args.rawBody);
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "User-Agent": "Critiqs-Webhooks/1.0",
    [WEBHOOK_HEADER_EVENT]: args.event,
    [WEBHOOK_HEADER_DELIVERY]: args.deliveryId,
    [WEBHOOK_HEADER_TIMESTAMP]: String(timestampSeconds),
    [WEBHOOK_HEADER_SIGNATURE]: signature,
  };

  const timeoutMs = args.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeoutMs);

  try {
    if (args.network.mode === "cloud") {
      const address = await resolvePublicAddress(parsed, args.network.publicWeb.resolve, signal, args.network.policy);
      if (address === null) {
        return {
          ok: false,
          retryable: false,
          httpStatus: null,
          responseSnippet: null,
          error: "Blocked webhook destination: host did not resolve to a public internet address.",
          durationMs: elapsed(),
        };
      }
      const response = await args.network.publicWeb.fetchPinned({
        method: "POST",
        url: parsed,
        address,
        headers,
        body: args.rawBody,
        signal,
      });
      const rawSnippet = await readIterableCapped(response.body, WEBHOOK_MAX_RESPONSE_BYTES);
      return classifyHttpStatus(response.status, sanitizeSnippet(rawSnippet), elapsed());
    }

    const doFetch = args.network.fetch ?? fetch;
    const response = await doFetch(parsed.toString(), {
      method: "POST",
      headers,
      body: args.rawBody,
      redirect: "manual",
      signal,
    });
    if (response.type === "opaqueredirect") {
      return {
        ok: false,
        retryable: false,
        httpStatus: 302,
        responseSnippet: null,
        error: "Webhook endpoint returned a redirect; redirects are not followed.",
        durationMs: elapsed(),
      };
    }
    const rawSnippet = await readStreamCapped(response.body, WEBHOOK_MAX_RESPONSE_BYTES);
    return classifyHttpStatus(response.status, sanitizeSnippet(rawSnippet), elapsed());
  } catch (error) {
    const timedOut = signal.aborted;
    const rawError = timedOut
      ? `Webhook request timed out after ${Math.round(timeoutMs / 1000)}s.`
      : error instanceof Error && error.message.trim() !== ""
        ? error.message
        : "Webhook request failed.";
    return {
      ok: false,
      retryable: true,
      httpStatus: null,
      responseSnippet: null,
      error: sanitizeSnippet(rawError) ?? "Webhook request failed.",
      durationMs: elapsed(),
    };
  }
}
