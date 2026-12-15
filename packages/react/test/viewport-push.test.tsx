import { afterEach, beforeEach, expect, test } from "bun:test";
import type { Anchor, ThreadDetail, ThreadSummary } from "@critiqs/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App, type MockupPlace, type ReviewSurface } from "../src/App.tsx";
import { attachHost } from "../src/connect.tsx";
import type { CritiqsProps } from "../src/host.ts";
import { mountCritiqs } from "../src/mount.tsx";
import { PageLink } from "../src/page-layer/link.ts";
import { Session } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import { setSidebarWidth, SIDEBAR_WIDTH } from "../src/ui/sidebar-width.tsx";
import {
  activeViewportPushWidth,
  PUSH_MIN_HOST_WIDTH,
  PUSH_MIN_VIEWPORT_WIDTH,
  shouldPushViewport,
  SIDEBAR_MOTION_EASING,
  SIDEBAR_MOTION_MS,
  SIDEBAR_OPEN_ATTR,
  SIDEBAR_WIDTH_VAR,
} from "../src/ui/viewport-push.ts";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";
import { measured, pageState, scriptedPage } from "./scripted-page.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SIGN_IN = "https://auth.example";
const originalWidth = window.innerWidth;
const originalHeight = window.innerHeight;
const originalMatchMedia = window.matchMedia;
const originalGetAnimations = Element.prototype.getAnimations;
const originalFetch = globalThis.fetch;

let root: Root | null = null;
let host: HTMLElement | null = null;

function setViewport(width: number, height = 800) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true, writable: true });
  window.dispatchEvent(new Event("resize"));
}

function mockReducedMotion(matches: boolean) {
  const listeners = new Set<() => void>();
  let current = matches;
  window.matchMedia = ((query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? current : false,
    media: query,
    onchange: null,
    addEventListener: (_type: string, listener: () => void) => void listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => void listeners.delete(listener),
    addListener: (listener: () => void) => void listeners.add(listener),
    removeListener: (listener: () => void) => void listeners.delete(listener),
    dispatchEvent: () => true,
  })) as unknown as typeof window.matchMedia;
  return {
    set(next: boolean) {
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

async function frames(count = 3) {
  for (let i = 0; i < count; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
}

function signInTokens() {
  const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  return { accessToken: `header.${payload}.signature`, refreshToken: "fixture", expiresAt: Date.now() + 900_000 };
}

function threadFixture(): { summary: ThreadSummary; detail: ThreadDetail } {
  const target = { purposeId: "hero-cta", recordKey: null, clues: { tagName: "button", role: null, label: "Publish", path: "main:1/button:1" } };
  const anchor: Anchor = {
    screen: "pilot",
    viewState: {},
    scope: "shared",
    target,
    evidence: {
      url: "https://prototype.example/pilot",
      capturedAt: 1,
      revision: null,
      persona: null,
      viewport: { width: 1280, height: 800 },
      marker: { x: 800, y: 120, width: 120, height: 36 },
      userAgent: "Browser",
    },
  };
  return {
    summary: {
      _id: "thread-1",
      status: "open",
      anchor,
      location: null,
      tags: [],
      createdAt: 1,
      lastMessageAt: 1,
      messageCount: 1,
      unread: false,
      preview: { body: "Check button spacing", authorName: "Dana", authorImageUrl: null },
    },
    detail: {
      _id: "thread-1",
      status: "open",
      anchor,
      tags: [],
      capture: { status: "failed", failureReason: "None" },
      createdAt: 1,
      lastMessageAt: 1,
      messageCount: 1,
      projectId: "project",
      statusChangedByName: null,
      reattachedByName: null,
      readState: { lastReadAt: 1, manualUnread: false },
      messages: [
        {
          _id: "msg-1",
          body: "Check button spacing",
          createdAt: 1,
          editedAt: null,
          revision: null,
          author: { name: "Dana", imageUrl: null },
          isMine: true,
          reactions: [],
          mentions: [],
        },
      ],
    },
  };
}

interface MountOptions {
  props?: Partial<CritiqsProps>;
  sidebarOpen?: boolean;
  page?: PageLink;
  review?: ReviewSurface;
  hidden?: boolean;
  threads?: ThreadSummary[];
  thread?: ThreadDetail;
  mockups?: boolean;
  mockupPlace?: MockupPlace;
}

async function mountApp(options: MountOptions = {}) {
  localStorage.setItem(`critiqs:session:${SIGN_IN}`, JSON.stringify(signInTokens()));
  if (options.sidebarOpen !== undefined) localStorage.setItem("critiqs:sidebar-open", JSON.stringify(options.sidebarOpen));
  const attached = attachHost(document.body);
  host = attached.host;
  root = createRoot(attached.container);
  const session = new Session(SIGN_IN, localStorage, async () => new Response(null, { status: 204 }));
  const deployment = {
    backendUrl: "https://backend.convex.cloud",
    siteUrl: "https://backend.convex.site",
    signInUrl: SIGN_IN,
    transport: "convex" as const,
    signIn: null,
    mockups: options.mockups ?? true,
  };
  const backend: FakeBackend = {
    project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
    threads: options.threads ?? [],
    thread: options.thread,
    mockups: { list: [] },
  };
  const transport = fakeTransport(backend);

  const render = async (next: MountOptions = options) => {
    const props: CritiqsProps = { projectId: "project", getContext: () => ({ screen: "pilot" }), ...next.props };
    await act(async () =>
      root!.render(
        <TransportContext.Provider value={transport}>
          <App
            props={props}
            deployment={deployment}
            session={session}
            host={attached.host}
            shadow={attached.shadow}
            page={next.page}
            mockups={next.mockupPlace}
            review={next.review}
            hidden={next.hidden}
          />
        </TransportContext.Provider>,
      ),
    );
    await frames();
  };

  await render(options);
  return {
    shadow: attached.shadow,
    host: attached.host,
    rerender: render,
    unmount: async () => {
      await act(async () => root?.unmount());
      root = null;
    },
  };
}

beforeEach(() => {
  setViewport(1280, 800);
  setSidebarWidth(SIDEBAR_WIDTH);
  localStorage.clear();
  mockReducedMotion(false);
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute(SIDEBAR_OPEN_ATTR);
  document.body.innerHTML = "";
  document.head.innerHTML = "";
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  localStorage.clear();
  setViewport(originalWidth, originalHeight);
  window.matchMedia = originalMatchMedia;
  Element.prototype.getAnimations = originalGetAnimations;
  globalThis.fetch = originalFetch;
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute(SIDEBAR_OPEN_ATTR);
  document.body.innerHTML = "";
  document.head.innerHTML = "";
});

test("shouldPushViewport enforces >= 1024px viewport and >= 640px remaining host width", () => {
  expect(PUSH_MIN_VIEWPORT_WIDTH).toBe(1024);
  expect(PUSH_MIN_HOST_WIDTH).toBe(640);
  expect(shouldPushViewport(1280, 360)).toBe(true);
  expect(shouldPushViewport(1024, 360)).toBe(true);
  expect(shouldPushViewport(1024, 384)).toBe(true);
  expect(shouldPushViewport(1024, 385)).toBe(false);
  expect(shouldPushViewport(1023, 360)).toBe(false);
  expect(shouldPushViewport(768, 360)).toBe(false);
});

test("desktop push is on by default, exposes CSS var/attribute, animates open/close, and cleans up on close and unmount", async () => {
  const { shadow, unmount } = await mountApp({ sidebarOpen: false });
  const html = document.documentElement;

  // Closed: no push, CSS var is 0px, attribute absent.
  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
  expect(activeViewportPushWidth()).toBe(0);

  // Open sidebar via toolbar button.
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Project"]')!.click());
  await frames();

  expect(html.style.boxSizing).toBe("border-box");
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.style.transition).toBe(`padding-right ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_MOTION_EASING}`);
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);
  expect(activeViewportPushWidth()).toBe(SIDEBAR_WIDTH);
  expect(shadow.querySelector("aside.sidebar.animated")).not.toBeNull();

  // Close sidebar: restores original styles and clears attribute.
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Close sidebar"]')!.click());
  await frames();

  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.style.transition).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
  expect(activeViewportPushWidth()).toBe(0);

  // Unmount removes the CSS variable too.
  await unmount();
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("");
});

