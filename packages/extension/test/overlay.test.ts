import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import type { MessageSender } from "../src/chrome.ts";
import { installedCritiqs, type OverlayChrome, type RunningOverlay, startOverlay } from "../src/overlay.tsx";

// The content script: Critiqs drawn on the page. The worker is a stand-in
// that answers its messages; Critiqs's closed shadow root is caught as it is
// made, since the page's own scripts (and tests) can't read it otherwise.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "pfdpnmmiemejphfghkalofichdcoandg";
/** Critiqs's host on the page: a plain, marked element, which no page can define as a custom element. */
const HOST = "div[data-critiqs-host]";
type Listener = (message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => boolean | void;

interface FakeRuntime {
  chrome: OverlayChrome;
  sent: unknown[];
  listeners: Set<Listener>;
  /** A message to the page as the worker sends it, and the page's answer. */
  fromWorker(message: unknown, sender?: MessageSender): unknown;
  gone(): void;
}

/** Answers like the worker: signed out unless `reviewer` is given, and the project lookup's `project`. */
function fakeRuntime(answers: Record<string, unknown> = {}): FakeRuntime {
  const sent: unknown[] = [];
  const listeners = new Set<Listener>();
  const runtime = {
    id: ID as string | undefined,
    getURL: (path: string) => `chrome-extension://${ID}/${path}`,
    async sendMessage(message: unknown) {
      sent.push(message);
      const type = (message as { type: string }).type;
      if (type in answers) return answers[type];
      if (type === "critiqs:session") return { reviewer: null };
      return undefined;
    },
    onMessage: { addListener: (listener: Listener) => void listeners.add(listener), removeListener: (listener: Listener) => void listeners.delete(listener) },
  };
  // Content scripts have no extension storage: any use of it throws here, as Chrome refuses it.
  const chrome = new Proxy({ runtime }, {
    get(target, key) {
      if (key === "storage") throw new Error("Access to storage is not allowed from this context.");
      return (target as Record<string | symbol, unknown>)[key];
    },
  }) as unknown as OverlayChrome;
  return {
    chrome,
    sent,
    listeners,
    fromWorker(message, sender = { id: ID }) {
      let answer: unknown;
      for (const listener of [...listeners]) listener(message, sender, (value) => (answer = value));
      return answer;
    },
    gone: () => void (runtime.id = undefined),
  };
}

let roots: ShadowRoot[] = [];
const original = Element.prototype.attachShadow;
Element.prototype.attachShadow = function (init: ShadowRootInit) {
  const root = original.call(this, init);
  roots.push(root);
  return root;
};

let running: RunningOverlay | null = null;
afterEach(async () => {
  await act(async () => running?.stop());
  running = null;
  roots = [];
  document.body.replaceChildren();
});

const frames = async (count = 4) => {
  for (let i = 0; i < count; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 15)));
};

async function start(runtime: FakeRuntime) {
  await act(async () => {
    running = startOverlay(runtime.chrome, document);
  });
  await frames();
  return roots.at(-1)!;
}

/** The person's own click; the page's made-up ones are `isTrusted: false`. */
function click(element: Element, trusted = true) {
  const event = new MouseEvent("click", { bubbles: true, composed: true, cancelable: true });
  Object.defineProperty(event, "isTrusted", { value: trusted });
  return act(async () => void element.dispatchEvent(event));
}
const button = (root: ShadowRoot, text: string) => Array.from(root.querySelectorAll("button")).find((each) => each.textContent?.trim() === text);
const headings = (root: ShadowRoot) => Array.from(root.querySelectorAll("h1")).map((each) => each.textContent);

test("on a page with Critiqs installed the extension adds nothing, says Built in, and answers the icon so nothing is added later", async () => {
  document.body.innerHTML = '<critiqs-app project-id="p"></critiqs-app>';
  const runtime = fakeRuntime();
  await start(runtime);
  expect(document.querySelectorAll(HOST)).toHaveLength(0);
  expect(runtime.sent).toEqual([{ type: "critiqs:built-in" }]);
  expect(runtime.fromWorker({ type: "critiqs:toggle" })).toEqual({ toggled: true });
  expect(document.querySelectorAll(HOST)).toHaveLength(0);
});

test("a site whose own Critiqs starts after the extension's gets the page back", async () => {
  const runtime = fakeRuntime();
  await start(runtime);
  expect(document.querySelectorAll(HOST)).toHaveLength(1);
  await act(async () => void document.body.append(document.createElement("critiqs-app")));
  await frames();
  expect(document.querySelectorAll(HOST)).toHaveLength(0);
  expect(runtime.sent).toContainEqual({ type: "critiqs:built-in" });
  expect(installedCritiqs(document, new Set())).toBe(true);
});

