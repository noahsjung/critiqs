import { beforeEach, describe, expect, test } from "bun:test";
import { DesktopOverlaySession } from "../src/preload/desktop-session.ts";
import type { DesktopAuthState } from "../src/shared/types.ts";

const SIGNED_OUT: DesktopAuthState = {
  status: "signed-out",
  encryptionAvailable: true,
  error: null,
};

const SIGNED_IN: DesktopAuthState = {
  status: "signed-in",
  encryptionAvailable: true,
  reviewer: {
    id: "rev_1",
    name: "Noah Jung",
    email: "noah@example.com",
    pictureUrl: "https://example.com/avatar.png",
  },
  sessionEndsAt: Date.now() + 60_000,
  persisted: true,
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe("DesktopOverlaySession", () => {
  test("syncs reviewer snapshots without writing to browser storage or holding refresh tokens", () => {
    const session = new DesktopOverlaySession(
      {
        getSession: async () => SIGNED_IN,
        getToken: async () => "access-token",
        signOut: async () => undefined,
        setDisplayName: async () => true,
        requestSignIn: async () => undefined,
      },
      SIGNED_OUT,
    );

    const initialSnapshot = session.getSnapshot();
    expect(initialSnapshot.reviewer).toBe(null);

    let notifications = 0;
    const unsubscribe = session.subscribe(() => {
      notifications += 1;
    });

    session.updateAuthState(SIGNED_IN);
    expect(notifications).toBe(1);
    const signedInSnapshot = session.getSnapshot();
    expect(signedInSnapshot.reviewer).toEqual({
      id: "rev_1",
      name: "Noah Jung",
      email: "noah@example.com",
      pictureUrl: "https://example.com/avatar.png",
    });

    // Identical reviewer details keep the snapshot reference stable.
    session.updateAuthState({ ...SIGNED_IN, sessionEndsAt: Date.now() + 120_000 });
    expect(notifications).toBe(1);
    expect(session.getSnapshot()).toBe(signedInSnapshot);

    // No refresh tokens or storage persistence anywhere.
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect("refreshToken" in signedInSnapshot).toBe(false);

    unsubscribe();
  });

  test("delegates fetchAccessToken and forceRefreshToken directly to callback", async () => {
    const calls: boolean[] = [];
    const session = new DesktopOverlaySession({
      getSession: async () => SIGNED_IN,
      getToken: async (forceRefresh) => {
        calls.push(forceRefresh);
        return forceRefresh ? "fresh-token" : "cached-token";
      },
      signOut: async () => undefined,
      setDisplayName: async () => true,
      requestSignIn: async () => undefined,
    });

    expect(await session.fetchAccessToken({ forceRefreshToken: false })).toBe("cached-token");
    expect(await session.fetchAccessToken({ forceRefreshToken: true })).toBe("fresh-token");
    expect(calls).toEqual([false, true]);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  test("clears reviewer on signOut and refreshes after setDisplayName", async () => {
    let currentState: DesktopAuthState = SIGNED_IN;
    let signInRequested = 0;
    let signOutCalls = 0;

    const session = new DesktopOverlaySession(
      {
        getSession: async () => currentState,
        getToken: async () => null,
        signOut: async () => {
          signOutCalls += 1;
          currentState = SIGNED_OUT;
        },
        setDisplayName: async (name) => {
          if (currentState.status !== "signed-in") return false;
          currentState = {
            ...currentState,
            reviewer: { ...currentState.reviewer, name },
          };
          return true;
        },
        requestSignIn: async () => {
          signInRequested += 1;
        },
      },
      SIGNED_IN,
    );

    expect(await session.setDisplayName("Updated Name")).toBe(true);
    expect(session.getSnapshot().reviewer?.name).toBe("Updated Name");

    await session.signIn();
    expect(signInRequested).toBe(1);

    await session.signOut();
    expect(signOutCalls).toBe(1);
    expect(session.getSnapshot().reviewer).toBe(null);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});