test("preserves and restores pre-existing inline and stylesheet <html> padding-right, box-sizing, and transition", async () => {
  const html = document.documentElement;
  html.style.paddingRight = "16px";
  html.style.boxSizing = "content-box";
  html.style.transition = "background-color 250ms ease";

  const { shadow } = await mountApp({ sidebarOpen: true });

  expect(html.style.boxSizing).toBe("border-box");
  expect(html.style.paddingRight).toBe(`${16 + SIDEBAR_WIDTH}px`);
  expect(html.style.transition).toBe(`background-color 250ms ease, padding-right ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_MOTION_EASING}`);

  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Close sidebar"]')!.click());
  await frames();

  expect(html.style.paddingRight).toBe("16px");
  expect(html.style.boxSizing).toBe("content-box");
  expect(html.style.transition).toBe("background-color 250ms ease");
});

test("preserves non-px inline padding-right using calc() and stylesheet computed padding-right", async () => {
  const html = document.documentElement;
  html.style.paddingRight = "1rem";
  const first = await mountApp({ sidebarOpen: true });
  expect(html.style.paddingRight).toBe(`calc(1rem + ${SIDEBAR_WIDTH}px)`);
  await first.unmount();
  expect(html.style.paddingRight).toBe("1rem");

  // Stylesheet padding-right (no inline padding-right).
  html.removeAttribute("style");
  const styleTag = document.createElement("style");
  styleTag.textContent = "html { padding-right: 24px; }";
  document.head.appendChild(styleTag);

  const second = await mountApp({ sidebarOpen: true });
  expect(html.style.paddingRight).toBe(`${24 + SIDEBAR_WIDTH}px`);
  await second.unmount();
  expect(html.style.paddingRight).toBe("");
});

