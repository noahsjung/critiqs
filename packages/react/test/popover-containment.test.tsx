import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { App } from "../src/App.tsx";
import type { CaptureResult } from "../src/capture.ts";
import { attachHost } from "../src/host-element.ts";
import { Session } from "../src/session.ts";
import { TransportContext } from "../src/transport.ts";
import { Toolbar } from "../src/ui/Toolbar.tsx";
import { commentField, typeInto } from "./comment-field.ts";
import { type FakeBackend, fakeTransport } from "./fake-transport.tsx";
import { mockModule, restoreAfterTest } from "./test-overrides.ts";

// Interacting with Critiqs UI inside its shadow root must not leak composed
// pointer, mouse, click, focus, or keyboard events out to host document/window
// bubble listeners, and entering Comment mode must not steal or blur focus from
// an open host popover.

mockModule("../src/capture.ts", {
  captureView: async (): Promise<CaptureResult> => ({
    status: "captured",
    image: new Blob(["png"], { type: "image/png" }),
  }),
});

const SIGN_IN = "https://auth.example";
const originalUrl = window.location.href;
const backend: FakeBackend = {
  project: { _id: "project", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true },
  threads: [],
  thread: undefined,
};

let root: Root | null = null;
let host: HTMLElement | null = null;
let page: HTMLElement | null = null;
const cleanups: (() => void)[] = [];

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  page?.remove();
  page = null;
  for (const cleanup of cleanups.splice(0)) cleanup();
  localStorage.clear();
  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(originalUrl);
});

async function frames() {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
}

const CONTAINED = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "contextmenu",
  "focusin",
  "focusout",
  "keydown",
  "keyup",
  "keypress",
] as const;

function makeEvent(type: (typeof CONTAINED)[number]): Event {
  if (type.startsWith("pointer")) return new PointerEvent(type, { bubbles: true, composed: true, cancelable: true });
  if (type.startsWith("key")) return new KeyboardEvent(type, { key: "a", bubbles: true, composed: true, cancelable: true });
  if (type.startsWith("focus")) return new FocusEvent(type, { bubbles: true, composed: true });
  return new MouseEvent(type, { bubbles: true, composed: true, cancelable: true });
}

for (const mode of ["open", "closed"] as const) {
  test(`shadow root stops bubble-phase propagation of UI events while preserving inner React handlers (${mode} root)`, async () => {
    const attached = attachHost(document.body, { mode });
    host = attached.host;
    root = createRoot(attached.container);

    const docHeard: string[] = [];
    const winHeard: string[] = [];
    for (const type of CONTAINED) {
      const onDoc = () => void docHeard.push(type);
      const onWin = () => void winHeard.push(type);
      document.addEventListener(type, onDoc);
      window.addEventListener(type, onWin);
      cleanups.push(() => {
        document.removeEventListener(type, onDoc);
        window.removeEventListener(type, onWin);
      });
    }

    let reactClicks = 0;
    let reactTyped = "";
    let reactFocuses = 0;
    let reactBlurs = 0;
    await act(async () =>
      root!.render(
        <div>
          <button type="button" onClick={() => void reactClicks++}>
            Inside Critiqs
          </button>
          <input
            aria-label="Inside input"
            onChange={(event) => void (reactTyped = event.target.value)}
            onFocus={() => void reactFocuses++}
            onBlur={() => void reactBlurs++}
          />
        </div>,
      ),
    );

    const innerButton = attached.shadow.querySelector<HTMLButtonElement>("button")!;
    const innerInput = attached.shadow.querySelector<HTMLInputElement>("input")!;
    const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;

    for (const type of CONTAINED) {
      await act(async () => void innerButton.dispatchEvent(makeEvent(type)));
    }
    expect(docHeard).toEqual([]);
    expect(winHeard).toEqual([]);
    expect(reactClicks).toBe(1);

    // Inputs inside the shadow root still work (change, focus, blur) and don't leak events.
    await act(async () => {
      innerInput.dispatchEvent(makeEvent("focusin"));
      setInputValue.call(innerInput, "hello");
      innerInput.dispatchEvent(new Event("input", { bubbles: true }));
      innerInput.dispatchEvent(makeEvent("keydown"));
      innerInput.dispatchEvent(makeEvent("focusout"));
    });
    expect(reactTyped).toBe("hello");
    expect(reactFocuses).toBe(1);
    expect(reactBlurs).toBe(1);
    expect(docHeard).toEqual([]);
    expect(winHeard).toEqual([]);

    // Sanity check: an event on the host page outside Critiqs still reaches document and window.
    const hostButton = document.body.appendChild(document.createElement("button"));
    page = hostButton;
    await act(async () => void hostButton.dispatchEvent(makeEvent("pointerdown")));
    await act(async () => void hostButton.dispatchEvent(makeEvent("click")));
    expect(docHeard).toEqual(["pointerdown", "click"]);
    expect(winHeard).toEqual(["pointerdown", "click"]);
  });
}

