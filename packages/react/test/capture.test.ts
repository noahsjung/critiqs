import { afterEach, beforeEach, expect, mock, test } from "bun:test";

// The rendering library, replaced so tests control how long copying the page
// takes. Like the real one, it copies elements in one chain of promise
// callbacks, awaiting `onCloneEachNode` after each element.
type Options = {
  sandbox?: HTMLIFrameElement;
  timeout?: number;
  filter?: (node: Node) => boolean;
  includeStyleProperties?: string[] | null;
  onCloneEachNode?: (node: Node) => unknown;
  onCloneNode?: (node: Node) => unknown;
};
let copyElements: (options: Options) => Promise<void> = async () => {};
let lastOptions: Options | null = null;
let destroyed = 0;
let frameWhenCopying: { connected: boolean; loaded: boolean; copied: boolean | undefined } | null = null;
let timeoutWhenCopying: number | null = null;

/**
 * Like the real renderer, before copying it waits for every image and video
 * in the page that hasn't loaded, whatever `filter` keeps, for up to
 * `timeout` milliseconds (0 is no limit). Media in these tests never loads.
 */
async function waitForPageMedia(timeout = 30_000): Promise<void> {
  const unloaded = [...document.querySelectorAll("img, video")].filter((media) =>
    media instanceof HTMLImageElement ? !media.complete : (media as HTMLVideoElement).readyState < 2,
  );
  if (unloaded.length > 0) await new Promise((resolve) => timeout && setTimeout(resolve, timeout));
}

/**
 * Like the real renderer, it copies a video by loading a copy of it, with no
 * time limit: a frame, then a seek to the video's time. A video with a poster
 * and no chosen source is drawn as the poster, a copy without a source skips
 * the load, and a copy that fails to load is drawn without a frame. Like the
 * browser, the copy loads only when its `preload` lets it. happy-dom never
 * chooses a source, so tests set `currentSrc` as the browser would.
 */
async function copyVideo(video: HTMLVideoElement): Promise<void> {
  if (!video.currentSrc && video.poster) return;
  const copy = video.cloneNode(false) as HTMLVideoElement;
  if (video.currentSrc && video.currentSrc !== video.src) copy.src = video.currentSrc;
  const seeked = new Promise((resolve) => copy.addEventListener("seeked", resolve, { once: true }));
  if ((copy.currentSrc || copy.src) !== "") {
    if (copy.preload !== "none") {
      setTimeout(() => {
        copy.dispatchEvent(new Event("loadeddata"));
        setTimeout(() => copy.dispatchEvent(new Event("seeked")));
      });
    }
    const loaded = await new Promise<boolean>((resolve) => {
      copy.addEventListener("loadeddata", () => resolve(true), { once: true });
      copy.addEventListener("error", () => resolve(false), { once: true });
    });
    if (!loaded) return;
  }
  await seeked;
}

mock.module("modern-screenshot", () => ({
  createContext: async (node: Node, options: Options) => {
    await waitForPageMedia(options.timeout);
    return { ...options, node, width: 800, height: 600, drawImageCount: 0 };
  },
  destroyContext: (context: Options) => {
    destroyed++;
    context.sandbox?.remove();
  },
  domToForeignObjectSvg: async (nodeOrContext: Options & { node?: Node }, options?: Options) => {
    lastOptions = options ?? nodeOrContext;
    const frame = lastOptions.sandbox;
    frameWhenCopying = frame ? { connected: frame.isConnected, loaded: frame.contentDocument?.body != null, copied: lastOptions.filter?.(frame) } : null;
    timeoutWhenCopying = lastOptions.timeout ?? null;
    await copyElements(lastOptions);
    for (const video of document.querySelectorAll("video")) if (lastOptions.filter?.(video) !== false) await copyVideo(video);
    await lastOptions.onCloneNode?.(document.documentElement);
    return document.createElementNS("http://www.w3.org/2000/svg", "svg");
  },
}));

const { captureView } = await import("../src/capture.ts");
const { markSuppliedCapture } = await import("../src/capture-supplied.ts");
const { SIDEBAR_OPEN_ATTR, SIDEBAR_WIDTH_VAR } = await import("../src/ui/viewport-push.ts");

