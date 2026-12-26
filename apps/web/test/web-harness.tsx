import type { PanelSignIn } from "@critiqs/core";
import { act, type ReactNode } from "react";
import type { BackendFeatures, ReviewOpen } from "../src/backend.ts";
import type { Deployment, PanelOptions } from "../src/shared.ts";
import { type ReviewHost, ReviewHostContext, ReviewPage } from "../src/ui/ReviewPage.tsx";

export const REVIEW_KEY = "e3wpz767dgupur6kns2ox725mg";
export const REVIEW_FRAME = `http://v-${"abcdefghijklmnopqrstuvwxyz"}.review.localhost:5960`;

const DEFAULT_FEATURES: BackendFeatures = {
  createKeys: false,
  addressEdits: false,
  developerResends: false,
  workspace: false,
  sites: false,
  siteLookup: false,
  thumbnails: false,
  customThumbnails: false,
  mockups: false,
  insights: false,
  projectDeletion: false,
  startupVisibility: false,
  reviewLinks: null,
};

export function backendFeatures(overrides: Partial<BackendFeatures> = {}): BackendFeatures {
  return { ...DEFAULT_FEATURES, ...overrides };
}

export function setLocationUrl(url: string) {
  (window as unknown as { happyDOM?: { setURL(next: string): void } }).happyDOM?.setURL(url);
}

/** Clicks `link` and reports whether the page let the browser follow it (the browser never follows it here). */
export async function follows(link: Element | null | undefined): Promise<boolean> {
  let followed = false;
  const after = (event: Event) => {
    followed = !event.defaultPrevented;
    event.preventDefault();
  };
  document.addEventListener("click", after);
  try {
    await act(async () => void link?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));
  } finally {
    document.removeEventListener("click", after);
  }
  return followed;
}

/** Gives each iframe its own minimal `contentWindow` and returns a cleanup that restores the prior descriptor. */
export function stubFrameContentWindow(): () => void {
  const previous = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, "contentWindow");
  const frameWindows = new WeakMap<HTMLIFrameElement, { postMessage(): void }>();
  Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
    configurable: true,
    get(this: HTMLIFrameElement) {
      let win = frameWindows.get(this);
      if (win === undefined) {
        win = { postMessage() {} };
        frameWindows.set(this, win);
      }
      return win;
    },
  });
  return () => {
    if (previous !== undefined) Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", previous);
    else delete (HTMLIFrameElement.prototype as { contentWindow?: unknown }).contentWindow;
  };
}

export function readyReviewOpen(overrides: Partial<Extract<ReviewOpen, { kind: "ready" }>> = {}): Extract<ReviewOpen, { kind: "ready" }> {
  return {
    kind: "ready",
    entry: {
      origin: REVIEW_FRAME,
      path: "/products/42",
      leaseId: "lease-1",
      renewalSecret: "renewal-secret",
      expiresAt: Date.now() + 600_000,
      renewEveryMs: 300_000,
    },
    projectId: null,
    projectName: null,
    source: { kind: "site", origin: "https://shop.example.com" },
    ...overrides,
  };
}

export interface ReviewHostOptions {
  deployment?: Partial<Deployment>;
  signInClient?: Partial<PanelSignIn>;
  signIn?: () => Promise<void>;
  extensionUrl?: string | null;
  framePolicy?: ReviewHost["framePolicy"];
}

export function createReviewHost(options: ReviewHostOptions = {}) {
  const mounted: { options: PanelOptions }[] = [];
  const accepted: unknown[] = [];
  const host: ReviewHost = {
    deployment: {
      backendUrl: "https://backend.convex.cloud",
      siteUrl: "https://backend.convex.site",
      signInUrl: "https://backend.convex.site",
      transport: "convex",
      signIn: null,
      ...options.deployment,
    },
    session: {
      subscribe: () => () => {},
      getSnapshot: () => ({ reviewer: null }),
      signIn: options.signIn ?? (async () => {}),
      signOut: async () => {},
      setDisplayName: async () => true,
      fetchAccessToken: async () => null,
      acceptPanelSignIn: (tokens: unknown) => void accepted.push(tokens),
    },
    mountPanel: async () => (_container, panelOptions) => {
      mounted.push({ options: panelOptions });
      return { ready: Promise.resolve(), update: () => {}, destroy: () => {} };
    },
    signInClient: options.signInClient as PanelSignIn | undefined,
    extensionUrl: options.extensionUrl ?? null,
    framePolicy: options.framePolicy ?? (async () => "frame-ancestors 'none'; frame-src http://*.review.localhost:5960"),
  };
  return { host, mounted, accepted };
}

export function reviewPageNode(host: ReviewHost, node: ReactNode = <ReviewPage linkKey={REVIEW_KEY} />) {
  return <ReviewHostContext.Provider value={host}>{node}</ReviewHostContext.Provider>;
}
