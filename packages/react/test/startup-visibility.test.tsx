import { afterEach, expect, test } from "bun:test";
import type { Anchor, ProjectInfo, StartupVisibility, ThreadDetail, ThreadSummary } from "@critiqs/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/App.tsx";
import type { Deployment } from "../src/deployment.ts";
import { Session } from "../src/session.ts";
import {
  projectVisibilityDefaultKey,
  useStartupVisibility,
  visibilityHiddenKey,
  visibilityPreferenceKey,
} from "../src/startup-visibility.ts";
import { CritiqsRequestError, TransportContext } from "../src/transport.ts";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const originalUrl = window.location.href;
const SIGN_IN = "https://auth.example";
const target = { purposeId: "review", recordKey: null, clues: { tagName: "button", role: null, label: "Review", path: "main:1/button:1" } };
const anchor: Anchor = {
  screen: "pilot",
  viewState: {},
  scope: "shared",
  target,
  evidence: { url: "https://prototype.example/pilot", capturedAt: 1, revision: "v1", persona: null, viewport: { width: 800, height: 600 }, marker: null, userAgent: null },
};
const summary: ThreadSummary = {
  _id: "thread-1",
  status: "open",
  anchor,
  location: null,
  tags: [],
  createdAt: 1,
  lastMessageAt: 1,
  messageCount: 1,
  unread: false,
  preview: { body: "Check spacing", authorName: "Dana", authorImageUrl: null },
};
const detail: ThreadDetail = {
  _id: "thread-1",
  status: "open",
  anchor,
  tags: [],
  capture: { status: "failed", failureReason: "Blocked." },
  createdAt: 1,
  lastMessageAt: 1,
  messageCount: 1,
  projectId: "proj-1",
  statusChangedByName: null,
  reattachedByName: null,
  readState: { lastReadAt: 1, manualUnread: false },
  messages: [
    { _id: "msg-1", body: "Check spacing", createdAt: 1, editedAt: null, revision: "v1", author: { name: "Dana", imageUrl: null }, isMine: false, reactions: [], mentions: [] },
  ],
};

let root: Root | null = null;
let host: HTMLElement | null = null;

async function unmount() {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
}

const originalFetch = globalThis.fetch;

afterEach(async () => {
  await unmount();
  globalThis.fetch = originalFetch;
  localStorage.clear();
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(originalUrl);
});

async function frames() {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 15)));
}

function makeProject(overrides: Partial<ProjectInfo> = {}): ProjectInfo {
  return {
    _id: "proj-1",
    name: "Pilot",
    tags: ["Bug"],
    createdAt: 1,
    reviewUrl: null,
    isOwner: true,
    reviewAccess: "anyone",
    startupVisibility: "remember",
    ...overrides,
  };
}

async function mountApp({
  url = "https://prototype.example/pilot",
  signedIn = true,
  sidebarOpen = false,
  projectId = "proj-1",
  project = makeProject(),
  startupVisibilitySupported = true,
  mockups = false,
  openThread,
  setStartupVisibility,
}: {
  url?: string;
  signedIn?: boolean;
  sidebarOpen?: boolean;
  projectId?: string;
  project?: ProjectInfo | null;
  startupVisibilitySupported?: boolean;
  mockups?: boolean;
  openThread?: string;
  setStartupVisibility?: FakeBackend["setStartupVisibility"];
} = {}) {
  await unmount();
  (window as unknown as { happyDOM: { setURL(next: string): void } }).happyDOM.setURL(url);
  if (signedIn) {
    const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
    localStorage.setItem(`critiqs:session:${SIGN_IN}`, JSON.stringify({ accessToken: `header.${payload}.signature`, refreshToken: "fixture", expiresAt: Date.now() + 900_000 }));
  } else {
    localStorage.removeItem(`critiqs:session:${SIGN_IN}`);
  }
  localStorage.setItem("critiqs:sidebar-open", JSON.stringify(sidebarOpen));

  host = document.createElement("critiqs-root");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const container = document.createElement("div");
  shadow.append(container);
  root = createRoot(container);

  const calls: { name: string; args: unknown }[] = [];
  const data: FakeBackend = {
    authenticated: signedIn,
    project: project === null ? undefined : project,
    threads: [summary],
    thread: detail,
    calls,
    ...(setStartupVisibility === undefined ? {} : { setStartupVisibility }),
    ...(mockups ? { mockups: { list: [], detail: undefined, create: async () => ({ mockupId: "m1", threadId: "t1" }), reply: async () => {}, restore: async () => {}, delete: async () => {}, loadCopy: async () => "<html></html>" } as unknown as FakeBackend["mockups"] } : {}),
  };
  const session = new Session(SIGN_IN, localStorage, async () => new Response(null, { status: 204 }));
  const transport = fakeTransport(data);
  const deployment: Deployment = {
    backendUrl: "https://backend.convex.cloud",
    siteUrl: "https://backend.convex.site",
    signInUrl: SIGN_IN,
    transport: "convex",
    signIn: null,
    ...(startupVisibilitySupported ? { startupVisibility: true } : {}),
    ...(mockups ? { mockups: true } : {}),
  };

  const render = () =>
    root!.render(
      <TransportContext.Provider value={transport}>
        <App
          props={{ projectId, version: "v1" }}
          deployment={deployment}
          session={session}
          host={host!}
          shadow={shadow}
          openThread={openThread}
        />
      </TransportContext.Provider>,
    );

  await act(async () => render());
  await frames();

  const isHidden = () => host!.style.getPropertyValue("display") === "none";
  const rerender = async () => {
    await act(async () => render());
    await frames();
  };
  return { host: host!, shadow, data, calls, isHidden, rerender };
}

