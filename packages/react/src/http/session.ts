import { type Reviewer, type ReviewerSession, SignInError } from "../session.ts";

/** Header every call to a server in the host app carries; see the server's handler. */
export const REQUEST_HEADER = { "X-Critiqs-Request": "1" };

export interface CookieSessionSnapshot {
  reviewer: Reviewer | null;
  /** Whether the server has said who is signed in yet. */
  loaded: boolean;
}

function reviewersEqual(a: Reviewer | null, b: Reviewer | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.id === b.id && a.name === b.name && a.email === b.email && a.pictureUrl === b.pictureUrl;
}

/**
 * Sign-in with a server in the host app. The server keeps the session in a
 * cookie on this site, so the browser holds no tokens. With the host app's
 * own sign-in, whoever is signed in to the app is the reviewer.
 */
export class CookieSession implements ReviewerSession {
  private snapshot: CookieSessionSnapshot = { reviewer: null, loaded: false };
  private readonly listeners = new Set<() => void>();
  /** Monotonic sequence for ordering refresh responses and invalidating in-flight refreshes on auth changes. */
  private epoch = 0;
  /** Monotonic generation for auth mutations so a newer sign-in cannot be overwritten by an earlier sign-out. */
  private authGeneration = 0;

  /** Whether the server has said who is signed in yet. */
  get loaded(): boolean {
    return this.snapshot.loaded;
  }

  constructor(
    readonly baseUrl: string,
    readonly mode: "host" | "email" | "development" | "unavailable" | null,
    private readonly fetchFn: (input: string, init?: RequestInit) => Promise<Response> = (input, init) => fetch(input, init),
  ) {}

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private commit(reviewer: Reviewer | null): void {
    if (this.snapshot.loaded && reviewersEqual(this.snapshot.reviewer, reviewer)) return;
    this.snapshot = { reviewer, loaded: true };
    for (const listener of this.listeners) listener();
  }

  /** Asks the server who is signed in. Older responses never overwrite newer state. */
  async refresh(options?: { signal?: AbortSignal }): Promise<void> {
    const seq = ++this.epoch;
    const response = await this.fetchFn(`${this.baseUrl}/me`, {
      credentials: "same-origin",
      headers: REQUEST_HEADER,
      ...(options?.signal === undefined ? {} : { signal: options.signal }),
    });
    if (seq !== this.epoch || options?.signal?.aborted || !response.ok) return;
    const { reviewer } = (await response.json()) as { reviewer: Reviewer | null };
    if (seq !== this.epoch || options?.signal?.aborted) return;
    this.commit(reviewer);
  }

  signIn(): Promise<void> {
    if (this.mode === "host") {
      return Promise.reject(new SignInError("cancelled", "Sign in to this app to comment."));
    }
    const state = crypto.randomUUID();
    const popup = window.open(`${this.baseUrl}/auth/start?state=${encodeURIComponent(state)}`, "critiqs-sign-in", "popup,width=480,height=640");
    if (popup === null) {
      return Promise.reject(new SignInError("popup-blocked", "Your browser blocked the sign-in window. Allow pop-ups for this site and try again."));
    }
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (error?: SignInError) => {
        if (done) return;
        done = true;
        window.removeEventListener("message", onMessage);
        clearInterval(closedPoll);
        if (error === undefined) {
          this.authGeneration++;
          this.epoch++;
          this.refresh().then(resolve, reject);
        } else {
          reject(error);
        }
      };
      const onMessage = (event: MessageEvent) => {
        const data = event.data as { type?: string; state?: string } | null;
        // Only this sign-in's own window, from this site, with this sign-in's nonce.
        if (event.source !== popup || event.origin !== window.location.origin || data?.type !== "critiqs:sign-in" || data.state !== state) return;
        finish();
      };
      const closedPoll = setInterval(() => {
        if (!popup.closed) return;
        clearInterval(closedPoll);
        setTimeout(() => finish(new SignInError("closed", "The sign-in window was closed.")), 500);
      }, 500);
      window.addEventListener("message", onMessage);
    });
  }

  async signOut(): Promise<void> {
    const authGen = ++this.authGeneration;
    let response: Response;
    try {
      response = await this.fetchFn(`${this.baseUrl}/auth/sign-out`, { method: "POST", credentials: "same-origin", headers: REQUEST_HEADER });
    } catch {
      return;
    }
    if (!response.ok || authGen !== this.authGeneration) return;
    // Server confirmed sign-out: invalidate any in-flight refresh that started before sign-out completed.
    this.epoch++;
    if (this.mode !== "host") this.commit(null);
    await this.refresh().catch(() => undefined);
  }

  async setDisplayName(name: string): Promise<boolean> {
    const response = await this.fetchFn(`${this.baseUrl}/auth/profile`, {
      method: "POST",
      credentials: "same-origin",
      headers: { ...REQUEST_HEADER, "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!response.ok) {
      const { error } = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      throw new Error(error?.message ?? "Your name couldn't be changed.");
    }
    this.epoch++;
    await this.refresh();
    return true;
  }
}
