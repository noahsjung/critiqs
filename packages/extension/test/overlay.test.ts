import { afterEach, expect, test } from "bun:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { MessageSender } from "../src/chrome.ts";
import { installedCritiqs, type OverlayChrome, type RunningOverlay, startOverlay } from "../src/overlay.tsx";
import { Gate, type Store } from "../src/overlay/Gate.tsx";
import { type Send, WorkerSession } from "../src/overlay/WorkerSession.ts";

// The content script: Critiqs drawn on the page. The worker is a stand-in
// that answers its messages; Critiqs's closed shadow root is caught as it is
// made, since the page's own scripts (and tests) can't read it otherwise.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const ID = "pfdpnmmiemejphfghkalofichdcoandg";
/** Critiqs's host on the page: a plain, marked element, which no page can define as a custom element. */
const HOST = "div[data-critiqs-host]";
type Listener = (message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => boolean | void;

/** The content script's end of a port to the worker; `emit` delivers a message from the worker. */
interface FakeCardPort {
  name: string;
  disconnected: boolean;
  emit(message: unknown): void;
  drop(): void;
}

interface FakeRuntime {
  chrome: OverlayChrome;
  sent: unknown[];
  /** Ports the content script opened, newest last. */
  ports: FakeCardPort[];
  listeners: Set<Listener>;
  /** A message to the page as the worker sends it, and the page's answer. */
  fromWorker(message: unknown, sender?: MessageSender): unknown;
  gone(): void;
}

/** Answers like the worker: signed out unless `reviewer` is given, and the project lookup's `project`. */
function fakeRuntime(answers: Record<string, unknown> = {}): FakeRuntime {
  const sent: unknown[] = [];
  const listeners = new Set<Listener>();
  const ports: FakeCardPort[] = [];
  let cards = 0;
  const runtime = {
    id: ID as string | undefined,
    getURL: (path: string) => `chrome-extension://${ID}/${path}`,
    async sendMessage(message: unknown) {
      sent.push(message);
      const type = (message as { type: string }).type;
      if (type in answers) return answers[type];
      if (type === "critiqs:session") return { signIn: { state: "ended" } };
      if (type === "critiqs:card") {
        const nonce = `nonce-${++cards}-${"n".repeat(20)}`;
        return { url: `chrome-extension://${ID}/signin.html#${nonce}`, nonce };
      }
      return undefined;
    },
    connect({ name }: { name: string }) {
      const heard = new Set<(message: unknown) => void>();
      const dropped = new Set<() => void>();
      const port: FakeCardPort = {
        name,
        disconnected: false,
        emit: (message) => heard.forEach((listener) => listener(message)),
        drop: () => dropped.forEach((listener) => listener()),
      };
      ports.push(port);
      return {
        name,
        postMessage: () => undefined,
        disconnect: () => void (port.disconnected = true),
        onMessage: { addListener: (listener: (message: unknown) => void) => void heard.add(listener), removeListener: () => undefined },
        onDisconnect: { addListener: (listener: () => void) => void dropped.add(listener), removeListener: () => undefined },
      };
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
    ports,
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

const signInFrames = (root: ShadowRoot) => Array.from(root.querySelectorAll("iframe")).filter((frame) => /signin\.html/.test(frame.src));

test("signed out: the toolbar and the sign-in card, drawn as a frame of the extension's sign-in page in a closed root; the content script never touches extension storage", async () => {
  const runtime = fakeRuntime();
  const root = await start(runtime);
  expect(root.mode).toBe("closed");
  expect((document.querySelector(HOST) as HTMLElement).shadowRoot).toBeNull();
  expect(root.querySelector('[role="toolbar"]')).not.toBeNull();
  // The card's fields live in the frame, not in Critiqs's root on the page.
  expect(root.querySelectorAll("input, textarea")).toHaveLength(0);
  const frames = signInFrames(root);
  expect(frames.map((frame) => [frame.src, frame.title])).toEqual([[`chrome-extension://${ID}/signin.html#nonce-1-${"n".repeat(20)}`, "Sign in to Critiqs"]]);
  expect(frames[0]!.getAttribute("name")).toBeNull();
  expect(runtime.sent).toEqual([{ type: "critiqs:session" }, { type: "critiqs:card", closable: false }]);
  expect(runtime.ports.map((port) => port.name)).toEqual([`critiqs:card:nonce-1-${"n".repeat(20)}`]);
});

test("the frame's document going takes the card down at once and says the sign-in was interrupted; Try again draws a new frame", async () => {
  const runtime = fakeRuntime();
  const root = await start(runtime);
  await act(async () => runtime.ports[0]!.emit({ type: "frame-gone" }));
  expect(signInFrames(root)).toHaveLength(0);
  expect(headings(root)).toEqual(["Sign-in interrupted"]);
  expect(runtime.ports[0]!.disconnected).toBe(true);
  await click(button(root, "Try again")!);
  await frames();
  expect(signInFrames(root).map((frame) => frame.src.replace(/.*#/, ""))).toEqual([`nonce-2-${"n".repeat(20)}`]);
  expect(runtime.sent.filter((message) => (message as { type: string }).type === "critiqs:card")).toHaveLength(2);
});

test("a card the worker keeps refusing stops joining after three quick drops and says the sign-in was interrupted", async () => {
  const runtime = fakeRuntime();
  const root = await start(runtime);
  for (let drop = 0; drop < 3; drop++) {
    await act(async () => runtime.ports.at(-1)!.drop());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 350)));
  }
  expect(runtime.ports).toHaveLength(3);
  expect(signInFrames(root)).toHaveLength(0);
  expect(headings(root)).toEqual(["Sign-in interrupted"]);
  expect(button(root, "Try again")).not.toBeUndefined();
});

test("covered, Sign in in a window that Chrome refuses says so in a sentence of its own, not the key rows' set-it-up-elsewhere one", async () => {
  const runtime = fakeRuntime({ "critiqs:window/open": { failed: "Chrome didn't let Critiqs open its window." } });
  const root = await start(runtime);
  await act(async () => runtime.ports[0]!.emit({ type: "covered", covered: true }));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 450)));
  await click(button(root, "Sign in in a window")!);
  await frames();
  expect(runtime.sent).toContainEqual({ type: "critiqs:window/open", screen: { kind: "sign-in" } });
  expect(root.textContent).toContain("Critiqs couldn't open its sign-in window. Move what covers this card to sign in here, or try again.");
  expect(root.textContent).not.toContain("critiqs.app");
});

test("a second load of the frame, whatever loaded it, takes the card down too", async () => {
  const runtime = fakeRuntime();
  const root = await start(runtime);
  const frame = signInFrames(root)[0]!;
  await act(async () => void frame.dispatchEvent(new Event("load")));
  expect(signInFrames(root)).toHaveLength(1);
  await act(async () => void frame.dispatchEvent(new Event("load")));
  expect(signInFrames(root)).toHaveLength(0);
  expect(headings(root)).toEqual(["Sign-in interrupted"]);
});

test("the frame's height sizes it; Chrome saying it is covered for a moment shows a line above it, gone once uncovered", async () => {
  const runtime = fakeRuntime();
  const root = await start(runtime);
  const port = runtime.ports[0]!;
  await act(async () => port.emit({ type: "height", px: 311 }));
  expect(signInFrames(root)[0]!.style.height).toBe("311px");
  await act(async () => port.emit({ type: "covered", covered: true }));
  expect(root.textContent).not.toContain("covering Critiqs's sign-in");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 450)));
  expect(root.textContent).toContain("Something on this page is covering Critiqs's sign-in.");
  await act(async () => port.emit({ type: "covered", covered: false }));
  expect(root.textContent).not.toContain("covering Critiqs's sign-in");
  // Anything else on the port is ignored.
  await act(async () => port.emit({ type: "height", px: "tall" }));
  expect(signInFrames(root)[0]!.style.height).toBe("311px");
});