test("signed out: the toolbar and the sign-in card, in a closed root, and the content script never touches extension storage", async () => {
  const runtime = fakeRuntime();
  const root = await start(runtime);
  expect(root.mode).toBe("closed");
  expect((document.querySelector(HOST) as HTMLElement).shadowRoot).toBeNull();
  expect(headings(root)).toEqual(["Sign in to Critiqs"]);
  expect(root.querySelector('[role="toolbar"]')).not.toBeNull();
  expect(runtime.sent).toEqual([{ type: "critiqs:session" }]);
});

test("the email goes to the worker, which keeps the attempt; the card holds only its handle and shows the development code", async () => {
  const runtime = fakeRuntime({ "critiqs:sign-in/email": { handle: "h".repeat(43), email: "dana@example.com", developmentCode: "123456" } });
  const root = await start(runtime);
  const field = root.querySelector('input[name="email"]') as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(field, "dana@example.com");
    field.dispatchEvent(Object.defineProperty(new Event("input", { bubbles: true }), "isTrusted", { value: true }));
  });
  // The person's Send code: the test DOM fires the form's submit as made up, which Chrome doesn't, so it is sent as the person's.
  await act(async () => void field.form!.dispatchEvent(Object.defineProperty(new Event("submit", { bubbles: true, cancelable: true }), "isTrusted", { value: true })));
  await frames();
  expect(runtime.sent).toContainEqual({ type: "critiqs:sign-in/email", email: "dana@example.com" });
  expect(headings(root)).toEqual(["Check your email"]);
  expect(root.textContent).toContain("Development code: 123456");
});

test("a click the page makes up inside Critiqs's root does nothing; the person's own does", async () => {
  const runtime = fakeRuntime({ "critiqs:session": { reviewer: { id: "u", name: "Dana", email: "dana@example.com" } }, "critiqs:project": { kind: "none", origin: "https://acme.dev" } });
  const root = await start(runtime);
  expect(headings(root)).toEqual(["No project for this site yet"]);
  const startButton = button(root, "Start reviewing this site")!;
  await click(startButton, false);
  await frames();
  expect(runtime.sent).not.toContainEqual({ type: "critiqs:project/start" });
  await click(startButton, true);
  await frames();
  expect(runtime.sent).toContainEqual({ type: "critiqs:project/start" });
});

test("the icon clicked again hides Critiqs and tells the worker, so it stays hidden after a reload; again shows it", async () => {
  const runtime = fakeRuntime();
  await start(runtime);
  const host = document.querySelector(HOST) as HTMLElement;
  let answer: unknown;
  await act(async () => void (answer = runtime.fromWorker({ type: "critiqs:toggle" })));
  expect(answer).toEqual({ toggled: true });
  expect(host.style.getPropertyValue("display")).toBe("none");
  expect(runtime.sent).toContainEqual({ type: "critiqs:hidden", hidden: true });
  await act(async () => void runtime.fromWorker({ type: "critiqs:toggle" }));
  expect(host.style.getPropertyValue("display")).toBe("");
  expect(runtime.sent.at(-1)).toEqual({ type: "critiqs:hidden", hidden: false });
});

test("only the worker's own messages count: one from a tab or another extension is ignored", async () => {
  const runtime = fakeRuntime();
  await start(runtime);
  const host = document.querySelector(HOST) as HTMLElement;
  expect(runtime.fromWorker({ type: "critiqs:toggle" }, { id: "another-extension" })).toBeUndefined();
  expect(runtime.fromWorker({ type: "critiqs:toggle" }, { id: ID, tab: { windowId: 1, active: true } })).toBeUndefined();
  expect(host.style.getPropertyValue("display")).toBe("");
  expect(runtime.fromWorker({ type: "critiqs:present" })).toEqual({ present: true });
});

test("the worker saying the sign-in changed makes Critiqs ask who is signed in", async () => {
  const runtime = fakeRuntime();
  await start(runtime);
  const before = runtime.sent.filter((message) => (message as { type: string }).type === "critiqs:session").length;
  await act(async () => void runtime.fromWorker({ type: "critiqs:session-changed" }));
  await frames();
  expect(runtime.sent.filter((message) => (message as { type: string }).type === "critiqs:session").length).toBe(before + 1);
});