const originalGetContext = HTMLCanvasElement.prototype.getContext;
const originalToBlob = HTMLCanvasElement.prototype.toBlob;
const originalDecode = HTMLImageElement.prototype.decode;
const originalCreateImageBitmap = globalThis.createImageBitmap;
const originalInnerWidth = window.innerWidth;
const originalInnerHeight = window.innerHeight;
const originalScrollX = window.scrollX;
const originalScrollY = window.scrollY;
const originalDpr = window.devicePixelRatio;
let decodes = true;
let lastCanvas: { width: number; height: number } | null = null;
let drawImageCalls: number[][] = [];
let strokeRectCalls: number[][] = [];
let scaleCalls: number[][] = [];
/** What was drawn on the capture's canvas, in order: the fill color, then the page. */
let painted: string[] = [];
/** The type and quality each encoding asked for. */
let encodings: [string, number | undefined][] = [];
/** What the browser's encoder answers for each type; by default a JPEG far smaller than the PNG, as for a page with a photo. */
let encoded: Record<string, Blob | null> = {};
const imageOf = (type: string, size: number) => new Blob([new Uint8Array(size)], { type });

beforeEach(() => {
  copyElements = async () => {};
  lastOptions = null;
  destroyed = 0;
  frameWhenCopying = null;
  timeoutWhenCopying = null;
  decodes = true;
  lastCanvas = null;
  drawImageCalls = [];
  strokeRectCalls = [];
  scaleCalls = [];
  painted = [];
  encodings = [];
  encoded = { "image/png": imageOf("image/png", 400_000), "image/jpeg": imageOf("image/jpeg", 150_000) };
  HTMLImageElement.prototype.decode = () => (decodes ? Promise.resolve() : Promise.reject(new Error("EncodingError")));
  const drawing = {
    fillStyle: "",
    drawImage(_image: unknown, ...args: number[]) {
      painted.push("page");
      drawImageCalls.push(args);
    },
    scale(x: number, y: number) {
      scaleCalls.push([x, y]);
    },
    fillRect(...area: number[]) {
      painted.push(`${this.fillStyle} ${area.join(",")}`);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      strokeRectCalls.push([x, y, w, h]);
    },
  };
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    lastCanvas = { width: this.width, height: this.height };
    return drawing;
  } as never;
  HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback, type = "image/png", quality?: number) {
    encodings.push([type, quality]);
    callback(encoded[type] ?? null);
  };
});

afterEach(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  HTMLCanvasElement.prototype.toBlob = originalToBlob;
  HTMLImageElement.prototype.decode = originalDecode;
  globalThis.createImageBitmap = originalCreateImageBitmap;
  Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: originalInnerHeight, configurable: true, writable: true });
  Object.defineProperty(window, "scrollX", { value: originalScrollX, configurable: true, writable: true });
  Object.defineProperty(window, "scrollY", { value: originalScrollY, configurable: true, writable: true });
  Object.defineProperty(window, "devicePixelRatio", { value: originalDpr, configurable: true, writable: true });
  document.documentElement.removeAttribute("style");
  document.documentElement.removeAttribute(SIDEBAR_OPEN_ATTR);
  document.body.innerHTML = "";
});

/** Copies elements without yielding, for `ms`, like a large page. */
const copyFor = (ms: number) => async (options: Options) => {
  const end = performance.now() + ms;
  while (performance.now() < end) await options.onCloneEachNode?.(document.body);
};

test("copies standard CSS properties but not the custom properties every element inherits", async () => {
  document.documentElement.style.setProperty("--brand-color", "#123456");

  expect(await captureView(document.createElement("critiqs-root"), null)).toMatchObject({ status: "captured" });

  const copied = lastOptions?.includeStyleProperties ?? [];
  expect(copied).toContain("display");
  expect(copied.filter((name) => name.startsWith("--"))).toEqual([]);
});

test("leaves every mounted Critiqs out of the copy", async () => {
  const own = document.body.appendChild(document.createElement("critiqs-root"));
  const other = document.body.appendChild(document.createElement("critiqs-root"));
  const content = document.body.appendChild(document.createElement("main"));

  await captureView(own, null);

  expect([own, other, content].map((node) => lastOptions?.filter?.(node))).toEqual([false, false, true]);
});

