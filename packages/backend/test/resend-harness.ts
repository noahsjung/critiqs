import { applyTestEnv } from "./review-harness";

export interface CapturedResendEmail {
  url: string;
  idempotencyKey: string | null;
  headers: Record<string, string>;
  body: Record<string, any>;
}

export interface ResendMockOptions {
  /** Sets `RESEND_API_KEY` when provided (pass `false` to leave env untouched). */
  apiKey?: string | false;
  /** Sets `CRITIQS_EMAIL_FROM` when provided (pass `false` to leave env untouched). */
  from?: string | false;
  /** Additional env vars to set and restore on `restore()`. */
  extraEnv?: Record<string, string>;
  /** Sequential HTTP statuses to return for Resend calls (defaults to 200 once exhausted). */
  statuses?: number[];
  /** Custom response handler for intercepted Resend requests. */
  respond?: (request: CapturedResendEmail) => Response | Promise<Response>;
  /** Default ID returned in `{ id }` JSON responses. */
  emailId?: string;
}

/**
 * Intercepts `https://api.resend.com/*` requests on `globalThis.fetch`,
 * forwarding all other requests to the original fetch. Returns captured
 * requests and an explicit `restore()` cleanup callback with zero module state.
 */
export function mockResendFetch(options: ResendMockOptions = {}) {
  const realFetch = globalThis.fetch;
  const envOverrides: Record<string, string> = { ...options.extraEnv };
  if (options.apiKey !== false) envOverrides.RESEND_API_KEY = options.apiKey ?? "re_key";
  if (options.from !== false) envOverrides.CRITIQS_EMAIL_FROM = options.from ?? "Critiqs <hello@critiqs.example>";
  const restoreEnv = Object.keys(envOverrides).length > 0 ? applyTestEnv(envOverrides) : () => undefined;

  const sent: CapturedResendEmail[] = [];
  const statuses = options.statuses ? [...options.statuses] : null;
  const emailId = options.emailId ?? "email";

  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://api.resend.com/")) {
      return await realFetch(input as Request, init);
    }
    const headersObj = new Headers(init?.headers);
    const rawBody = init?.body === undefined ? "" : await new Response(init.body).text();
    const captured: CapturedResendEmail = {
      url,
      idempotencyKey: headersObj.get("Idempotency-Key"),
      headers: Object.fromEntries(headersObj.entries()),
      body: rawBody === "" ? {} : (JSON.parse(rawBody) as Record<string, any>),
    };
    if (options.respond !== undefined) {
      return await options.respond(captured);
    }
    sent.push(captured);
    const status = statuses?.shift() ?? 200;
    return status === 200 ? Response.json({ id: emailId }) : new Response("no", { status });
  }) as typeof fetch;

  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    globalThis.fetch = realFetch;
    restoreEnv();
  };

  return { sent, restore };
}
