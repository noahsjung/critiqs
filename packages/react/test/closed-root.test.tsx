import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { act } from "react";
import {
  createAnchorFixture,
  createAppHarness,
  createThreadDetailFixture,
  createThreadSummaryFixture,
  DEFAULT_PROJECT,
  flushFrames,
  setFieldValue,
} from "./app-harness.tsx";
import { hideClosedShadowTrees } from "./closed-shadow.ts";
import { commentField, fieldText, typeInto } from "./comment-field.ts";
import type { FakeBackend } from "./fake-transport.tsx";

// The browser extension draws Critiqs in a closed shadow root, so the page it
// runs on can't read what Critiqs shows. The root is passed in, never read from
// the host (which a closed root hides), and every check of where a key came
// from or what has focus still sees inside it. An install's open root works as
// before.

const harness = createAppHarness();
const TYPED = "Check move, colour and overlay: c v m o";
const anchor = createAnchorFixture();
const summary = createThreadSummaryFixture({ anchor });
const detail = createThreadDetailFixture({ anchor });
const backend: FakeBackend = {
  project: { ...DEFAULT_PROJECT, tags: ["Bug"] },
  threads: [summary],
  thread: detail,
};

let restore: () => void = () => undefined;
beforeAll(() => {
  restore = hideClosedShadowTrees();
});
afterAll(() => restore());

afterEach(async () => {
  await harness.cleanup();
});

function prototypePage() {
  return harness.addPageButton({ pickFromPoint: true });
}

const frames = () => flushFrames();

/** Critiqs mounted in a root of the given mode; counts every read of the host's `shadowRoot`. */
async function mount(mode: "open" | "closed", { sidebarOpen = false } = {}) {
  const reads = { count: 0 };
  const mounted = await harness.mount({
    backend,
    mode,
    useAttachHost: true,
    sidebarOpen,
    deployment: { presetTags: true },
    onHostCreated: (host) => {
      const own = Object.getOwnPropertyDescriptor(Element.prototype, "shadowRoot")?.get;
      Object.defineProperty(host, "shadowRoot", {
        configurable: true,
        get() {
          reads.count++;
          return own?.call(this) ?? null;
        },
      });
    },
  });
  return { host: mounted.host, shadow: mounted.shadow, reads };
}

/**
 * Types text with key events as a browser delivers them: each key goes to the
 * focused field; unless something prevents it, its character is added and an
 * input event follows; then the key comes up.
 */
async function typeKeys(field: HTMLElement, text: string) {
  await act(async () => field.focus());
  for (const key of text) {
    const down = new KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true });
    await act(async () => void field.dispatchEvent(down));
    if (!down.defaultPrevented) {
      if (field.isContentEditable) await typeInto(field, fieldText(field) + key);
      else if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        await setFieldValue(field, field.value + key);
      }
    }
    await act(async () => void field.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, composed: true })));
  }
  await frames();
}

const textOf = (field: HTMLElement) => (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : fieldText(field));
const pressed = (shadow: ShadowRoot, label: string) => shadow.querySelector(`button[aria-label="${label}"]`)!.getAttribute("aria-pressed");
const composer = (shadow: ShadowRoot) => shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]');
const button = (shadow: ShadowRoot, label: string) => shadow.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

/** Clears a text input as selecting all and deleting would. */
async function clear(field: HTMLInputElement) {
  await setFieldValue(field, "");
}

test("in a closed root the toolbar renders, the page layer draws pins and outlines, the page reads no shadow root, and Critiqs never reads host.shadowRoot", async () => {
  const { button: target } = prototypePage();
  const { host, shadow, reads } = await mount("closed");
  expect(host.shadowRoot).toBeNull();
  reads.count = 0;
  expect(shadow.querySelector(".toolbar")).not.toBeNull();
  expect(shadow.querySelectorAll(".pin").length).toBe(1);
  // Comment mode outlines the element under the pointer.
  await act(async () => button(shadow, "Comment mode").click());
  await frames();
  await act(async () => void target.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, composed: true, clientX: 50, clientY: 90 })));
  await frames();
  expect(shadow.querySelector(".page-layer .target-box")).not.toBeNull();
  // A pick opens the comment box; a pin opens its thread.
  await act(async () => void target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 90 })));
  await frames();
  expect(composer(shadow)).not.toBeNull();
  await act(async () => button(shadow, "Browse mode").click());
  await act(async () => shadow.querySelector<HTMLButtonElement>(".pin")!.click());
  await frames();
  expect(shadow.querySelector(".thread-window")).not.toBeNull();
  expect(reads.count).toBe(0);
});