test("stops copying and fails once the time limit passes, even while copying never yields", async () => {
  copyElements = copyFor(3_000);
  const started = performance.now();

  const result = await captureView(document.createElement("critiqs-root"), null, 100);

  expect(result).toEqual({ status: "failed", reason: "The capture took too long." });
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(destroyed).toBeGreaterThan(0);
  expect(document.querySelectorAll("iframe")).toHaveLength(0);
});

test("lets the page handle timers while it is copied", async () => {
  let ticks = 0;
  const interval = setInterval(() => ticks++, 5);
  let ticksWhileCopying = 0;
  copyElements = async (options) => {
    await copyFor(300)(options);
    ticksWhileCopying = ticks;
  };

  try {
    expect(await captureView(document.createElement("critiqs-root"), null)).toMatchObject({ status: "captured" });
  } finally {
    clearInterval(interval);
  }

  expect(ticksWhileCopying).toBeGreaterThan(0);
  expect(destroyed).toBeGreaterThan(0);
  expect(document.querySelectorAll("iframe")).toHaveLength(0);
});

test("adds the frame used for default styles, loaded, before copying, and removes it afterwards", async () => {
  // Copying yields to the page, so a frame the library added mid-copy could
  // finish loading and replace its document while being read.
  expect(await captureView(document.createElement("critiqs-root"), null)).toMatchObject({ status: "captured" });

  expect(frameWhenCopying).toEqual({ connected: true, loaded: true, copied: false });
  expect(document.querySelectorAll("iframe")).toHaveLength(0);
});

test("fails instead of saving a blank capture when the copied page can't be drawn", async () => {
  decodes = false;

  expect(await captureView(document.createElement("critiqs-root"), null)).toEqual({
    status: "failed",
    reason: "The browser could not draw the copied page.",
  });
  expect(document.querySelectorAll("iframe")).toHaveLength(0);
});

test("fails at the time limit and removes its frame while the renderer waits on media that never loads", async () => {
  // Like a video that never reports its data: no check of the time limit runs.
  copyElements = () => new Promise(() => {});
  const started = performance.now();

  const result = await captureView(document.createElement("critiqs-root"), null, 100);

  expect(result).toEqual({ status: "failed", reason: "The capture took too long." });
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(document.querySelectorAll("iframe")).toHaveLength(0);
});

test("doesn't wait for images the page hasn't loaded, such as lazy images out of view, and gives the copy the rest of the time", async () => {
  const lazy = document.body.appendChild(document.createElement("img"));
  lazy.loading = "lazy";
  lazy.src = "https://prototype.example/below-the-fold.jpg";
  Object.defineProperty(lazy, "complete", { value: false });
  const started = performance.now();

  expect(await captureView(document.createElement("critiqs-root"), null, 2_000)).toMatchObject({ status: "captured" });

  expect(performance.now() - started).toBeLessThan(500);
  // Images and fonts the copy fetches itself still get the time that is left.
  expect(timeoutWhenCopying).toBeGreaterThan(1_500);
});

/** A video in the page with the source the browser chose for it. */
function addVideo(attributes: { preload?: HTMLVideoElement["preload"]; poster?: string; readyState?: number }): HTMLVideoElement {
  const clip = document.body.appendChild(document.createElement("video"));
  if (attributes.preload) clip.preload = attributes.preload;
  if (attributes.poster) clip.poster = attributes.poster;
  clip.src = "https://prototype.example/clip.mp4";
  Object.defineProperty(clip, "currentSrc", { configurable: true, value: clip.src });
  if (attributes.readyState !== undefined) Object.defineProperty(clip, "readyState", { configurable: true, value: attributes.readyState });
  return clip;
}

test("copies a video that shows no frame yet, such as preload=\"none\", as its poster without waiting for a frame, and leaves the video as it was", async () => {
  const clip = addVideo({ preload: "none", poster: "https://prototype.example/clip.jpg" });
  const started = performance.now();

  expect(await captureView(document.createElement("critiqs-root"), null, 2_000)).toMatchObject({ status: "captured" });

  expect(performance.now() - started).toBeLessThan(500);
  expect(Object.hasOwn(clip, "cloneNode")).toBe(false);
  expect(clip.cloneNode(false)).toBeInstanceOf(HTMLVideoElement);
});

