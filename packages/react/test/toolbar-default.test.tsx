import { afterEach, expect, test } from "bun:test";
import type { Anchor, ProjectInfo, ThreadDetail, ThreadSummary, ToolbarDefault } from "@critiqs/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/App.tsx";
import type { Deployment } from "../src/deployment.ts";
import { Session } from "../src/session.ts";
import {
  TOOLBAR_COLLAPSED_KEY,
  toolbarPreferenceKey,
  toolbarProjectDefaultKey,
  useToolbarStartup,
} from "../src/toolbar-startup.ts";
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
    toolbarDefault: "remember",
    ...overrides,
  };
}

async function mountApp({
  url = "https://prototype.example/pilot",
  signedIn = true,
  sidebarOpen = false,
  projectId = "proj-1",
  project = makeProject(),
  toolbarDefaultSupported = true,
  mockups = false,
  openThread,
  setToolbarDefault,
}: {
  url?: string;
  signedIn?: boolean;
  sidebarOpen?: boolean;
  projectId?: string;
  project?: ProjectInfo | null;
  toolbarDefaultSupported?: boolean;
  mockups?: boolean;
  openThread?: string;
  setToolbarDefault?: FakeBackend["setToolbarDefault"];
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
    ...(setToolbarDefault === undefined ? {} : { setToolbarDefault }),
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
    ...(toolbarDefaultSupported ? { toolbarDefault: true } : {}),
    ...(mockups ? { mockups: true } : {}),
  };

  const render = () =>
    root!.render(
      <TransportContext.Provider value={transport}>
        <App
          props={{ projectId, getContext: () => ({ screen: "pilot" }) }}
          deployment={deployment}
          session={session}
          host={host!}
          shadow={host!.shadowRoot!}
          openThread={openThread}
        />
      </TransportContext.Provider>,
    );

  await act(async () => render());
  await frames();

  const isCollapsed = () => shadow.querySelector(".toolbar.collapsed") !== null;
  const rerender = async () => {
    await act(async () => render());
    await frames();
  };
  return { shadow, data, calls, isCollapsed, rerender };
}

test("ProjectPanel shows Toolbar startup control to owners, saves immediately, and hides for non-owners or older backends", async () => {
  const app = await mountApp({ sidebarOpen: true, project: makeProject({ isOwner: true, toolbarDefault: "remember" }) });
  const section = app.shadow.querySelector<HTMLElement>('section[aria-label="Toolbar startup"]')!;
  expect(section).not.toBeNull();
  const select = section.querySelector<HTMLButtonElement>(".ds-select")!;
  expect(select.textContent).toBe("Remember last state");

  await act(async () => select.click());
  const collapsedItem = [...app.shadow.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("Always closed"))!;
  await act(async () => collapsedItem.click());
  expect(app.calls).toContainEqual({ name: "setToolbarDefault", args: { projectId: "proj-1", toolbarDefault: "collapsed" } });

  // Non-owners do not see the admin control.
  app.data.project = makeProject({ isOwner: false, toolbarDefault: "collapsed" });
  await app.rerender();
  expect(app.shadow.querySelector('section[aria-label="Toolbar startup"]')).toBeNull();

  // Older backends (no toolbarDefault capability) do not show the admin control even for owners.
  const older = await mountApp({ sidebarOpen: true, project: makeProject({ isOwner: true, toolbarDefault: undefined }), toolbarDefaultSupported: false });
  expect(older.shadow.querySelector('section[aria-label="Toolbar startup"]')).toBeNull();
});

test("ProjectPanel shows error alert and restores control when setToolbarDefault fails", async () => {
  const app = await mountApp({
    sidebarOpen: true,
    project: makeProject({ isOwner: true, toolbarDefault: "open" }),
    setToolbarDefault: async () => {
      throw new CritiqsRequestError("forbidden", "Only the project's owners can change the default toolbar startup.");
    },
  });
  const select = app.shadow.querySelector<HTMLButtonElement>('section[aria-label="Toolbar startup"] .ds-select')!;
  await act(async () => select.click());
  const collapsedItem = [...app.shadow.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("Always closed"))!;
  await act(async () => collapsedItem.click());
  await frames();
  expect(app.shadow.querySelector('section[aria-label="Toolbar startup"] .error')?.textContent).toContain("Only the project's owners");
  expect(app.shadow.querySelector<HTMLButtonElement>('section[aria-label="Toolbar startup"] .ds-select')?.textContent).toBe("Always open");
});

