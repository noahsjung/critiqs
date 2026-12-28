import type { Anchor, ProjectInfo, ThreadDetail, ThreadSummary } from "@critiqs/core";
import { act, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/App.tsx";
import { attachHost } from "../src/connect.tsx";
import type { Deployment } from "../src/deployment.ts";
import type { CritiqsProps } from "../src/host.ts";
import { LocalAiProvider } from "../src/local-ai.tsx";
import { Session, type ReviewerSession } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

export const TEST_SIGN_IN_URL = "https://auth.example";
export const TEST_PROTOTYPE_URL = "https://prototype.example/pilot";

export const DEFAULT_PROJECT: ProjectInfo = {
  _id: "project",
  name: "Pilot",
  tags: [],
  createdAt: 1,
  reviewUrl: null,
  isOwner: true,
};

export interface SignedInReviewerSeed {
  sub?: string;
  name?: string;
  email?: string;
  refreshToken?: string;
}

export function setHappyDomUrl(url: string): void {
  (window as unknown as { happyDOM: { setURL(nextUrl: string): void } }).happyDOM.setURL(url);
}

export function createSignedInTokens(seed: SignedInReviewerSeed = {}) {
  const payload = btoa(
    JSON.stringify({
      ...(seed.sub === undefined ? { sub: "dana" } : { sub: seed.sub }),
      name: seed.name ?? "Dana",
      email: seed.email ?? "dana@example.com",
    }),
  );
  return {
    accessToken: `header.${payload}.signature`,
    refreshToken: seed.refreshToken ?? "fixture",
    expiresAt: Date.now() + 900_000,
  };
}

export function seedSignedInSession(signInUrl = TEST_SIGN_IN_URL, seed: SignedInReviewerSeed = {}): string {
  const key = `critiqs:session:${signInUrl}`;
  localStorage.setItem(key, JSON.stringify(createSignedInTokens(seed)));
  return key;
}

export function createTestSession(signInUrl = TEST_SIGN_IN_URL): Session {
  return new Session(signInUrl, localStorage, async () => new Response(null, { status: 204 }));
}

export function createTestDeployment(overrides: Partial<Deployment> = {}): Deployment {
  return {
    backendUrl: "https://backend.convex.cloud",
    siteUrl: "https://backend.convex.site",
    signInUrl: TEST_SIGN_IN_URL,
    transport: "convex",
    signIn: null,
    ...overrides,
  };
}

export async function flushFrames(count = 3, delayMs = 20): Promise<void> {
  for (let i = 0; i < count; i++) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, delayMs)));
  }
}