test("the page removing Critiqs's element: put back once, with a new frame that picks up the sign-in, not an interruption", async () => {
  const runtime = fakeRuntime();
  const root = await start(runtime);
  await act(async () => void document.querySelector(HOST)!.remove());
  await frames();
  // The old frame's document went with the element; the worker says so too, after the new card is asked for.
  await act(async () => runtime.ports[0]!.emit({ type: "frame-gone" }));
  await frames();
  expect(document.querySelectorAll(HOST)).toHaveLength(1);
  expect(headings(root)).toEqual([]);
  expect(signInFrames(root).map((frame) => frame.src.replace(/.*#/, ""))).toEqual([`nonce-2-${"n".repeat(20)}`]);
});

test("a click the page makes up inside Critiqs's root does nothing; the person's own does", async () => {
  const runtime = fakeRuntime({ "critiqs:session": { signIn: { state: "good", reviewer: { id: "u", name: "Dana", email: "dana@example.com" }, endsAt: null } }, "critiqs:project": { kind: "none", origin: "https://acme.dev" } });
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

test("Critiqs's own timer asks the worker who is signed in once the session's end passes, and not before, so Chrome can stop the worker", async () => {
  const dana = { id: "dana", name: "Dana", email: "dana@example.com" };
  const runtime = fakeRuntime({ "critiqs:session": { signIn: { state: "good", reviewer: dana, endsAt: Date.now() + 1500 } }, "critiqs:project": { kind: "none", origin: "https://acme.dev" } });
  await start(runtime);
  const asked = () => runtime.sent.filter((message) => (message as { type: string }).type === "critiqs:session").length;
  const before = asked();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 900)));
  expect(asked()).toBe(before);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1300)));
  expect(asked()).toBe(before + 1);
});

