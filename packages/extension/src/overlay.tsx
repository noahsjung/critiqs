import { createRoot, type Root } from "react-dom/client";
import { attachHost } from "../../react/src/connect.tsx";
import { HOST_TAG } from "../../react/src/constants.ts";
import type { ChromeApi, MessageSender } from "./chrome.ts";
import { BACKEND_URL, BUILT_IN } from "./config.ts";
import { Gate, type Store } from "./overlay/Gate.tsx";
import { guardEdits } from "./overlay/edits.ts";
import { OVERLAY_STYLES } from "./overlay/styles.ts";
import { workerSend, WorkerSession } from "./overlay/WorkerSession.ts";
import { isWorkerMessage } from "./overlay-protocol.ts";

/**
 * The content script: Critiqs's own interface on the reviewed page, as an
 * install draws it (toolbar, Comment mode, the comment box and thread window
 * beside the element, the sidebar, Mockup mode over the page), in a closed
 * shadow root the page's scripts can't read. It holds no refresh token and
 * uses no extension storage: the worker signs the reviewer in, finds the
 * page's project from Chrome's address for the tab, and hands it 15-minute
 * access tokens. Events the page makes up never reach Critiqs's controls.
 *
 * On a page with Critiqs installed it draws nothing, and says so. When the
 * extension reloads under it, it removes itself.
 */

export type OverlayChrome = { runtime: Pick<ChromeApi["runtime"], "id" | "sendMessage" | "onMessage" | "getURL"> };

export interface RunningOverlay {
  /** Hides Critiqs, or shows it again as it was: the icon clicked again. */
  toggle(): void;
  stop(): void;
}

/** The `critiqs` package's element for pages without a build (`critiqs/element`). */
const ELEMENT_TAG = "critiqs-app";

/** Critiqs installed by the site itself: its element, or its host that isn't the extension's own. */
export function installedCritiqs(root: ParentNode, own: ReadonlySet<Element>): boolean {
  if (root.querySelector(ELEMENT_TAG) !== null) return true;
  return Array.from(root.querySelectorAll(HOST_TAG)).some((host) => !own.has(host));
}

/** Whether nodes just added to the page bring the site's own Critiqs. */
function bringsCritiqs(nodes: Iterable<Node>, own: ReadonlySet<Element>): boolean {
  for (const node of nodes) {
    if (!(node instanceof Element)) continue;
    if (node.localName === ELEMENT_TAG || (node.localName === HOST_TAG && !own.has(node))) return true;
    if (node.firstElementChild !== null && installedCritiqs(node, own)) return true;
  }
  return false;
}

/**
 * Events a page's script could make up to drive Critiqs's controls. Inside
 * Critiqs's root only the person's own (`isTrusted`) get through; the
 * package ignores made-up shortcut keys on the window itself.
 */
const GUARDED = ["click", "dblclick", "auxclick", "contextmenu", "pointerdown", "pointerup", "pointermove", "mousedown", "mouseup", "mousemove", "keydown", "keyup", "keypress", "beforeinput", "input", "change", "submit", "paste", "cut", "drop", "dragstart", "dragover", "focus", "focusin", "compositionstart", "compositionend"] as const;

