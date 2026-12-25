import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Pins, type PinTarget } from "../src/ui/Pins.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
let container: HTMLElement | null = null;
const cleanupNodes: Element[] = [];

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  for (const node of cleanupNodes.splice(0)) node.remove();
});

function mountPins() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  return {
    render: (targets: PinTarget[], hidden: boolean) =>
      act(async () => {
        root!.render(
          <Pins
            targets={targets}
            hidden={hidden}
            selectedThreadId={null}
            selectedElement={null}
            exposedRight={1280}
            onSelect={() => {}}
          />,
        );
      }),
  };
}

test("pauses pin rAF measurements while hidden and measures immediately when shown again", async () => {
  const realRaf = globalThis.requestAnimationFrame;
  const realCancelRaf = globalThis.cancelAnimationFrame;
  let scheduled = 0;
  const pending = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    scheduled++;
    const id = nextId++;
    pending.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => {
    pending.delete(id);
  }) as typeof cancelAnimationFrame;

  try {
    let rect = new DOMRect(40, 80, 120, 30);
    let reads = 0;
    const targetEl = document.createElement("button");
    targetEl.getBoundingClientRect = () => {
      reads++;
      return rect;
    };
    document.body.append(targetEl);
    cleanupNodes.push(targetEl);

    const targets: PinTarget[] = [
      { threadId: "t1", elements: [targetEl], authorName: "Dana", unread: false, resolved: false },
    ];
    const view = mountPins();

    // Starting hidden schedules no frames and avoids layout reads.
    await view.render(targets, true);
    expect(scheduled).toBe(0);
    expect(reads).toBe(0);
    expect(container!.querySelectorAll(".pin")).toHaveLength(0);

    // Showing measures immediately and starts the rAF loop.
    await view.render(targets, false);
    expect(reads).toBe(1);
    expect(scheduled).toBe(1);
    expect(pending.size).toBe(1);
    expect(container!.querySelector<HTMLButtonElement>(".pin")!.style.left).toBe("160px");
    expect(container!.querySelector<HTMLButtonElement>(".pin")!.style.top).toBe("80px");

    // Hiding cancels the pending rAF and stops polling even as the target moves.
    await view.render(targets, true);
    expect(pending.size).toBe(0);
    const readsWhileHidden = reads;
    const scheduledWhileHidden = scheduled;
    rect = new DOMRect(200, 150, 100, 30);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(reads).toBe(readsWhileHidden);
    expect(scheduled).toBe(scheduledWhileHidden);

    // Showing again measures immediately at the moved position and resumes rAF.
    await view.render(targets, false);
    expect(reads).toBe(readsWhileHidden + 1);
    expect(pending.size).toBe(1);
    expect(container!.querySelector<HTMLButtonElement>(".pin")!.style.left).toBe("300px");
    expect(container!.querySelector<HTMLButtonElement>(".pin")!.style.top).toBe("150px");
  } finally {
    globalThis.requestAnimationFrame = realRaf;
    globalThis.cancelAnimationFrame = realCancelRaf;
  }
});

test("reuses element and clipping-ancestor measurements within a single frame", async () => {
  const realRaf = globalThis.requestAnimationFrame;
  const realCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = (() => {}) as unknown as typeof cancelAnimationFrame;

  try {
    let containerReads = 0;
    let firstReads = 0;
    let secondReads = 0;

    const scroller = document.createElement("div");
    scroller.style.overflow = "hidden";
    scroller.getBoundingClientRect = () => {
      containerReads++;
      return new DOMRect(0, 0, 800, 600);
    };

    const first = document.createElement("button");
    first.getBoundingClientRect = () => {
      firstReads++;
      return new DOMRect(50, 60, 100, 30);
    };

    const second = document.createElement("button");
    second.getBoundingClientRect = () => {
      secondReads++;
      return new DOMRect(50, 120, 100, 30);
    };

    scroller.append(first, second);
    document.body.append(scroller);
    cleanupNodes.push(scroller);

    // Three pins on `first` and two pins on `second`, all sharing `scroller`.
    const targets: PinTarget[] = [
      { threadId: "t1", elements: [first], authorName: "A", unread: false, resolved: false },
      { threadId: "t2", elements: [first], authorName: "B", unread: false, resolved: false },
      { threadId: "t3", elements: [first], authorName: "C", unread: false, resolved: false },
      { threadId: "t4", elements: [second], authorName: "D", unread: false, resolved: false },
      { threadId: "t5", elements: [second], authorName: "E", unread: false, resolved: false },
    ];

    const view = mountPins();
    // Render hidden first so the initial useState does not measure; then show once to measure a single frame.
    await view.render(targets, true);
    await view.render(targets, false);

    expect(container!.querySelectorAll(".pin")).toHaveLength(5);
    expect(firstReads).toBe(1);
    expect(secondReads).toBe(1);
    expect(containerReads).toBe(1);
  } finally {
    globalThis.requestAnimationFrame = realRaf;
    globalThis.cancelAnimationFrame = realCancelRaf;
  }
});