test("ignores Chromium's default computed transition shorthand ('all' with 0s duration) so drag has zero transition", async () => {
  const originalGetComputedStyle = window.getComputedStyle;
  window.getComputedStyle = ((element: Element, pseudo?: string | null) => {
    const computed = originalGetComputedStyle(element, pseudo);
    if (element !== document.documentElement) return computed;
    return new Proxy(computed, {
      get(target, prop, receiver) {
        if (prop === "transition") return "all";
        if (prop === "transitionDuration") return "0s";
        if (prop === "transitionDelay") return "0s";
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }) as typeof window.getComputedStyle;

  try {
    const html = document.documentElement;
    const { shadow } = await mountApp({ sidebarOpen: true });
    expect(html.style.transition).toBe(`padding-right ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_MOTION_EASING}`);

    const handle = shadow.querySelector<HTMLElement>(".sidebar-resize")!;
    await act(async () => {
      handle.dispatchEvent(new PointerEvent("pointerdown", { button: 0, isPrimary: true, pointerId: 1, clientX: 920, bubbles: true }));
    });
    expect(html.style.transition).toBe("");
    await act(async () => {
      window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, bubbles: true }));
    });
    expect(html.style.transition).toBe(`padding-right ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_MOTION_EASING}`);
  } finally {
    window.getComputedStyle = originalGetComputedStyle;
  }
});