/** A value that changes, for React to follow. */
function store<T>(initial: T): Store<T> & { set(value: T): void } {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** How often the overlay checks that its extension is still there; Chrome gives no event when it reloads. */
const ALIVE_CHECK_MS = 500;
/** How long the overlay says it is leaving before it goes. */
const LEAVING_MS = 2500;
/** How long it shows text the person hadn't sent, when it leaves. */
const UNSENT_MS = 8000;

/** Text the person typed into Critiqs's comment and reply fields and hadn't sent. */
function unsentText(shadow: ShadowRoot): string[] {
  return Array.from(shadow.querySelectorAll<HTMLElement>("form [contenteditable], form textarea"))
    .map((field) => (field instanceof HTMLTextAreaElement ? field.value : (field.textContent ?? "")).trim())
    .filter((text) => text !== "");
}

/**
 * Critiqs's text can't be selected, except where the person is selecting it themself: a page's script can't
 * select it to read it (`window.find`, then extending the selection). Fields stay selectable for typing.
 */
const UNSELECTABLE = `* { -webkit-user-select: none !important; user-select: none !important; }
input, textarea, [contenteditable], [contenteditable] * { -webkit-user-select: text !important; user-select: text !important; }`;

export function startOverlay(chrome: OverlayChrome, document: Document, { onEnd }: { onEnd?: () => void } = {}): RunningOverlay {
  // Chrome ended this tab's grant (the page came back from the back-forward cache, or the tab is no longer one
  // Critiqs is open in), unless the person allowed the site: Critiqs leaves, as it does when the extension reloads.
  const send = workerSend(
    (message) => chrome.runtime.sendMessage(message),
    () => leave("closed"),
  );
  const own = new Set<Element>();
  let stopped = false;
  let root: Root | null = null;
  let host: HTMLElement | null = null;
  let observer: MutationObserver | null = null;
  let alive: ReturnType<typeof setInterval> | null = null;
  const hidden = store(false);
  const changes = store(0);
  const asks = store(0);

  const onWorker = (message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => {
    // Only the worker's own messages: from this extension, and from no tab.
    if (stopped || sender.id !== chrome.runtime.id || sender.tab !== undefined || !isWorkerMessage(message)) return;
    if (message.type === "critiqs:present") return respond({ present: true });
    if (message.type === "critiqs:toggle") {
      running.toggle();
      return respond({ toggled: true });
    }
    changes.set(changes.get() + 1);
    void session.refresh();
  };
  const session = new WorkerSession(send, () => asks.set(asks.get() + 1));

  /** Whether the extension is still there: after it reloads, this script's `chrome.runtime` loses its ID. */
  const extensionGone = () => {
    try {
      return chrome.runtime.id === undefined;
    } catch {
      return true;
    }
  };

  const unmount = () => {
    root?.unmount();
    root = null;
    host?.remove();
    host = null;
  };

  /** Ends everything this script started: its listeners, its interface and its element. */
  const end = () => {
    stopped = true;
    observer?.disconnect();
    if (alive !== null) clearInterval(alive);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("pointerdown", onPointerOutside, true);
    document.removeEventListener("selectionchange", onSelection);
    onEnd?.();
    try {
      chrome.runtime.onMessage.removeListener(onWorker);
    } catch {
      // Gone with the extension.
    }
    unmount();
  };
  const stop = () => {
    if (!stopped) end();
  };

  /**
   * Leaves the page: the extension reloaded or was removed ("updated"), or Chrome ended Critiqs's access to the
   * page ("closed"). It says so briefly; text the person hadn't sent yet is shown in the note, so it isn't lost
   * unseen. Unmounting closes Critiqs's connection at once.
   */
  const leave = (why: "updated" | "closed") => {
    if (stopped) return;
    const unsent = shadowRoot === null ? [] : unsentText(shadowRoot);
    stopped = true;
    if (alive !== null) clearInterval(alive);
    root?.unmount();
    root = null;
    if (why === "closed" && unsent.length === 0) return end();
    if (shadowRoot !== null) {
      const note = document.createElement("div");
      note.className = "xt-toast";
      note.setAttribute("role", "status");
      note.textContent =
        why === "updated"
          ? "Critiqs was updated. Click its icon to open it again."
          : `Critiqs closed: Chrome ended its access to this page when you left it. Click the Critiqs icon to open it again. Not sent: “${unsent.join(" / ")}”`;
      shadowRoot.append(note);
      host?.style.removeProperty("display");
      lock.disabled = true;
    }
    setTimeout(end, why === "updated" ? LEAVING_MS : UNSENT_MS);
  };

  /** A page back from the back-forward cache: Chrome ended the grant when the tab left it; asking the worker tells. */
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) void send({ type: "critiqs:session" });
  };

  // Text the person selects themself, with a real press inside Critiqs, can be selected (and copied) until the
  // selection ends or they press elsewhere.
  const lock = new CSSStyleSheet();
  lock.replaceSync(UNSELECTABLE);
  const selection = () => (shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null)?.getSelection?.() ?? null;
  const relock = () => {
    const now = selection();
    if (now === null || now.isCollapsed) lock.disabled = false;
  };
  const onPointerOutside = (event: PointerEvent) => {
    if (!event.isTrusted || host === null) return;
    const path = event.composedPath();
    const inside = path.includes(host) || (shadowRoot?.contains(path[0] as Node) ?? false);
    if (!inside) lock.disabled = false;
  };
  const onSelection = () => {
    if (lock.disabled) relock();
  };

  const standAside = () => {
    unmount();
    stop();
    void send(BUILT_IN as never);
  };

  let shadowRoot: ShadowRoot | null = null;
  const draw = () => {
    const attached = attachHost(document.body ?? document.documentElement, { mode: "closed", plain: true });
    host = attached.host;
    shadowRoot = attached.shadow;
    own.add(attached.host);
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(OVERLAY_STYLES);
    attached.shadow.adoptedStyleSheets = [...attached.shadow.adoptedStyleSheets, sheet, lock];
    attached.shadow.addEventListener(
      "pointerdown",
      (event) => {
        if (event.isTrusted) lock.disabled = true;
      },
      true,
    );
    attached.shadow.addEventListener("pointerup", (event) => event.isTrusted && setTimeout(relock, 0));
    for (const type of GUARDED) {
      attached.shadow.addEventListener(
        type,
        (event) => {
          if (!event.isTrusted) event.stopImmediatePropagation();
        },
        true,
      );
    }
    guardEdits(attached.shadow);
    const supplyCapture = async () => {
      const answer = await send({ type: "critiqs:capture" });
      const image = answer !== null && "image" in answer ? answer.image : null;
      return image === null ? null : dataUrlBlob(image);
    };
    root = createRoot(attached.container);
    root.render(
      <Gate
        send={send}
        session={session}
        host={attached.host}
        shadow={attached.shadow}
        backend={BACKEND_URL}
        supplyCapture={supplyCapture}
        hidden={hidden}
        onHiddenChange={(value) => hidden.set(value)}
        changes={changes}
        asks={asks}
        allowUrl={chrome.runtime.getURL("allow.html")}
      />,
    );
  };

  const running: RunningOverlay = {
    toggle: () => hidden.set(!hidden.get()),
    stop,
  };

  if (installedCritiqs(document, own)) {
    void send(BUILT_IN as never);
    // Still answers the icon, so a click doesn't add a second Critiqs.
    chrome.runtime.onMessage.addListener((message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => {
      if (sender.id !== chrome.runtime.id || sender.tab !== undefined || !isWorkerMessage(message) || message.type === "critiqs:session-changed") return;
      void send(BUILT_IN as never);
      respond(message.type === "critiqs:toggle" ? { toggled: true } : { present: true });
    });
    return { toggle: () => undefined, stop: () => undefined };
  }

  chrome.runtime.onMessage.addListener(onWorker);
  // The worker keeps whether Critiqs is hidden in this tab, so it stays hidden after a reload.
  hidden.subscribe(() => void send({ type: "critiqs:hidden", hidden: hidden.get() }));
  draw();
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("pointerdown", onPointerOutside, true);
  document.addEventListener("selectionchange", onSelection);
  void session.refresh();
  let reattached = false;
  // A site's own Critiqs may start after this script, such as once its app has loaded. A page that removes
  // Critiqs's element gets it back once (as a page that replaces its body would remove it).
  observer = new MutationObserver((records) => {
    if (records.some((record) => bringsCritiqs(record.addedNodes, own))) return standAside();
    if (host !== null && !host.isConnected && !reattached) {
      reattached = true;
      (document.body ?? document.documentElement).appendChild(host);
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  alive = setInterval(() => extensionGone() && leave("updated"), ALIVE_CHECK_MS);
  return running;
}

function dataUrlBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]+);base64,(.*)$/.exec(dataUrl);
  if (match === null) return null;
  const binary = atob(match[2]!);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: match[1] });
}

// The worker adds this script after the icon's click, again after a reload, and Chrome runs it on sites whose
// comments show automatically; the page keeps the one already running.
const RUNNING = Symbol.for("critiqs.extension.overlay");
const scope = globalThis as { [RUNNING]?: RunningOverlay };
const chrome = (globalThis as { chrome?: OverlayChrome }).chrome;
if (chrome?.runtime?.id !== undefined && typeof document !== "undefined" && scope[RUNNING] === undefined) {
  // Once it has left the page, a click on the icon adds Critiqs again, in the same page.
  scope[RUNNING] = startOverlay(chrome, document, { onEnd: () => delete scope[RUNNING] });
}
