import type { Rect } from "@critiqs/core";
import { createContext, destroyContext, domToForeignObjectSvg, type Context } from "modern-screenshot";
import { encodeCapture } from "./capture-encode.ts";
import { isCritiqsHostElement, MASK_ATTRIBUTE } from "./constants.ts";
import { activeViewportPushWidth } from "./ui/viewport-push.ts";

const CAPTURE_TIMEOUT_MS = 10_000;
/** How long copying the page runs before the page gets a turn to handle input and timers. */
const SLICE_MS = 30;
const MAX_CAPTURE_BYTES = 8 * 1024 * 1024;
const MARKER_COLOR = "#0d63f3";
const MASK_COLOR = "#6b7280";
const TOO_LONG = "The capture took too long.";
/** How long the renderer waits for the page's own images and videos: as short as it allows (0 means no limit). */
const PAGE_MEDIA_WAIT_MS = 1;

export type CaptureResult = { status: "captured"; image: Blob } | { status: "failed"; reason: string };

/**
 * Captures what the reviewer sees, rendered from the page's structure (DOM),
 * with the target outlined. Critiqs's own interface is left out: `exclude` and
 * every other mounted Critiqs, such as a second `<Critiqs />` or one still
 * being removed, are skipped while the page is copied, so nothing on screen is
 * hidden or changed. Elements marked with `data-critiqs-mask` are covered in
 * the copy itself, wherever they are when it is made. The page keeps
 * responding while it is copied, and a
 * capture that runs past its time limit stops and fails. DOM rendering can
 * miss embedded content and drawn graphics, so failures are reported for the
 * reviewer to supply a screenshot instead.
 */
export async function captureView(
  exclude: Element,
  marker: Rect | null,
  timeoutMs = CAPTURE_TIMEOUT_MS,
): Promise<CaptureResult> {
  const render: Render = { context: null, videos: [] };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const image = await Promise.race([
      renderViewport(exclude, marker, performance.now() + timeoutMs, render),
      // The renderer can wait on media that never loads, where no check of the
      // time limit runs; stop waiting for it at the limit all the same.
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(TOO_LONG)), timeoutMs);
      }),
    ]);
    if (image.size > MAX_CAPTURE_BYTES) return { status: "failed", reason: "The capture was too large to save." };
    return { status: "captured", image };
  } catch (error) {
    return { status: "failed", reason: describeFailure(error) };
  } finally {
    clearTimeout(timer);
    if (render.context !== null) destroyContext(render.context);
    for (const video of render.videos.splice(0)) video.restore();
  }
}

/** The renderer's state for one capture, so it is removed however the capture ends. */
type Render = { context: Context | null; videos: CopiedVideo[] };

