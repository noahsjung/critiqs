import { PanelSignInError } from "@critiqs/core";

/**
 * What the worker knows about the reviewer's sign-in, and all it can know:
 *
 * - `good`: signed in, with the reviewer and when the session ends (on this
 *   computer's clock, so a tab's own timer can ask again then).
 * - `ended`: no sign-in: never signed in, signed out, past the session's own
 *   end, or the service said the session is no longer valid.
 * - `unknown`: it can't tell right now: the service can't be reached, answers
 *   a server error or a rate limit (`retryAfterMs`, when it said how long to
 *   wait), or its settings can't be fetched. Nothing is cleared for it.
 *
 * Every answer the worker gives a tab or the Critiqs window about the sign-in
 * carries one of these, decided by `decide` alone.
 */
export type SignInState =
  | { state: "good"; reviewer: { id: string; name: string; email: string }; endsAt: number | null }
  | { state: "ended" }
  | { state: "unknown"; retryAfterMs: number | null };

/** The service couldn't be reached, failed, or limited requests: whatever was asked, the worker can't tell. */
export class ServiceUnreachable extends Error {
  constructor(readonly retryAfterMs: number | null = null) {
    super("Critiqs can't reach its service.");
    this.name = "ServiceUnreachable";
  }
}

/** A request that needed the sign-in found what the worker knows about it, such as a lookup whose token renewal met a fault. */
export class SignInKnown extends Error {
  constructor(readonly signIn: SignInState) {
    super(signIn.state === "ended" ? "Your sign-in has ended. Sign in again." : "Critiqs can't reach its service.");
    this.name = "SignInKnown";
  }
}

/** What happened when the worker looked at the sign-in: who the session names, or what went wrong on the way. */
export type Looked = { reviewer: { id: string; name: string; email: string } | null; endsAt: number | null } | { error: unknown };

/**
 * The one place the worker decides what it knows about the sign-in. A definite
 * end is `ended`; a fault on the way to the service, of any kind, is
 * `unknown`; null for an error that isn't about the sign-in or the service
 * (such as a backend running an older version), which stays a failure.
 */
export function decide(looked: Looked, retryAfterMs: number | null = null): SignInState | null {
  if (!("error" in looked)) return looked.reviewer === null ? { state: "ended" } : { state: "good", reviewer: looked.reviewer, endsAt: looked.endsAt };
  const { error } = looked;
  if (error instanceof SignInKnown) return error.signIn;
  if (error instanceof ServiceUnreachable) return { state: "unknown", retryAfterMs: error.retryAfterMs ?? retryAfterMs };
  if (error instanceof PanelSignInError) {
    // The service said the session is no longer valid.
    if (error.code === "signed-out") return { state: "ended" };
    if (error.code === "rate-limited") return { state: "unknown", retryAfterMs: error.retryAfter === undefined ? retryAfterMs : Math.min(error.retryAfter * 1000, RETRY_AFTER_CAP_MS) };
    // Unreachable, a server error, an answer it couldn't read, or a renewal the service turned down without ending
    // the session (a replacement already in use): the session stands, and the worker can't tell more now.
    if (error.code === "network" || error.code === "unexpected" || error.code === "invalid-request" || error.code === "unavailable") return { state: "unknown", retryAfterMs };
    return null;
  }
  // A body that isn't JSON, such as a proxy's error page (requests that fail or time out come as ServiceUnreachable).
  if (error instanceof SyntaxError) return { state: "unknown", retryAfterMs };
  return null;
}

/** The longest wait a rate limit can ask for that the worker keeps: past it, the worker asks again anyway. */
export const RETRY_AFTER_CAP_MS = 120_000;
/** The wait the worker keeps after a rate limit that didn't say (or whose Retry-After it can't read). */
export const RATE_LIMIT_WAIT_MS = 30_000;

