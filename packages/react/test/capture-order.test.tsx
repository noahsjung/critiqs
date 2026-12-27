// Two captures at once, a comment's and the project's thumbnail, each with a screenshot supplied from outside the
// page (the extension's): the page layer checks a screenshot against the view it kept when the pins were hidden,
// so the second must not start until the first is done. Adapted from an independent reviewer's reproduction.
import { expect, onTestFinished, test } from "bun:test";
import type { NewThread } from "@critiqs/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../src/App.tsx";
import { attachHost } from "../src/host-element.ts";
import { Session } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import { commentField, typeInto } from "./comment-field.ts";
import { fakeTransport } from "./fake-transport.tsx";
import { withNavigationApi } from "./navigation-api.ts";
import { mockModule, restoreAfterTest } from "./test-overrides.ts";

/** Runs before the page layer's own capture of a thumbnail (no marker) answers, so a test can hold it there. */
let beforeDOMThumbnail: () => Promise<void> = async () => {};
mockModule("../src/capture.ts", {
  captureView: async (_host: HTMLElement, marker: object | null) => {
    if (marker === null) await beforeDOMThumbnail();
    return { status: "captured", image: new Blob([marker === null ? "DOM thumbnail" : "DOM comment"], { type: "image/png" }) };
  },
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const pause = (ms: number) => act(async () => void (await Bun.sleep(ms)));
async function until(condition: () => boolean, description: string) {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await pause(15);
  }
  throw new Error("Timed out waiting for " + description);
}

async function fixture({ thumbnail }: { thumbnail: boolean }) {
  const browser = (window as unknown as { happyDOM: { setURL(url: string): void; setWindowSize(size: { width: number; height: number }): void } }).happyDOM;
  const site = "https://shop.example";
  const signIn = "https://auth.example";
  browser.setURL(site + "/home");
  const size = { width: window.innerWidth, height: window.innerHeight };
  onTestFinished(() => browser.setWindowSize(size));
  browser.setWindowSize({ width: 1280, height: 800 });
  const token = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  localStorage.setItem("critiqs:session:" + signIn, JSON.stringify({ accessToken: "header." + token + ".signature", refreshToken: "fixture", expiresAt: Date.now() + 900_000 }));
  const session = new Session(signIn, localStorage);
  const deployment = { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: signIn, transport: "convex", signIn: null } as const;

  const target = document.body.appendChild(document.createElement("button"));
  target.textContent = "Review";
  target.dataset.critiqsId = "review";
  let targetY = 80;
  target.getBoundingClientRect = () => new DOMRect(40, targetY - window.scrollY, 120, 30);
  target.getClientRects = () => [target.getBoundingClientRect()] as unknown as DOMRectList;
  target.checkVisibility = () => true;
  restoreAfterTest(document, "elementFromPoint");
  document.elementFromPoint = () => target;

  const { host, shadow, container } = attachHost(document.body, { mode: "closed", plain: true });
  const root = createRoot(container);
  const eligible = Promise.withResolvers<null>();
  const workerReplies: { quiet: boolean; atScroll: number; resolve: () => void; reject: () => void }[] = [];
  const uploads: string[] = [];
  const markerY: number[] = [];
  const threads: NewThread[] = [];
  const savedThumbnails: string[] = [];
  let drawn = "";
  restoreAfterTest(globalThis, "createImageBitmap");
  restoreAfterTest(HTMLCanvasElement.prototype, "getContext");
  restoreAfterTest(HTMLCanvasElement.prototype, "toBlob");
  Object.assign(globalThis, {
    createImageBitmap: async (image: Blob) => ({ width: 1280, height: 800, source: await image.text(), close() {} }),
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", { configurable: true, value() {
    return {
      drawImage(bitmap: { source: string }) { drawn = bitmap.source; },
      scale() {},
      fillRect() {},
      strokeRect(_x: number, y: number) { markerY.push(y); },
    };
  } });
  HTMLCanvasElement.prototype.toBlob = function (callback, type) { callback(new Blob([drawn], { type })); };

  const transport = {
    ...fakeTransport({
      project: { _id: "project", name: "Shop", tags: [], createdAt: 1, reviewUrl: thumbnail ? site + "/home" : null, isOwner: true },
      sites: [{ origin: site, name: null, primary: true, linked: false }],
      threads: [],
    }),
    projectThumbnail: () => eligible.promise,
    uploadImage: async (_project: string, image: Blob) => {
      uploads.push(await image.text());
      return "file-" + uploads.length;
    },
    setThumbnail: async (_project: string, fileId: string) => void savedThumbnails.push(uploads[Number(fileId.split("-").at(-1)) - 1]!),
    createThread: async (thread: NewThread) => (threads.push(thread), "thread"),
  };

  // Chrome's screenshot, from outside the page, answered when the test says so.
  const supplyCapture = async (request?: { quiet: boolean }) => {
    const quiet = request?.quiet === true;
    const atScroll = window.scrollY;
    const atY = targetY;
    const image = await new Promise<string>((resolve, reject) =>
      workerReplies.push({ quiet, atScroll, resolve: () => resolve(`view at scroll ${atScroll}, target Y ${atY}`), reject: () => reject(new Error("Chrome refused")) }),
    );
    return new Blob([image], { type: "image/png" });
  };
  await act(async () => root.render(
    <TransportContext.Provider value={transport}>
      <App props={{ projectId: "project", getContext: () => ({ screen: window.location.pathname }) }} host={host} shadow={shadow} deployment={deployment} session={session} supplyCapture={supplyCapture} />
    </TransportContext.Provider>,
  ));

  const sendComment = async (beforePick: () => void | Promise<void> = () => {}) => {
    await beforePick();
    await until(() => shadow.querySelector('button[aria-label="Comment mode"]') !== null, "comment mode button");
    await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!.click());
    await act(async () => void target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 90 })));
    await until(() => shadow.querySelector('form[aria-label="New comment"]') !== null, "comment composer");
    const form = shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
    await typeInto(commentField(form)!, "Align the review button");
    await act(async () => form.requestSubmit());
  };
  return {
    host, shadow, workerReplies, uploads, savedThumbnails, markerY, threads, eligible, sendComment,
    /** The app shows another route, as a single-page app does. */
    navigate: (path: string) => {
      window.history.pushState(null, "", path);
      target.dataset.route = path;
    },
    moveTarget: (y: number) => {
      targetY = y;
      target.dataset.layout = String(y);
    },
    close: async () => {
      for (const reply of workerReplies) reply.resolve();
      await pause(25);
      await act(async () => root.unmount());
      host.remove();
      target.remove();
      window.scrollTo(0, 0);
      localStorage.clear();
    },
  };
}

