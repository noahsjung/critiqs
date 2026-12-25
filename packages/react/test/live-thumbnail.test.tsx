import { afterEach, expect, test } from "bun:test";
import { type PageState, type ProjectSite, type ProjectThumbnail, THUMBNAIL_RULES } from "@critiqs/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App, type MockupPlace, type ReviewSurface, type SupplyCapture } from "../src/App.tsx";
import { inDocumentPage } from "../src/page-layer/in-document.ts";
import { PageLink } from "../src/page-layer/link.ts";
import { useLiveThumbnail } from "../src/thumbnail.ts";
import { Session } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import { fakeTransport } from "./fake-transport.tsx";
import { pageState, scriptedPage } from "./scripted-page.tsx";

// On the live site, installed Critiqs and the extension's Critiqs on the page take the
// project's thumbnail themselves, under the review page's rule: an owner or
// organization member, on the primary site at the review address's path, once
// the first page has settled, at least 1024 px wide, with no thumbnail or one
// over a day old.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SIGN_IN = "https://auth.example";
const SITE = "https://shop.example";
const deployment = { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: SIGN_IN, transport: "convex", signIn: null } as const;
const SITES: ProjectSite[] = [
  { origin: SITE, name: null, primary: true, linked: false },
  { origin: "https://qa.shop.example", name: "QA", primary: false, linked: false },
];
const tokens = () => {
  const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  return { accessToken: `header.${payload}.signature`, refreshToken: "fixture", expiresAt: Date.now() + 900_000 };
};

const mounted: { root: Root; host: HTMLElement }[] = [];
let restoreBrowser = () => {};
afterEach(async () => {
  for (const { root, host } of mounted.splice(0)) {
    await act(async () => root.unmount());
    host.remove();
  }
  localStorage.clear();
  restoreBrowser();
});

/** A browser that draws images: each capture decodes as 2560 × 1600 and encodes as a small JPEG. */
function drawingBrowser() {
  const saved = { createImageBitmap: globalThis.createImageBitmap, getContext: HTMLCanvasElement.prototype.getContext, toBlob: HTMLCanvasElement.prototype.toBlob };
  Object.assign(globalThis, { createImageBitmap: async () => ({ width: 2560, height: 1600, close() {} }) });
  HTMLCanvasElement.prototype.getContext = function () {
    return { fillStyle: "", fillRect() {}, drawImage() {} } as never;
  } as never;
  HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback, type?: string) {
    callback(new Blob(["jpeg"], { type: type ?? "image/png" }));
  };
  restoreBrowser = () => {
    Object.assign(globalThis, { createImageBitmap: saved.createImageBitmap });
    HTMLCanvasElement.prototype.getContext = saved.getContext;
    HTMLCanvasElement.prototype.toBlob = saved.toBlob;
  };
}

const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));

/**
 * The signed-in panel on a page of its own, as installed Critiqs and the extension run it, recording each capture
 * (with or without a supplied screenshot), upload and save. By default: an owner, on the primary site's review
 * path, 1280 px wide, with no thumbnail yet.
 */
