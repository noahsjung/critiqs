import { afterEach, expect, jest, test } from "bun:test";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderSnapshot } from "../src/mockup/render.ts";
import { Canvas, type CanvasContent, type CanvasHandle } from "../src/ui/mockup/Canvas.tsx";

// Mockup mode's canvas stops clicks in a page copy once the copy has loaded.
// Until then nothing in the copy may take the pointer, or a link in it could
// navigate the copy's frame.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
let container: HTMLElement | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  jest.useRealTimers();
});

const content = (key: string): CanvasContent => ({
  key,
  copyKey: "copy",
  html: `<!DOCTYPE html><html><body data-critiqs-node="1"><a href="https://elsewhere.example/" data-critiqs-node="2">${key}</a></body></html>`,
  edits: [],
  scrollY: 0,
});

async function canvas(shown: CanvasContent) {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  const draw = (next: CanvasContent) =>
    root!.render(
      <Canvas
        content={next}
        hidden={false}
        choosing
        onChoose={() => undefined}
        pins={[]}
        selectedThreadId={null}
        onPin={() => undefined}
        exposedRight={800}
        working={false}
        handle={createRef<CanvasHandle>()}
      />,
    );
  // Not awaited: what's on screen while the copy is still loading.
  act(() => draw(shown));
  return { frames: () => Array.from(container!.querySelectorAll("iframe")), draw: (next: CanvasContent) => act(() => draw(next)) };
}

async function until(done: () => boolean) {
  for (let round = 0; round < 50 && !done(); round++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(done()).toBe(true);
}

test("a page copy takes the pointer only once it's shown, with its clicks stopped", async () => {
  const { frames, draw } = await canvas(content("First"));
  // Still loading: not shown, and nothing in it can be clicked.
  expect(frames().map((frame) => frame.style.pointerEvents)).toEqual(["none", "none"]);

  await until(() => frames().some((frame) => frame.classList.contains("shown")));
  const shown = frames().find((frame) => frame.classList.contains("shown"))!;
  expect(shown.style.pointerEvents).toBe("");
  expect(frames().find((frame) => frame !== shown)!.style.pointerEvents).toBe("none");

  // The next version loads in the other frame, which stays out of the pointer's way until it's swapped in.
  draw(content("Second"));
  expect(shown.style.pointerEvents).toBe("");
  expect(frames().find((frame) => frame !== shown)!.style.pointerEvents).toBe("none");
  await until(() => frames().find((frame) => frame.classList.contains("shown")) !== shown);
  const next = frames().find((frame) => frame.classList.contains("shown"))!;
  expect(next.contentDocument!.querySelector("a")!.textContent).toBe("Second");
  expect(next.style.pointerEvents).toBe("");
  expect(shown.style.pointerEvents).toBe("none");
});

/** A frame whose document changes only when the test says so, and whose load waits for it too. */
function slowFrame() {
  let current: Document = document.implementation.createHTMLDocument("before");
  let loaded = () => {};
  const frame = {
    get contentDocument() {
      return current;
    },
    contentWindow: null,
    setAttribute() {},
    addEventListener(_type: string, listener: () => void) {
      loaded = listener;
    },
    set srcdoc(_html: string) {},
  } as unknown as HTMLIFrameElement;
  return { frame, arrive: () => (current = document.implementation.createHTMLDocument("copy")), load: () => loaded() };
}

test("a copy whose images are still loading counts as shown after 10 seconds, but never before its own document is in the frame", async () => {
  jest.useFakeTimers();
  const slow = slowFrame();
  let done = false;
  const rendering = renderSnapshot(slow.frame, content("Copy").html, [], 0).then(() => (done = true));
  jest.advanceTimersByTime(10_000);
  // Long enough for a resolved render to reach `done`.
  for (let tick = 0; tick < 20; tick++) await Promise.resolve();
  // Clicks would be stopped in the document before, not the copy's, so it isn't shown yet.
  expect(done).toBe(false);
  slow.arrive();
  slow.load();
  await rendering;
  expect(done).toBe(true);

  // Arrived but still loading images: shown at the timeout, as before.
  const arrived = slowFrame();
  const shown = renderSnapshot(arrived.frame, content("Copy").html, [], 0);
  arrived.arrive();
  jest.advanceTimersByTime(10_000);
  await shown;
});

test("pushRight narrows the canvas beside an open Mockup panel when full-window, and leaves framed areas untouched", async () => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  const draw = (extra: { pushRight?: number; animatePush?: boolean; area?: { frame: { x: number; y: number; width: number; height: number }; visible: { x: number; y: number; width: number; height: number } } | null }) =>
    act(() =>
      root!.render(
        <Canvas
          content={content("Pushed")}
          hidden={false}
          choosing={false}
          onChoose={() => undefined}
          pins={[]}
          selectedThreadId={null}
          onPin={() => undefined}
          exposedRight={920}
          working={false}
          handle={createRef<CanvasHandle>()}
          {...extra}
        />,
      ),
    );

  draw({ pushRight: 360, animatePush: true });
  const el = () => container!.querySelector<HTMLElement>('[data-testid="mockup-canvas"]')!;
  expect(el().style.right).toBe("360px");
  expect(el().classList.contains("animated")).toBe(true);

  draw({ pushRight: 0, animatePush: false });
  expect(el().style.right).toBe("");
  expect(el().classList.contains("animated")).toBe(false);

  // Over a framed review-link area, Canvas clips to the frame and never applies an extra right push.
  draw({
    pushRight: 360,
    animatePush: true,
    area: { frame: { x: 0, y: 52, width: 760, height: 500 }, visible: { x: 0, y: 52, width: 760, height: 500 } },
  });
  expect(el().style.right).toBe("");
  expect(el().style.clipPath).toContain("inset(52px");
  expect(el().classList.contains("animated")).toBe(false);
});