test("a thumbnail that becomes due while a comment's screenshot is being taken waits for it, so the comment is checked against its own view", async () => {
  const f = await fixture({ thumbnail: true });
  try {
    await f.sendComment();
    await until(() => f.workerReplies.length === 1, "the comment's screenshot");
    await act(async () => {
      window.scrollTo(0, 40);
      window.dispatchEvent(new Event("scroll"));
      f.eligible.resolve(null);
    });
    // Long enough for the thumbnail to become due (its page settles in 1.5 s), in short steps so React keeps rendering.
    for (let i = 0; i < 200 && f.workerReplies.length < 2; i++) await pause(15);
    // The thumbnail hasn't asked for a screenshot yet.
    expect(f.workerReplies.map(({ quiet, atScroll }) => [quiet, atScroll])).toEqual([[false, 0]]);
    await act(async () => f.workerReplies[0]!.resolve());
    await until(() => f.threads.length === 1, "the comment saved");
    // The page scrolled while the comment's screenshot was taken, so the comment takes the page's own capture.
    expect(f.uploads[0]).toBe("DOM comment");
    expect(f.markerY).toEqual([]);
    // Then the thumbnail takes its own screenshot.
    await until(() => f.workerReplies.length === 2, "the thumbnail's screenshot");
    expect(f.workerReplies[1]!.quiet).toBe(true);
  } finally {
    await f.close();
  }
}, 20_000);

test("a comment sent while a thumbnail is being taken is measured and captured after it, so its marker is on its target as the picture shows it", async () => {
  const f = await fixture({ thumbnail: true });
  const domStarted = Promise.withResolvers<void>();
  const domCanFinish = Promise.withResolvers<void>();
  beforeDOMThumbnail = () => {
    domStarted.resolve();
    return domCanFinish.promise;
  };
  try {
    await f.sendComment(async () => {
      // The thumbnail starts first: Chrome refuses its screenshot, so it takes the page's own capture, held here.
      await act(async () => f.eligible.resolve(null));
      await until(() => f.workerReplies.length === 1, "the thumbnail's screenshot");
      await act(async () => f.workerReplies[0]!.reject());
      await domStarted.promise;
    });
    await pause(250);
    // The comment waits its turn, asking for nothing yet.
    expect(f.workerReplies).toHaveLength(1);
    // Its target moves meanwhile, without a scroll.
    await act(async () => f.moveTarget(160));
    await pause(150);
    await act(async () => domCanFinish.resolve());
    await until(() => f.workerReplies.length === 2, "the comment's screenshot");
    await act(async () => f.workerReplies[1]!.resolve());
    await until(() => f.threads.length === 1, "the comment saved");
    expect(f.threads[0]?.capture.status).toBe("captured");
    expect(f.uploads.at(-1)).toBe("view at scroll 0, target Y 160");
    // Drawn where the target is in that picture (its top, less the marker's 2 px inset).
    expect(f.markerY).toEqual([158]);
    expect(f.threads[0]?.anchor.evidence.marker?.y).toBe(160);
  } finally {
    domCanFinish.resolve();
    beforeDOMThumbnail = async () => {};
    await f.close();
  }
}, 15_000);

