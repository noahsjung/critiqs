import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { isHideShortcut, isSidePanelShortcut } from "../src/hooks.ts";
import {
  createAnchorFixture,
  createAppHarness,
  createThreadDetailFixture,
  createThreadSummaryFixture,
  DEFAULT_PROJECT,
  flushFrames,
} from "./app-harness.tsx";
import { commentField, fieldText, typeInto } from "./comment-field.ts";
import type { FakeBackend } from "./fake-transport.tsx";

// Keyboard shortcuts: C and V switch modes, keeping a comment draft; Ctrl or
// Cmd + \ hides or shows all of Critiqs and gives the host page back its input;
// Ctrl or Cmd + Shift + \ hides or shows only the side panel while keeping the
// floating toolbar's state.

const harness = createAppHarness();
const anchor = createAnchorFixture();
const summary = createThreadSummaryFixture({ anchor });
const detail = createThreadDetailFixture({ anchor });
const backend: FakeBackend = {
  project: { ...DEFAULT_PROJECT, tags: ["Bug"] },
  threads: [summary],
  thread: detail,
};

let host: HTMLElement | null = null;
let rerender: () => Promise<void> = async () => undefined;

afterEach(async () => {
  await harness.cleanup();
  host = null;
});

function prototypePage() {
  const field = document.createElement("input");
  field.setAttribute("aria-label", "Host field");
  const { button } = harness.addPageButton({ extraElements: [field], pickFromPoint: true });
  return { button, field };
}

async function mount({ sidebarOpen = false, data = backend, mockups }: { sidebarOpen?: boolean; data?: FakeBackend; mockups?: boolean } = {}) {
  const mounted = await harness.mount({
    backend: data,
    sidebarOpen,
    ...(mockups === undefined ? {} : { deployment: { mockups } }),
  });
  host = mounted.host;
  rerender = () => mounted.rerender();
  return mounted.shadow;
}

const frames = () => flushFrames();

/** Presses a key as the browser would deliver it to `target`, returning whether something prevented its default. */
async function press(target: EventTarget, init: KeyboardEventInit) {
  const event = new KeyboardEvent("keydown", { bubbles: true, composed: true, cancelable: true, ...init });
  await act(async () => void target.dispatchEvent(event));
  await frames();
  return event.defaultPrevented;
}

/**
 * Presses a letter as a browser would: unless something prevents the key's
 * default, its text goes to whatever has focus once the key's handlers ran,
 * such as a comment field the key itself opened.
 */
async function pressLetter(target: EventTarget, key: string) {
  const prevented = await press(target, { key });
  let focused: Element | null = document.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  if (!prevented && focused instanceof HTMLElement && focused.isContentEditable) await typeInto(focused, fieldText(focused) + key);
  else if (!prevented && (focused instanceof HTMLTextAreaElement || focused instanceof HTMLInputElement)) {
    await act(async () => {
      focused.value += key;
      focused.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  return prevented;
}

async function type(field: HTMLElement, value: string) {
  await typeInto(field, value);
}

const pressed = (shadow: ShadowRoot, label: string) => shadow.querySelector(`button[aria-label="${label}"]`)!.getAttribute("aria-pressed");
const composer = (shadow: ShadowRoot) => shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]');

async function draftComment(shadow: ShadowRoot, button: HTMLElement, text: string) {
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!.click());
  await frames();
  await act(async () => void button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 90 })));
  await frames();
  await type(commentField(composer(shadow)!)!, text);
}

/** Opens the first thread from the comments list, which is Comment mode's panel, then returns to Browse mode. */
async function openFromList(shadow: ShadowRoot) {
  const mode = (label: string) => shadow.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
  await act(async () => mode("Comment mode").click());
  await act(async () => shadow.querySelector<HTMLButtonElement>(".entry")!.click());
  await act(async () => mode("Browse mode").click());
}