test("toolbar non-text controls prevent default on mousedown, dragging still moves the bar, and Comment keeps icon-only layout", async () => {
  const attached = attachHost(document.body, { mode: "open" });
  host = attached.host;
  root = createRoot(attached.container);

  const toolbarWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
  const toolbarHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
  const isBar = (el: Element) => el.getAttribute?.("role") === "toolbar";
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get() { return isBar(this) ? 260 : 0; } });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return isBar(this) ? 44 : 0; } });
  const prevSetPointerCapture = HTMLElement.prototype.setPointerCapture;
  (HTMLElement.prototype as unknown as { setPointerCapture: () => void }).setPointerCapture = () => undefined;
  cleanups.push(() => {
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", toolbarWidth);
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", toolbarHeight);
    HTMLElement.prototype.setPointerCapture = prevSetPointerCapture;
  });

  const docDowns: string[] = [];
  const onDocDown = (event: Event) => void docDowns.push(event.type);
  document.addEventListener("pointerdown", onDocDown);
  document.addEventListener("mousedown", onDocDown);
  cleanups.push(() => {
    document.removeEventListener("pointerdown", onDocDown);
    document.removeEventListener("mousedown", onDocDown);
  });

  const modes: string[] = [];
  let sidebarToggles = 0;
  await act(async () =>
    root!.render(
      <Toolbar
        mode="browse"
        onMode={(mode) => void modes.push(mode)}
        sidebarOpen={false}
        onToggleSidebar={() => void sidebarToggles++}
        unreadCount={0}
        reviewer={null}
        onSignIn={() => undefined}
        onSignOut={() => undefined}
        onRename={() => undefined}
        onYourAi={null}
        onYourTrackers={null}
        onOrganization={null}
        onBilling={null}
        onNotifications={null}
        mockupAvailable={true}
        needsSetup={false}
        onSetup={() => undefined}
        avoid={null}
      />,
    ),
  );

  const bar = attached.shadow.querySelector<HTMLElement>('[role="toolbar"]')!;
  const browse = bar.querySelector<HTMLButtonElement>('button[aria-label="Browse mode"]')!;
  const comment = bar.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!;
  const sidebar = bar.querySelector<HTMLButtonElement>('button[aria-label="Project"]')!;
  const handle = bar.querySelector<HTMLElement>(".handle")!;

  for (const control of [browse, comment, sidebar, handle]) {
    const down = new MouseEvent("mousedown", { bubbles: true, composed: true, cancelable: true });
    await act(async () => void control.dispatchEvent(down));
    expect(down.defaultPrevented).toBe(true);
  }

  // Click actions still fire normally.
  await act(async () => comment.click());
  await act(async () => browse.click());
  await act(async () => sidebar.click());
  expect(modes).toEqual(["comment", "browse"]);
  expect(sidebarToggles).toBe(1);

  // Comment button keeps the icon-only layout with accessible shortcut metadata and native title tooltip.
  expect(comment.className).toBe("icon-btn");
  expect(comment.getAttribute("aria-label")).toBe("Comment mode");
  expect(comment.getAttribute("aria-keyshortcuts")).toBe("C");
  expect(comment.getAttribute("title")).toBe("Comment mode: select an element to comment on (C)");
  expect(comment.querySelector("kbd")).toBeNull();
  expect(comment.textContent?.trim()).toBe("");

  // Dragging the handle still moves the toolbar cleanly and leaks nothing to host document.
  const startLeft = Number.parseFloat(bar.style.left);
  await act(async () => void handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true, clientX: 100, pointerId: 1 })));
  await act(async () => void handle.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, composed: true, cancelable: true, clientX: 100 })));
  await act(async () => void handle.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, composed: true, clientX: 220, pointerId: 1 })));
  await act(async () => void handle.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, composed: true, clientX: 220, pointerId: 1 })));
  expect(Number.parseFloat(bar.style.left)).toBe(startLeft + 120);
  expect(docDowns).toEqual([]);
});