test("Critiqs on the page listens to no window messages, which any page can send", async () => {
  const added: string[] = [];
  const add = window.addEventListener;
  window.addEventListener = function (this: Window, type: string, ...rest: unknown[]) {
    added.push(type);
    return (add as (...args: unknown[]) => void).call(this, type, ...rest);
  } as typeof window.addEventListener;
  try {
    await start(fakeRuntime());
  } finally {
    window.addEventListener = add;
  }
  expect(added).not.toContain("message");
});

test("when the extension reloads under the page, Critiqs says so and removes itself", async () => {
  const runtime = fakeRuntime();
  const root = await start(runtime);
  runtime.gone();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 700)));
  expect(root.textContent).toContain("Critiqs was updated. Click its icon to open it again.");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 2700)));
  expect(document.querySelectorAll(HOST)).toHaveLength(0);
}, 10_000);

test("Critiqs's host is a plain div, never critiqs-root, which a page could define as its own custom element and so reach the root", async () => {
  // A page's own element named critiqs-root, defined before Critiqs starts.
  let reached: ShadowRoot | null = null;
  customElements.define(
    "critiqs-root",
    class extends HTMLElement {
      internals = this.attachInternals();
      connectedCallback() {
        reached = this.internals.shadowRoot;
      }
    },
  );
  const root = await start(fakeRuntime());
  expect(document.querySelectorAll("critiqs-root")).toHaveLength(0);
  expect(document.querySelector(HOST)?.localName).toBe("div");
  expect(reached).toBeNull();
  expect(root.mode).toBe("closed");
});

test("when the worker says Critiqs isn't open in this tab any more, such as back from the back-forward cache, Critiqs leaves", async () => {
  const runtime = fakeRuntime({ "critiqs:session": { refused: "Critiqs isn't open in this tab. Click the Critiqs icon.", notOpen: true } });
  await start(runtime);
  await frames();
  expect(document.querySelectorAll(HOST)).toHaveLength(0);
});

test("when Critiqs's own timer finds the page was stopped a while (as in the back-forward cache, whatever events a page stopped), it asks the worker, and leaves if the tab no longer counts", async () => {
  const runtime = fakeRuntime({ "critiqs:open": { refused: "Critiqs isn't open in this tab. Click the Critiqs icon.", notOpen: true } });
  await start(runtime);
  await frames();
  expect(document.querySelectorAll(HOST)).toHaveLength(1);
  const now = performance.now.bind(performance);
  performance.now = () => now() + 10_000;
  try {
    await new Promise((resolve) => setTimeout(resolve, 700));
    await frames();
  } finally {
    performance.now = now;
  }
  expect(runtime.sent).toContainEqual({ type: "critiqs:open" });
  expect(document.querySelectorAll(HOST)).toHaveLength(0);
});

test("Critiqs's element moved under another parent, or into another document, takes its interface down at once and Critiqs leaves", async () => {
  for (const move of ["parent", "document"] as const) {
    const runtime = fakeRuntime();
    const root = await start(runtime);
    const host = document.querySelector(HOST)!;
    if (move === "parent") {
      const section = document.createElement("section");
      document.body.append(section);
      section.append(host);
    }
    else document.implementation.createHTMLDocument("x").body.append(host);
    await frames();
    expect(root.childNodes.length).toBe(0);
    expect(runtime.fromWorker({ type: "critiqs:toggle" })).toBeUndefined();
    await act(async () => running?.stop());
    running = null;
    document.body.replaceChildren();
  }
});

test("a page that replaces its body gets Critiqs back in the new body, where it stays while the page changes", async () => {
  const root = await start(fakeRuntime());
  const drawn = root.childNodes.length;
  const old = document.body;
  document.documentElement.replaceChild(document.createElement("body"), old);
  await frames();
  expect(document.body.querySelectorAll(HOST)).toHaveLength(1);
  document.body.append(document.createElement("main"));
  await frames();
  expect(document.body.querySelectorAll(HOST)).toHaveLength(1);
  expect(drawn).toBeGreaterThan(0);
  expect(root.childNodes.length).toBe(drawn);
});

test("Critiqs's element removed by the page comes back once; removed again, it is gone", async () => {
  await start(fakeRuntime());
  document.querySelector(HOST)!.remove();
  await frames();
  expect(document.querySelectorAll(HOST)).toHaveLength(1);
  document.querySelector(HOST)!.remove();
  await frames();
  expect(document.querySelectorAll(HOST)).toHaveLength(0);
});
