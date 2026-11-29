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
  if (error instanceof ServiceUnreachable) return { state: "unknown", retryAfterMs: error.retryAfterMs ?? retryAfterMs };
  if (error instanceof PanelSignInError) {
    // The service said the session is no longer valid.
    if (error.code === "signed-out") return { state: "ended" };
    if (error.code === "rate-limited") return { state: "unknown", retryAfterMs: error.retryAfter === undefined ? retryAfterMs : error.retryAfter * 1000 };
    // Unreachable, a server error, an answer it couldn't read, or a renewal the service turned down without ending
    // the session (a replacement already in use): the session stands, and the worker can't tell more now.
    if (error.code === "network" || error.code === "unexpected" || error.code === "invalid-request" || error.code === "unavailable") return { state: "unknown", retryAfterMs };
    return null;
  }
  // A body that isn't JSON, such as a proxy's error page (requests that fail or time out come as ServiceUnreachable).
  if (error instanceof SyntaxError) return { state: "unknown", retryAfterMs };
  return null;
}

/** How long the service asked to wait, from a Retry-After header in seconds; null when it didn't say. */
function retryAfterOf(response: Response): number | null {
  const seconds = Number(response.headers.get("Retry-After"));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

/**
 * The worker's requests to the service (its settings, the project lookups): a request that fails or times out, a
 * server error and a rate limit throw `ServiceUnreachable`; other answers pass through. The sign-in service's own
 * requests go through `noting`, which leaves the answer to the sign-in client and keeps a rate limit's wait for
 * `decide`.
 */
export function serviceFetch(
  base: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = (input, init) => fetch(input, init),
  /** Told of each fault, for callers whose own code wraps errors in its own (such as the settings reader). */
  onFault: (fault: ServiceUnreachable) => void = () => undefined,
  timeoutMs = 15_000,
): typeof fetch {
  const fail = (fault: ServiceUnreachable) => {
    onFault(fault);
    return fault;
  };
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    let response: Response;
    try {
      response = await base(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) });
    } catch {
      throw fail(new ServiceUnreachable());
    }
    if (response.status >= 500 || response.status === 429) throw fail(new ServiceUnreachable(retryAfterOf(response)));
    return response;
  }) as typeof fetch;
}

/** The sign-in service's requests, passed through, noting the wait a rate limit asked for (null otherwise). */
export function noting(notes: { retryAfterMs: number | null }, base: (input: URL, init: RequestInit) => Promise<Response> = (input, init) => fetch(input, init)) {
  return async (input: URL, init: RequestInit) => {
    const response = await base(input, init);
    notes.retryAfterMs = response.status === 429 ? retryAfterOf(response) : null;
    return response;
  };
}