test("keeps transition and sidebar mounted until running close animations settle, and cancels cleanly if reopened mid-close", async () => {
  let resolveHtml!: () => void;
  let resolveSidebar!: () => void;
  const htmlDone = new Promise<void>((resolve) => (resolveHtml = resolve));
  const sidebarDone = new Promise<void>((resolve) => (resolveSidebar = resolve));
  let htmlRunning = true;
  let sidebarRunning = true;

  Element.prototype.getAnimations = function (this: Element) {
    if (this === document.documentElement && htmlRunning) {
      return [{ playState: "running", transitionProperty: "padding-right", finished: htmlDone } as unknown as Animation];
    }
    if (this.classList.contains("sidebar") && sidebarRunning) {
      return [{ playState: "running", transitionProperty: "transform", finished: sidebarDone } as unknown as Animation];
    }
    return [];
  };

  const html = document.documentElement;
  html.style.transition = "color 150ms linear";
  const { shadow } = await mountApp({ sidebarOpen: true });

  // Close: padding-right resets immediately so CSS transitions back, while box-sizing/transition and offscreen sidebar wait for animation end.
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Close sidebar"]')!.click());
  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("border-box");
  expect(html.style.transition).toBe(`color 150ms linear, padding-right ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_MOTION_EASING}`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  const closingAside = shadow.querySelector("aside.sidebar.animated.offscreen");
  expect(closingAside).not.toBeNull();
  expect(closingAside?.getAttribute("aria-hidden")).toBe("true");
  expect(closingAside?.hasAttribute("inert")).toBe(true);

  // Reopen mid-close before animations finish: stays open, clears inert, and keeps original snapshot!
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Project"]')!.click());
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(shadow.querySelector("aside.sidebar.animated.offscreen")).toBeNull();
  expect(shadow.querySelector("aside.sidebar.animated")?.hasAttribute("inert")).toBe(false);

  // Close again and let both animations finish.
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Close sidebar"]')!.click());
  expect(shadow.querySelector("aside.sidebar.animated.offscreen")).not.toBeNull();

  htmlRunning = false;
  sidebarRunning = false;
  resolveHtml();
  resolveSidebar();
  await act(async () => Promise.all([htmlDone, sidebarDone]));
  await frames(2);

  expect(html.style.boxSizing).toBe("");
  expect(html.style.transition).toBe("color 150ms linear");
  expect(shadow.querySelector("aside.sidebar")).toBeNull();
});

test("cancels still-running close transitions on fallback timeout and immediate teardown so re-opening does not double padding-right", async () => {
  const originalGetComputedStyle = window.getComputedStyle;
  let activeAnim: {
    playState: AnimationPlayState;
    transitionProperty: string;
    finished: Promise<void>;
    cancel: () => void;
    cancelCalls: number;
  } | null = null;

  const startStuckCloseAnimation = () => {
    let rejectFinished!: (reason?: unknown) => void;
    const finished = new Promise<void>((_resolve, reject) => {
      rejectFinished = reject;
    });
    // Prevent unhandled rejection noise if the runtime does not attach a handler immediately.
    finished.catch(() => undefined);
    const anim = {
      playState: "running" as AnimationPlayState,
      transitionProperty: "padding-right",
      finished,
      cancelCalls: 0,
      cancel() {
        anim.cancelCalls += 1;
        anim.playState = "idle";
        rejectFinished(new DOMException("Animation cancelled", "AbortError"));
      },
    };
    activeAnim = anim;
    return anim;
  };

  Element.prototype.getAnimations = function (this: Element) {
    if (this === document.documentElement && activeAnim !== null && activeAnim.playState === "running") {
      return [activeAnim as unknown as Animation];
    }
    return [];
  };

  window.getComputedStyle = ((element: Element, pseudo?: string | null) => {
    const computed = originalGetComputedStyle(element, pseudo);
    if (element !== document.documentElement) return computed;
    return new Proxy(computed, {
      get(target, prop, receiver) {
        if (prop === "paddingRight" && activeAnim?.playState === "running") {
          return `${SIDEBAR_WIDTH}px`;
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }) as typeof window.getComputedStyle;

  try {
    const html = document.documentElement;
    const { shadow, rerender } = await mountApp({ sidebarOpen: true });
    expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);

    // 1. Slow/unresolved close transition hits the fallback timer.
    const timedOutAnim = startStuckCloseAnimation();
    await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Close sidebar"]')!.click());
    expect(html.style.paddingRight).toBe("");
    expect(html.style.boxSizing).toBe("border-box");

    // Past the old 240ms timeout, still within the 500ms fallback window: must not snap prematurely.
    await act(async () => new Promise((resolve) => setTimeout(resolve, SIDEBAR_MOTION_MS + 70)));
    expect(timedOutAnim.cancelCalls).toBe(0);
    expect(html.style.boxSizing).toBe("border-box");

    // Past the 500ms fallback timer: cancels the running animation and restores styles.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 350)));
    expect(timedOutAnim.cancelCalls).toBe(1);
    expect(timedOutAnim.playState).toBe("idle");
    expect(html.style.boxSizing).toBe("");
    expect(html.style.transition).toBe("");

    // Re-opening right afterward reads base 0px and sets 360px (not 720px).
    await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Project"]')!.click());
    await frames();
    expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);

    // 2. Immediate teardown mid-close (sidebarLayout="overlay" followed by Cmd/Ctrl+\ hide) also cancels the running transition.
    const teardownAnim = startStuckCloseAnimation();
    await rerender({ sidebarOpen: true, props: { sidebarLayout: "overlay" } });
    expect(html.style.paddingRight).toBe("");
    expect(html.style.boxSizing).toBe("border-box");
    expect(teardownAnim.cancelCalls).toBe(0);

    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", ctrlKey: true, bubbles: true })));
    await frames();
    expect(teardownAnim.cancelCalls).toBe(1);
    expect(teardownAnim.playState).toBe("idle");
    expect(html.style.boxSizing).toBe("");
    expect(html.style.transition).toBe("");

    // Returning to push + visible reads base 0px and sets 360px (not 720px).
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", ctrlKey: true, bubbles: true })));
    await rerender({ sidebarOpen: true, props: { sidebarLayout: "push" } });
    expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  } finally {
    window.getComputedStyle = originalGetComputedStyle;
  }
});

test("SidebarResizer disables padding-right transition while dragging for 1:1 tracking and falls back below 640px host width", async () => {
  setViewport(1100, 800);
  const html = document.documentElement;
  const { shadow } = await mountApp({ sidebarOpen: true });

  expect(html.style.paddingRight).toBe("360px");
  expect(html.style.transition).toContain("padding-right");

  const handle = shadow.querySelector<HTMLElement>(".sidebar-resize")!;
  await act(async () => {
    handle.dispatchEvent(new PointerEvent("pointerdown", { button: 0, isPrimary: true, pointerId: 1, clientX: 740, bubbles: true }));
  });
  // During drag: transition disabled so width updates are 1:1 with zero lag.
  expect(html.style.transition).toBe("");

  // Drag wider to 420px (remaining 680px >= 640px): still pushing live.
  await act(async () => {
    handle.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 1100 - 420, bubbles: true }));
  });
  expect(html.style.paddingRight).toBe("420px");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("420px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);
  expect(html.style.transition).toBe("");

  // Drag past threshold to 500px (remaining 600px < 640px): automatic overlay fallback.
  await act(async () => {
    handle.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 1100 - 500, bubbles: true }));
  });
  expect(html.style.paddingRight).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  // Drag back to 400px (remaining 700px >= 640px): push re-engages 1:1.
  await act(async () => {
    handle.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 1100 - 400, bubbles: true }));
  });
  expect(html.style.paddingRight).toBe("400px");
  expect(html.style.transition).toBe("");

  // Release pointer: smooth transition is restored.
  await act(async () => {
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, bubbles: true }));
  });
  expect(html.style.paddingRight).toBe("400px");
  expect(html.style.transition).toBe(`padding-right ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_MOTION_EASING}`);
});

test("honors prefers-reduced-motion: reduce (no padding-right transition, immediate close)", async () => {
  mockReducedMotion(true);
  const html = document.documentElement;
  const { shadow } = await mountApp({ sidebarOpen: true });

  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.style.transition).toBe("");

  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Close sidebar"]')!.click());
  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.style.transition).toBe("");
  expect(shadow.querySelector("aside.sidebar")).toBeNull();
});

test("narrow viewport falls back to overlay automatically and handles live window resize across threshold", async () => {
  setViewport(900, 800);
  const html = document.documentElement;
  await mountApp({ sidebarOpen: true });

  expect(html.style.paddingRight).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  // Resize up to desktop width: push engages.
  await act(async () => setViewport(1280, 800));
  await frames(2);
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);

  // Resize below 1024px: falls back to overlay and restores <html>.
  await act(async () => setViewport(1000, 800));
  await frames(2);
  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
});

