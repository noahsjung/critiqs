import type { Reviewer, TokenSession } from "../../../../packages/react/src/session.ts";
import type { DesktopAuthState } from "../shared/types.ts";

export interface DesktopOverlaySessionCallbacks {
  getSession: () => Promise<DesktopAuthState>;
  getToken: (forceRefresh: boolean) => Promise<string | null>;
  signOut: () => Promise<void>;
  setDisplayName: (name: string) => Promise<boolean>;
  requestSignIn: () => Promise<void>;
}

function reviewerFromAuthState(state: DesktopAuthState): Reviewer | null {
  if (state.status !== "signed-in") return null;
  const { id, name, email, pictureUrl } = state.reviewer;
  return { id, name, email, pictureUrl };
}

function sameReviewer(a: Reviewer | null, b: Reviewer | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.id === b.id && a.name === b.name && a.email === b.email && a.pictureUrl === b.pictureUrl;
}

/**
 * Reviewer session for the isolated desktop preview preload.
 * Caches only the current display snapshot in memory; never reads or writes
 * browser storage and never handles refresh tokens.
 */
export class DesktopOverlaySession implements TokenSession {
  private readonly listeners = new Set<() => void>();
  private snapshot: { reviewer: Reviewer | null };

  constructor(
    private readonly callbacks: DesktopOverlaySessionCallbacks,
    initialState?: DesktopAuthState,
  ) {
    this.snapshot = { reviewer: initialState === undefined ? null : reviewerFromAuthState(initialState) };
  }

  getSnapshot = (): { reviewer: Reviewer | null } => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  updateAuthState(state: DesktopAuthState): void {
    const next = reviewerFromAuthState(state);
    if (sameReviewer(this.snapshot.reviewer, next)) return;
    this.snapshot = { reviewer: next };
    for (const listener of [...this.listeners]) listener();
  }

  async refresh(): Promise<void> {
    const state = await this.callbacks.getSession();
    this.updateAuthState(state);
  }

  signIn = async (): Promise<void> => {
    await this.callbacks.requestSignIn();
  };

  signOut = async (): Promise<void> => {
    await this.callbacks.signOut();
    this.updateAuthState({ status: "signed-out", encryptionAvailable: false, error: null });
  };

  setDisplayName = async (name: string): Promise<boolean> => {
    const applied = await this.callbacks.setDisplayName(name);
    if (applied) await this.refresh();
    return applied;
  };

  fetchAccessToken = async ({ forceRefreshToken }: { forceRefreshToken: boolean }): Promise<string | null> => {
    return await this.callbacks.getToken(forceRefreshToken);
  };
}