test("copies a video with no frame and no poster as an empty box without waiting, and leaves the video as it was", async () => {
  const clip = addVideo({ preload: "none" });
  const started = performance.now();

  expect(await captureView(document.createElement("critiqs-root"), null, 2_000)).toMatchObject({ status: "captured" });

  expect(performance.now() - started).toBeLessThan(500);
  expect(Object.hasOwn(clip, "cloneNode")).toBe(false);
  expect(clip.getAttribute("src")).toBe("https://prototype.example/clip.mp4");
});

test("copies a preload=\"none\" video that has played and shows a frame", async () => {
  addVideo({ preload: "none", readyState: 4 });
  const started = performance.now();

  expect(await captureView(document.createElement("critiqs-root"), null, 2_000)).toMatchObject({ status: "captured" });

  expect(performance.now() - started).toBeLessThan(500);
});

test("leaves a video as it was when the capture fails partway", async () => {
  const clip = addVideo({ preload: "none" });
  copyElements = (options) => {
    options.filter?.(clip);
    return new Promise(() => {});
  };

  expect(await captureView(document.createElement("critiqs-root"), null, 100)).toEqual({ status: "failed", reason: "The capture took too long." });

  expect(Object.hasOwn(clip, "cloneNode")).toBe(false);
});

test("leaves a video as it was when the renderer reaches it after the time limit", async () => {
  const clip = addVideo({ preload: "none" });
  let reached = false;
  copyElements = async (options) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    options.filter?.(clip);
    reached = true;
    throw new Error("The renderer stopped before copying the video.");
  };

  expect(await captureView(document.createElement("critiqs-root"), null, 100)).toEqual({ status: "failed", reason: "The capture took too long." });
  await new Promise((resolve) => setTimeout(resolve, 200));

  expect(reached).toBe(true);
  expect(Object.hasOwn(clip, "cloneNode")).toBe(false);
});

test("changes only the renderer's copy of a video: copies the page makes during the capture are unchanged", async () => {
  const clip = addVideo({ preload: "none" });
  let pageCopy: HTMLVideoElement | null = null;
  copyElements = async (options) => {
    if (options.filter?.(clip) !== false) clip.cloneNode(false);
    await new Promise((resolve) => setTimeout(resolve, 10));
    pageCopy = clip.cloneNode(false) as HTMLVideoElement;
  };

  expect(await captureView(document.createElement("critiqs-root"), null, 2_000)).toMatchObject({ status: "captured" });

  expect(pageCopy!.getAttribute("src")).toBe("https://prototype.example/clip.mp4");
  expect(pageCopy!.src).toBe("https://prototype.example/clip.mp4");
});

test("never copies anything inside a masked element, through shadow roots and slots", async () => {
  const masked = document.body.appendChild(document.createElement("section"));
  masked.setAttribute("data-critiqs-mask", "");
  const text = masked.appendChild(document.createTextNode("Patient: Jane Example"));
  const image = masked.appendChild(document.createElement("img"));
  const host = masked.appendChild(document.createElement("div"));
  const shadowText = host.attachShadow({ mode: "open" }).appendChild(document.createElement("b"));
  const outsideHost = document.body.appendChild(document.createElement("div"));
  const shadow = outsideHost.attachShadow({ mode: "open" });
  const maskedInShadow = shadow.appendChild(document.createElement("div"));
  maskedInShadow.setAttribute("data-critiqs-mask", "");
  const slot = maskedInShadow.appendChild(document.createElement("slot"));
  const slotted = outsideHost.appendChild(document.createElement("span"));
  // Browsers report where a light child is shown; the test DOM does not.
  Object.defineProperty(slotted, "assignedSlot", { value: slot });
  const plain = document.body.appendChild(document.createElement("p"));

  await captureView(document.createElement("critiqs-root"), null);

  const copied = (node: Node) => lastOptions?.filter?.(node);
  expect([masked, plain, outsideHost, maskedInShadow].map(copied)).toEqual([true, true, true, true]);
  expect([text, image, host, shadowText, slotted].map(copied)).toEqual([false, false, false, false, false]);
});