test('sidebarLayout="overlay" opts out of pushing and updates dynamically', async () => {
  const html = document.documentElement;
  const { rerender } = await mountApp({ sidebarOpen: true, props: { sidebarLayout: "overlay" } });

  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  // Switch dynamically to push.
  await rerender({ sidebarOpen: true, props: { sidebarLayout: "push" } });
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);

  // Switch back to overlay: restores <html>.
  await rerender({ sidebarOpen: true, props: { sidebarLayout: "overlay" } });
  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
});

test("excluded surfaces and modes leave <html> untouched or cleanly restored: InReviewPage, extension (!overPage), hidden, and destroy()", async () => {
  const html = document.documentElement;

  // 1. InReviewPage (`review` surface): completely untouched.
  const reviewPage = scriptedPage({ display: async () => pageState("page-a", 1), measure: measured });
  const reviewLink = new PageLink(reviewPage.endpoint, { initial: pageState("page-a", 1), element: () => null, occurrence: () => ({ ref: "e1" as never, recordKey: null }) });
  const reviewSurface: ReviewSurface = {
    mode: "comment",
    onModeChange: () => undefined,
    ensureReviewer: async () => true,
    signOut: () => undefined,
    panel: { layout: "side", open: true, onOpenChange: () => undefined },
  };
  const r1 = await mountApp({ sidebarOpen: true, page: reviewLink, review: reviewSurface });
  expect(html.style.paddingRight).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
  expect(r1.shadow.querySelector("aside.sidebar.animated")).toBeNull();
  await r1.unmount();

  // 2. Chrome extension side panel (`!page.overPage`, no `element` callback): completely untouched.
  const extPage = scriptedPage({ display: async () => pageState("page-b", 1), measure: measured });
  const extLink = new PageLink(extPage.endpoint, { initial: pageState("page-b", 1) });
  expect(extLink.overPage).toBe(false);
  const r2 = await mountApp({ sidebarOpen: true, page: extLink });
  expect(html.style.paddingRight).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
  await r2.unmount();

  // 3. Cmd/Ctrl+\ hide cleanly tears down push and restores when shown again.
  const r3 = await mountApp({ sidebarOpen: true, mockups: true });
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);

  // Hide with Cmd/Ctrl+\: immediately tears down push.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", ctrlKey: true, bubbles: true })));
  await frames();
  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  // Show again with Cmd/Ctrl+\: push resumes.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", ctrlKey: true, bubbles: true })));
  await frames();
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  await r3.unmount();

  // 4. mountCritiqs().destroy() cleanly restores <html> styles and removes CSS var/attr.
  const BACKEND = "http://localhost:9998/critiqs";
  const PROJECT = "js71q5kzssedhq0rp6myv7zdf58gbb1t";
  localStorage.setItem("critiqs:sidebar-open", "true");
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/critiqs/config")) return Response.json({ protocol: 5, transport: "http", signIn: "host", signInUrl: BACKEND });
    if (url.includes("/critiqs/health")) return Response.json({ protocol: 5, signIn: "host", project: "found" });
    if (url.endsWith("/me")) return Response.json({ reviewer: null });
    if (url.endsWith("/changes")) return Response.json({ version: 1 });
    return Response.json({ error: { code: "not-found", message: "Unknown" } }, { status: 404 });
  }) as typeof fetch;

  const instance = mountCritiqs({ backend: BACKEND, projectId: PROJECT });
  for (let waited = 0; !html.hasAttribute(SIDEBAR_OPEN_ATTR) && waited < 2000; waited += 25) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 25)));
  }
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);

  instance.destroy();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
});