test("personal override is accessible signed in and signed out, displays active project default in parentheses, and persists per project", async () => {
  const app = await mountApp({ project: makeProject({ isOwner: false, toolbarDefault: "collapsed" }) });
  // Expand toolbar if cold-load reconciled to collapsed.
  if (app.isCollapsed()) {
    await act(async () => app.shadow.querySelector<HTMLButtonElement>('button[aria-label="Show Critiqs toolbar"]')!.click());
  }
  // Signed in: open account menu -> Toolbar startup…
  await act(async () => app.shadow.querySelector<HTMLButtonElement>(".toolbar .who")!.click());
  const trigger = [...app.shadow.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.includes("Toolbar startup"))!;
  await act(async () => trigger.click());

  const labels = [...app.shadow.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map((el) => el.textContent?.replace("✓", ""));
  expect(labels).toEqual([
    "Follow project default (Always closed)",
    "Remember my last state",
    "Always start open",
    "Always start closed",
  ]);

  const openChoice = [...app.shadow.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("Always start open"))!;
  await act(async () => openChoice.click());
  expect(JSON.parse(localStorage.getItem(toolbarPreferenceKey("proj-1"))!)).toBe("open");

  // Reloading now starts open even though the project default is collapsed!
  const reloaded = await mountApp({ project: makeProject({ isOwner: false, toolbarDefault: "collapsed" }) });
  expect(reloaded.isCollapsed()).toBe(false);

  // Signed out: accessible via Toolbar options button, showing the cached project default in parentheses.
  globalThis.fetch = (async () => Response.json({ protocol: 5, project: "found", toolbarDefault: "collapsed" })) as unknown as typeof fetch;
  const signedOut = await mountApp({ signedIn: false, project: null });
  expect(signedOut.isCollapsed()).toBe(false);
  await act(async () => signedOut.shadow.querySelector<HTMLButtonElement>('button[aria-label="Toolbar options"]')!.click());
  const signedOutLabels = [...signedOut.shadow.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].map((el) => el.textContent?.replace("✓", ""));
  expect(signedOutLabels).toEqual([
    "Follow project default (Always closed)",
    "Remember my last state",
    "Always start open",
    "Always start closed",
  ]);
  const closedChoice = [...signedOut.shadow.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((el) => el.textContent?.includes("Always start closed"))!;
  await act(async () => closedChoice.click());
  expect(JSON.parse(localStorage.getItem(toolbarPreferenceKey("proj-1"))!)).toBe("collapsed");
});

test("zero-flicker cached project default starts collapsed synchronously, and session expand does not override fixed admin rule on reload", async () => {
  // Pre-seed cache as a repeat load would have.
  localStorage.setItem(toolbarProjectDefaultKey("proj-1"), JSON.stringify("collapsed" satisfies ToolbarDefault));
  localStorage.setItem(TOOLBAR_COLLAPSED_KEY, JSON.stringify(false));

  // Mount with project still loading: MUST start collapsed synchronously before backend responds!
  const loadingMount = await mountApp({ project: null });
  expect(loadingMount.isCollapsed()).toBe(true);

  // Clicking Expand works during the session, without persisting to critiqs:toolbar-collapsed.
  await act(async () => loadingMount.shadow.querySelector<HTMLButtonElement>('button[aria-label="Show Critiqs toolbar"]')!.click());
  expect(loadingMount.isCollapsed()).toBe(false);
  expect(JSON.parse(localStorage.getItem(TOOLBAR_COLLAPSED_KEY)!)).toBe(false);

  // Fresh reload returns to the admin's "collapsed" default.
  const reloaded = await mountApp({ project: makeProject({ toolbarDefault: "collapsed" }) });
  expect(reloaded.isCollapsed()).toBe(true);
});

test("under remember mode, clicking Collapse persists in localStorage and restores on reload", async () => {
  const first = await mountApp({ project: makeProject({ toolbarDefault: "remember" }) });
  expect(first.isCollapsed()).toBe(false);
  await act(async () => first.shadow.querySelector<HTMLButtonElement>('button[aria-label="Collapse toolbar"]')!.click());
  expect(first.isCollapsed()).toBe(true);
  expect(JSON.parse(localStorage.getItem(TOOLBAR_COLLAPSED_KEY)!)).toBe(true);

  const second = await mountApp({ project: makeProject({ toolbarDefault: "remember" }) });
  expect(second.isCollapsed()).toBe(true);
});

test("shared comment deep link (?critiqs=<threadId> and openThread) always expands toolbar and opens side panel", async () => {
  localStorage.setItem(toolbarProjectDefaultKey("proj-1"), JSON.stringify("collapsed"));
  localStorage.setItem(toolbarPreferenceKey("proj-1"), JSON.stringify("collapsed"));

  const urlLink = await mountApp({
    url: "https://prototype.example/pilot?critiqs=thread-1",
    project: makeProject({ toolbarDefault: "collapsed" }),
  });
  expect(urlLink.isCollapsed()).toBe(false);
  expect(urlLink.shadow.querySelector("aside.sidebar")).not.toBeNull();

  const propLink = await mountApp({
    openThread: "thread-1",
    project: makeProject({ toolbarDefault: "collapsed" }),
  });
  expect(propLink.isCollapsed()).toBe(false);
  expect(propLink.shadow.querySelector("aside.sidebar")).not.toBeNull();
});

test("pressing C or M while collapsed auto-expands the toolbar", async () => {
  localStorage.setItem(toolbarProjectDefaultKey("proj-1"), JSON.stringify("collapsed"));
  const app = await mountApp({ project: makeProject({ toolbarDefault: "collapsed" }), mockups: true });
  expect(app.isCollapsed()).toBe(true);

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true }));
  });
  await frames();
  expect(app.isCollapsed()).toBe(false);

  // Collapse again and press M -> auto-expands too.
  await act(async () => app.shadow.querySelector<HTMLButtonElement>('button[aria-label="Collapse toolbar"]')!.click());
  expect(app.isCollapsed()).toBe(true);
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true, cancelable: true }));
  });
  await frames();
  expect(app.isCollapsed()).toBe(false);
});