test("covers a masked element's copy: no content, attributes or generated text, filled with the mask color", async () => {
  const copy = document.createElement("img");
  copy.setAttribute("data-critiqs-mask", "");
  copy.setAttribute("src", "https://example.test/private.png");
  copy.setAttribute("class", "tip generated-before");
  copy.setAttribute("value", "Private value");
  copy.setAttribute("style", "width: 120px; height: 60px; background: red");
  copy.appendChild(document.createTextNode("Private text"));
  copyElements = async (options) => {
    await options.onCloneEachNode?.(copy);
  };

  expect(await captureView(document.createElement("critiqs-root"), null)).toMatchObject({ status: "captured" });

  expect(copy.childNodes).toHaveLength(0);
  expect(copy.getAttributeNames()).toEqual(["style"]);
  expect(copy.style.getPropertyValue("width")).toBe("120px");
  expect(copy.style.getPropertyValue("color")).toBe("transparent");
  expect(copy.style.getPropertyValue("background")).toContain("#6b7280");
});

for (const tag of ["canvas", "video", "iframe"]) {
  test(`fails safely before a directly masked ${tag} loses its privacy marker in a renderer replacement`, async () => {
    const source = document.body.appendChild(document.createElement(tag));
    source.setAttribute("data-critiqs-mask", "");
    copyElements = async (options) => {
      options.filter?.(source);
      // These renderer replacements do not retain the source attributes.
      await options.onCloneEachNode?.(document.createElement("img"));
    };

    expect(await captureView(document.createElement("critiqs-root"), null)).toEqual({
      status: "failed",
      reason: "The browser could not safely hide the private media in this page.",
    });
    expect(source.hasAttribute("data-critiqs-mask")).toBe(true);
    expect(document.querySelectorAll("iframe").length).toBe(tag === "iframe" ? 1 : 0);
  });
}

test("a containing privacy mask excludes replacement media before the renderer reads it", async () => {
  const container = document.body.appendChild(document.createElement("section"));
  container.setAttribute("data-critiqs-mask", "");
  const media = ["canvas", "video", "iframe"].map((tag) => container.appendChild(document.createElement(tag)));
  copyElements = async (options) => {
    expect(options.filter?.(container)).toBe(true);
    for (const node of media) expect(options.filter?.(node)).toBe(false);
    await options.onCloneEachNode?.(container.cloneNode(false));
  };

  expect(await captureView(document.createElement("critiqs-root"), null)).toMatchObject({ status: "captured" });
});

test("crops the pushed right-hand sidebar strip from full-screen captures while preserving exact 1:1 marker coordinates", async () => {
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true, writable: true });
  Object.defineProperty(window, "scrollX", { value: 40, configurable: true, writable: true });
  Object.defineProperty(window, "scrollY", { value: 120, configurable: true, writable: true });
  Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true, writable: true });

  // Without viewport push: full 1280x800 at 2x DPR.
  expect(await captureView(document.createElement("critiqs-root"), { x: 240, y: 220, width: 100, height: 32 })).toMatchObject({ status: "captured" });
  expect(lastCanvas).toEqual({ width: 2560, height: 1600 });
  expect(scaleCalls).toEqual([[2, 2]]);
  expect(strokeRectCalls).toEqual([[240 - 40 - 2, 220 - 120 - 2, 104, 36]]);

  // With desktop viewport push (360px sidebar): canvas width crops to (1280 - 360) * 2 = 1840px (no blank right strip),
  // drawImage keeps 1:1 scale so content is clipped rather than squished, and marker coordinates match the exact pushed layout.
  drawImageCalls = [];
  strokeRectCalls = [];
  scaleCalls = [];
  document.documentElement.setAttribute(SIDEBAR_OPEN_ATTR, "");
  document.documentElement.style.setProperty(SIDEBAR_WIDTH_VAR, "360px");

  expect(await captureView(document.createElement("critiqs-root"), { x: 240, y: 220, width: 100, height: 32 })).toMatchObject({ status: "captured" });
  expect(lastCanvas).toEqual({ width: 1840, height: 1600 });
  expect(drawImageCalls).toEqual([[0, 0, 800 * 2, 600 * 2]]);
  expect(scaleCalls).toEqual([[2, 2]]);
  expect(strokeRectCalls).toEqual([[240 - 40 - 2, 220 - 120 - 2, 104, 36]]);
});