async function livePanel(
  options: {
    url?: string;
    width?: number;
    sites?: ProjectSite[] | null;
    /** The workspace's thumbnail, or `unlisted` when the workspace leaves the project out. */
    thumbnail?: ProjectThumbnail | null | "unlisted";
    review?: boolean;
    mockups?: MockupPlace;
    supplyCapture?: SupplyCapture;
    /** The page layer doesn't answer `conceal` in time, as in a tab that paints no frames. */
    concealFails?: boolean;
  } = {},
) {
  drawingBrowser();
  const log: string[] = [];
  let version = 1;
  let shown: PageState = { ...pageState("page-a", version), url: options.url ?? `${SITE}/home?ref=ad`, viewport: { width: options.width ?? 1280, height: 800 } };
  const page = scriptedPage({
    display: async () => shown,
    conceal: async ({ concealed }) => {
      log.push(concealed ? "conceal" : "reveal");
      if (concealed && options.concealFails) throw new Error("No answer in time.");
      return null;
    },
    capture: async ({ image }) => (log.push(image === null ? "capture" : "capture:screenshot"), { status: "captured", image: new Blob(["png"]) }),
  });
  const link = new PageLink(page.endpoint, { initial: shown });
  localStorage.setItem(`critiqs:session:${SIGN_IN}`, JSON.stringify(tokens()));
  const session = new Session(SIGN_IN, localStorage, async () => new Response(null, { status: 204 }));
  let thumbnail = options.thumbnail ?? null;
  let reads = 0;
  const transport = {
    ...fakeTransport({
      project: { _id: "project", name: "Shop", tags: [], createdAt: 1, reviewUrl: `${SITE}/home`, isOwner: true },
      threads: [],
      sites: options.sites === undefined ? SITES : options.sites,
    }),
    uploadImage: async (projectId: string) => (log.push(`upload:${projectId}`), "thumbnail-file"),
    setThumbnail: async (projectId: string, fileId: string) => void log.push(`save:${projectId}:${fileId}`),
    projectThumbnail: async () => {
      reads++;
      if (thumbnail === "unlisted") throw new Error("Not listed");
      return thumbnail;
    },
  };
  const review: ReviewSurface | undefined = options.review
    ? { mode: "comment", onModeChange() {}, ensureReviewer: async () => true, signOut() {}, panel: { layout: "side", open: true, onOpenChange() {} } }
    : undefined;
  const host = document.createElement("div");
  document.body.append(host);
  const container = document.createElement("div");
  host.attachShadow({ mode: "open" }).append(container);
  const root = createRoot(container);
  mounted.push({ root, host });
  await act(async () =>
    root.render(
      <TransportContext.Provider value={transport}>
        <App props={{ projectId: "project" }} deployment={deployment} session={session} host={host} shadow={host.shadowRoot!} page={link} supplyCapture={options.supplyCapture} review={review} mockups={options.mockups} />
      </TransportContext.Provider>,
    ),
  );
  return {
    log,
    /** How many times the panel read the project's thumbnail. */
    reads: () => reads,
    /** Another tab, or another person, saves the project's thumbnail. */
    saved(capturedAt = Date.now()) {
      thumbnail = { url: `https://backend.convex.site/capture?thumbnail=project&at=${capturedAt}`, capturedAt };
    },
    /** The page reports a new state: another address or width, or a change on the same one. */
    async show({ url = shown.url, width = shown.viewport.width }: { url?: string; width?: number } = {}) {
      shown = { ...shown, version: ++version, url, viewport: { ...shown.viewport, width } };
      await act(async () => page.emit("state", shown));
    },
  };
}

const TAKEN = ["capture", "upload:project", "save:project:thumbnail-file"];

test("an owner on the primary site's review path gets a thumbnail once the first page has settled, and only once", async () => {
  const fresh = await livePanel();
  const old = await livePanel({ thumbnail: { url: "https://backend.convex.site/capture?thumbnail=project&at=1", capturedAt: Date.now() - THUMBNAIL_RULES.staleMs } });
  await wait(500);
  expect(fresh.log).toEqual([]);
  await wait(1_300);
  expect(fresh.log).toEqual(TAKEN);
  expect(old.log).toEqual(TAKEN);
  await fresh.show();
  await wait(1_700);
  expect(fresh.log).toEqual(TAKEN);
}, 10_000);

test("a page that keeps changing is taken 1.5 s after its last change", async () => {
  const panel = await livePanel();
  await wait(1_000);
  await panel.show();
  await wait(800);
  expect(panel.log).toEqual([]);
  await wait(1_000);
  expect(panel.log).toEqual(TAKEN);
}, 10_000);

test("no thumbnail off the rule: someone outside the organization, another site or path, a narrow view, a recent thumbnail, or a project the workspace leaves out", async () => {
  const panels = [
    await livePanel({ sites: null }),
    await livePanel({ url: "https://qa.shop.example/home" }),
    await livePanel({ url: `${SITE}/pricing` }),
    await livePanel({ width: THUMBNAIL_RULES.minFrameWidth - 1 }),
    await livePanel({ thumbnail: { url: "https://backend.convex.site/capture?thumbnail=project&at=1", capturedAt: Date.now() - 60_000 } }),
    await livePanel({ thumbnail: "unlisted" }),
  ];
  await wait(1_800);
  expect(panels.map((panel) => panel.log)).toEqual([[], [], [], [], [], []]);
}, 10_000);

test("a window too narrow when the page settles gets its thumbnail once it is widened", async () => {
  const panel = await livePanel({ width: THUMBNAIL_RULES.minFrameWidth - 1 });
  await wait(1_800);
  expect(panel.log).toEqual([]);
  await panel.show({ width: THUMBNAIL_RULES.minFrameWidth });
  await wait(50);
  expect(panel.log).toEqual(TAKEN);
}, 10_000);

