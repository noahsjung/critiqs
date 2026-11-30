import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Toolbar } from "../src/ui/Toolbar.tsx";

// The toolbar sits at the bottom of the window, and moves to the top when it would cover the element being commented
// on. Whether it covers it depends on the element's box and on where the bar itself is: the window's size, the
// sidebar's edge, how far the bar was dragged, and whether it is collapsed. When any of those changes while the
// element stays where it is, the toolbar decides again (issue #116), and it decides only then, so a panel that
// re-renders often never sets its state over and over (the render loop of T9.15).

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const MARGIN = 16;
const WIDE = 244;
const NARROW = 40;
const TALL = 44;

let root: Root | null = null;
let host: HTMLElement | null = null;
const restore: (() => void)[] = [];
const window0 = { width: window.innerWidth, height: window.innerHeight };

function setWindow(width: number, height: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true, writable: true });
  window.dispatchEvent(new Event("resize"));
}

/** A layout for the toolbar, as a browser lays it out: its size, and its box from where its style puts it. */
beforeEach(() => {
  localStorage.clear();
  setWindow(1280, 800);
  const isBar = (element: Element) => element.getAttribute?.("role") === "toolbar";
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
  const rect = HTMLElement.prototype.getBoundingClientRect;
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return isBar(this) ? (this.classList.contains("collapsed") ? NARROW : WIDE) : 0; } });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return isBar(this) ? (this.classList.contains("collapsed") ? NARROW : TALL) : 0; } });
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (!isBar(this)) return rect.call(this);
    const w = this.offsetWidth;
    const h = this.offsetHeight;
    const left = Number.parseFloat(this.style.left) - w / 2;
    const top = this.style.top !== "" ? Number.parseFloat(this.style.top) : window.innerHeight - MARGIN - h;
    return new DOMRect(left, top, w, h);
  };
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => undefined;
  restore.push(() => {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", width);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", height);
    HTMLElement.prototype.getBoundingClientRect = rect;
  });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  for (const undo of restore.splice(0)) undo();
  setWindow(window0.width, window0.height);
  localStorage.clear();
});

const PROPS = {
  mode: "comment" as const, onMode: () => undefined, sidebarOpen: false, onToggleSidebar: () => undefined, unreadCount: 0, reviewer: null,
  onSignIn: () => undefined, onSignOut: () => undefined, onRename: () => undefined, onYourAi: null, onYourTrackers: null,
  onOrganization: null, onBilling: null, onNotifications: null,
  mockupAvailable: true, needsSetup: false, onSetup: () => undefined,
};
type Box = { x: number; y: number; width: number; height: number };

/** Draws the toolbar avoiding `box`, handed a new object of the same numbers each time, as the panel measures it. */
async function draw(box: Box, sidebarLeft?: number) {
  if (host === null) {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  }
  await act(async () => root!.render(<Toolbar {...PROPS} avoid={{ ...box }} sidebarLeft={sidebarLeft} />));
}
const bar = () => host!.querySelector<HTMLElement>('[role="toolbar"]')!;
const where = () => (bar().style.top !== "" ? "top" : "bottom");
const resize = (width: number, height: number) => act(async () => setWindow(width, height));

test("#116 the window's height changes so the bar would cover the element: it moves to the top, and back when it no longer would", async () => {
  // Centered on 1280: the bar spans 518 to 762. The element sits at 600 to 640 down the window.
  const box = { x: 600, y: 600, width: 80, height: 40 };
  await draw(box);
  expect(where()).toBe("bottom");
  await resize(1280, 660);
  expect(where()).toBe("top");
  await resize(1280, 800);
  expect(where()).toBe("bottom");
});

test("#116 the window's width changes so the bar, centered, would cover the element: it moves to the top, and back", async () => {
  const box = { x: 100, y: 745, width: 80, height: 30 };
  await draw(box);
  expect(where()).toBe("bottom");
  // Centered on 400: the bar spans 78 to 322.
  await resize(400, 800);
  expect(where()).toBe("top");
  await resize(1280, 800);
  expect(where()).toBe("bottom");
});

test("#116 the sidebar's edge moves so the bar, beside it, would cover the element: it moves to the top, and back", async () => {
  const box = { x: 300, y: 745, width: 80, height: 30 };
  await draw(box);
  expect(where()).toBe("bottom");
  // Beside a sidebar from 700: the bar centers on 350 and spans 228 to 472.
  await draw(box, 700);
  expect(where()).toBe("top");
  await draw(box, undefined);
  expect(where()).toBe("bottom");
});

test("#116 the bar dragged sideways over the element: it moves to the top; dragged back, to the bottom", async () => {
  const box = { x: 900, y: 745, width: 80, height: 30 };
  await draw(box);
  expect(where()).toBe("bottom");
  const drag = async (from: number, to: number) => {
    const handle = bar().querySelector<HTMLElement>(".handle")!;
    await act(async () => void handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: from, pointerId: 1 })));
    await act(async () => void handle.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: to, pointerId: 1 })));
    await act(async () => void handle.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: to, pointerId: 1 })));
  };
  // 300 to the right: the bar centers on 940 and spans 818 to 1062.
  await drag(100, 400);
  expect(bar().style.left).toBe("940px");
  expect(where()).toBe("top");
  await drag(400, 100);
  expect(bar().style.left).toBe("640px");
  expect(where()).toBe("bottom");
});

test("#116 collapsed, the narrow bar no longer covers the element: it goes back to the bottom; expanded, to the top again", async () => {
  // The wide bar (518 to 762) covers it; the collapsed one (620 to 660) doesn't.
  const box = { x: 700, y: 745, width: 50, height: 30 };
  await draw(box);
  expect(where()).toBe("top");
  await act(async () => bar().querySelector<HTMLButtonElement>('button[aria-label="Collapse toolbar"]')!.click());
  expect(bar().classList.contains("collapsed")).toBe(true);
  expect(where()).toBe("bottom");
  await act(async () => bar().querySelector<HTMLButtonElement>('button[aria-label="Show Critiqs toolbar"]')!.click());
  expect(where()).toBe("top");
});

test("T9.15 rendered many times with a new rect object of the same numbers, the toolbar decides once and sets no state after the first render", async () => {
  // Over the element, so the answer is "top" and a decision would set it every time.
  const box = { x: 600, y: 745, width: 80, height: 30 };
  let measured = 0;
  const rect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.getAttribute("role") === "toolbar") measured++;
    return rect.call(this);
  };
  restore.unshift(() => void (HTMLElement.prototype.getBoundingClientRect = rect));
  let commits = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const render = () => act(async () => root!.render(<Profiler id="toolbar" onRender={() => void commits++}><Toolbar {...PROPS} avoid={{ ...box }} /></Profiler>));
  await render();
  expect(where()).toBe("top");
  const settled = { measured, commits };
  for (let i = 0; i < 50; i++) await render();
  // One commit per render the parent asked for, and none of the toolbar's own: it set no state.
  expect(commits - settled.commits).toBe(50);
  // And it never decided again.
  expect(measured).toBe(settled.measured);
});