test("the hide-all and side-panel shortcuts match backslash across layouts without colliding and ignore repeats, alt, and composition", () => {
  const hideKey = (init: KeyboardEventInit) => isHideShortcut(new KeyboardEvent("keydown", init));
  const panelKey = (init: KeyboardEventInit) => isSidePanelShortcut(new KeyboardEvent("keydown", init));

  // Ctrl or Cmd + \ (without Shift) hides or shows everything.
  expect(hideKey({ key: "\\", code: "Backslash", ctrlKey: true })).toBe(true);
  expect(hideKey({ key: "\\", code: "Backslash", metaKey: true })).toBe(true);
  // Other layouts put backslash elsewhere: the physical key still works.
  expect(hideKey({ key: "#", code: "Backslash", ctrlKey: true })).toBe(true);
  expect(hideKey({ key: "\\", code: "IntlBackslash", metaKey: true })).toBe(true);
  // Must not collide when Shift is held.
  expect(hideKey({ key: "|", code: "Backslash", metaKey: true, shiftKey: true })).toBe(false);
  expect(hideKey({ key: "\\", code: "Backslash", ctrlKey: true, shiftKey: true })).toBe(false);
  expect(hideKey({ key: "\\", code: "Backslash" })).toBe(false);
  expect(hideKey({ key: "\\", code: "Backslash", ctrlKey: true, altKey: true })).toBe(false);
  expect(hideKey({ key: "\\", code: "Backslash", ctrlKey: true, repeat: true })).toBe(false);
  expect(hideKey({ key: "\\", code: "Backslash", ctrlKey: true, isComposing: true })).toBe(false);

  // Ctrl or Cmd + Shift + \ (or |) toggles only the side panel.
  expect(panelKey({ key: "|", code: "Backslash", metaKey: true, shiftKey: true })).toBe(true);
  expect(panelKey({ key: "|", code: "Backslash", ctrlKey: true, shiftKey: true })).toBe(true);
  expect(panelKey({ key: "\\", code: "Backslash", ctrlKey: true, shiftKey: true })).toBe(true);
  expect(panelKey({ key: "~", code: "Backslash", metaKey: true, shiftKey: true })).toBe(true);
  expect(panelKey({ key: "|", code: "IntlBackslash", ctrlKey: true, shiftKey: true })).toBe(true);
  // Must not fire without Shift or without Ctrl/Cmd.
  expect(panelKey({ key: "\\", code: "Backslash", ctrlKey: true })).toBe(false);
  expect(panelKey({ key: "\\", code: "Backslash", metaKey: true })).toBe(false);
  expect(panelKey({ key: "|", code: "Backslash", shiftKey: true })).toBe(false);
  expect(panelKey({ key: "|", code: "Backslash", ctrlKey: true, shiftKey: true, altKey: true })).toBe(false);
  expect(panelKey({ key: "|", code: "Backslash", ctrlKey: true, shiftKey: true, repeat: true })).toBe(false);
  expect(panelKey({ key: "|", code: "Backslash", ctrlKey: true, shiftKey: true, isComposing: true })).toBe(false);
});

test.each(["body", "button"])("typing as soon as the comment box opens with the %s focused writes the whole draft during capture", async (start) => {
  const { button } = prototypePage();
  const capture = Promise.withResolvers<Blob | null>();
  const { shadow } = await harness.mount({
    backend: { ...backend, mockups: { list: [] } },
    deployment: { mockups: true },
    appProps: { supplyCapture: () => capture.promise },
  });
  await press(document.body, { key: "c" });
  if (start === "button") button.focus();
  await act(async () => void button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 90 })));
  await frames();
  try {
    expect(composer(shadow) !== null).toBe(true);
    if (start === "button") expect(document.activeElement).toBe(button);
    for (const key of "mOn cv") await pressLetter(shadow.activeElement ?? document.activeElement!, key);
    expect(pressed(shadow, "Comment mode")).toBe("true");
    expect(fieldText(commentField(composer(shadow)!)!)).toBe("mOn cv");
  } finally {
    await act(async () => capture.resolve(null));
    await frames();
  }
});