test("entering Comment mode via toolbar click or C does not blur the focused host element, keeping blur/focusout-dismissed popovers open", async () => {
  page = document.createElement("main");
  const popover = document.createElement("div");
  popover.setAttribute("role", "menu");
  const item = document.createElement("button");
  item.setAttribute("data-critiqs-id", "popover-action");
  item.textContent = "Archive item";
  item.getBoundingClientRect = () => new DOMRect(40, 80, 140, 32);
  item.getClientRects = () => [new DOMRect(40, 80, 140, 32)] as unknown as DOMRectList;
  (item as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  popover.append(item);
  page.append(popover);
  document.body.append(page);
  restoreAfterTest(document, "elementFromPoint");
  document.elementFromPoint = () => item;

  let blurs = 0;
  let popoverClosed = false;
  item.addEventListener("blur", () => {
    blurs++;
    popoverClosed = true;
  });
  popover.addEventListener("focusout", () => {
    popoverClosed = true;
  });
  const onDocOutside = (event: Event) => {
    if (!popover.contains(event.target as Node)) popoverClosed = true;
  };
  document.addEventListener("pointerdown", onDocOutside);
  document.addEventListener("mousedown", onDocOutside);
  document.addEventListener("click", onDocOutside);
  cleanups.push(() => {
    document.removeEventListener("pointerdown", onDocOutside);
    document.removeEventListener("mousedown", onDocOutside);
    document.removeEventListener("click", onDocOutside);
  });

  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("https://prototype.example/pilot");
  const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  localStorage.setItem(`critiqs:session:${SIGN_IN}`, JSON.stringify({ accessToken: `header.${payload}.signature`, refreshToken: "fixture", expiresAt: Date.now() + 900_000 }));
  const attached = attachHost(document.body, { mode: "open" });
  host = attached.host;
  root = createRoot(attached.container);
  const transport = fakeTransport(backend);
  const deployment = { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: SIGN_IN, transport: "convex", signIn: null } as const;
  const session = new Session(SIGN_IN, localStorage, async () => new Response(null, { status: 204 }));
  await act(async () =>
    root!.render(
      <TransportContext.Provider value={transport}>
        <App props={{ projectId: "project", getContext: () => ({ screen: "pilot" }) }} deployment={deployment} session={session} host={attached.host} shadow={attached.shadow} />
      </TransportContext.Provider>,
    ),
  );
  await frames();

  // Focus the host popover item.
  await act(async () => item.focus());
  expect(document.activeElement).toBe(item);

  // 1. Clicking Comment mode in the toolbar keeps focus and keeps the popover open.
  const commentBtn = attached.shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!;
  const down = new MouseEvent("mousedown", { bubbles: true, composed: true, cancelable: true });
  await act(async () => void commentBtn.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true, cancelable: true })));
  await act(async () => void commentBtn.dispatchEvent(down));
  await act(async () => commentBtn.click());
  await frames();
  expect(down.defaultPrevented).toBe(true);
  expect(commentBtn.getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(item);
  expect(blurs).toBe(0);
  expect(popoverClosed).toBe(false);

  // Return to Browse mode via toolbar without losing focus or closing the popover.
  const browseBtn = attached.shadow.querySelector<HTMLButtonElement>('button[aria-label="Browse mode"]')!;
  await act(async () => browseBtn.click());
  await frames();
  expect(document.activeElement).toBe(item);
  expect(blurs).toBe(0);
  expect(popoverClosed).toBe(false);

  // 2. Pressing C enters Comment mode without calling blur() on the focused host element.
  await act(async () => void item.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true, composed: true, cancelable: true })));
  await frames();
  expect(commentBtn.getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(item);
  expect(blurs).toBe(0);
  expect(popoverClosed).toBe(false);

  // Clicking the popover item in Comment mode picks it and opens the composer cleanly.
  await act(async () => void item.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 60, clientY: 90 })));
  await frames();
  const form = attached.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  expect(form).not.toBeNull();
  await typeInto(commentField(form)!, "Popover spacing looks tight");
});

