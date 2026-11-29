import type { Reviewer, TokenSession } from "../../../react/src/session.ts";
import type { OverlayAnswer, OverlayRequest } from "../overlay-protocol.ts";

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

export interface WorkerSnapshot {
  reviewer: Reviewer | null;
  /** The worker has answered once, so `reviewer` says whether someone is signed in. */
  ready: boolean;
  /**
   * Why the worker couldn't say who is signed in, such as a backend it can't reach; with a reviewer, why Critiqs
   * has no token for them just now (`UNREACHABLE`), which it keeps trying to get.
   */
  problem: string | null;
}

/** Said while the sign-in still stands but the worker can't renew it, as when offline. */
export const UNREACHABLE = "Critiqs can't reach its service. Trying again.";
/** How often the page tries again for a token while Critiqs can't reach its service. */
export const RETRY_MS = 5000;
/** At most this often, the page asks the worker again once the session's end has passed. */
const END_ASK_MS = 5000;

/**
 * The reviewer's sign-in as Critiqs drawn on the page sees it: kept by the
 * extension's worker, which hands this page 15-minute access tokens and the
 * reviewer's name, never the refresh token. Asked again whenever the worker
 * says the sign-in changed.
 */
export class WorkerSession implements TokenSession {
  #snapshot: WorkerSnapshot = { reviewer: null, ready: false, problem: null };
  #listeners = new Set<() => void>();
  #asked = 0;
  /** When the shown session ends, on this computer's clock, as the worker said. */
  #endsAt: number | null = null;
  #nextEndAsk = 0;
  #nextRetry = 0;

  constructor(
    private readonly send: Send,
    /** Critiqs asked the reviewer to sign in, such as after the sign-in ended: the page shows the sign-in card. */
    private readonly askSignIn: () => void,
  ) {}

  /** Asks the worker who is signed in. */
  async refresh(): Promise<void> {
    const asked = ++this.#asked;
    const answer = await this.send({ type: "critiqs:session" });
    // Only the latest question counts: an earlier answer may be from before a sign-out.
    if (asked !== this.#asked) return;
    const problem = problemOf(answer);
    if (problem !== null || answer === null || !("reviewer" in answer)) return this.#set({ reviewer: this.#snapshot.reviewer, ready: true, problem: problem ?? "Critiqs couldn't answer. Try again." });
    const found = answer.reviewer;
    this.#endsAt = found === null ? null : (answer.endsAt ?? null);
    const reviewer = found === null ? null : { id: found.id, name: found.name, email: found.email, pictureUrl: null };
    // Still the same reviewer, still without a token: the worker said so; keep saying Critiqs is trying again.
    const sameReviewer = reviewer !== null && reviewer.id === this.#snapshot.reviewer?.id;
    this.#set({ reviewer, ready: true, problem: sameReviewer && this.#snapshot.problem === UNREACHABLE ? UNREACHABLE : null });
  }

  /**
   * The page's own timer (every half second): once the session's end has passed on this computer's clock, the page
   * asks the worker who is signed in, whatever its own token's timing; while Critiqs can't reach its service, it
   * tries again for a token every few seconds. Nothing is asked otherwise, so Chrome can stop the worker.
   */
  tick(now: number): void {
    if (this.#endsAt !== null && now >= this.#endsAt && now >= this.#nextEndAsk) {
      this.#nextEndAsk = now + END_ASK_MS;
      void this.refresh();
    }
    if (this.#snapshot.problem === UNREACHABLE && this.#snapshot.reviewer !== null && now >= this.#nextRetry) {
      this.#nextRetry = now + RETRY_MS;
      void this.fetchAccessToken({ forceRefreshToken: false });
    }
  }

  #set(next: WorkerSnapshot) {
    const now = this.#snapshot;
    if (now.ready === next.ready && now.problem === next.problem && JSON.stringify(now.reviewer) === JSON.stringify(next.reviewer)) return;
    this.#snapshot = next;
    for (const listener of [...this.#listeners]) listener();
  }

  getSnapshot = (): WorkerSnapshot => this.#snapshot;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  /**
   * Critiqs's interface asks the reviewer to sign in: the page shows the sign-in card, unless the worker still hands
   * out a token, as just after the page loaded, before Critiqs's connection has confirmed the sign-in it holds.
   */
  signIn = async () => {
    if (this.#snapshot.reviewer !== null) {
      // The sign-in still stands while the worker can't reach the service: signing in again wouldn't help.
      if ((await this.fetchAccessToken({ forceRefreshToken: false })) !== null || this.#snapshot.problem === UNREACHABLE) return;
    }
    this.askSignIn();
  };

  signOut = async () => {
    await this.send({ type: "critiqs:sign-out" });
    await this.refresh();
  };

  setDisplayName = async (name: string) => {
    const answer = await this.send({ type: "critiqs:set-name", name });
    const problem = problemOf(answer);
    if (problem !== null) throw new Error(problem);
    await this.refresh();
    return (answer as { applied?: unknown }).applied === true;
  };

  fetchAccessToken = async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
    const answer = await this.send({ type: "critiqs:token", force: forceRefreshToken });
    const token = answer !== null && "token" in answer ? answer.token : null;
    const shown = this.#snapshot;
    if (token !== null) {
      // A token again after Critiqs couldn't reach its service: the interface connects again.
      if (shown.problem === UNREACHABLE) this.#set({ ...shown, problem: null });
      return token;
    }
    if (shown.reviewer === null) return null;
    // The worker didn't answer, or the sign-in stands but it couldn't renew it: say so and keep trying, rather than
    // drop the pins under a signed-in avatar. Otherwise the sign-in ended: ask who is signed in now.
    if (answer === null || ("unreachable" in answer && answer.unreachable === true)) {
      if (shown.problem !== UNREACHABLE) this.#nextRetry = Date.now() + RETRY_MS;
      this.#set({ ...shown, problem: UNREACHABLE });
    } else void this.refresh();
    return null;
  };
}