export async function setFieldValue(
  field: HTMLInputElement | HTMLTextAreaElement,
  value: string,
  options: { change?: boolean } = {},
): Promise<void> {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")!.set!;
  await act(async () => {
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    if (options.change) field.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

export function findButton(scope: ParentNode, text: string): HTMLButtonElement | null {
  return (
    [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.trim() === text || candidate.getAttribute("aria-label") === text,
    ) ?? null
  );
}

export interface AnchorFixtureOptions {
  url?: string;
  screen?: string;
  purposeId?: string;
  label?: string;
  revision?: string | null;
  viewport?: { width: number; height: number };
  marker?: Anchor["evidence"]["marker"];
  userAgent?: string | null;
}

export function createAnchorFixture(options: AnchorFixtureOptions = {}): Anchor {
  return {
    screen: options.screen ?? "pilot",
    viewState: {},
    scope: "shared",
    target: {
      purposeId: options.purposeId ?? "review",
      recordKey: null,
      clues: {
        tagName: "button",
        role: null,
        label: options.label ?? "Review",
        path: "main:1/button:1",
      },
    },
    evidence: {
      url: options.url ?? TEST_PROTOTYPE_URL,
      capturedAt: 1,
      revision: options.revision === undefined ? "v1" : options.revision,
      persona: null,
      viewport: options.viewport ?? { width: 800, height: 600 },
      marker: options.marker === undefined ? null : options.marker,
      userAgent: options.userAgent === undefined ? null : options.userAgent,
    },
  };
}

export function createThreadSummaryFixture(
  overrides: Partial<ThreadSummary> & { anchor?: Anchor } = {},
): ThreadSummary {
  const anchor = overrides.anchor ?? createAnchorFixture();
  return {
    _id: "thread",
    status: "open",
    anchor,
    location: null,
    tags: [],
    createdAt: 1,
    lastMessageAt: 1,
    messageCount: 1,
    unread: false,
    preview: { body: "Align the review button", authorName: "Dana", authorImageUrl: null },
    ...overrides,
  };
}

export function createThreadDetailFixture(
  overrides: Partial<ThreadDetail> & { anchor?: Anchor } = {},
): ThreadDetail {
  const anchor = overrides.anchor ?? createAnchorFixture();
  return {
    _id: "thread",
    status: "open",
    anchor,
    tags: [],
    capture: { status: "failed", failureReason: "Blocked." },
    createdAt: 1,
    lastMessageAt: 1,
    messageCount: 1,
    projectId: "project",
    statusChangedByName: null,
    reattachedByName: null,
    readState: { lastReadAt: 1, manualUnread: false },
    messages: [
      {
        _id: "message",
        body: "Align the review button",
        createdAt: 1,
        editedAt: null,
        revision: anchor.evidence.revision,
        author: { name: "Dana", imageUrl: null },
        isMine: false,
        reactions: [],
        mentions: [],
      },
    ],
    ...overrides,
  };
}

export type AppExtraProps = Omit<ComponentProps<typeof App>, "props" | "deployment" | "session" | "host" | "shadow">;

export interface MountAppOptions {
  backend: FakeBackend;
  url?: string | null;
  signedIn?: boolean | SignedInReviewerSeed;
  sidebarOpen?: boolean;
  session?: ReviewerSession;
  deployment?: Partial<Deployment>;
  props?: Partial<CritiqsProps>;
  /** Omit default `getContext` so Critiqs derives the screen from the URL path. */
  usePathScreen?: boolean;
  appProps?: AppExtraProps;
  mode?: "open" | "closed";
  /** Use `attachHost` instead of a bare `<critiqs-root>` element. Defaults to `false` unless `mode === "closed"`. */
  useAttachHost?: boolean;
  /** Runs after the host and shadow root are created, before the first React render. */
  onHostCreated?: (host: HTMLElement, shadow: ShadowRoot) => void;
  /** Number of animation/timer frames to settle after each render. Defaults to `3`; pass `0` to skip. */
  frames?: number;
  frameDelayMs?: number;
  /** Optional React key for `<App>` when forcing a fresh mount on rerender. */
  appKey?: number | string;
}

export interface MountedApp {
  host: HTMLElement;
  shadow: ShadowRoot;
  session: ReviewerSession;
  rerender: (next?: {
    backend?: FakeBackend;
    props?: Partial<CritiqsProps>;
    appProps?: AppExtraProps;
    appKey?: number | string;
    frames?: number;
  }) => Promise<void>;
  /** Unmounts the React root and removes the host element from the DOM. */
  unmount: () => Promise<void>;
  /** Renders an empty fragment into the existing root without removing the host, so `rerender` can draw anew. */
  clear: () => Promise<void>;
}

export interface PageButtonOptions {
  purposeId?: string;
  label?: string;
  rect?: DOMRect;
  extraElements?: HTMLElement[];
  /** Point `document.elementFromPoint` at the created button and restore it in `cleanup()`. */
  pickFromPoint?: boolean;
}

/**
 * Per-file state-isolated harness for React widget tests.
 * Keeps all roots, host elements, page elements, and `elementFromPoint` patches
 * scoped to this harness instance so parallel and shared-worker runs never leak.
 */
export function createAppHarness() {
  const initialUrl = window.location.href;
  const activeRoots = new Set<{ root: Root; element: HTMLElement }>();
  const trackedNodes = new Set<HTMLElement>();
  let urlChanged = false;
  let savedElementFromPoint: { original: typeof document.elementFromPoint } | null = null;

  const setUrl = (url: string) => {
    urlChanged = true;
    setHappyDomUrl(url);
  };

  const trackRoot = (root: Root, element: HTMLElement) => {
    const entry = { root, element };
    activeRoots.add(entry);
    return async () => {
      if (!activeRoots.delete(entry)) return;
      await act(async () => root.unmount());
      element.remove();
    };
  };

  const mount = async (options: MountAppOptions): Promise<MountedApp> => {
    if (options.url !== null) {
      setUrl(options.url ?? TEST_PROTOTYPE_URL);
    }

    const deployment = createTestDeployment(options.deployment);
    const signIn = options.signedIn ?? true;
    if (signIn !== false && options.session === undefined) {
      seedSignedInSession(deployment.signInUrl, typeof signIn === "object" ? signIn : {});
    }
    if (options.sidebarOpen !== undefined) {
      localStorage.setItem("critiqs:sidebar-open", JSON.stringify(options.sidebarOpen));
    }

    let host: HTMLElement;
    let shadow: ShadowRoot;
    let container: HTMLElement;
    if (options.useAttachHost || options.mode === "closed") {
      const attached = attachHost(document.body, options.mode === undefined ? undefined : { mode: options.mode });
      host = attached.host;
      shadow = attached.shadow;
      container = attached.container;
    } else {
      host = document.createElement("critiqs-root");
      document.body.append(host);
      shadow = host.attachShadow({ mode: "open" });
      container = document.createElement("div");
      shadow.append(container);
    }

    options.onHostCreated?.(host, shadow);
    const root = createRoot(container);
    const unmount = trackRoot(root, host);
    const session = options.session ?? createTestSession(deployment.signInUrl);
    const transport = fakeTransport(options.backend);
    const frameCount = options.frames ?? 3;
    const frameDelayMs = options.frameDelayMs ?? 20;

    let currentProps = options.props;
    let currentAppProps = options.appProps;
    let currentAppKey = options.appKey;
    let currentTransport = transport;

    const render = async (
      next?: {
        backend?: FakeBackend;
        props?: Partial<CritiqsProps>;
        appProps?: AppExtraProps;
        appKey?: number | string;
        frames?: number;
      },
    ) => {
      if (next?.backend !== undefined) currentTransport = fakeTransport(next.backend);
      if (next?.props !== undefined) currentProps = next.props;
      if (next?.appProps !== undefined) currentAppProps = next.appProps;
      if (next?.appKey !== undefined) currentAppKey = next.appKey;
      const critiqsProps: CritiqsProps = {
        projectId: "project",
        ...(options.usePathScreen ? {} : { getContext: () => ({ screen: "pilot" }) }),
        ...currentProps,
      };
      await act(async () =>
        root.render(
          <LocalAiProvider bridge={critiqsProps.localAi}>
            <TransportContext.Provider value={currentTransport}>
              <App
                key={currentAppKey}
                props={critiqsProps}
                deployment={deployment}
                session={session}
                host={host}
                shadow={shadow}
                {...currentAppProps}
              />
            </TransportContext.Provider>
          </LocalAiProvider>,
        ),
      );
      const waitCount = next?.frames ?? frameCount;
      if (waitCount > 0) await flushFrames(waitCount, frameDelayMs);
    };

    await render();
    return {
      host,
      shadow,
      session,
      rerender: render,
      unmount,
      clear: async () => {
        await act(async () => root.render(<></>));
      },
    };
  };

  const mountNode = async (
    node: ReactNode,
    options: { backend?: FakeBackend; frames?: number; frameDelayMs?: number } = {},
  ) => {
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    const unmount = trackRoot(root, container);
    const frameCount = options.frames ?? 0;
    const frameDelayMs = options.frameDelayMs ?? 10;

    const render = async (nextNode: ReactNode = node, nextBackend: FakeBackend | undefined = options.backend) => {
      await act(async () =>
        root.render(
          nextBackend === undefined ? (
            nextNode
          ) : (
            <TransportContext.Provider value={fakeTransport(nextBackend)}>{nextNode}</TransportContext.Provider>
          ),
        ),
      );
      if (frameCount > 0) await flushFrames(frameCount, frameDelayMs);
    };

    await render(node, options.backend);
    return { container, rerender: render, unmount };
  };

  const addPageButton = (options: PageButtonOptions = {}) => {
    const page = document.createElement("main");
    const button = document.createElement("button");
    button.setAttribute("data-critiqs-id", options.purposeId ?? "review");
    button.textContent = options.label ?? "Review";
    const rect = options.rect ?? new DOMRect(40, 80, 120, 30);
    button.getBoundingClientRect = () => rect;
    button.getClientRects = () => [rect] as unknown as DOMRectList;
    (button as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
    page.append(button, ...(options.extraElements ?? []));
    document.body.append(page);
    trackedNodes.add(page);
    if (options.pickFromPoint) {
      if (savedElementFromPoint === null) {
        savedElementFromPoint = { original: document.elementFromPoint };
      }
      document.elementFromPoint = () => button;
    }
    return { page, button };
  };

  const trackElement = <T extends HTMLElement>(element: T): T => {
    trackedNodes.add(element);
    return element;
  };

  const cleanup = async () => {
    const entries = [...activeRoots];
    activeRoots.clear();
    for (const { root, element } of entries) {
      await act(async () => root.unmount());
      element.remove();
    }
    for (const node of trackedNodes) node.remove();
    trackedNodes.clear();
    if (savedElementFromPoint !== null) {
      document.elementFromPoint = savedElementFromPoint.original;
      savedElementFromPoint = null;
    }
    localStorage.clear();
    if (urlChanged) {
      setHappyDomUrl(initialUrl);
      urlChanged = false;
    }
  };

  return { mount, mountNode, addPageButton, trackElement, setUrl, cleanup };
}