async function pressHideShortcut(init: Partial<KeyboardEventInit> = { ctrlKey: true }) {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", bubbles: true, cancelable: true, ...init }));
  });
  await frames();
}

test("ProjectPanel shows Startup visibility control to owners with shortcut hint, saves immediately, and hides for non-owners or older backends", async () => {
  const app = await mountApp({ sidebarOpen: true, project: makeProject({ isOwner: true, startupVisibility: "remember" }) });
  const section = app.shadow.querySelector<HTMLElement>('section[aria-label="Startup visibility"]')!;
  expect(section).not.toBeNull();
  expect(section.textContent).toContain("⌘\\");
  expect(section.textContent).toContain("Ctrl+\\");
  const select = section.querySelector<HTMLButtonElement>(".ds-select")!;
  expect(select.textContent).toContain("Remember last state");

  await act(async () => select.click());
  await frames();
  const options = [...app.shadow.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemradio"]')];
  expect(options.map((el) => el.textContent?.replace(/^✓\s*/, ""))).toEqual([
    "Remember last stateEach person's last show/hide state",
    "Always visibleShown on every page load",
    "Always hiddenNothing shown until ⌘\\ or Ctrl+\\",
  ]);
  await act(async () => options[2]!.click());
  await frames();
  expect(app.calls).toContainEqual({ name: "setStartupVisibility", args: { projectId: "proj-1", startupVisibility: "hidden" } });

  // Non-owner does not see the admin control.
  const member = await mountApp({ sidebarOpen: true, project: makeProject({ isOwner: false, startupVisibility: "hidden" }) });
  expect(member.shadow.querySelector('section[aria-label="Startup visibility"]')).toBeNull();

  // Older backend without startupVisibility capability flag hides the control cleanly.
  const older = await mountApp({ sidebarOpen: true, startupVisibilitySupported: false, project: makeProject({ isOwner: true, startupVisibility: undefined }) });
  expect(older.shadow.querySelector('section[aria-label="Startup visibility"]')).toBeNull();
});

test("ProjectPanel shows error alert and restores control when setStartupVisibility fails", async () => {
  const app = await mountApp({
    sidebarOpen: true,
    project: makeProject({ isOwner: true, startupVisibility: "remember" }),
    setStartupVisibility: async () => {
      throw new CritiqsRequestError("forbidden", "Only the project's owners can change startup visibility.");
    },
  });
  const select = app.shadow.querySelector<HTMLButtonElement>('section[aria-label="Startup visibility"] .ds-select')!;
  await act(async () => select.click());
  await frames();
  const hiddenOption = [...app.shadow.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemradio"]')].find((el) => el.textContent?.includes("Always hidden"))!;
  await act(async () => hiddenOption.click());
  await frames();
  expect(app.shadow.querySelector('section[aria-label="Startup visibility"] [role="alert"]')?.textContent).toContain("Only the project's owners");
  expect(select.disabled).toBe(false);
});

test("personal override is accessible signed in and signed out, displays active project default in parentheses, and persists per project", async () => {
  // Signed-in non-owner sees Startup visibility… inside Account menu with active project default in parentheses.
  const app = await mountApp({ project: makeProject({ isOwner: false, startupVisibility: "visible" }) });
  expect(app.isHidden()).toBe(false);
  await act(async () => app.shadow.querySelector<HTMLButtonElement>('button[aria-label="Signed in as Dana"]')!.click());
  await frames();
  const startupItem = [...app.shadow.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find((el) => el.textContent?.includes("Startup visibility"))!;
  expect(startupItem).not.toBeNull();
  await act(async () => startupItem.click());
  await frames();
  const radios = [...app.shadow.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemradio"]')];
  expect(radios.map((el) => el.textContent?.trim().replace(/^✓\s*/, ""))).toEqual([
    "Follow project default (Always visible)",
    "Remember my last state",
    "Always start visible",
    "Always start hidden",
  ]);
  await act(async () => radios[3]!.click());
  await frames();
  expect(JSON.parse(localStorage.getItem(visibilityPreferenceKey("proj-1"))!)).toBe("hidden");

  // Reloading on proj-1 starts completely hidden (personal override beats project default "visible").
  const reloaded = await mountApp({ project: makeProject({ isOwner: false, startupVisibility: "visible" }) });
  expect(reloaded.isHidden()).toBe(true);

  // Another project (proj-2) is unaffected and still follows proj-2's default.
  const other = await mountApp({ projectId: "proj-2", project: makeProject({ _id: "proj-2", isOwner: false, startupVisibility: "visible" }) });
  expect(other.isHidden()).toBe(false);

  // Signed-out visitor sees the same 4 choices via the Toolbar options (⋯) button.
  globalThis.fetch = (async () => Response.json({ protocol: 5, project: "found", startupVisibility: "visible" })) as unknown as typeof fetch;
  localStorage.setItem(projectVisibilityDefaultKey("proj-pub"), JSON.stringify("visible"));
  const signedOut = await mountApp({ signedIn: false, projectId: "proj-pub", project: null });
  expect(signedOut.isHidden()).toBe(false);
  await act(async () => signedOut.shadow.querySelector<HTMLButtonElement>('button[aria-label="Toolbar options"]')!.click());
  await frames();
  const outRadios = [...signedOut.shadow.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitemradio"]')];
  expect(outRadios.map((el) => el.textContent?.trim().replace(/^✓\s*/, ""))).toEqual([
    "Follow project default (Always visible)",
    "Remember my last state",
    "Always start visible",
    "Always start hidden",
  ]);
});

test("zero-flash cached hidden default renders nothing on load; Cmd/Ctrl+\\ toggles in-session without overriding fixed rule on reload", async () => {
  localStorage.setItem(projectVisibilityDefaultKey("proj-1"), JSON.stringify("hidden"));
  const app = await mountApp({ project: makeProject({ startupVisibility: "hidden" }) });
  expect(app.isHidden()).toBe(true);

  // Reveal in-session via Ctrl+\
  await pressHideShortcut({ ctrlKey: true });
  expect(app.isHidden()).toBe(false);
  // Fixed project rule ("hidden") must NOT persist the session toggle.
  expect(localStorage.getItem(visibilityHiddenKey("proj-1"))).toBeNull();

  // Fresh reload returns to completely hidden!
  const reloaded = await mountApp({ project: makeProject({ startupVisibility: "hidden" }) });
  expect(reloaded.isHidden()).toBe(true);
});

test("single-key shortcuts (C, M) are ignored while completely hidden, and collapsed pill stays independent", async () => {
  localStorage.setItem(projectVisibilityDefaultKey("proj-1"), JSON.stringify("hidden"));
  localStorage.setItem("critiqs:toolbar-collapsed", JSON.stringify(true));
  const app = await mountApp({ project: makeProject({ startupVisibility: "hidden" }), mockups: true });
  expect(app.isHidden()).toBe(true);

  // Pressing C or M while hidden must NOT reveal Critiqs or preventDefault host keys.
  const cEvent = new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true });
  await act(async () => {
    window.dispatchEvent(cEvent);
  });
  await frames();
  expect(cEvent.defaultPrevented).toBe(false);
  expect(app.isHidden()).toBe(true);

  const mEvent = new KeyboardEvent("keydown", { key: "m", bubbles: true, cancelable: true });
  await act(async () => {
    window.dispatchEvent(mEvent);
  });
  await frames();
  expect(mEvent.defaultPrevented).toBe(false);
  expect(app.isHidden()).toBe(true);

  // Pressing Cmd+\ reveals Critiqs, and the collapsed toolbar pill state is still preserved independently!
  await pressHideShortcut({ metaKey: true });
  expect(app.isHidden()).toBe(false);
  expect(app.shadow.querySelector(".toolbar.collapsed")).not.toBeNull();
});

test("under remember mode, pressing Cmd/Ctrl+\\ persists hidden/visible per project and restores on reload", async () => {
  const app = await mountApp({ project: makeProject({ startupVisibility: "remember" }) });
  expect(app.isHidden()).toBe(false);

  await pressHideShortcut({ ctrlKey: true });
  expect(app.isHidden()).toBe(true);
  expect(JSON.parse(localStorage.getItem(visibilityHiddenKey("proj-1"))!)).toBe(true);

  // Reloading restores completely hidden state.
  const reloaded = await mountApp({ project: makeProject({ startupVisibility: "remember" }) });
  expect(reloaded.isHidden()).toBe(true);

  // Showing again persists false and restores visible on next reload.
  await pressHideShortcut({ metaKey: true });
  expect(reloaded.isHidden()).toBe(false);
  expect(JSON.parse(localStorage.getItem(visibilityHiddenKey("proj-1"))!)).toBe(false);
  const reloadedAgain = await mountApp({ project: makeProject({ startupVisibility: "remember" }) });
  expect(reloadedAgain.isHidden()).toBe(false);
});

test("shared comment deep link (?critiqs=<threadId> and openThread) always reveals Critiqs and opens side panel without persisting sidebar-open", async () => {
  localStorage.setItem(projectVisibilityDefaultKey("proj-1"), JSON.stringify("hidden"));
  localStorage.setItem(visibilityPreferenceKey("proj-1"), JSON.stringify("hidden"));

  const viaQuery = await mountApp({
    url: "https://prototype.example/pilot?critiqs=thread-1",
    project: makeProject({ startupVisibility: "hidden" }),
  });
  expect(viaQuery.isHidden()).toBe(false);
  expect(viaQuery.shadow.querySelector("aside.sidebar")).not.toBeNull();
  expect(localStorage.getItem("critiqs:sidebar-open")).toBe("false");

  const viaProp = await mountApp({
    project: makeProject({ startupVisibility: "hidden" }),
    openThread: "thread-1",
  });
  expect(viaProp.isHidden()).toBe(false);
  expect(viaProp.shadow.querySelector("aside.sidebar")).not.toBeNull();
  expect(localStorage.getItem("critiqs:sidebar-open")).toBe("false");
});

test("signed-out visitor on a public (anyone) project loads startupVisibility from /critiqs/health and caches it; private org project stays default", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("projectId=pub-1")) {
      return Response.json({ protocol: 5, project: "found", startupVisibility: "hidden" });
    }
    return Response.json({ protocol: 5 });
  }) as unknown as typeof fetch;

  const pub = await mountApp({ signedIn: false, projectId: "pub-1", project: null });
  expect(pub.isHidden()).toBe(true);
  expect(JSON.parse(localStorage.getItem(projectVisibilityDefaultKey("pub-1"))!)).toBe("hidden");

  const priv = await mountApp({ signedIn: false, projectId: "org-1", project: null });
  expect(priv.isHidden()).toBe(false);
  expect(localStorage.getItem(projectVisibilityDefaultKey("org-1"))).toBeNull();
});