test("Pins, Picker, Composer, and ThreadWindow recalculate cleanly as viewport push shifts target elements across open, resize, and close", async () => {
  const { summary, detail } = threadFixture();
  const target = document.createElement("button");
  target.setAttribute("data-critiqs-id", "hero-cta");
  target.textContent = "Publish";
  document.body.appendChild(target);

  // Simulate a right-aligned target in the host layout that shifts left when `<html>` has padding-right.
  const targetRect = () => {
    const pushed = Number.parseFloat(document.documentElement.style.paddingRight) || 0;
    const hostWidth = window.innerWidth - pushed;
    const width = 120;
    const x = hostWidth - width - 40;
    return new DOMRect(x, 120, width, 36);
  };
  target.getBoundingClientRect = targetRect;
  target.getClientRects = () => [targetRect()] as unknown as DOMRectList;

  const { shadow } = await mountApp({ sidebarOpen: false, threads: [summary], thread: detail });

  // Closed (1280px host): target right edge is 1240, pin sits at 1240.
  const pin = () => shadow.querySelector<HTMLButtonElement>(".pin")!;
  expect(Number.parseFloat(pin().style.left)).toBe(1240);

  // Open thread window beside pin.
  await act(async () => pin().click());
  await frames();
  const threadWin = () => shadow.querySelector<HTMLElement>(".thread-window")!;
  expect(threadWin()).not.toBeNull();
  const closedThreadLeft = Number.parseFloat(threadWin().style.left);

  // Open sidebar (push = 360px -> hostWidth = 920px -> target right edge = 880px):
  // Pin and thread window both shift left to follow the pushed target and stay left of the sidebar!
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Project"]')!.click());
  await frames(4);
  expect(Number.parseFloat(pin().style.left)).toBe(880);
  const openThreadLeft = Number.parseFloat(threadWin().style.left);
  expect(openThreadLeft).toBeLessThan(closedThreadLeft);
  expect(openThreadLeft + 340).toBeLessThanOrEqual(1280 - SIDEBAR_WIDTH);

  // Resize sidebar wider to 460px (hostWidth = 820px -> target right edge = 780px):
  await act(async () => setSidebarWidth(460));
  await frames(4);
  expect(Number.parseFloat(pin().style.left)).toBe(780);
  expect(Number.parseFloat(threadWin().style.left) + 340).toBeLessThanOrEqual(1280 - 460);

  // Enter Comment mode and verify Picker hint centers inside the pushed host area (820px -> left: 410px).
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!.click());
  await frames(3);
  const hint = shadow.querySelector<HTMLElement>(".mode-hint")!;
  expect(hint.style.left).toBe("410px");

  // Pick the target and verify Composer positions within the pushed host area (rightEdge = 820).
  const originalElementFromPoint = document.elementFromPoint;
  document.elementFromPoint = () => target;
  try {
    await act(async () => {
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 700, clientY: 135 }));
    });
    await frames(3);
  } finally {
    document.elementFromPoint = originalElementFromPoint;
  }
  const composer = shadow.querySelector<HTMLElement>('form.popover[aria-label="New comment"]')!;
  expect(composer).not.toBeNull();
  expect(Number.parseFloat(composer.style.left) + 320).toBeLessThanOrEqual(820);

  // Close sidebar: target moves back to 1240 and pin follows cleanly!
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Close sidebar"]')!.click());
  await frames(4);
  expect(Number.parseFloat(pin().style.left)).toBe(1240);
});

test("Cmd/Ctrl+Shift+\\ toggles viewport push independently while toolbar retains state, and Cmd/Ctrl+\\ tears down and restores cleanly", async () => {
  setViewport(1280, 800);
  const html = document.documentElement;
  const { shadow } = await mountApp({ sidebarOpen: true });
  const toolbar = () => shadow.querySelector<HTMLElement>('[role="toolbar"]')!;

  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);
  expect(toolbar().hidden).toBe(false);

  // Cmd/Ctrl+Shift+\ closes side panel -> tears down viewport push while toolbar stays visible.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "|", code: "Backslash", metaKey: true, shiftKey: true, bubbles: true })));
  await frames();
  expect(html.style.paddingRight).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
  expect(toolbar().hidden).toBe(false);

  // Cmd/Ctrl+Shift+\ reopens side panel -> restores viewport push while toolbar stays visible.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true, bubbles: true })));
  await frames();
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);
  expect(toolbar().hidden).toBe(false);

  // Cmd/Ctrl+\ hides everything -> immediately tears down push.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", ctrlKey: true, bubbles: true })));
  await frames();
  expect(html.style.paddingRight).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  // Cmd/Ctrl+Shift+\ from all-hidden -> shows only side panel and activates viewport push while toolbar stays hidden.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "|", code: "Backslash", metaKey: true, shiftKey: true, bubbles: true })));
  await frames();
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);
  expect(toolbar().hidden).toBe(true);

  // Cmd/Ctrl+\ from panel-only -> hides everything and tears down push; next Cmd/Ctrl+\ restores both toolbar and push.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", ctrlKey: true, bubbles: true })));
  await frames();
  expect(html.style.paddingRight).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", ctrlKey: true, bubbles: true })));
  await frames();
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);
  expect(toolbar().hidden).toBe(false);
});

