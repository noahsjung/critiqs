import { afterEach, expect, test } from "bun:test";
import { type ProjectInfo, type ProjectSite, THUMBNAIL_RULES, type WorkspaceProject } from "@critiqs/core";
import { act } from "react";
import { fakeAuth, fakeBackend, render, settle } from "./render.tsx";
import { fakeReviewHost, installReviewFrameWindows, readyReview, REVIEW_FRAME as FRAME, reviewPage } from "./review-harness.tsx";

// When the review page asks the panel for the project's thumbnail: an owner
// or organization member on the project's primary site, at its review
// address's path, in a wide frame that has settled on its first page, when
// the project has no thumbnail or only an old one. Never otherwise.

installReviewFrameWindows();

// happy-dom lays nothing out: the browser here lays the frame out at its chosen width, or 1,280 pixels when it fills the space.
Object.defineProperty(HTMLIFrameElement.prototype, "getBoundingClientRect", {
  configurable: true,
  value(this: HTMLIFrameElement) {
    const width = this.style.width.endsWith("px") ? Number.parseFloat(this.style.width) : 1280;
    return { x: 0, y: 0, top: 0, left: 0, width, height: 800, right: width, bottom: 800, toJSON: () => ({}) } as DOMRect;
  },
});

const PRODUCTION: ProjectSite = { origin: "https://shop.example.com", name: "Production", primary: true, linked: true };
const QA: ProjectSite = { origin: "https://qa.shop.example.com", name: "QA", primary: false, linked: true };
const project: ProjectInfo = { _id: "p1", name: "Shop", tags: [], createdAt: 0, reviewUrl: "https://shop.example.com/home?tab=1", isOwner: false };
const listed = (thumbnail: WorkspaceProject["thumbnail"]): WorkspaceProject => ({ ...project, lastActivityAt: null, thumbnail });
/** Long enough for the frame's first page to settle. */
const SETTLED_MS = 1_600;

const realMatchMedia = window.matchMedia;
afterEach(() => {
  window.matchMedia = realMatchMedia;
  window.history.replaceState(null, "", "/");
});

const ready = (origin = PRODUCTION.origin) =>
  readyReview({ projectId: "p1", projectName: "Shop", path: "/home", source: { kind: "site", origin } });

function backendFor(options: { origin?: string; sites?: ProjectSite[] | null; thumbnail?: WorkspaceProject["thumbnail"]; thumbnails?: boolean } = {}) {
  return fakeBackend({
    sites: true,
    workspace: true,
    thumbnails: options.thumbnails ?? true,
    openReviewLink: async () => ready(options.origin),
    project,
    projectSites: options.sites === null ? {} : { p1: options.sites ?? [PRODUCTION, QA] },
    workspaceState: { status: "ready", data: { projects: [listed(options.thumbnail ?? null)], complete: true } },
  });
}

async function open(backend: ReturnType<typeof fakeBackend>, signedIn = true) {
  const { host, surface } = fakeReviewHost();
  await render(reviewPage(host), { backend, auth: fakeAuth(signedIn ? "sam@acme.com" : null) });
  await settle();
  await settle();
  return {
    /** Whether the page asks the panel for a thumbnail now. */
    asks: () => surface().captureThumbnail !== undefined,
    /** What it asks for, if it does. */
    request: () => surface().captureThumbnail,
    /** The reviewer chooses a frame width. */
    chooseWidth: (value: string) =>
      act(async () => {
        const select = document.querySelector<HTMLSelectElement>(".review-width select")!;
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }),
    /** The frame reports a page, as the panel passes it on. */
    show: (path: string, width = 1280) => act(async () => surface().onState!({ url: `${FRAME}${path}`, viewport: { width, height: 800 } } as never)),
    wait: (ms = SETTLED_MS) => act(async () => new Promise((resolve) => setTimeout(resolve, ms))),
  };
}

test("an organization member on the primary site at the review address's path is asked for a thumbnail once the first page settles", async () => {
  const page = await open(backendFor());
  expect(page.asks()).toBe(false);
  await page.show("/home");
  expect(page.asks()).toBe(false);
  await page.wait(500);
  // Still changing: the page waits for it to settle.
  await page.show("/home");
  await page.wait(1_100);
  expect(page.asks()).toBe(false);
  await page.wait(600);
  expect(page.asks()).toBe(true);
  // Of the review address's page on the primary site, not its query, as the panel's mapped address names it.
  expect(page.request()!.page).toBe("https://shop.example.com/home");
  expect(page.request()!.ready()).toBe(true);
});

test("choosing a phone width stops asking at once, before the frame reports it, and a request already given is no longer ready", async () => {
  const page = await open(backendFor());
  await page.show("/home", 1280);
  await page.wait();
  const given = page.request()!;
  expect(given.ready()).toBe(true);
  await page.chooseWidth("390");
  expect(document.querySelector<HTMLIFrameElement>(".review-frame")!.style.width).toBe("390px");
  // The frame still says it is 1,280 wide; the iframe the browser lays out is 390.
  expect(given.ready()).toBe(false);
  await page.wait();
  expect(page.asks()).toBe(false);
});

test("never when only the frame's report is wide but the iframe is laid out narrower", async () => {
  const page = await open(backendFor());
  await page.chooseWidth("768");
  await page.show("/home", 1280);
  await page.wait();
  expect(page.asks()).toBe(false);
});

test("an old thumbnail is replaced; a fresh one is kept", async () => {
  const old = await open(backendFor({ thumbnail: { url: "https://backend.convex.site/capture?thumbnail=p1&at=1", capturedAt: Date.now() - THUMBNAIL_RULES.staleMs - 1 } }));
  await old.show("/home");
  await old.wait();
  expect(old.asks()).toBe(true);

  const fresh = await open(backendFor({ thumbnail: { url: "https://backend.convex.site/capture?thumbnail=p1&at=1", capturedAt: Date.now() - 60 * 60_000 } }));
  await fresh.show("/home");
  await fresh.wait();
  expect(fresh.asks()).toBe(false);
});

test("never on another site, for someone who doesn't get the project's sites, signed out, or from a backend without thumbnails", async () => {
  for (const [backend, signedIn] of [
    [backendFor({ origin: QA.origin }), true],
    [backendFor({ sites: null }), true],
    [backendFor(), false],
    [backendFor({ thumbnails: false }), true],
  ] as const) {
    const page = await open(backend, signedIn);
    await page.show("/home");
    await page.wait();
    expect(page.asks()).toBe(false);
  }
}, 20_000);

test("never in a narrow frame or the narrow layout", async () => {
  const narrowFrame = await open(backendFor());
  await narrowFrame.show("/home", THUMBNAIL_RULES.minFrameWidth - 1);
  await narrowFrame.wait();
  expect(narrowFrame.asks()).toBe(false);

  window.matchMedia = ((query: string) => ({ matches: query.includes("max-width"), addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  const phone = await open(backendFor());
  await phone.show("/home");
  await phone.wait();
  expect(phone.asks()).toBe(false);
});

test("never on another path, or once the frame has left its first page", async () => {
  const elsewhere = await open(backendFor());
  await elsewhere.show("/pricing");
  await elsewhere.wait();
  expect(elsewhere.asks()).toBe(false);

  const left = await open(backendFor());
  await left.show("/home");
  await left.show("/pricing");
  await left.show("/home");
  await left.wait();
  expect(left.asks()).toBe(false);
});
