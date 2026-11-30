import type { Reviewer, TokenSession } from "../../../react/src/session.ts";
import type { OverlayAnswer, OverlayRequest } from "../overlay-protocol.ts";
import type { SignInState } from "../sign-in-state.ts";

/** Asks the worker; null when no answer came (the extension reloaded, or the worker couldn't answer). */
export type Send = <T extends OverlayRequest>(request: T) => Promise<OverlayAnswer<T["type"]> | null>;

export function workerSend(sendMessage: (message: unknown) => Promise<unknown>, onClosed: () => void = () => undefined): Send {
  return async (request) => {
    try {
      const answer = (await sendMessage(request)) ?? null;
      // The worker no longer counts this tab as one Critiqs is open in.
      if ((answer as { notOpen?: unknown } | null)?.notOpen === true) onClosed();
      return answer as never;
    } catch {
      // The extension reloaded under the page, or the worker failed to answer.
      return null;
    }
  };
}

/** A sentence for a refusal or failure the worker answered with, or null for a real answer. */
export function problemOf(answer: unknown): string | null {
  if (answer === null || typeof answer !== "object") return "Critiqs couldn't reach the extension. Click its icon again.";
  if ("refused" in answer && typeof answer.refused === "string") return answer.refused;
  if ("failed" in answer && typeof answer.failed === "string") return answer.failed;
  return null;
}

/**
 * What this tab knows about the sign-in, kept from the worker's answers alone (`SignInState`), and what Critiqs
 * draws from it: `good` draws the interface; `ended` the sign-in card (the comment being written kept); `unknown`
 * says Critiqs can't reach its service, tries again by itself, never draws the sign-in card, and clears nothing.
 */
export type TabSignIn = "loading" | SignInState["state"];

export interface WorkerSnapshot {
  /**
   * The reviewer the interface is for: the signed-in one, or, while the worker can't tell, the one it last knew,
   * so the interface (and what is being written in it) stays. Null when nobody is signed in.
   */
  reviewer: Reviewer | null;
  /** The worker has answered once. */
  ready: boolean;
  signIn: TabSignIn;
  /** A failure that isn't about the sign-in, such as extension storage Chrome wouldn't close to pages. */
  problem: string | null;
}

/** Said while the worker can't tell whether the sign-in stands, as when offline. */
export const UNREACHABLE = "Critiqs can't reach its service. Trying again.";
/** How often the page tries again while Critiqs can't reach its service: at first, then after a minute of failing. */
export const RETRY_MS = 5000;
export const RETRY_LATER_MS = 30_000;
const RETRY_LATER_AFTER_MS = 60_000;
/** An ask still out after this long is counted lost, so the timer can ask again. */
const RETRY_LOST_MS = 30_000;
/** A question about the sign-in the worker hasn't answered in this long counts as unanswered (can't tell). */
export const ASK_TIMEOUT_MS = 30_000;
/** At most this often, the page asks the worker again once the session's end has passed. */
const END_ASK_MS = 5000;

/** The sign-in state an answer carries, if it carries one. */
const signInOf = (answer: unknown): SignInState | null => {
  const signIn = (answer as { signIn?: SignInState } | null)?.signIn;
  return signIn !== undefined && signIn !== null && typeof signIn === "object" && typeof signIn.state === "string" ? signIn : null;
};

/**
 * The reviewer's sign-in as Critiqs drawn on the page sees it: kept by the
 * extension's worker, which hands this page 15-minute access tokens and the
 * reviewer's name, never the refresh token. Every answer the worker gives
 * about the sign-in updates the one state this tab draws from (`observe`).
 */
export class WorkerSession implements TokenSession {
  #snapshot: WorkerSnapshot = { reviewer: null, ready: false, signIn: "loading", problem: null };
  #listeners = new Set<() => void>();
  #asked = 0;
  /** When the session ends, on this computer's clock, as the worker said. */
  #endsAt: number | null = null;
  #nextEndAsk = 0;
  /** While the worker can't tell: since when, and when to ask again. */
  #unknownSince: number | null = null;
  #nextRetry = 0;
  /** A retry still out, since when: the timer starts no other until it is answered (or counted lost after 30 s). */
  #retrying: number | null = null;