test("Mockup mode pushes both its canvas and <html> on desktop, toggles cleanly on panel open/close, and cleans up across mode switches without double-push", async () => {
  setViewport(1280, 800);
  const html = document.documentElement;
  const { shadow } = await mountApp({ sidebarOpen: false, mockups: true });
  const canvas = () => shadow.querySelector<HTMLElement>('[data-testid="mockup-canvas"]');
  const mockupPanel = () => shadow.querySelector<HTMLElement>('aside[aria-label="Mockup"]:not([hidden])');

  // Start in Browse mode with sidebar closed: no push.
  expect(html.style.paddingRight).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  // Enter Mockup mode (M): Mockup panel opens -> both canvas and <html> push by SIDEBAR_WIDTH.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true })));
  await frames();
  expect(mockupPanel()).not.toBeNull();
  expect(canvas()?.style.right).toBe(`${SIDEBAR_WIDTH}px`);
  expect(canvas()?.classList.contains("animated")).toBe(true);
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.style.boxSizing).toBe("border-box");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);

  // Close Mockup panel (Escape): both canvas and <html> restore to 0px while Mockup mode stays active.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await frames();
  expect(mockupPanel()).toBeNull();
  expect(canvas()?.style.right).toBe("0px");
  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  // Reopen Mockup panel via toolbar button: push re-engages without doubling.
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Mockup"]')!.click());
  await frames();
  expect(mockupPanel()).not.toBeNull();
  expect(canvas()?.style.right).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);

  // Leave Mockup mode (V) while regular sidebar is still closed: <html> cleanly restores to "".
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true })));
  await frames();
  expect(canvas()).toBeNull();
  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("0px");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  // Open Comment mode + Comments sidebar -> switch to Mockup mode -> switch back to Comment mode:
  // single 360px push throughout, never doubled to 720px, and fully restored on close.
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!.click());
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Comments"]')!.click());
  await frames();
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);

  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Mockup mode"]')!.click());
  await frames();
  expect(canvas()?.style.right).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe(`${SIDEBAR_WIDTH}px`);

  // Close Mockup panel inside Mockup mode, then return to Comment mode (whose sidebar is still open):
  // push turns off while Mockup panel is closed, and re-engages cleanly at 360px on return to Comment mode.
  await act(async () => mockupPanel()!.querySelector<HTMLButtonElement>('button[aria-label="Close sidebar"]')!.click());
  await frames();
  expect(canvas()?.style.right).toBe("0px");
  expect(html.style.paddingRight).toBe("");

  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!.click());
  await frames();
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(true);

  // Close Comment sidebar: <html> is completely clean.
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Close sidebar"]')!.click());
  await frames();
  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
});

test("Mockup mode follows SidebarResizer drag 1:1, respects sidebarLayout='overlay' and narrow viewports, and handles Cmd/Ctrl+Shift+\\ and Cmd/Ctrl+\\", async () => {
  setViewport(1100, 800);
  const html = document.documentElement;
  const { shadow, rerender } = await mountApp({ sidebarOpen: false, mockups: true });
  const canvas = () => shadow.querySelector<HTMLElement>('[data-testid="mockup-canvas"]')!;
  const mockupPanel = () => shadow.querySelector<HTMLElement>('aside[aria-label="Mockup"]:not([hidden])');

  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true })));
  await frames();
  expect(canvas().style.right).toBe("360px");
  expect(canvas().classList.contains("animated")).toBe(true);
  expect(html.style.paddingRight).toBe("360px");

  // Drag SidebarResizer wider to 420px (remaining 680px >= 640px): transition disabled for 1:1 tracking.
  const handle = mockupPanel()!.querySelector<HTMLElement>(".sidebar-resize")!;
  await act(async () => {
    handle.dispatchEvent(new PointerEvent("pointerdown", { button: 0, isPrimary: true, pointerId: 1, clientX: 740, bubbles: true }));
  });
  expect(canvas().classList.contains("animated")).toBe(false);
  expect(html.style.transition).toBe("");

  await act(async () => {
    handle.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 1100 - 420, bubbles: true }));
  });
  expect(canvas().style.right).toBe("420px");
  expect(html.style.paddingRight).toBe("420px");

  // Drag past threshold to 500px (remaining 600px < 640px): both canvas and <html> fall back to overlay.
  await act(async () => {
    handle.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 1100 - 500, bubbles: true }));
  });
  expect(canvas().style.right).toBe("");
  expect(html.style.paddingRight).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  // Drag back to 400px (remaining 700px >= 640px) and release: push re-engages and transitions return.
  await act(async () => {
    handle.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 1100 - 400, bubbles: true }));
  });
  expect(canvas().style.right).toBe("400px");
  expect(html.style.paddingRight).toBe("400px");

  await act(async () => {
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, bubbles: true }));
  });
  expect(canvas().classList.contains("animated")).toBe(true);
  expect(html.style.transition).toBe(`padding-right ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_MOTION_EASING}`);

  // Narrow viewport (< 1024px): automatic overlay fallback; resizing back up re-engages push.
  await act(async () => setViewport(900, 800));
  await frames(2);
  expect(canvas().style.right).toBe("0px");
  expect(html.style.paddingRight).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  await act(async () => setViewport(1280, 800));
  await frames(2);
  expect(canvas().style.right).toBe("400px");
  expect(html.style.paddingRight).toBe("400px");

  // sidebarLayout="overlay" disables pushing for both canvas and <html> in Mockup mode; switching back re-engages.
  await rerender({ sidebarOpen: false, mockups: true, props: { sidebarLayout: "overlay" } });
  expect(canvas().style.right).toBe("0px");
  expect(html.style.paddingRight).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  await rerender({ sidebarOpen: false, mockups: true, props: { sidebarLayout: "push" } });
  expect(canvas().style.right).toBe("400px");
  expect(html.style.paddingRight).toBe("400px");

  // Cmd/Ctrl+Shift+\ toggles Mockup side panel & push; Cmd/Ctrl+\ hides and immediately tears down push.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "|", code: "Backslash", metaKey: true, shiftKey: true, bubbles: true })));
  await frames();
  expect(mockupPanel()).toBeNull();
  expect(canvas().style.right).toBe("0px");
  expect(html.style.paddingRight).toBe("");

  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true, bubbles: true })));
  await frames();
  expect(mockupPanel()).not.toBeNull();
  expect(canvas().style.right).toBe("400px");
  expect(html.style.paddingRight).toBe("400px");

  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", ctrlKey: true, bubbles: true })));
  await frames();
  expect(html.style.paddingRight).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);

  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "\\", code: "Backslash", ctrlKey: true, bubbles: true })));
  await frames();
  expect(canvas().style.right).toBe("400px");
  expect(html.style.paddingRight).toBe("400px");
});