test("with a host text input focused in Comment mode, V, C, and Escape still work while Browse mode still lets the input type", async () => {
  page = document.createElement("main");
  const search = document.createElement("input");
  search.setAttribute("aria-label", "Filter options");
  const option = document.createElement("button");
  option.setAttribute("data-critiqs-id", "combo-option");
  option.textContent = "Needs review";
  option.getBoundingClientRect = () => new DOMRect(40, 80, 140, 32);
  option.getClientRects = () => [new DOMRect(40, 80, 140, 32)] as unknown as DOMRectList;
  (option as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  page.append(search, option);
  document.body.append(page);
  restoreAfterTest(document, "elementFromPoint");
  document.elementFromPoint = () => option;

  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("https://prototype.example/pilot");
  const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  localStorage.setItem(`critiqs:session:${SIGN_IN}`, JSON.stringify({ accessToken: `header.${payload}.signature`, refreshToken: "fixture", expiresAt: Date.now() + 900_000 }));
  const attached = attachHost(document.body, { mode: "open" });
  host = attached.host;
  root = createRoot(attached.container);
  const deployment = { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: SIGN_IN, transport: "convex", signIn: null } as const;
  const session = new Session(SIGN_IN, localStorage, async () => new Response(null, { status: 204 }));
  await act(async () =>
    root!.render(
      <TransportContext.Provider value={fakeTransport(backend)}>
        <App props={{ projectId: "project", getContext: () => ({ screen: "pilot" }) }} deployment={deployment} session={session} host={attached.host} shadow={attached.shadow} />
      </TransportContext.Provider>,
    ),
  );
  await frames();

  await act(async () => search.focus());
  expect(document.activeElement).toBe(search);

  const commentBtn = attached.shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!;
  const browseBtn = attached.shadow.querySelector<HTMLButtonElement>('button[aria-label="Browse mode"]')!;

  // In Browse mode, C belongs to the focused host input.
  const browseC = new KeyboardEvent("keydown", { key: "c", bubbles: true, composed: true, cancelable: true });
  await act(async () => void search.dispatchEvent(browseC));
  await frames();
  expect(browseC.defaultPrevented).toBe(false);
  expect(commentBtn.getAttribute("aria-pressed")).toBe("false");

  // Click Comment mode via toolbar (focus stays in host search input).
  await act(async () => commentBtn.click());
  await frames();
  expect(commentBtn.getAttribute("aria-pressed")).toBe("true");
  expect(document.activeElement).toBe(search);

  // V leaves Comment mode even while host input retains focus.
  const pressV = new KeyboardEvent("keydown", { key: "v", bubbles: true, composed: true, cancelable: true });
  await act(async () => void search.dispatchEvent(pressV));
  await frames();
  expect(pressV.defaultPrevented).toBe(true);
  expect(browseBtn.getAttribute("aria-pressed")).toBe("true");

  // Re-enter Comment mode via toolbar, then C toggles Comment mode off even with host input focused.
  await act(async () => commentBtn.click());
  await frames();
  expect(commentBtn.getAttribute("aria-pressed")).toBe("true");
  const pressC = new KeyboardEvent("keydown", { key: "c", bubbles: true, composed: true, cancelable: true });
  await act(async () => void search.dispatchEvent(pressC));
  await frames();
  expect(pressC.defaultPrevented).toBe(true);
  expect(browseBtn.getAttribute("aria-pressed")).toBe("true");

  // Open sidebar, enter Comment mode, then Escape closes sidebar even with host input focused.
  await act(async () => attached.shadow.querySelector<HTMLButtonElement>('button[aria-label="Project"]')!.click());
  await act(async () => commentBtn.click());
  await frames();
  expect(attached.shadow.querySelector("aside.sidebar")).not.toBeNull();
  const pressEsc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true });
  await act(async () => void search.dispatchEvent(pressEsc));
  await frames();
  expect(attached.shadow.querySelector("aside.sidebar")).toBeNull();
});

test("composer field still takes focus after picking when focus was already on a Critiqs control before the pick", async () => {
  page = document.createElement("main");
  const button = document.createElement("button");
  button.setAttribute("data-critiqs-id", "review");
  button.textContent = "Review";
  button.getBoundingClientRect = () => new DOMRect(40, 80, 120, 30);
  button.getClientRects = () => [new DOMRect(40, 80, 120, 30)] as unknown as DOMRectList;
  (button as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
  page.append(button);
  document.body.append(page);
  restoreAfterTest(document, "elementFromPoint");
  document.elementFromPoint = () => button;

  (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL("https://prototype.example/pilot");
  const payload = btoa(JSON.stringify({ sub: "dana", name: "Dana", email: "dana@example.com" }));
  localStorage.setItem(`critiqs:session:${SIGN_IN}`, JSON.stringify({ accessToken: `header.${payload}.signature`, refreshToken: "fixture", expiresAt: Date.now() + 900_000 }));
  const attached = attachHost(document.body, { mode: "open" });
  host = attached.host;
  root = createRoot(attached.container);
  const deployment = { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: SIGN_IN, transport: "convex", signIn: null } as const;
  const session = new Session(SIGN_IN, localStorage, async () => new Response(null, { status: 204 }));
  await act(async () =>
    root!.render(
      <TransportContext.Provider value={fakeTransport(backend)}>
        <App props={{ projectId: "project", getContext: () => ({ screen: "pilot" }) }} deployment={deployment} session={session} host={attached.host} shadow={attached.shadow} />
      </TransportContext.Provider>,
    ),
  );
  await frames();

  // Keyboard user focuses the Comment mode button inside Critiqs and activates it.
  const commentBtn = attached.shadow.querySelector<HTMLButtonElement>('button[aria-label="Comment mode"]')!;
  await act(async () => {
    commentBtn.focus();
    commentBtn.click();
  });
  await frames();
  expect(attached.shadow.activeElement).toBe(commentBtn);

  // Picking an element must move focus into the new comment field once pick-time capture settles.
  await act(async () => void button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: 60, clientY: 90 })));
  await frames();
  const form = attached.shadow.querySelector<HTMLFormElement>('form[aria-label="New comment"]')!;
  expect(form).not.toBeNull();
  expect(attached.shadow.activeElement).toBe(commentField(form));
});