test("V returns to Browse mode and keeps a comment draft; C brings it back; Escape discards it", async () => {
  const { button } = prototypePage();
  const shadow = await mount();
  await draftComment(shadow, button, "Half-written #wording");
  expect(composer(shadow)).not.toBeNull();
  // While typing in the comment, V is a letter.
  expect(await press(commentField(composer(shadow)!)!, { key: "v" })).toBe(false);
  expect(pressed(shadow, "Comment mode")).toBe("true");

  // Outside a text field, V is Browse mode, kept from the prototype.
  expect(await press(document.body, { key: "v" })).toBe(true);
  expect(pressed(shadow, "Browse mode")).toBe("true");
  expect(composer(shadow)).toBeNull();
  expect(shadow.querySelector(".toasts")!.textContent).toContain("Comment draft kept");
  // In Browse mode V is the prototype's own key.
  expect(await press(document.body, { key: "v" })).toBe(false);
  // Escape in Browse mode, such as to close the side panel, keeps the draft.
  await press(document.body, { key: "Escape" });

  // C brings the draft back exactly: the key opens the comment, typing nothing into it.
  expect(await pressLetter(document.body, "c")).toBe(true);
  expect(pressed(shadow, "Comment mode")).toBe("true");
  const resumed = commentField(composer(shadow)!)!;
  expect(shadow.activeElement).toBe(resumed);
  expect(fieldText(resumed)).toBe("Half-written #wording");
  // In the comment field, C is a letter.
  expect(await pressLetter(resumed, "c")).toBe(false);
  expect(fieldText(resumed)).toBe("Half-written #wordingc");
  expect(pressed(shadow, "Comment mode")).toBe("true");
  await type(resumed, "Half-written #wording");
  // The restored draft highlights its hashtags inside the input.
  expect(Array.from(composer(shadow)!.querySelectorAll(".tag-pill")).map((chip) => chip.textContent)).toEqual(["#wording"]);

  expect(await press(document.body, { key: "Escape" })).toBe(true);
  expect(composer(shadow)).toBeNull();
  await press(document.body, { key: "v" });
  await press(document.body, { key: "c" });
  expect(composer(shadow)).toBeNull();
});

test("an empty new comment is discarded when V leaves Comment mode", async () => {
  const { button } = prototypePage();
  const shadow = await mount();
  await draftComment(shadow, button, "   ");
  await press(document.body, { key: "V", shiftKey: true });
  expect(pressed(shadow, "Browse mode")).toBe("true");
  await press(document.body, { key: "c" });
  expect(composer(shadow)).toBeNull();
});

test("Ctrl+\\ hides everything and gives the host page its input; Cmd+\\ restores the open thread, its draft, and focus", async () => {
  const { button, field } = prototypePage();
  const shadow = await mount({ sidebarOpen: true });
  await openFromList(shadow);
  await frames();
  const reply = commentField(shadow, "Reply")!;
  await type(reply, "Unsent reply");
  await act(async () => reply.focus());

  // Works even while typing in Critiqs.
  expect(await press(reply, { key: "\\", code: "Backslash", ctrlKey: true })).toBe(true);
  expect(host!.style.getPropertyValue("display")).toBe("none");
  expect(shadow.activeElement).toBeNull();

  // Hidden, the page's clicks and keys are its own: nothing closes, picks, or is kept from it.
  await act(async () => void button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true })));
  expect(await press(field, { key: "Escape" })).toBe(false);
  expect(await press(document.body, { key: "c" })).toBe(false);
  expect(pressed(shadow, "Comment mode")).toBe("false");
  // Holding the shortcut down doesn't flicker Critiqs back.
  expect(await press(document.body, { key: "\\", code: "Backslash", ctrlKey: true, repeat: true })).toBe(false);
  expect(host!.style.getPropertyValue("display")).toBe("none");

  expect(await press(field, { key: "\\", code: "Backslash", metaKey: true })).toBe(true);
  expect(host!.style.getPropertyValue("display")).toBe("");
  const restored = commentField(shadow, "Reply");
  expect(restored).toBe(reply);
  expect(fieldText(restored!)).toBe("Unsent reply");
  expect(shadow.activeElement).toBe(reply);
  expect(shadow.querySelector(".sidebar")).not.toBeNull();
});