test("signed-out visitor on a public (anyone) project loads toolbarDefault from /critiqs/health and caches it; private org project stays default", async () => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("projectId=pub-1")) {
      return Response.json({ protocol: 5, project: "found", toolbarDefault: "collapsed" });
    }
    return Response.json({ protocol: 5 });
  }) as unknown as typeof fetch;

  const pub = await mountApp({ signedIn: false, projectId: "pub-1", project: null });
  expect(pub.isCollapsed()).toBe(true);
  expect(JSON.parse(localStorage.getItem(toolbarProjectDefaultKey("pub-1"))!)).toBe("collapsed");

  const priv = await mountApp({ signedIn: false, projectId: "org-1", project: null });
  expect(priv.isCollapsed()).toBe(false);
  expect(localStorage.getItem(toolbarProjectDefaultKey("org-1"))).toBeNull();
});

test("signing in on a review link preserves the visitor's in-session open/close choice", async () => {
  let latest!: ReturnType<typeof useToolbarStartup>;
  function Harness({
    scope,
    fallbackPrefScope,
    serverProjectDefault,
  }: {
    scope: string;
    fallbackPrefScope?: string;
    serverProjectDefault: ToolbarDefault | undefined;
  }) {
    latest = useToolbarStartup({
      scope,
      fallbackPrefScope,
      serverProjectDefault,
      hasDeepLink: false,
      sidebarOpen: false,
    });
    return null;
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  host = container;
  root = createRoot(container);

  await act(async () => {
    root!.render(<Harness scope="review-link:deadbeef" serverProjectDefault="collapsed" />);
  });
  expect(latest.collapsed).toBe(true);

  // Visitor expands the toolbar while signed out, then signs in so scope upgrades to projectId.
  await act(async () => {
    latest.setCollapsed(false);
  });
  expect(latest.collapsed).toBe(false);

  await act(async () => {
    root!.render(<Harness scope="proj-1" fallbackPrefScope="review-link:deadbeef" serverProjectDefault="collapsed" />);
  });
  expect(latest.collapsed).toBe(false);

  // Switching to a genuinely different project (not an upgrade from fallbackPrefScope) re-initializes.
  await act(async () => {
    root!.render(<Harness scope="proj-2" serverProjectDefault="collapsed" />);
  });
  expect(latest.collapsed).toBe(true);
});

test("stale cache reconciles once on reload after remote admin change, without snapping shut on later live updates", async () => {
  localStorage.setItem(toolbarProjectDefaultKey("proj-1"), JSON.stringify("open"));
  let latest!: ReturnType<typeof useToolbarStartup>;
  function Harness({ serverProjectDefault }: { serverProjectDefault: ToolbarDefault | undefined }) {
    latest = useToolbarStartup({
      scope: "proj-1",
      serverProjectDefault,
      hasDeepLink: false,
      sidebarOpen: false,
    });
    return null;
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  host = container;
  root = createRoot(container);

  // Initial paint uses cached "open", then first authoritative server answer ("collapsed") reconciles startup state.
  await act(async () => {
    root!.render(<Harness serverProjectDefault={undefined} />);
  });
  expect(latest.collapsed).toBe(false);

  await act(async () => {
    root!.render(<Harness serverProjectDefault="collapsed" />);
  });
  expect(latest.collapsed).toBe(true);
  expect(JSON.parse(localStorage.getItem(toolbarProjectDefaultKey("proj-1"))!)).toBe("collapsed");

  // User opens the toolbar in-session; a later live admin change does NOT snap it closed.
  await act(async () => {
    latest.setCollapsed(false);
  });
  await act(async () => {
    root!.render(<Harness serverProjectDefault="open" />);
  });
  await act(async () => {
    root!.render(<Harness serverProjectDefault="collapsed" />);
  });
  expect(latest.collapsed).toBe(false);
});

test("account menu preserves keyboard focus when switching to Toolbar startup and back", async () => {
  const app = await mountApp({ project: makeProject({ toolbarDefault: "collapsed" }) });
  await act(async () => {
    app.shadow.querySelector<HTMLButtonElement>('button[aria-label="Show Critiqs toolbar"]')!.click();
  });
  await frames();

  await act(async () => {
    app.shadow.querySelector<HTMLButtonElement>('button[aria-label="Signed in as Dana"]')!.click();
  });
  await frames();
  const startupItem = [...app.shadow.querySelectorAll<HTMLElement>('[role="menu"] [role="menuitem"]')].find((el) =>
    el.textContent?.includes("Toolbar startup"),
  )!;
  await act(async () => startupItem.click());
  await frames();

  // Focus lands on the checked radio item inside the Toolbar startup sub-view.
  const activeInSubView = app.shadow.activeElement as HTMLElement | null;
  expect(activeInSubView?.getAttribute("role")).toBe("menuitemradio");
  expect(activeInSubView?.getAttribute("aria-checked")).toBe("true");
  expect(activeInSubView?.textContent).toContain("Follow project default (Always closed)");

  // Going Back keeps focus inside the main account menu.
  const backBtn = app.shadow.querySelector<HTMLButtonElement>('[role="menu"] button.menu-back')!;
  await act(async () => backBtn.click());
  await frames();
  const activeBackInMain = app.shadow.activeElement as HTMLElement | null;
  expect(activeBackInMain).not.toBeNull();
  expect(activeBackInMain?.closest('[role="menu"]')).not.toBeNull();
});

test("deep link opens sidebar without persisting critiqs:sidebar-open across future ordinary loads", async () => {
  localStorage.setItem(toolbarProjectDefaultKey("proj-1"), JSON.stringify("collapsed"));
  const app = await mountApp({ project: makeProject({ toolbarDefault: "collapsed" }), openThread: "thread-1" });
  expect(app.isCollapsed()).toBe(false);
  expect(app.shadow.querySelector("aside.sidebar")).not.toBeNull();
  expect(localStorage.getItem("critiqs:sidebar-open")).toBe("false");
});
