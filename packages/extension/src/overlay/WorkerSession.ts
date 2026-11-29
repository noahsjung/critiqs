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
  /** Why the worker couldn't say who is signed in, such as a backend it can't reach. */
  problem: string | null;
}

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
    this.#set({ reviewer: found === null ? null : { id: found.id, name: found.name, email: found.email, pictureUrl: null }, ready: true, problem: null });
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
      const answer = await this.send({ type: "critiqs:token", force: false });
      if (answer !== null && "token" in answer && typeof answer.token === "string") return;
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
    // No token for someone the page still shows as signed in: the sign-in ended, so ask who is signed in now.
    if (token === null && this.#snapshot.reviewer !== null) void this.refresh();
    return token;
  };
}
