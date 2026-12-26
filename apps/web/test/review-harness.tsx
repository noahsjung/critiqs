import type { PanelSignIn } from "@critiqs/core";
import type { ReactNode } from "react";
import type { ReviewOpen, ReviewReady } from "../src/backend.ts";
import type { PanelOptions } from "../src/shared.ts";
import { type ReviewHost, ReviewHostContext, ReviewPage } from "../src/ui/ReviewPage.tsx";

export const REVIEW_KEY = "e3wpz767dgupur6kns2ox725mg";
export const REVIEW_FRAME = `http://v-${"abcdefghijklmnopqrstuvwxyz"}.review.localhost:5960`;
// The headers the website's host sends a review page (vite.config.ts), for these frames' domain.
export const REVIEW_WALLED_CSP = "frame-ancestors 'none'; frame-src http://*.review.localhost:5960";

const frameWindows = new WeakMap<HTMLIFrameElement, { postMessage(): void }>();
let installedFrameWindows = false;

/** The test DOM loads no frames: give each iframe a window stub that accepts postMessage. */
export function installReviewFrameWindows() {
  if (installedFrameWindows) return;
  installedFrameWindows = true;
  Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
    configurable: true,
    get(this: HTMLIFrameElement) {
      if (!frameWindows.has(this)) frameWindows.set(this, { postMessage() {} });
      return frameWindows.get(this);
    },
  });
}

export function readyReview(options: {
  projectId?: string | null;
  projectName?: string | null;
  source?: ReviewReady["source"];
  path?: string;
  renewEveryMs?: number;
} = {}): ReviewOpen {
  const projectId = options.projectId === undefined ? null : options.projectId;
  return {
    kind: "ready",
    entry: {
      origin: REVIEW_FRAME,
      path: options.path ?? "/products/42",
      leaseId: "lease-1",
      renewalSecret: "renewal-secret",
      expiresAt: Date.now() + 600_000,
      renewEveryMs: options.renewEveryMs ?? 300_000,
    },
    projectId,
    projectName: options.projectName !== undefined ? options.projectName : projectId === null ? null : "Acme",
    source: options.source ?? { kind: "site", origin: "https://shop.example.com" },
  };
}

/** A review host whose panel is a fake that records mounts, updates, and accepted sign-ins. */
export function fakeReviewHost(options: { signInClient?: Partial<PanelSignIn>; framePolicy?: string | null } = {}) {
  const mounted: { options: PanelOptions; updates: Partial<PanelOptions>[]; destroyed: boolean }[] = [];
  const accepted: unknown[] = [];
  const policy = options.framePolicy === undefined ? REVIEW_WALLED_CSP : options.framePolicy;
  const host: ReviewHost = {
    deployment: { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: "https://backend.convex.site", transport: "convex", signIn: null },
    session: { acceptPanelSignIn: (tokens: unknown) => void accepted.push(tokens) } as unknown as ReviewHost["session"],
    mountPanel: async () => (_container, panelOptions) => {
      const entry = { options: panelOptions, updates: [] as Partial<PanelOptions>[], destroyed: false };
      mounted.push(entry);
      return { ready: Promise.resolve(), update: (changes) => void entry.updates.push(changes), destroy: () => void (entry.destroyed = true) };
    },
    signInClient: options.signInClient as PanelSignIn | undefined,
    extensionUrl: "https://extension.example/critiqs",
    framePolicy: async () => policy,
  };
  /** The review surface the panel has now: its first mount, with every update since. */
  const surface = () => {
    const last = mounted[0]!;
    return [last.options, ...last.updates].reduce<PanelOptions["review"]>((current, update) => update.review ?? current, undefined)!;
  };
  return { host, mounted, accepted, surface };
}

export const reviewPage = (host: ReviewHost, node: ReactNode = <ReviewPage linkKey={REVIEW_KEY} />) => (
  <ReviewHostContext.Provider value={host}>{node}</ReviewHostContext.Provider>
);
