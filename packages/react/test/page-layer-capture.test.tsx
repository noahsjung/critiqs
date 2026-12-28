import { afterEach, expect, test } from "bun:test";
import { directTransports, type PagePanelEndpoint, panelEndpoint } from "@critiqs/core";
import { act } from "react";
import type { CaptureResult } from "../src/capture.ts";
import { createPageLayer } from "../src/page-layer/layer.tsx";
import { mockModule, restoreAfterTest } from "./test-overrides.ts";

// A screenshot supplied from outside the page (an extension's
// captureVisibleTab) shows masked content, and whatever overflows it, wherever
// it was at that instant. So the page layer uses one only on a page with
// nothing masked, and only when the page didn't scroll or resize and the
// element commented on didn't move between hiding the pins and receiving it;
// otherwise it captures from the page's structure, which leaves masked content
// out as it copies.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let masked = false;
const used: string[] = [];
mockModule("../src/capture.ts", {
  captureView: async (): Promise<CaptureResult> => {
    used.push("page");
    return { status: "captured", image: new Blob(["dom"], { type: "image/png" }) };
  },
});
mockModule("../src/capture-supplied.ts", {
  hasMasks: () => masked,
  markSuppliedCapture: async (): Promise<CaptureResult> => {
    used.push("supplied");
    return { status: "captured", image: new Blob(["supplied"], { type: "image/png" }) };
  },
});

let destroy: (() => void) | null = null;
afterEach(async () => {
  await act(async () => destroy?.());
  destroy = null;
  used.length = 0;
  masked = false;
  document.body.replaceChildren();
});

async function start(): Promise<PagePanelEndpoint> {
  const host = document.createElement("critiqs-root");
  document.body.append(host);
  const container = document.createElement("div");
  host.attachShadow({ mode: "open" }).append(container);
  const [panelSide, pageSide] = directTransports();
  const layer = createPageLayer({ transport: pageSide, channel: "capture", host, shadow: host.shadowRoot!, container });
  destroy = layer.destroy;
  return panelEndpoint(panelSide, { channel: "capture" });
}

const screenshot = new Blob(["from outside"], { type: "image/png" });
const conceal = (panel: PagePanelEndpoint) => act(async () => void (await panel.request("conceal", { concealed: true })));
const capture = (panel: PagePanelEndpoint) => act(async () => void (await panel.request("capture", { marker: null, image: screenshot })));

test("a supplied screenshot of a page with nothing masked is used, with the marker drawn on", async () => {
  const panel = await start();
  await conceal(panel);
  await capture(panel);
  expect(used).toEqual(["supplied"]);
});

test("a page with anything masked uses its own capture, which leaves masked content out", async () => {
  const panel = await start();
  masked = true;
  await conceal(panel);
  await capture(panel);
  expect(used).toEqual(["page"]);
});

test("a mask that appears after the pins are hidden means the page's own capture", async () => {
  const panel = await start();
  await conceal(panel);
  masked = true;
  await capture(panel);
  expect(used).toEqual(["page"]);
});

test("a supplied screenshot without the pins hidden first is never used", async () => {
  const panel = await start();
  await capture(panel);
  expect(used).toEqual(["page"]);
});

test("scrolling or resizing after the pins are hidden, even back to where it was, means the page's own capture", async () => {
  const panel = await start();
  await conceal(panel);
  await act(async () => void window.dispatchEvent(new Event("scroll")));
  await capture(panel);
  await conceal(panel);
  await act(async () => void window.dispatchEvent(new Event("resize")));
  await capture(panel);
  expect(used).toEqual(["page", "page"]);
});

test("changes elsewhere on the page after the pins are hidden, such as an animation, keep the screenshot", async () => {
  const panel = await start();
  await conceal(panel);
  await act(async () => {
    const moved = document.createElement("p");
    document.body.append(moved);
    moved.setAttribute("style", "transform: rotate(10deg)");
    moved.remove();
  });
  await capture(panel);
  expect(used).toEqual(["supplied"]);
});

test("the element commented on moving after the pins are hidden means the page's own capture", async () => {
  const button = document.createElement("button");
  document.body.append(button);
  let top = 100;
  button.getBoundingClientRect = () => ({ x: 10, y: top, width: 80, height: 30, top, left: 10, right: 90, bottom: top + 30, toJSON: () => ({}) }) as DOMRect;
  restoreAfterTest(document, "elementFromPoint");
  document.elementFromPoint = () => button;
  const { panel, pick } = await startPicking();
  await pick(button);
  await conceal(panel);
  top = 140;
  await capture(panel);
  await conceal(panel);
  await capture(panel);
  expect(used).toEqual(["page", "supplied"]);
});

const NOTHING = { hidden: false, exposedRight: null, watch: [], pins: [], selected: null, highlight: null, picking: null, picked: null };

/** The page layer in Comment mode, with a way to pick an element as a person's click does. */
async function startPicking() {
  const panel = await start();
  await act(async () => void (await panel.request("display", { ...NOTHING, picking: { hint: null, paused: false } } as never)));
  return {
    panel,
    pick: async (element: Element) => {
      let picked: { occurrence: { ref: string } } | null = null;
      panel.on("picked", (value) => void (picked = value as never));
      await act(async () => void element.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true, cancelable: true, clientX: 20, clientY: 110 })));
      if (picked === null) throw new Error("Nothing was picked.");
      await act(async () => void (await panel.request("display", { ...NOTHING, picked: picked!.occurrence.ref } as never)));
    },
  };
}