test("Mockup panel animates close cleanly when transitions run and cancels cleanly if reopened mid-close", async () => {
  let resolvePanel!: () => void;
  const panelDone = new Promise<void>((resolve) => (resolvePanel = resolve));
  let panelRunning = true;

  Element.prototype.getAnimations = function (this: Element) {
    if (this.classList.contains("mockup-panel") && panelRunning) {
      return [{ playState: "running", transitionProperty: "transform", finished: panelDone } as unknown as Animation];
    }
    return [];
  };

  const { shadow } = await mountApp({ sidebarOpen: false, mockups: true });
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true })));
  await frames();

  // Close Mockup panel: stays mounted offscreen & inert until transform transition settles.
  await act(async () => shadow.querySelector<HTMLButtonElement>('aside[aria-label="Mockup"]:not([hidden]) button[aria-label="Close sidebar"]')!.click());
  const closing = shadow.querySelector<HTMLElement>("aside.sidebar.mockup-panel.animated.offscreen:not([hidden])");
  expect(closing).not.toBeNull();
  expect(closing?.getAttribute("aria-hidden")).toBe("true");
  expect(closing?.hasAttribute("inert")).toBe(true);

  // Reopen mid-close: clears offscreen and inert without losing panel.
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Mockup"]')!.click());
  expect(shadow.querySelector("aside.sidebar.mockup-panel.animated.offscreen:not([hidden])")).toBeNull();
  expect(shadow.querySelector('aside[aria-label="Mockup"]:not([hidden])')?.hasAttribute("inert")).toBe(false);

  // Close again and let animation settle -> unmounts.
  await act(async () => shadow.querySelector<HTMLButtonElement>('aside[aria-label="Mockup"]:not([hidden]) button[aria-label="Close sidebar"]')!.click());
  expect(shadow.querySelector("aside.sidebar.mockup-panel.animated.offscreen:not([hidden])")).not.toBeNull();
  panelRunning = false;
  resolvePanel();
  await act(async () => panelDone);
  await frames(2);
  expect(shadow.querySelector('aside[aria-label="Mockup"]:not([hidden])')).toBeNull();
});

test("standalone Mockup window (!overPage) pushes its canvas beside the panel while leaving <html> untouched", async () => {
  setViewport(1280, 800);
  const html = document.documentElement;
  const extPage = scriptedPage({ display: async () => pageState("page-b", 1), measure: measured });
  const extLink = new PageLink(extPage.endpoint, { initial: pageState("page-b", 1) });
  expect(extLink.overPage).toBe(false);

  const { shadow } = await mountApp({
    sidebarOpen: false,
    page: extLink,
    mockups: true,
    mockupPlace: { kind: "window", request: null, leave: () => undefined },
  });

  const canvas = shadow.querySelector<HTMLElement>('[data-testid="mockup-canvas"]')!;
  expect(canvas.style.right).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.style.paddingRight).toBe("");
  expect(html.style.getPropertyValue(SIDEBAR_WIDTH_VAR)).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
});

test("leaving Mockup mode with regular sidebar closed snaps <html> immediately (no blank strip) without disabling future sidebar animations", async () => {
  setViewport(1280, 800);
  const html = document.documentElement;
  let cancelCalls = 0;
  let htmlRunning = false;
  Element.prototype.getAnimations = function (this: Element) {
    if (this === html && htmlRunning) {
      return [
        {
          playState: "running",
          transitionProperty: "padding-right",
          finished: new Promise<void>(() => {}),
          cancel: () => {
            cancelCalls += 1;
            htmlRunning = false;
          },
        } as unknown as Animation,
      ];
    }
    return [];
  };

  const { shadow } = await mountApp({ sidebarOpen: false, mockups: true });

  // Enter Mockup mode from closed sidebar: snaps <html> to 360px synchronously and arms transition.
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "m", bubbles: true })));
  await frames();
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.style.boxSizing).toBe("border-box");

  // Leave Mockup mode (V) while regular sidebar is closed: restores <html> immediately even if an animation exists.
  htmlRunning = true;
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "v", bubbles: true })));
  expect(html.style.paddingRight).toBe("");
  expect(html.style.boxSizing).toBe("");
  expect(html.style.transition).toBe("");
  expect(html.hasAttribute(SIDEBAR_OPEN_ATTR)).toBe(false);
  expect(cancelCalls).toBe(1);

  // Subsequent interactive open of the regular sidebar still animates normally (transition armed).
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Project"]')!.click());
  await frames();
  expect(html.style.paddingRight).toBe(`${SIDEBAR_WIDTH}px`);
  expect(html.style.transition).toBe(`padding-right ${SIDEBAR_MOTION_MS}ms ${SIDEBAR_MOTION_EASING}`);
});