test("a window widened after another tab saved a thumbnail takes none: freshness is read once more right before the capture", async () => {
  const panel = await livePanel({ width: THUMBNAIL_RULES.minFrameWidth - 1 });
  await wait(1_800);
  expect(panel.reads()).toBe(1);
  panel.saved();
  await panel.show({ width: THUMBNAIL_RULES.minFrameWidth });
  await wait(50);
  expect(panel.log).toEqual([]);
  expect(panel.reads()).toBe(2);
}, 10_000);

test("leaving the first page before it settles takes nothing, even on coming back", async () => {
  const panel = await livePanel();
  await wait(500);
  await panel.show({ url: `${SITE}/pricing` });
  await panel.show({ url: `${SITE}/home` });
  await wait(1_800);
  expect(panel.log).toEqual([]);
}, 10_000);

test("a review link's page asks for its own thumbnail: the panel there takes none of its own", async () => {
  const panel = await livePanel({ review: true });
  await wait(1_800);
  expect(panel.log).toEqual([]);
}, 10_000);

test("in the extension, the thumbnail is the tab's screenshot with Critiqs's pins hidden, as a comment's is, taken quietly", async () => {
  const asked: unknown[] = [];
  const panel = await livePanel({ supplyCapture: async (request) => (asked.push(request), new Blob(["tab"], { type: "image/png" })) });
  await wait(1_800);
  expect(panel.log).toEqual(["conceal", "reveal", "capture:screenshot", "upload:project", "save:project:thumbnail-file"]);
  // The person didn't ask for it, so a refused screenshot tells them nothing.
  expect(asked).toEqual([{ quiet: true }]);
}, 10_000);

test("when the pins can't be hidden in time, no screenshot is taken and the pins are shown again", async () => {
  const asked: unknown[] = [];
  const panel = await livePanel({ concealFails: true, supplyCapture: async (request) => (asked.push(request), new Blob(["tab"], { type: "image/png" })) });
  await wait(1_800);
  // The page's own capture instead, which never shows the pins.
  expect(panel.log).toEqual(["conceal", "reveal", "capture", "upload:project", "save:project:thumbnail-file"]);
  expect(asked).toEqual([]);
}, 10_000);

test("with a real page layer, unwatched DOM mutations still delay thumbnail settling until the page stops changing", async () => {
  const originalUrl = window.location.href;
  const originalWidth = window.innerWidth;
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`${SITE}/home`);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  const status = document.createElement("div");
  status.textContent = "Loading 0";
  document.body.append(status);
  const host = document.createElement("critiqs-root");
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  const inDoc = inDocumentPage(host, shadow, {});
  const container = document.createElement("div");
  shadow.append(container);
  const root = createRoot(container);
  mounted.push({ root, host });
  const transport = {
    ...fakeTransport({
      project: { _id: "project", name: "Shop", tags: [], createdAt: 1, reviewUrl: `${SITE}/home`, isOwner: true },
      threads: [],
      sites: SITES,
    }),
    projectThumbnail: async () => null,
  };

  const ready: { text: string | null } = { text: null };
  const stateRefs: unknown[] = [];
  function Probe() {
    const req = useLiveThumbnail({
      page: inDoc.link,
      transport,
      projectId: "project",
      sites: SITES,
      reviewUrl: `${SITE}/home`,
    });
    stateRefs.push(inDoc.link.getState());
    if (req !== null && ready.text === null) ready.text = status.textContent;
    return null;
  }

  try {
    await act(async () => root.render(<Probe />));
    // Mutate unwatched text every 400 ms for 2.0 s (past the 1.5 s settle window).
    for (let step = 1; step <= 5; step++) {
      await wait(400);
      status.textContent = step < 5 ? `Loading ${step}` : "Loaded";
    }
    // Still within 1.5 s of the last mutation: thumbnail must NOT have settled on "Loading ...".
    expect(ready.text).toBeNull();
    // Wait past 1.5 s after the final mutation: settles on "Loaded".
    await wait(1_700);
    expect(ready.text).toBe("Loaded");
    // Unwatched mutations kept the exact same PageState object identity.
    expect(new Set(stateRefs).size).toBe(1);
  } finally {
    await act(async () => inDoc.destroy());
    status.remove();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(originalUrl);
  }
}, 10_000);