test("signing in on a review link preserves the visitor's in-session show/hide choice", async () => {
  let latest!: ReturnType<typeof useStartupVisibility>;
  function Harness({
    scope,
    fallbackPrefScope,
    serverProjectDefault,
  }: {
    scope: string;
    fallbackPrefScope?: string;
    serverProjectDefault: StartupVisibility | undefined;
  }) {
    latest = useStartupVisibility({
      scope,
      fallbackPrefScope,
      serverProjectDefault,
      hasDeepLink: false,
    });
    return null;
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  host = container;
  root = createRoot(container);

  await act(async () => {
    root!.render(<Harness scope="review-link:deadbeef" serverProjectDefault="hidden" />);
  });
  expect(latest.visibility).toBe("hidden");

  // Visitor reveals Critiqs while signed out, then signs in so scope upgrades to projectId.
  await act(async () => {
    latest.toggleHidden(false);
  });
  expect(latest.visibility).toBe("visible");

  await act(async () => {
    root!.render(<Harness scope="proj-1" fallbackPrefScope="review-link:deadbeef" serverProjectDefault="hidden" />);
  });
  expect(latest.visibility).toBe("visible");

  // Switching to a genuinely different project re-initializes cleanly.
  await act(async () => {
    root!.render(<Harness scope="proj-2" serverProjectDefault="hidden" />);
  });
  expect(latest.visibility).toBe("hidden");
});

test("stale cache reconciles once on reload after remote admin change, without hiding on later live updates", async () => {
  localStorage.setItem(projectVisibilityDefaultKey("proj-1"), JSON.stringify("visible"));
  let latest!: ReturnType<typeof useStartupVisibility>;
  function Harness({ serverProjectDefault }: { serverProjectDefault: StartupVisibility | undefined }) {
    latest = useStartupVisibility({
      scope: "proj-1",
      serverProjectDefault,
      hasDeepLink: false,
    });
    return null;
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  host = container;
  root = createRoot(container);

  // Initial paint uses cached "visible", then first authoritative server answer ("hidden") reconciles once.
  await act(async () => {
    root!.render(<Harness serverProjectDefault={undefined} />);
  });
  expect(latest.visibility).toBe("visible");

  await act(async () => {
    root!.render(<Harness serverProjectDefault="hidden" />);
  });
  expect(latest.visibility).toBe("hidden");
  expect(JSON.parse(localStorage.getItem(projectVisibilityDefaultKey("proj-1"))!)).toBe("hidden");

  // User reveals Critiqs in-session; a later live admin change does NOT hide their active session.
  await act(async () => {
    latest.toggleHidden(false);
  });
  await act(async () => {
    root!.render(<Harness serverProjectDefault="visible" />);
  });
  await act(async () => {
    root!.render(<Harness serverProjectDefault="hidden" />);
  });
  expect(latest.visibility).toBe("visible");
});

test("account menu preserves keyboard focus when switching to Startup visibility and back", async () => {
  const app = await mountApp({ project: makeProject({ startupVisibility: "hidden" }) });
  await pressHideShortcut({ ctrlKey: true });
  expect(app.isHidden()).toBe(false);

  await act(async () => {
    app.shadow.querySelector<HTMLButtonElement>('button[aria-label="Signed in as Dana"]')!.click();
  });
  await frames();
  const startupItem = [...app.shadow.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find((el) =>
    el.textContent?.includes("Startup visibility"),
  )!;
  await act(async () => startupItem.click());
  await frames();

  const activeInSubView = app.shadow.activeElement as HTMLElement | null;
  expect(activeInSubView?.getAttribute("role")).toBe("menuitemradio");
  expect(activeInSubView?.getAttribute("aria-checked")).toBe("true");
  expect(activeInSubView?.textContent).toContain("Follow project default (Always hidden)");

  const backBtn = app.shadow.querySelector<HTMLButtonElement>('[role="menu"] button.menu-back')!;
  await act(async () => backBtn.click());
  await frames();
  const activeBackInMain = app.shadow.activeElement as HTMLElement | null;
  expect(activeBackInMain).not.toBeNull();
  expect(activeBackInMain?.closest('[role="menu"]')).not.toBeNull();
});

test("deep link stays visible even when useProject finishes loading after pendingLink is consumed", async () => {
  localStorage.setItem(projectVisibilityDefaultKey("proj-1"), JSON.stringify("hidden"));
  localStorage.setItem(visibilityPreferenceKey("proj-1"), JSON.stringify("hidden"));

  // Start with project=null (useProject returns status: "loading"), so pendingLink is consumed while loading.
  const app = await mountApp({
    url: "https://prototype.example/pilot?critiqs=thread-1",
    project: null,
  });
  expect(app.isHidden()).toBe(false);
  expect(app.shadow.querySelector("aside.sidebar")).not.toBeNull();
  expect(window.location.search).toBe("");

  // Now the async backend resolves useProject with startupVisibility: "hidden" — Critiqs must stay visible!
  app.data.project = makeProject({ startupVisibility: "hidden" });
  await app.rerender();
  expect(app.isHidden()).toBe(false);
  expect(app.shadow.querySelector("aside.sidebar")).not.toBeNull();
});