/** How long the service asked to wait, from a Retry-After header in seconds, at most the cap; null when it didn't say. */
function retryAfterOf(response: Response): number | null {
  const seconds = Number(response.headers.get("Retry-After"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, RETRY_AFTER_CAP_MS) : null;
}

/** A wait the service asked for, which every request of the worker's to it keeps: none goes out before it ends. */
export interface ServiceGate {
  /** What is left of the wait, or null when there is none. */
  wait(): number | null;
  hold(ms: number): void;
}
export function serviceGate(now: () => number = Date.now): ServiceGate {
  let until = 0;
  return {
    wait: () => (until > now() ? until - now() : null),
    hold: (ms) => {
      until = Math.max(until, now() + Math.min(ms, RETRY_AFTER_CAP_MS));
    },
  };
}

/** Whether a body is the service's settings: what `/critiqs/config` answers, and nothing else. */
function isSettings(body: unknown): boolean {
  const config = body as { signInUrl?: unknown; protocol?: unknown } | null;
  return typeof config === "object" && config !== null && typeof config.signInUrl === "string" && typeof config.protocol === "number";
}

/**
 * The edge where the worker first reads the service's answers to its own requests (its settings, the project
 * lookups), with one rule: only the service's own answers mean what they say. A request that fails or times out, a
 * server error, a rate limit (its wait kept, capped), and, for the settings, any answer that isn't the service's
 * settings (another status, a page from something in the way, a redirect elsewhere, another shape) throw
 * `ServiceUnreachable`: the worker can't tell. The sign-in service's own requests go through `noting`, and the
 * sign-in client reads those answers by the same rule (only its route's own answers; a session ends only on
 * `SESSION_REFUSAL`).
 */
export function serviceFetch(
  base: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = (input, init) => fetch(input, init),
  /** Told of each fault, for callers whose own code wraps errors in its own (such as the settings reader). */
  onFault: (fault: ServiceUnreachable) => void = () => undefined,
  gate: ServiceGate = serviceGate(),
  timeoutMs = 15_000,
): typeof fetch {
  const fail = (fault: ServiceUnreachable) => {
    onFault(fault);
    return fault;
  };
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const waiting = gate.wait();
    if (waiting !== null) throw fail(new ServiceUnreachable(waiting));
    let response: Response;
    try {
      response = await base(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) });
    } catch {
      throw fail(new ServiceUnreachable());
    }
    const wait = retryAfterOf(response) ?? (response.status === 429 ? RATE_LIMIT_WAIT_MS : null);
    if (wait !== null && (response.status === 429 || response.status === 503)) gate.hold(wait);
    if (response.status >= 500 || response.status === 429) throw fail(new ServiceUnreachable(wait));
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/critiqs/config")) {
      if (response.status !== 200 || response.redirected) throw fail(new ServiceUnreachable(wait));
      if (!isSettings(await response.clone().json().catch(() => null))) throw fail(new ServiceUnreachable());
    }
    return response;
  }) as typeof fetch;
}

/**
 * The sign-in service's requests, passed through for the sign-in client to read, keeping the gate: none goes out
 * while a rate limit's wait lasts (it fails as unreachable), and a rate limit's wait is noted for `decide` and held.
 */
export function noting(notes: { retryAfterMs: number | null }, gate: ServiceGate = serviceGate(), base: (input: URL, init: RequestInit) => Promise<Response> = (input, init) => fetch(input, init)) {
  return async (input: URL, init: RequestInit) => {
    const waiting = gate.wait();
    if (waiting !== null) {
      notes.retryAfterMs = waiting;
      throw new TypeError("Waiting as the service asked.");
    }
    const response = await base(input, init);
    const wait = retryAfterOf(response) ?? (response.status === 429 ? RATE_LIMIT_WAIT_MS : null);
    if (wait !== null && (response.status === 429 || response.status === 503)) gate.hold(wait);
    notes.retryAfterMs = response.status === 429 || response.status === 503 ? wait : null;
    return response;
  };
}