for (const mode of ["closed", "open"] as const) {
  test(`typing Critiqs's shortcut letters into the comment field keeps every character and the mode (${mode} root)`, async () => {
    const { button: target } = prototypePage();
    const { shadow } = await mount(mode);
    await act(async () => button(shadow, "Comment mode").click());
    await frames();
    await act(async () => void target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 90 })));
    await frames();
    const field = commentField(composer(shadow)!)!;
    await typeKeys(field, TYPED);
    expect(composer(shadow)).not.toBeNull();
    expect(textOf(commentField(composer(shadow)!)!)).toBe(TYPED);
    expect(pressed(shadow, "Comment mode")).toBe("true");
  });

  test(`typing them into a reply, the search field, a dialog's field and the tag field keeps every character and the mode (${mode} root)`, async () => {
    prototypePage();
    const { shadow } = await mount(mode, { sidebarOpen: true });

    // A reply, in the thread window.
    await act(async () => shadow.querySelector<HTMLButtonElement>(".pin")!.click());
    await frames();
    const reply = commentField(shadow, "Reply")!;
    await typeKeys(reply, TYPED);
    expect(textOf(commentField(shadow, "Reply")!)).toBe(TYPED);
    expect(shadow.querySelector(".thread-window")).not.toBeNull();
    expect(pressed(shadow, "Browse mode")).toBe("true");

    // The sidebar's search.
    await act(async () => button(shadow, "Comment mode").click());
    await frames();
    const search = shadow.querySelector<HTMLInputElement>('input[type="search"]')!;
    await typeKeys(search, TYPED);
    expect(search.value).toBe(TYPED);
    expect(pressed(shadow, "Comment mode")).toBe("true");

    // A dialog's field: Change display name.
    await act(async () => shadow.querySelector<HTMLButtonElement>("button.who")!.click());
    await act(async () => Array.from(shadow.querySelectorAll<HTMLElement>("[role='menuitem']")).find((item) => item.textContent === "Change display name…")!.click());
    await frames();
    const name = shadow.querySelector<HTMLInputElement>('input[aria-label="Display name"]')!;
    await clear(name);
    await typeKeys(name, TYPED);
    expect(name.value).toBe(TYPED);
    expect(pressed(shadow, "Comment mode")).toBe("true");
    await act(async () => Array.from(shadow.querySelectorAll<HTMLButtonElement>("[role='dialog'] button")).find((item) => item.textContent === "Cancel")!.click());
    await frames();

    // The tag field, in Tags and AI.
    await act(async () => button(shadow, "Tags and AI settings").click());
    await frames();
    const tag = shadow.querySelector<HTMLInputElement>('input[aria-label="New preset tag"]')!;
    await typeKeys(tag, TYPED);
    expect(tag.value).toBe(TYPED);
    expect(pressed(shadow, "Comment mode")).toBe("true");
    expect(shadow.querySelector("[role='dialog']")).not.toBeNull();
  });
}

test("in a closed root, choosing a menu item with the mouse runs it: the menu doesn't take the press for a click elsewhere", async () => {
  const { page } = prototypePage();
  const { shadow } = await mount("closed");
  await act(async () => shadow.querySelector<HTMLButtonElement>("button.who")!.click());
  const item = Array.from(shadow.querySelectorAll<HTMLElement>("[role='menuitem']")).find((element) => element.textContent === "Change display name…")!;
  // What a browser reports under the pointer, from inside the root.
  (shadow as unknown as { elementFromPoint: (x: number, y: number) => Element | null }).elementFromPoint = () => item;
  await act(async () => void item.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true, clientX: 10, clientY: 10 })));
  expect(item.isConnected).toBe(true);
  await act(async () => item.click());
  await frames();
  expect(shadow.querySelector('input[aria-label="Display name"]')).not.toBeNull();
  // A press on the page still closes a menu.
  await act(async () => shadow.querySelector<HTMLButtonElement>("[role='dialog'] button.btn")!.click());
  await frames();
  await act(async () => shadow.querySelector<HTMLButtonElement>("button.who")!.click());
  expect(shadow.querySelector("[role='menu']")).not.toBeNull();
  await act(async () => void page.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true, clientX: 600, clientY: 500 })));
  expect(shadow.querySelector("[role='menu']")).toBeNull();
});