test("hiding in Comment mode stops picking until Critiqs returns", async () => {
  const { button } = prototypePage();
  const shadow = await mount();
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!.click());
  await frames();
  expect(document.documentElement.style.cursor).toBe("crosshair");
  await press(document.body, { key: "\\", code: "Backslash", ctrlKey: true });
  expect(document.documentElement.style.cursor).toBe("");
  const click = new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 50, clientY: 90 });
  await act(async () => void button.dispatchEvent(click));
  expect(click.defaultPrevented).toBe(false);
  expect(composer(shadow)).toBeNull();
  await press(document.body, { key: "\\", code: "Backslash", ctrlKey: true });
  expect(document.documentElement.style.cursor).toBe("crosshair");
  expect(pressed(shadow, "Comment mode")).toBe("true");
});

test("hidden, a thread marked unread elsewhere stays unread", async () => {
  prototypePage();
  const calls: { name: string; args: unknown }[] = [];
  const data: FakeBackend = { ...backend, calls };
  // Messages fill the thread window, so the open thread is read.
  const rect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    return this.closest?.(".message, .thread-body, .window-body") ? new DOMRect(0, 0, 300, 200) : rect.call(this);
  };
  try {
    const shadow = await mount({ sidebarOpen: true, data });
    await openFromList(shadow);
    await frames();
    // Unread while visible: reading marks it read again.
    data.thread = { ...detail, readState: { lastReadAt: 1, manualUnread: true } };
    await rerender();
    expect(calls.filter((call) => call.name === "markRead")).toHaveLength(1);

    await press(document.body, { key: "\\", code: "Backslash", ctrlKey: true });
    // Another tab marks it unread again while Critiqs is hidden.
    data.thread = { ...detail, readState: { lastReadAt: 1, manualUnread: true }, lastMessageAt: 1 };
    await rerender();
    expect(host!.style.getPropertyValue("display")).toBe("none");
    expect(calls.filter((call) => call.name === "markRead")).toHaveLength(1);
  } finally {
    HTMLElement.prototype.getBoundingClientRect = rect;
  }
});

test("C enters Comment mode without typing, and is a letter in the host page's fields", async () => {
  const { field } = prototypePage();
  const shadow = await mount();
  await act(async () => field.focus());
  expect(await pressLetter(field, "c")).toBe(false);
  expect(field.value).toBe("c");
  expect(pressed(shadow, "Comment mode")).toBe("false");
  await act(async () => field.blur());
  expect(await pressLetter(document.body, "c")).toBe(true);
  expect(pressed(shadow, "Comment mode")).toBe("true");
  expect(await pressLetter(document.body, "c")).toBe(true);
  expect(pressed(shadow, "Browse mode")).toBe("true");
});