test("while the worker can't tell whether anyone is signed in, Critiqs says it can't reach its service and draws no sign-in card", async () => {
  const runtime = fakeRuntime({ "critiqs:session": { signIn: { state: "unknown", retryAfterMs: null } } });
  const root = await start(runtime);
  expect(headings(root)).toContain("Critiqs can't reach its service");
  expect(root.textContent).toContain("Trying again.");
  expect(signInFrames(root)).toHaveLength(0);
  expect(runtime.sent.some((message) => (message as { type: string }).type === "critiqs:card")).toBe(false);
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

test("T9.14 the page's own read of the settings meeting an answer that isn't the service's: the words, never the unavailable notice; it tries again and reads them again", async () => {
  const dana = { id: "dana", name: "Dana", email: "dana@example.com" };
  const project = { _id: "project-1", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true };
  const runtime = fakeRuntime({
    "critiqs:session": { signIn: { state: "good", reviewer: dana, endsAt: null } },
    "critiqs:token": { signIn: { state: "good", reviewer: dana, endsAt: null }, token: "token" },
    "critiqs:project": { kind: "show", project, choices: null, origin: "https://acme.dev" },
  });
  const inner = globalThis.fetch;
  const reads: number[] = [];
  const answers = [
    () => new Response("<html><body><h1>Authorization Required</h1></body></html>", { status: 401, headers: { "Content-Type": "text/html" } }),
    () => new Response("Unavailable", { status: 503 }),
  ];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.endsWith("/critiqs/config")) return await inner(input, init);
    reads.push(Date.now());
    return answers[Math.min(reads.length, answers.length) - 1]!();
  }) as typeof fetch;
  try {
    const root = await start(runtime);
    await frames(6);
    expect(reads.length).toBe(1);
    expect(headings(root)).toContain("Critiqs can't reach its service");
    expect(root.textContent).not.toContain("can't reach its backend");
    // It tries again by itself (5 s, the service having said nothing of a wait) and reads the settings again.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 6000)));
    await frames(6);
    expect(reads.length).toBe(2);
    expect(reads[1]! - reads[0]!).toBeGreaterThanOrEqual(4500);
    expect(headings(root)).toContain("Critiqs can't reach its service");
    expect(root.textContent).not.toContain("can't reach its backend");
  } finally {
    globalThis.fetch = inner;
  }
}, 15_000);

test("Add to a project handles expired, unreachable, and normal manageable answers without crashing", async () => {
  const dana = { id: "dana", name: "Dana", email: "dana@example.com" };
  const project = { _id: "project-1", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true };
  const normalRuntime = fakeRuntime({
    "critiqs:session": { signIn: { state: "good", reviewer: dana, endsAt: null } },
    "critiqs:project": { kind: "none", origin: "https://acme.dev" },
    "critiqs:project/manageable": { projects: [project], complete: true },
  });
  const normalRoot = await start(normalRuntime);
  await click(button(normalRoot, "Add to a project")!);
  await frames();
  expect(headings(normalRoot)).toEqual(["Add this site to a project"]);
  expect(normalRoot.textContent).toContain("Pilot");
  await act(async () => running?.stop());
  running = null;
  document.body.replaceChildren();

  for (const state of [{ state: "ended" as const }, { state: "unknown" as const, retryAfterMs: null }]) {
    const runtime = fakeRuntime({
      "critiqs:session": { signIn: { state: "good", reviewer: dana, endsAt: null } },
      "critiqs:project": { kind: "none", origin: "https://acme.dev" },
      "critiqs:project/manageable": { signIn: state },
    });
    const root = await start(runtime);
    expect(headings(root)).toEqual(["No project for this site yet"]);
    await click(button(root, "Add to a project")!);
    await frames();
    if (state.state === "ended") {
      expect(signInFrames(root)).toHaveLength(1);
    } else {
      expect(headings(root)).toEqual(["Critiqs can't reach its service"]);
      expect(signInFrames(root)).toHaveLength(0);
    }
    await act(async () => running?.stop());
    running = null;
    document.body.replaceChildren();
  }
});