test("a thumbnail that becomes due while a comment's screenshot is taken is dropped if the page shows another route before its turn, even after coming back", async () => {
  const f = await fixture({ thumbnail: true });
  try {
    await f.sendComment();
    await until(() => f.workerReplies.length === 1, "the comment's screenshot");
    await act(async () => f.eligible.resolve(null));
    for (let i = 0; i < 140 && f.workerReplies.length < 2; i++) await pause(15);
    expect(f.workerReplies.map(({ quiet }) => quiet)).toEqual([false]);
    await act(async () => f.navigate("/other"));
    await pause(150);
    await act(async () => f.workerReplies[0]!.resolve());
    await pause(300);
    // Its turn came while the app showed another route: no screenshot for it.
    expect(f.workerReplies).toHaveLength(1);
    await act(async () => f.navigate("/home"));
    await pause(300);
    expect(f.workerReplies).toHaveLength(1);
    expect(f.savedThumbnails).toEqual([]);
  } finally {
    await f.close();
  }
}, 15_000);

test("a comment sent on one route while a thumbnail is being taken is saved on that route, without a picture of another", async () => {
  const f = await fixture({ thumbnail: true });
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  beforeDOMThumbnail = () => {
    started.resolve();
    return finish.promise;
  };
  try {
    await f.sendComment(async () => {
      await act(async () => f.eligible.resolve(null));
      await until(() => f.workerReplies.length === 1, "the thumbnail's screenshot");
      await act(async () => f.workerReplies[0]!.reject());
      await started.promise;
    });
    await pause(120);
    await act(async () => f.navigate("/other"));
    await pause(160);
    await act(async () => finish.resolve());
    await pause(300);
    // No screenshot was taken for the comment on the other route.
    expect(f.workerReplies).toHaveLength(1);
    await until(() => f.threads.length === 1, "the comment saved");
    expect(f.threads[0]!.anchor.screen).toBe("/home");
    expect(f.threads[0]!.anchor.evidence.url).toEndWith("/home");
    expect(f.threads[0]!.capture.status).toBe("failed");
  } finally {
    finish.resolve();
    beforeDOMThumbnail = async () => {};
    await f.close();
  }
}, 15_000);

test("a thumbnail whose screenshot was taken while the app showed another address, even for a moment, is not saved", async () => {
  const leaveNavigationApi = withNavigationApi();
  const f = await fixture({ thumbnail: true });
  try {
    await act(async () => f.eligible.resolve(null));
    await until(() => f.workerReplies.length === 1, "the thumbnail's screenshot");
    expect(f.workerReplies[0]!.quiet).toBe(true);
    // An app that draws into a canvas changes only its address, with nothing else on the page: Chrome's screenshot
    // shows the other page, and the app is back long before the page layer's next check of the address.
    await act(async () => {
      window.history.replaceState(null, "", "/other");
      f.workerReplies[0]!.resolve();
      window.history.replaceState(null, "", "/home");
    });
    await pause(600);
    expect(f.savedThumbnails).toEqual([]);
    expect(f.uploads).toEqual([]);
  } finally {
    await f.close();
    leaveNavigationApi();
  }
}, 15_000);

test("a thumbnail the page captures itself is not saved when the app showed another address while it was taken", async () => {
  const leaveNavigationApi = withNavigationApi();
  const f = await fixture({ thumbnail: true });
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  beforeDOMThumbnail = () => {
    started.resolve();
    return finish.promise;
  };
  try {
    await act(async () => f.eligible.resolve(null));
    await until(() => f.workerReplies.length === 1, "the thumbnail's screenshot");
    // Chrome refuses the screenshot, so the page layer captures the page itself, held here.
    await act(async () => f.workerReplies[0]!.reject());
    await started.promise;
    await act(async () => {
      window.history.pushState(null, "", "/other");
      window.history.pushState(null, "", "/home");
    });
    await act(async () => finish.resolve());
    await pause(600);
    expect(f.savedThumbnails).toEqual([]);
    expect(f.uploads).toEqual([]);
  } finally {
    finish.resolve();
    beforeDOMThumbnail = async () => {};
    await f.close();
    leaveNavigationApi();
  }
}, 15_000);