test("each placement choice has its own help, which never changes the choice; Escape dismisses help before the draft", async () => {
  const { button, field } = prototypePage();
  button.setAttribute("data-critiqs-record", "alex");
  const shadow = await mount({ sidebarOpen: true });
  await draftComment(shadow, button, "Keep this draft #wording");
  const form = composer(shadow)!;
  // No title above the choices, which name what they apply to.
  expect(form.textContent).not.toContain("Comment on");
  const choices = form.querySelector('[role="group"][aria-label="Comment placement"]')!;
  const options = Array.from(choices.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"));
  expect(options.map((option) => option.textContent?.trim())).toEqual(["This component", "Matching components"]);
  expect(choices.textContent).not.toMatch(/\bones?\b/);
  expect(options[0]!.getAttribute("aria-pressed")).toBe("true");
  // Each choice's information button comes right after it, as a separate button.
  const [thisInfo, matchingInfo] = options.map((option) => option.nextElementSibling!.querySelector<HTMLButtonElement>("button.icon-btn")!);
  expect(thisInfo!.getAttribute("aria-label")).toBe("About commenting on this component");
  expect(matchingInfo!.getAttribute("aria-label")).toBe("About commenting on matching components");
  expect(choices.querySelector("button button")).toBeNull();
  const tooltip = () => shadow.querySelector('[role="tooltip"]');

  await act(async () => thisInfo!.focus());
  expect(tooltip()!.textContent).toContain("this button’s spacing or placement");
  expect(thisInfo!.getAttribute("aria-describedby")).toBe(tooltip()!.id);
  expect(await press(thisInfo!, { key: "Escape" })).toBe(true);
  expect(tooltip()).toBeNull();
  expect(fieldText(commentField(composer(shadow)!)!)).toBe("Keep this draft #wording");

  // Tapping a choice's help opens it without choosing it.
  await act(async () => matchingInfo!.click());
  expect(tooltip()!.textContent).toContain("One shared discussion for this same component");
  expect(tooltip()!.textContent).toContain("who can read the comment doesn’t change");
  expect(matchingInfo!.getAttribute("aria-describedby")).toBe(tooltip()!.id);
  expect(options[0]!.getAttribute("aria-pressed")).toBe("true");
  expect(options[1]!.getAttribute("aria-pressed")).toBe("false");

  // Escape also closes hovered help when focus is still in the input.
  await act(async () => matchingInfo!.blur());
  await act(async () => commentField(form)!.focus());
  await act(async () => thisInfo!.parentElement!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
  expect(tooltip()!.textContent).toContain("here only");
  expect(await press(commentField(form)!, { key: "Escape" })).toBe(true);
  expect(tooltip()).toBeNull();
  expect(composer(shadow)).not.toBeNull();
  const search = shadow.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => search.focus());
  await act(async () => matchingInfo!.parentElement!.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
  expect(tooltip() !== null).toBe(true);
  expect(await press(search, { key: "Escape" })).toBe(true);
  expect(tooltip()).toBeNull();
  expect(fieldText(commentField(composer(shadow)!)!)).toBe("Keep this draft #wording");

  // Hidden, Critiqs leaves the page's Escape alone, help or not.
  await act(async () => thisInfo!.click());
  expect(await press(document.body, { key: "\\", code: "Backslash", ctrlKey: true })).toBe(true);
  expect(await press(field, { key: "Escape" })).toBe(false);
  expect(await press(field, { key: "\\", code: "Backslash", metaKey: true })).toBe(true);
  expect(composer(shadow)).not.toBeNull();

  await act(async () => options[1]!.click());
  expect(options[1]!.getAttribute("aria-pressed")).toBe("true");
  await act(async () => options[0]!.click());
  expect(options[0]!.getAttribute("aria-pressed")).toBe("true");
  await act(async () => thisInfo!.click());
  expect(tooltip() !== null).toBe(true);
  await act(async () => commentField(form)!.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true })));
  expect(tooltip()).toBeNull();
  expect(fieldText(commentField(composer(shadow)!)!)).toBe("Keep this draft #wording");
});

const toolbarEl = (shadow: ShadowRoot) => shadow.querySelector<HTMLElement>('[role="toolbar"]')!;
const toolbarShown = (shadow: ShadowRoot) => host!.style.getPropertyValue("display") !== "none" && !toolbarEl(shadow).hidden && toolbarEl(shadow).style.display !== "none";
const sidebarShown = (shadow: ShadowRoot) => host!.style.getPropertyValue("display") !== "none" && shadow.querySelector(".sidebar") !== null;