test("markSuppliedCapture also crops the pushed right-hand strip while keeping marker coordinates exact", async () => {
  document.documentElement.setAttribute(SIDEBAR_OPEN_ATTR, "");
  document.documentElement.style.setProperty(SIDEBAR_WIDTH_VAR, "360px");
  globalThis.createImageBitmap = (async () => ({ width: 2560, height: 1600, close() {} })) as unknown as typeof createImageBitmap;

  const result = await markSuppliedCapture(new Blob(["png"], { type: "image/png" }), {
    marker: { x: 300, y: 180, width: 80, height: 24 },
    scroll: { x: 20, y: 50 },
    viewport: { width: 1280, height: 800 },
  });

  expect(result).toMatchObject({ status: "captured" });
  expect(lastCanvas).toEqual({ width: 1840, height: 1600 });
  expect(scaleCalls).toEqual([[2, 2]]);
  expect(strokeRectCalls).toEqual([[300 - 20 - 2, 180 - 50 - 2, 84, 28]]);
});

/** The view as the page's own capture and as a screenshot from outside the page, such as the extension's. */
const captures = {
  "the page's own capture": () => captureView(document.createElement("critiqs-root"), null),
  "a supplied screenshot": () => {
    globalThis.createImageBitmap = (async () => ({ width: 1280, height: 800, close() {} })) as unknown as typeof createImageBitmap;
    return markSuppliedCapture(imageOf("image/png", 10), { marker: null, scroll: { x: 0, y: 0 }, viewport: { width: 1280, height: 800 } });
  },
};
const PNG = "image/png";
const JPEG = "image/jpeg";
const captured = (type: string, size: number) => ({ status: "captured", type, size });

for (const [name, capture] of Object.entries(captures)) {
  const saved = async () => {
    const result = await capture();
    return result.status === "captured" ? { status: "captured", type: result.image.type, size: result.image.size } : result;
  };

  test(`${name} is saved as a JPEG only when that is at least 100 KB smaller than the exact PNG`, async () => {
    expect(await saved()).toEqual(captured(JPEG, 150_000));
    expect(encodings).toEqual([[PNG, undefined], [JPEG, 0.92]]);

    encoded = { [PNG]: imageOf(PNG, 250_000), [JPEG]: imageOf(JPEG, 150_000) };
    expect(await saved()).toEqual(captured(JPEG, 150_000));
    encoded = { [PNG]: imageOf(PNG, 249_999), [JPEG]: imageOf(JPEG, 150_000) };
    expect(await saved()).toEqual(captured(PNG, 249_999));
    encoded = { [PNG]: imageOf(PNG, 20_000), [JPEG]: imageOf(JPEG, 60_000) };
    expect(await saved()).toEqual(captured(PNG, 20_000));
  });

  test(`${name} stays a PNG when the browser can't encode a JPEG`, async () => {
    // The standard answer to a type the browser can't encode is a PNG.
    encoded = { [PNG]: imageOf(PNG, 400_000), [JPEG]: imageOf(PNG, 150_000) };
    expect(await saved()).toEqual(captured(PNG, 400_000));
    encoded = { [PNG]: imageOf(PNG, 400_000), [JPEG]: null };
    expect(await saved()).toEqual(captured(PNG, 400_000));
  });

  test(`${name} fails when it can't be encoded, and only when what would be saved is over 8 MB`, async () => {
    encoded = { [PNG]: imageOf(PNG, 9 * 1024 * 1024), [JPEG]: imageOf(JPEG, 900_000) };
    expect(await saved()).toEqual(captured(JPEG, 900_000));
    encoded = { [PNG]: imageOf(PNG, 9 * 1024 * 1024), [JPEG]: null };
    expect(await saved()).toEqual({ status: "failed", reason: "The capture was too large to save." });
    encoded = {};
    expect(await saved()).toEqual({ status: "failed", reason: "The capture could not be encoded." });
  });
}

const NONE = "rgba(0, 0, 0, 0)";