  /** Asks the worker about the sign-in; an answer that doesn't come in time counts as none, so nothing waits on it for ever. */
  #ask<T extends OverlayRequest>(request: T) {
    return Promise.race([this.send(request), new Promise<null>((resolve) => setTimeout(() => resolve(null), this.askTimeoutMs))]);
  }

  constructor(
    private readonly send: Send,
    /** Critiqs asked the reviewer to sign in, such as after the sign-in ended: the page shows the sign-in card. */
    private readonly askSignIn: () => void,
    /** This computer's clock, as the page's timer reads it. */
    private readonly now: () => number = Date.now,
    private readonly askTimeoutMs: number = ASK_TIMEOUT_MS,
  ) {}

  /**
   * Takes what the worker knows from any answer: the one place this tab's sign-in state changes. An answer that
   * didn't come (the worker didn't answer) counts as can't tell.
   */
  observe(answer: unknown): SignInState | null {
    const signIn = answer === null ? ({ state: "unknown", retryAfterMs: null } as const) : signInOf(answer);
    if (signIn === null) return null;
    const now = this.now();
    const shown = this.#snapshot;
    if (signIn.state === "good") {
      this.#endsAt = signIn.endsAt;
      this.#unknownSince = null;
      const reviewer = { ...signIn.reviewer, pictureUrl: null };
      this.#set({ reviewer, ready: true, signIn: "good", problem: null });
    } else if (signIn.state === "ended") {
      this.#endsAt = null;
      this.#unknownSince = null;
      this.#set({ reviewer: null, ready: true, signIn: "ended", problem: null });
    } else {
      this.#unknownSince ??= now;
      const backoff = now - this.#unknownSince < RETRY_LATER_AFTER_MS ? RETRY_MS : RETRY_LATER_MS;
      // As long as a rate limit asked (what is left of it, from the worker), then at once; otherwise the backoff.
      this.#nextRetry = now + (signIn.retryAfterMs === null ? backoff : signIn.retryAfterMs + 250);
      // The reviewer it last knew stays, and so does the interface; nothing is cleared.
      this.#set({ reviewer: shown.reviewer, ready: true, signIn: "unknown", problem: null });
    }
    return signIn;
  }

  /** Asks the worker who is signed in. */
  async refresh(): Promise<void> {
    const asked = ++this.#asked;
    const answer = await this.#ask({ type: "critiqs:session" });
    // Only the latest question counts: an earlier answer may be from before a sign-out.
    if (asked !== this.#asked) return;
    if (this.observe(answer) !== null) return;
    // Not about the sign-in: a refusal or failure of its own, kept as it is.
    this.#set({ ...this.#snapshot, ready: true, problem: problemOf(answer) ?? "Critiqs couldn't answer. Try again." });
  }

  /**
   * The page's own timer (every half second): once the session's end has passed on this computer's clock, the page
   * asks the worker who is signed in, whatever its own token's timing; while the worker can't tell, it asks again
   * for a token, every few seconds at first and every half minute after a minute (or as long as the service asked).
   * Nothing is asked otherwise, so Chrome can stop the worker.
   */
  tick(now: number): void {
    const { signIn } = this.#snapshot;
    if (signIn === "good" && this.#endsAt !== null && now >= this.#endsAt && now >= this.#nextEndAsk) {
      this.#nextEndAsk = now + END_ASK_MS;
      void this.refresh();
    }
    if (signIn === "unknown" && now >= this.#nextRetry && (this.#retrying === null || now - this.#retrying > RETRY_LOST_MS)) {
      const started = now;
      this.#retrying = started;
      void this.fetchAccessToken({ forceRefreshToken: false }).finally(() => {
        if (this.#retrying === started) this.#retrying = null;
      });
    }
  }

  #set(next: WorkerSnapshot) {
    const now = this.#snapshot;
    if (now.ready === next.ready && now.signIn === next.signIn && now.problem === next.problem && JSON.stringify(now.reviewer) === JSON.stringify(next.reviewer)) return;
    this.#snapshot = next;
    for (const listener of [...this.#listeners]) listener();
  }

  getSnapshot = (): WorkerSnapshot => this.#snapshot;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /**
   * Critiqs's interface asks the reviewer to sign in: the page shows the sign-in card only when the worker says the
   * sign-in ended, never while it can't tell, nor while it still hands out a token (as just after the page loaded,
   * before Critiqs's connection has confirmed the sign-in it holds).
   */
  signIn = async () => {
    if (this.#snapshot.signIn === "unknown") return;
    if (this.#snapshot.reviewer !== null) {
      if ((await this.fetchAccessToken({ forceRefreshToken: false })) !== null) return;
      if (this.#snapshot.signIn !== "ended") return;
    }
    this.askSignIn();
  };

  signOut = async () => {
    await this.send({ type: "critiqs:sign-out" });
    await this.refresh();
  };

  setDisplayName = async (name: string) => {
    const answer = await this.send({ type: "critiqs:set-name", name });
    const signIn = this.observe(answer);
    if (signIn !== null) throw new Error(signIn.state === "ended" ? "Sign in to Critiqs again to change your name." : UNREACHABLE);
    const problem = problemOf(answer);
    if (problem !== null) throw new Error(problem);
    await this.refresh();
    return (answer as { applied?: unknown }).applied === true;
  };

  /**
   * The access token for Critiqs's connection, from the worker, which renews it as needed. Asked with
   * `forceRefreshToken` when the service refused the one the page held: the worker renews at once, and if the sign-in
   * ended the page shows the card.
   */
  fetchAccessToken = async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
    const answer = await this.#ask({ type: "critiqs:token", force: forceRefreshToken });
    const signIn = this.observe(answer);
    if (signIn === null && answer !== null) {
      // A refusal or failure that isn't about the sign-in.
      this.#set({ ...this.#snapshot, ready: true, problem: problemOf(answer) });
      return null;
    }
    return signIn?.state === "good" && answer !== null && "token" in answer ? answer.token : null;
  };
}