test("Cmd/Ctrl+Shift+\\ toggles only the side panel while keeping the floating toolbar visible and retaining its state", async () => {
  const { field } = prototypePage();
  const shadow = await mount({ sidebarOpen: true });
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!.click());
  await frames();
  expect(toolbarShown(shadow)).toBe(true);
  expect(sidebarShown(shadow)).toBe(true);
  expect(pressed(shadow, "Comment mode")).toBe("true");

  // Mac Cmd+Shift+\ (producing "|") hides only the side panel while toolbar stays visible in Comment mode.
  expect(await press(document.body, { key: "|", code: "Backslash", metaKey: true, shiftKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(true);
  expect(sidebarShown(shadow)).toBe(false);
  expect(pressed(shadow, "Comment mode")).toBe("true");

  // Win/Linux Ctrl+Shift+\ (even while focused in a host input) brings only the side panel back.
  await act(async () => field.focus());
  expect(await press(field, { key: "\\", code: "Backslash", ctrlKey: true, shiftKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(true);
  expect(sidebarShown(shadow)).toBe(true);
  expect(pressed(shadow, "Comment mode")).toBe("true");

  // Works while focused inside the sidebar search input too, and ignores repeat/composition/alt.
  const search = shadow.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => search.focus());
  expect(await press(search, { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true, repeat: true })).toBe(false);
  expect(await press(search, { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true, isComposing: true })).toBe(false);
  expect(await press(search, { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true, altKey: true })).toBe(false);
  expect(sidebarShown(shadow)).toBe(true);

  expect(await press(search, { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(true);
  expect(sidebarShown(shadow)).toBe(false);

  // Collapsed toolbar retains its collapsed state across side-panel toggles.
  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Collapse toolbar"]')!.click());
  await frames();
  expect(toolbarEl(shadow).classList.contains("collapsed")).toBe(true);
  expect(await press(document.body, { key: "|", code: "Backslash", metaKey: true, shiftKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(true);
  expect(toolbarEl(shadow).classList.contains("collapsed")).toBe(true);
  expect(sidebarShown(shadow)).toBe(true);
  expect(await press(document.body, { key: "|", code: "Backslash", metaKey: true, shiftKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(true);
  expect(toolbarEl(shadow).classList.contains("collapsed")).toBe(true);
  expect(sidebarShown(shadow)).toBe(false);
});

test("Cmd/Ctrl+Shift+\\ keeps the floating toolbar hidden when everything is hidden, and Cmd/Ctrl+\\ toggles all combinations cleanly", async () => {
  prototypePage();
  const shadow = await mount({ sidebarOpen: true });
  expect(toolbarShown(shadow)).toBe(true);
  expect(sidebarShown(shadow)).toBe(true);

  // 1. Both shown -> Cmd/Ctrl+\ hides everything.
  expect(await press(document.body, { key: "\\", code: "Backslash", ctrlKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(false);
  expect(sidebarShown(shadow)).toBe(false);
  expect(host!.style.getPropertyValue("display")).toBe("none");

  // 2. Both hidden -> Cmd/Ctrl+Shift+\ shows only the side panel; floating toolbar stays hidden.
  expect(await press(document.body, { key: "|", code: "Backslash", metaKey: true, shiftKey: true })).toBe(true);
  expect(host!.style.getPropertyValue("display")).toBe("");
  expect(toolbarShown(shadow)).toBe(false);
  expect(sidebarShown(shadow)).toBe(true);

  // 3. Only side panel shown -> Cmd/Ctrl+Shift+\ hides the side panel again; toolbar stays hidden (all hidden).
  expect(await press(document.body, { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(false);
  expect(sidebarShown(shadow)).toBe(false);
  expect(host!.style.getPropertyValue("display")).toBe("none");

  // 4. Only side panel shown -> Escape closes the panel and returns to all hidden.
  expect(await press(document.body, { key: "|", code: "Backslash", metaKey: true, shiftKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(false);
  expect(sidebarShown(shadow)).toBe(true);
  expect(await press(document.body, { key: "Escape" })).toBe(false);
  expect(toolbarShown(shadow)).toBe(false);
  expect(sidebarShown(shadow)).toBe(false);
  expect(host!.style.getPropertyValue("display")).toBe("none");

  // 5. Only side panel shown -> Cmd/Ctrl+\ hides everything; next Cmd/Ctrl+\ shows both toolbar and side panel.
  expect(await press(document.body, { key: "|", code: "Backslash", metaKey: true, shiftKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(false);
  expect(sidebarShown(shadow)).toBe(true);
  expect(await press(document.body, { key: "\\", code: "Backslash", metaKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(false);
  expect(sidebarShown(shadow)).toBe(false);
  expect(host!.style.getPropertyValue("display")).toBe("none");
  expect(await press(document.body, { key: "\\", code: "Backslash", metaKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(true);
  expect(sidebarShown(shadow)).toBe(true);

  // 6. Only toolbar shown -> Cmd/Ctrl+\ hides everything; next Cmd/Ctrl+\ shows both toolbar and side panel.
  expect(await press(document.body, { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(true);
  expect(sidebarShown(shadow)).toBe(false);
  expect(await press(document.body, { key: "\\", code: "Backslash", ctrlKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(false);
  expect(sidebarShown(shadow)).toBe(false);
  expect(await press(document.body, { key: "\\", code: "Backslash", ctrlKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(true);
  expect(sidebarShown(shadow)).toBe(true);
});

test("toolbar tooltip and account menu shortcuts document both Cmd/Ctrl+Shift+\\ and Cmd/Ctrl+\\", async () => {
  prototypePage();
  const shadow = await mount({ sidebarOpen: false });
  const sidebarBtn = shadow.querySelector<HTMLButtonElement>('button[aria-label="Project"]')!;
  expect(sidebarBtn.getAttribute("title")).toMatch(/Project \((?:⌘⇧\\|Ctrl\+Shift\+\\)\)/);
  expect(sidebarBtn.getAttribute("aria-keyshortcuts")).toMatch(/^(?:Meta|Control)\+Shift\+\\$/);

  await act(async () => shadow.querySelector<HTMLButtonElement>("button.who")!.click());
  const shortcuts = shadow.querySelector('.shortcuts[aria-label="Keyboard shortcuts"]')!;
  expect(shortcuts.textContent).toContain("Hide or show side panel");
  expect(shortcuts.textContent).toContain("Hide or show Critiqs");
});

test("in Mockup mode, Cmd/Ctrl+Shift+\\ toggles the Mockup side panel while keeping the toolbar visible", async () => {
  prototypePage();
  const shadow = await mount({ data: { ...backend, mockups: { list: [] } }, mockups: true });

  await act(async () => shadow.querySelector<HTMLButtonElement>('button[aria-label="Mockup mode"]')!.click());
  await frames();
  expect(shadow.querySelector("aside.mockup-panel")).not.toBeNull();
  expect(toolbarShown(shadow)).toBe(true);

  expect(await press(document.body, { key: "|", code: "Backslash", metaKey: true, shiftKey: true })).toBe(true);
  expect(shadow.querySelector("aside.mockup-panel")).toBeNull();
  expect(toolbarShown(shadow)).toBe(true);

  expect(await press(document.body, { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true })).toBe(true);
  expect(shadow.querySelector("aside.mockup-panel")).not.toBeNull();
  expect(toolbarShown(shadow)).toBe(true);

  // Leaving Mockup mode (V) while in panel-only with the Browse sidebar closed transitions immediately to hidden, and the very next Cmd/Ctrl+Shift+\ opens the Browse side panel.
  expect(await press(document.body, { key: "\\", code: "Backslash", ctrlKey: true })).toBe(true);
  expect(host!.style.getPropertyValue("display")).toBe("none");
  expect(await press(document.body, { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true })).toBe(true);
  expect(host!.style.getPropertyValue("display")).toBe("");
  expect(toolbarShown(shadow)).toBe(false);
  expect(shadow.querySelector("aside.mockup-panel")).not.toBeNull();

  await press(document.body, { key: "v" });
  expect(host!.style.getPropertyValue("display")).toBe("none");
  expect(toolbarShown(shadow)).toBe(false);
  expect(sidebarShown(shadow)).toBe(false);

  expect(await press(document.body, { key: "|", code: "Backslash", ctrlKey: true, shiftKey: true })).toBe(true);
  expect(host!.style.getPropertyValue("display")).toBe("");
  expect(toolbarShown(shadow)).toBe(false);
  expect(sidebarShown(shadow)).toBe(true);
});

test("opening only the side panel from hidden does not restore focus into the hidden toolbar", async () => {
  prototypePage();
  const shadow = await mount({ sidebarOpen: true });
  const commentBtn = shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!;
  await act(async () => commentBtn.focus());
  expect(shadow.activeElement).toBe(commentBtn);

  expect(await press(commentBtn, { key: "\\", code: "Backslash", ctrlKey: true })).toBe(true);
  expect(shadow.activeElement).toBeNull();

  expect(await press(document.body, { key: "|", code: "Backslash", metaKey: true, shiftKey: true })).toBe(true);
  expect(toolbarShown(shadow)).toBe(false);
  expect(sidebarShown(shadow)).toBe(true);
  expect(shadow.activeElement).not.toBe(commentBtn);
});