test("re-signing in after an expired session ask does not overlay a second sign-in frame on the active project UI", async () => {
  const dana = { id: "dana", name: "Dana", email: "dana@example.com" };
  const project = { _id: "project-1", name: "Pilot", tags: [], createdAt: 1, reviewUrl: null, isOwner: true };
  function makeStore<T>(initial: T): Store<T> & { set(value: T): void } {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
      get: () => value,
      set(next) {
        value = next;
        listeners.forEach((listener) => listener());
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    };
  }
  const inner = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/critiqs/config")) return Response.json({ signInUrl: "https://backend.convex.site", protocol: 5, transport: "http" });
    if (url.startsWith("https://backend.example/")) return Response.json({ error: { code: "unauthenticated", message: "Sign in." } }, { status: 401 });
    return await inner(input, init);
  }) as typeof fetch;
  try {
    for (const mode of ["inline", "window", "cross-tab"] as const) {
      let signedIn = true;
      let cards = 0;
      const ports: FakeCardPort[] = [];
      const host = document.createElement("div");
      const shadow = host.attachShadow({ mode: "open" });
      const container = document.createElement("div");
      shadow.append(container);
      document.body.append(host);
      const asks = makeStore(0);
      const send: Send = (async (request: { type: string }) => {
        if (request.type === "critiqs:session") return { signIn: signedIn ? { state: "good", reviewer: dana, endsAt: null } : { state: "ended" } };
        if (request.type === "critiqs:token") return { signIn: signedIn ? { state: "good", reviewer: dana, endsAt: null } : { state: "ended" }, token: signedIn ? "tok" : null };
        if (request.type === "critiqs:project") return { kind: "show", project, choices: null, origin: "https://acme.dev" };
        if (request.type === "critiqs:auto") return { on: false };
        if (request.type === "critiqs:card") {
          const nonce = `nonce-${++cards}-${"n".repeat(20)}`;
          return { url: `chrome-extension://${ID}/signin.html#${nonce}`, nonce };
        }
        return null;
      }) as Send;
      const session = new WorkerSession(send, () => asks.set(asks.get() + 1));
      const connect = (name: string) => {
        const heard = new Set<(message: unknown) => void>();
        const dropped = new Set<() => void>();
        const port: FakeCardPort = {
          name,
          disconnected: false,
          emit: (message) => heard.forEach((listener) => listener(message)),
          drop: () => dropped.forEach((listener) => listener()),
        };
        ports.push(port);
        return {
          name,
          postMessage: () => undefined,
          disconnect: () => void (port.disconnected = true),
          onMessage: { addListener: (listener: (message: unknown) => void) => void heard.add(listener), removeListener: () => undefined },
          onDisconnect: { addListener: (listener: () => void) => void dropped.add(listener), removeListener: () => undefined },
        };
      };
      const gateRoot = createRoot(container);
      try {
        await act(async () => {
          gateRoot.render(
            createElement(Gate, {
              send,
              session,
              host,
              shadow,
              backend: "https://backend.example",
              supplyCapture: async () => null,
              hidden: makeStore(false),
              onHiddenChange: () => undefined,
              changes: makeStore(0),
              asks,
              allowUrl: "",
              connect,
              signInUrl: (nonce) => `chrome-extension://${ID}/signin.html#${nonce}`,
              reattached: makeStore(0),
              secretScreens: { open: async () => "closed" as const },
              openWindow: async () => {
                signedIn = true;
                return "saved" as const;
              },
            }),
          );
        });
        await act(async () => await session.refresh());
        await frames();
        // Session expires and the interface asks to sign in, incrementing `asks`.
        signedIn = false;
        await act(async () => await session.signIn());
        await frames();
        expect(asks.get()).toBe(1);
        expect(signInFrames(shadow)).toHaveLength(1);
        const cardsWhileSignedOut = cards;
        if (mode === "inline") {
          signedIn = true;
          await act(async () => ports.at(-1)!.emit({ type: "signed-in" }));
        } else if (mode === "window") {
          await act(async () => ports.at(-1)!.emit({ type: "covered", covered: true }));
          await act(async () => new Promise((resolve) => setTimeout(resolve, 450)));
          await click(button(shadow, "Sign in in a window")!);
        } else {
          signedIn = true;
          await act(async () => await session.refresh());
        }
        await frames();
        expect({ mode, frames: signInFrames(shadow).length, cards }).toEqual({ mode, frames: 0, cards: cardsWhileSignedOut });
      } finally {
        await act(async () => gateRoot.unmount());
        host.remove();
      }
    }
  } finally {
    globalThis.fetch = inner;
  }
});