async function renderViewport(exclude: Element, marker: Rect | null, deadline: number, render: Render): Promise<Blob> {
  const { scrollX, scrollY, innerWidth, innerHeight } = window;
  const scale = Math.min(window.devicePixelRatio || 1, 2);

  // The page is copied in one chain of promise callbacks, which leaves no turn
  // for input, timers, or the time limit until it ends. Check the limit at
  // every copied element and phase, and yield to the page between slices.
  const checkTime = () => {
    if (performance.now() > deadline) throw new Error(TOO_LONG);
  };
  let sliceStart = performance.now();
  const pace = async (copy?: Node) => {
    // Masked content is covered as the element is copied, so a masked element
    // that moves while the page is copied is covered where it was copied.
    if (isElement(copy) && copy.hasAttribute(MASK_ATTRIBUTE)) cover(copy);
    checkTime();
    if (performance.now() - sliceStart < SLICE_MS) return;
    await delay(0);
    sliceStart = performance.now();
    checkTime();
  };

  // Behind the whole viewport the browser shows <html>'s background color, or
  // <body>'s where <html> has neither a background image nor a visible
  // background color and neither element blocks propagation via CSS containment
  // (`contain`, `container-type`, or `content-visibility`; CSS Backgrounds
  // Level 3 §2.11.2, CSS Containment Level 2 §3.1). That color is painted once
  // on the canvas below, so a translucent color (0 < alpha < 1) must be cleared
  // from the cloned element that supplied it to avoid double-painting.
  const root = getComputedStyle(document.documentElement);
  const bodyStyle = document.body === null ? null : getComputedStyle(document.body);
  const fromBody =
    bodyStyle !== null &&
    root.backgroundImage === "none" &&
    colorAlpha(root.backgroundColor) === 0 &&
    !blocksBackgroundPropagation(root) &&
    !blocksBackgroundPropagation(bodyStyle);
  const background = (fromBody ? bodyStyle : root).backgroundColor;
  const backgroundAlpha = colorAlpha(background);
  const hasBackground = backgroundAlpha > 0;
  const translucent = backgroundAlpha > 0 && backgroundAlpha < 1;

  const styleFrame = document.createElement("iframe");
  const context = await createContext(document.documentElement, {
    scale,
    backgroundColor: backgroundAlpha < 1 ? "transparent" : background,
    filter: (node) => {
      if (node === exclude || node === styleFrame || isCritiqsHost(node) || isInsideMask(node)) return false;
      // The renderer replaces these source nodes without their attributes.
      // Its public clone callback cannot identify the replacement reliably:
      // fail before reading the media instead of returning an unmasked image.
      // A marked containing element still covers the whole region normally.
      if (isElement(node) && node.hasAttribute(MASK_ATTRIBUTE) && /^(canvas|video|iframe)$/.test(node.localName)) {
        throw new Error("The browser could not safely hide the private media in this page.");
      }
      if (isVideo(node)) {
        const video = copyAsShown(node);
        if (video !== null) render.videos.push(video);
      }
      return true;
    },
    features: { restoreScrollPosition: true },
    // Before copying, the renderer waits for every image and video in the
    // page to load, whatever `filter` keeps. Lazy images out of view and
    // videos that preload nothing never load, so each capture used up its
    // whole time limit. The copy shows the page as it is now and fetches the
    // images it draws itself, so it doesn't wait for the page's media.
    timeout: PAGE_MEDIA_WAIT_MS,
    includeStyleProperties: standardProperties(),
    onCloneEachNode: pace,
    onCloneNode: (copy) => {
      checkTime();
      if (!translucent) return;
      if (fromBody) {
        if (document.body !== null && !document.body.hasAttribute(MASK_ATTRIBUTE)) {
          (copy as Element).querySelector<HTMLElement>(":scope > body")?.style.setProperty("background-color", "transparent", "important");
        }
      } else if (!document.documentElement.hasAttribute(MASK_ATTRIBUTE)) {
        (copy as HTMLElement).style.setProperty("background-color", "transparent", "important");
      }
    },
    onEmbedNode: checkTime,
    onCreateForeignObjectSvg: checkTime,
  });
  // What the copy fetches, such as images and fonts, gets the rest of the time.
  context.timeout = Math.max(1, deadline - performance.now());
  let page: HTMLImageElement;
  try {
    render.context = context;
    checkTime();
    // The renderer reads default styles from a frame it would otherwise add
    // mid-copy; once the copy yields, that frame could finish loading and
    // replace its document while being read. Add it loaded instead.
    context.sandbox = styleFrame;
    await loadStyleFrame(styleFrame, deadline);
    checkTime();
    page = await decodeSvg(await domToForeignObjectSvg(context), deadline);
    checkTime();
  } finally {
    for (const video of render.videos.splice(0)) video.restore();
    destroyContext(context);
  }

  // Keep only the visible part of the page. `restoreScrollPosition` already
  // shifts the page by the document's scroll (and keeps nested scroll
  // containers scrolled), so its top left is the view. When desktop viewport
  // push reserves the right strip for Critiqs's sidebar, crop that strip off
  // so captures show only the host page while keeping 1:1 coordinate parity
  // with `marker` (measured in the same pushed layout).
  const pushWidth = activeViewportPushWidth();
  const captureWidth = Math.max(1, innerWidth - pushWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(captureWidth * scale);
  canvas.height = Math.round(innerHeight * scale);
  const drawing = canvas.getContext("2d");
  if (drawing === null) throw new Error("The browser could not create a drawing surface.");
  // Paint what the browser shows behind the whole viewport so short pages keep
  // their resolved background below their content and pages without a
  // background keep the browser's Canvas color. White comes first in case the
  // browser doesn't report a Canvas color.
  const systemBackground = browserBackground();
  const behind = ["#ffffff", ...(colorAlpha(systemBackground) > 0 ? [systemBackground] : []), ...(hasBackground ? [background] : [])];
  const drawPage = () => {
    drawing.clearRect(0, 0, canvas.width, canvas.height);
    for (const color of behind) {
      drawing.fillStyle = color;
      drawing.fillRect(0, 0, canvas.width, canvas.height);
    }
    drawing.drawImage(page, 0, 0, context.width * scale, context.height * scale);
  };
  drawPage();
  // Browsers can paint images inside the page's SVG only on a later draw, so
  // draw again once per image, as the renderer does.
  for (let index = 0; index < context.drawImageCount; index++) {
    await delay(index + 100);
    checkTime();
    drawPage();
  }

  drawing.scale(scale, scale);
  if (marker !== null) {
    drawing.strokeStyle = MARKER_COLOR;
    drawing.lineWidth = 3;
    drawing.strokeRect(marker.x - scrollX - 2, marker.y - scrollY - 2, marker.width + 4, marker.height + 4);
  }

  const image = await encodeCapture(canvas, { deadline, maxBytes: MAX_CAPTURE_BYTES });
  if (image === null) throw new Error("The capture could not be encoded.");
  return image;
}

/**
 * Extracts the alpha channel (0..1) of a CSS computed color string across
 * legacy (`rgba`, `hsla`), CSS Color 4 slash (`rgb(... / a)`, `oklch(... / a)`,
 * `color(... / a)`), `transparent`, and 4/8-digit hex notations.
 */
export function colorAlpha(color: string): number {
  const s = color.trim().toLowerCase();
  if (s === "" || s === "transparent") return 0;
  const slash = /\/\s*(none|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(%?)\s*\)$/.exec(s);
  if (slash !== null) return parseAlphaToken(slash[1]!, slash[2]!);
  const comma = /^(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*(none|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(%?)\s*\)$/.exec(s);
  if (comma !== null) return parseAlphaToken(comma[1]!, comma[2]!);
  if (/^#[0-9a-f]{4}$/.test(s)) return parseInt(s[4]! + s[4]!, 16) / 255;
  if (/^#[0-9a-f]{8}$/.test(s)) return parseInt(s.slice(7, 9), 16) / 255;
  return 1;
}

function parseAlphaToken(value: string, percent: string): number {
  if (value === "none") return 0;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 1;
  const scaled = percent === "%" ? parsed / 100 : parsed;
  return Math.min(1, Math.max(0, scaled));
}

/**
 * Whether an element's CSS containment stops `<body>`'s background from
 * propagating to the viewport canvas: any `contain` other than `none`,
 * `container-type` with size/inline-size containment, or `content-visibility`
 * other than `visible` (`auto` / `hidden`).
 */
function blocksBackgroundPropagation(style: CSSStyleDeclaration): boolean {
  const contain = (style.contain ?? "").trim().toLowerCase();
  if (contain !== "" && contain !== "none") return true;
  const containerType = ((style as CSSStyleDeclaration & { containerType?: string }).containerType ?? "").trim().toLowerCase();
  if (/\b(?:size|inline-size)\b/.test(containerType)) return true;
  const contentVisibility = ((style as CSSStyleDeclaration & { contentVisibility?: string }).contentVisibility ?? "").trim().toLowerCase();
  if (contentVisibility !== "" && contentVisibility !== "visible") return true;
  return false;
}

/** The color the browser shows behind the page: white, or dark where the page's `color-scheme` is dark. */
function browserBackground(): string {
  const probe = document.createElement("critiqs-probe");
  probe.style.setProperty("display", "none", "important");
  probe.style.setProperty("background-color", "Canvas", "important");
  try {
    document.documentElement.appendChild(probe);
    return getComputedStyle(probe).backgroundColor;
  } finally {
    probe.remove();
  }
}

/** `HTMLMediaElement.HAVE_CURRENT_DATA`: the video has a frame to show. */
const HAVE_CURRENT_DATA = 2;

/** A video whose next copy is made as the page shows it, until that copy or `restore`. */
type CopiedVideo = { restore: () => void };

function isVideo(node: Node): node is HTMLVideoElement {
  return isElement(node) && node.localName === "video";
}

/**
 * The renderer copies a video by loading a copy of it, then waiting for a
 * frame and a seek to the video's time, with no time limit. A copy that can't
 * get what the video shows never finishes, and the capture fails at its time
 * limit. So the copy loads the way the page shows the video:
 * - With a frame, including a video that preloads nothing but was played,
 *   the copy loads that frame.
 * - With no frame yet (`preload="none"` before it plays, no source, a broken
 *   one) and a poster, the copy fails to load at once, and the renderer draws
 *   the poster.
 * - With neither, the copy has nothing to load, and the renderer draws an
 *   empty box of the video's size.
 * The renderer copies the video right after `filter` keeps it, so the change
 * undoes itself on that first copy, and copies the page makes keep their own
 * behavior. `restore` undoes it if the renderer never copies the video. A video
 * with a poster and no source chosen is drawn as its poster without a copy, so
 * nothing changes for it.
 */
function copyAsShown(video: HTMLVideoElement): CopiedVideo | null {
  if (!video.currentSrc && video.poster) return null;
  const own = Object.getOwnPropertyDescriptor(video, "cloneNode");
  const cloneNode = video.cloneNode;
  const restore = () => {
    if (video.cloneNode !== copyOnce) return;
    if (own === undefined) delete (video as { cloneNode?: unknown }).cloneNode;
    else Object.defineProperty(video, "cloneNode", own);
  };
  function copyOnce(deep?: boolean): Node {
    restore();
    const copy = cloneNode.call(video, deep) as HTMLVideoElement;
    if (video.readyState >= HAVE_CURRENT_DATA) {
      if (copy.preload === "none") copy.preload = "auto";
    } else if (video.poster) {
      copy.preload = "none";
      setTimeout(() => copy.dispatchEvent(new Event("error")));
    } else {
      // The renderer gives the copy the source the video chose; keep it without one.
      copy.removeAttribute("src");
      Object.defineProperty(copy, "src", { configurable: true, get: () => "", set: () => {} });
      setTimeout(() => copy.dispatchEvent(new Event("seeked")));
    }
    return copy;
  }
  Object.defineProperty(video, "cloneNode", { configurable: true, writable: true, value: copyOnce });
  return { restore };
}

function loadStyleFrame(frame: HTMLIFrameElement, deadline: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, deadline - performance.now()));
    frame.addEventListener("load", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    frame.width = "0";
    frame.height = "0";
    frame.tabIndex = -1;
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position: fixed; visibility: hidden; border: 0;";
    frame.srcdoc = '<!DOCTYPE html><meta charset="UTF-8"><title></title><body>';
    document.body.appendChild(frame);
  });
}

/**
 * Loads the copied page as an image. Unlike the renderer, which draws an
 * image that failed to load as nothing, a page that can't be decoded in time
 * fails the capture instead of saving a blank one.
 */
async function decodeSvg(svg: SVGElement, deadline: number): Promise<HTMLImageElement> {
  const markup = new XMLSerializer()
    .serializeToString(svg)
    .replace(/[\u0000-\u0008\v\f\u000E-\u001F\uD800-\uDFFF￾￿]/gu, "");
  const image = new Image();
  image.decoding = "sync";
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      image.decode().catch(() => {
        throw new Error("The browser could not draw the copied page.");
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          image.src = "";
          reject(new Error(TOO_LONG));
        }, Math.max(0, deadline - performance.now()));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  return image;
}

/**
 * The CSS properties copied onto each element: every standard property, but no
 * custom properties (`--name`). Computed values already have `var()` resolved,
 * and design systems define thousands of custom properties that every element
 * inherits; copying them onto each element made captures take tens of seconds.
 */
function standardProperties(): string[] {
  const style = getComputedStyle(document.documentElement);
  const names: string[] = [];
  for (let index = 0; index < style.length; index++) {
    const name = style.item(index);
    if (!name.startsWith("--")) names.push(name);
  }
  return names;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Whether a node is inside a masked element, through shadow roots and the
 * slots that show it, so none of its text, images, or controls is copied.
 */
function isInsideMask(node: Node): boolean {
  for (let current = composedParent(node); current !== null; current = composedParent(current)) {
    if (isElement(current) && current.hasAttribute(MASK_ATTRIBUTE)) return true;
  }
  return false;
}

function composedParent(node: Node): Node | null {
  const slot = (node as Element | Text).assignedSlot;
  if (slot) return slot;
  const parent = node.parentNode;
  return parent?.nodeType === Node.DOCUMENT_FRAGMENT_NODE && "host" in parent ? (parent as ShadowRoot).host : parent;
}

/**
 * Covers a masked element's copy: it keeps its box, but none of its content,
 * attributes (such as an image source or a field's value), or classes (which
 * carry generated text), and is filled with the mask color.
 */
function cover(copy: Element): void {
  copy.replaceChildren();
  for (const name of copy.getAttributeNames()) if (name !== "style") copy.removeAttribute(name);
  const style = (copy as HTMLElement | SVGElement).style;
  style.setProperty("background", MASK_COLOR, "important");
  style.setProperty("color", "transparent", "important");
  style.setProperty("-webkit-text-fill-color", "transparent", "important");
  style.setProperty("border-color", MASK_COLOR, "important");
  style.setProperty("box-shadow", "none", "important");
  style.setProperty("text-shadow", "none", "important");
  style.setProperty("outline", "none", "important");
}

function isCritiqsHost(node: Node): boolean {
  return isElement(node) && isCritiqsHostElement(node);
}

/** Nodes inside a same-origin frame belong to another window's constructors. */
function isElement(node: Node | undefined): node is Element {
  return node?.nodeType === Node.ELEMENT_NODE;
}

function describeFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/tainted|SecurityError|cross-origin/i.test(message)) {
    return "The page shows content from another site that the browser does not allow Critiqs to capture.";
  }
  return message === "" ? "The page could not be captured." : message;
}