/** Runs `run` while the page's elements have these computed background colors; `probe` is the browser's own color, which the test DOM doesn't know. */
async function withPageColors<T>({ probe = "rgb(255, 255, 255)", html = NONE, body = NONE }: { probe?: string; html?: string; body?: string }, run: () => Promise<T>): Promise<T> {
  const globals = globalThis as { getComputedStyle: typeof getComputedStyle };
  const original = globals.getComputedStyle;
  const colors: Record<string, string> = { "critiqs-probe": probe, html, body };
  globals.getComputedStyle = ((element: Element, pseudo?: string | null) => {
    const style = original.call(window, element, pseudo);
    const color = colors[element.localName];
    if (color === undefined) return style;
    return new Proxy(style, {
      get(target, name) {
        if (name === "backgroundColor") return color;
        if (name === "backgroundImage") return "none";
        const value = Reflect.get(target, name, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }) as typeof getComputedStyle;
  try {
    return await run();
  } finally {
    globals.getComputedStyle = original;
  }
}

test("a page shorter than the window is captured on the background the browser shows below it: <html>'s, or <body>'s where <html> has none", async () => {
  const own = "rgba(200, 0, 0, 0.5)";
  /** The last color painted over the whole view before the page, and the color left on the copied <body>. */
  const capture = async (colors: { html?: string; body?: string }) => {
    painted = [];
    const copy = document.createElement("html");
    const body = copy.appendChild(document.createElement("body"));
    body.style.backgroundColor = colors.body ?? NONE;
    copyElements = async (options) => void (await options.onCloneNode?.(copy));
    expect(await withPageColors(colors, captures["the page's own capture"])).toMatchObject({ status: "captured" });
    return { behind: painted.at(-2)?.replace(/ [\d,]+$/, ""), body: body.style.backgroundColor };
  };

  // Painted once: a see-through color on the copied <body> too would come out darker than on screen.
  expect(await capture({ body: own })).toEqual({ behind: own, body: "transparent" });
  // A solid one is copied as it is: painting it twice changes nothing.
  expect(await capture({ body: "rgb(15, 17, 21)" })).toEqual({ behind: "rgb(15, 17, 21)", body: "rgb(15, 17, 21)" });
  // <html>'s own color goes behind everything, and <body> keeps its own.
  expect(await capture({ html: "rgb(15, 17, 21)", body: own })).toEqual({ behind: "rgb(15, 17, 21)", body: own });
  expect(await capture({ html: "rgb(0, 0, 0)" })).toEqual({ behind: "rgb(0, 0, 0)", body: NONE });

  // A masked <body> keeps its cover.
  document.body.setAttribute("data-critiqs-mask", "");
  try {
    expect(await capture({ body: own })).toEqual({ behind: own, body: own });
  } finally {
    document.body.removeAttribute("data-critiqs-mask");
  }
});

test("a capture that fails while reading the browser's background leaves nothing in the page", async () => {
  const before = document.documentElement.innerHTML;
  const globals = globalThis as { getComputedStyle: typeof getComputedStyle };
  const original = globals.getComputedStyle;
  globals.getComputedStyle = ((element: Element, pseudo?: string | null) => {
    if (element.localName === "critiqs-probe") throw new Error("No styles.");
    return original.call(window, element, pseudo);
  }) as typeof getComputedStyle;
  try {
    expect(await captures["the page's own capture"]()).toEqual({ status: "failed", reason: "No styles." });
  } finally {
    globals.getComputedStyle = original;
  }
  expect(document.documentElement.innerHTML).toBe(before);
});

test("paints the browser's own background before the page, so a page with none doesn't turn black in a JPEG", async () => {
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true, writable: true });
  Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true, writable: true });
  const before = document.documentElement.innerHTML;

  await withPageColors({ probe: "rgb(18, 18, 18)" }, captures["the page's own capture"]);
  expect(painted).toEqual(["#ffffff 0,0,1280,800", "rgb(18, 18, 18) 0,0,1280,800", `${NONE} 0,0,1280,800`, "page"]);
  expect(document.documentElement.innerHTML).toBe(before);

  painted = [];
  await captures["a supplied screenshot"]();
  expect(painted).toEqual(["#ffffff 0,0,1280,800", "page"]);
});
