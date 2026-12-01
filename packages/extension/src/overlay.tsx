import { createRoot, type Root } from "react-dom/client";
import { attachHost } from "../../react/src/host-element.ts";
import { HOST_TAG } from "../../react/src/constants.ts";
import type { ChromeApi, MessageSender } from "./chrome.ts";
import { BACKEND_URL, BUILT_IN } from "./config.ts";
import { Gate, type Store } from "./overlay/Gate.tsx";
import { within, withoutCritiqs } from "./overlay/conceal.ts";
import { type EditGuard, guardEdits } from "./overlay/edits.ts";
import { COPYABLE, lockSelection, type SelectionLock } from "./overlay/selection-lock.ts";
import { OVERLAY_STYLES } from "./overlay/styles.ts";
import { workerSend, WorkerSession } from "./overlay/WorkerSession.ts";
import type { SecretOutcome, SecretScreens } from "../../react/src/secrets.ts";
import { isWorkerMessage } from "./overlay-protocol.ts";
import type { WindowScreen } from "./window-protocol.ts";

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

export type OverlayChrome = { runtime: Pick<ChromeApi["runtime"], "id" | "sendMessage" | "onMessage" | "getURL" | "connect"> };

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

/** Set by the build: true only in test builds (`CRITIQS_TEST=1`), so real builds leave the test hooks out entirely. */
declare const CRITIQS_TEST_HOOKS: boolean;

/** How often the overlay checks that its extension is still there; Chrome gives no event when it reloads. */
const ALIVE_CHECK_MS = 500;
/** A gap this long between those checks means the page was stopped, as in the back-forward cache. */
const AWAY_MS = 2000;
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
  const reattachments = store(0);
  // Openings of the Critiqs window this tab asked for, by ticket, until the worker says each ended.
  const opened = new Map<number, ((outcome: SecretOutcome) => void)[]>();
  /** Opens the Critiqs window at a screen; resolves when the person saves or leaves it, or at once when it can't open. */
  const openWindow = async (screen: WindowScreen): Promise<SecretOutcome> => {
    const answer = await send({ type: "critiqs:window/open", screen });
    if (answer === null || !("ticket" in answer)) return "unavailable";
    return await new Promise<SecretOutcome>((resolve) => opened.set(answer.ticket, [...(opened.get(answer.ticket) ?? []), resolve]));
  };
  /** Screens that take a key or token, drawn in the Critiqs window instead of on the page. */
  const secretScreens: SecretScreens = { open: openWindow };

  // Test builds only: what this tab heard from the worker and whether its timer still runs, to explain a failure.
  const heard: { at: number; type: string }[] = [];
  let ticks = 0;
  let lastTickAt = 0;
  const onWorker = (message: unknown, sender: MessageSender, respond: (answer: unknown) => void) => {
    // Only the worker's own messages: from this extension, and from no tab.
    if (stopped || sender.id !== chrome.runtime.id || sender.tab !== undefined || !isWorkerMessage(message)) return;
    if (CRITIQS_TEST_HOOKS) heard.push({ at: Date.now(), type: message.type });
    if (message.type === "critiqs:present") return respond({ present: true });
    if (message.type === "critiqs:toggle") {
      running.toggle();
      return respond({ toggled: true });
    }
    if (message.type === "critiqs:window/ended") {
      for (const resolve of opened.get(message.ticket) ?? []) resolve(message.outcome);
      opened.delete(message.ticket);
      return;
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
    selectionLock?.stop();
    editGuard?.stop();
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
      // The person can copy what they hadn't sent.
      note.setAttribute(COPYABLE, "");
      shadowRoot.append(note);
      host?.style.removeProperty("display");
    }
    setTimeout(end, why === "updated" ? LEAVING_MS : UNSENT_MS);
  };

  /** A page back from the back-forward cache: Chrome ended the grant when the tab left it; asking the worker tells. */
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) void send({ type: "critiqs:session" });
  };

  let selectionLock: SelectionLock | null = null;
  let editGuard: EditGuard | null = null;

  /**
   * Critiqs's element was taken out of where it was put: into a frame, another document, a template or another
   * parent. Its interface comes down at once and Critiqs leaves; nothing readable goes with the element.
   */
  const takenAway = () => {
    if (stopped) return;
    root?.unmount();
    root = null;
    shadowRoot?.replaceChildren();
    end();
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
    attached.shadow.adoptedStyleSheets = [...attached.shadow.adoptedStyleSheets, sheet];
    selectionLock = lockSelection(attached.shadow, document);
    for (const type of GUARDED) {
      attached.shadow.addEventListener(
        type,
        (event) => {
          if (!event.isTrusted) event.stopImmediatePropagation();
        },
        true,
      );
    }
    editGuard = guardEdits(attached.shadow);
    // Critiqs is on the page Chrome copies, so it leaves the picture: comments and thumbnails show the page alone.
    const supplyCapture = async () => {
      const answer = await withoutCritiqs(attached.host, () => within(send({ type: "critiqs:capture" }), CAPTURE_MS));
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
        connect={(name) => chrome.runtime.connect!({ name })}
        signInUrl={(nonce) => `${chrome.runtime.getURL("signin.html")}#${nonce}`}
        reattached={reattachments}
        secretScreens={secretScreens}
        openWindow={openWindow}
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
  void session.refresh();
  let reattached = false;
  let home = (host as HTMLElement | null)?.parentNode ?? null;
  // A site's own Critiqs may start after this script, such as once its app has loaded. A page that removes
  // Critiqs's element gets it back once (as a page that replaces its body would remove it); one that moves it
  // anywhere else (another parent, a frame, another document, a template) loses it.
  observer = new MutationObserver((records) => {
    if (records.some((record) => bringsCritiqs(record.addedNodes, own))) return standAside();
    if (host === null) return;
    if (host.ownerDocument !== document || (host.isConnected && host.parentNode !== home)) return takenAway();
    if (host.isConnected) return;
    // Out of the page (removed, or left in a body the page replaced): back once, then gone.
    if (reattached) return takenAway();
    reattached = true;
    home = document.body ?? document.documentElement;
    home.appendChild(host);
    // A frame inside Critiqs's root, such as the sign-in card's, lost its document with the element.
    reattachments.set(reattachments.get() + 1);
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });
  // On Critiqs's own schedule, not from events a page can stop: the extension reloaded, or the page was away (in
  // the back-forward cache, its timers stopped) and the worker no longer counts this tab as one Critiqs is open in.
  let lastTick = performance.now();
  let away = false;
  // The document's activation (the Navigation API's): a restore from the back-forward cache makes it a new one,
  // which no page's own navigation within the document changes.
  const restores = () => {
    const activation = (window as unknown as { navigation?: { activation?: { navigationType?: string; from?: { key?: string } | null; entry?: { key?: string } } | null } }).navigation?.activation;
    return activation == null ? "" : `${activation.navigationType}|${activation.from?.key ?? ""}|${activation.entry?.key ?? ""}`;
  };
  let restored = restores();
  if (CRITIQS_TEST_HOOKS) {
    (globalThis as { critiqsOverlayTest?: unknown }).critiqsOverlayTest = {
      state: () => ({ ...session.getSnapshot(), reviewer: session.getSnapshot().reviewer?.id ?? null, heard: heard.slice(-20), ticks, lastTickAt, timerRunning: alive !== null && !stopped, stopped, now: Date.now() }),
    };
  }
  alive = setInterval(() => {
    ticks++;
    lastTickAt = Date.now();
    if (extensionGone()) return leave("updated");
    // The sign-in's end passed, or Critiqs is trying again to reach its service.
    session.tick(Date.now());
    const now = performance.now();
    const restoredNow = restores();
    if (document.visibilityState === "hidden") away = true;
    else if (away || now - lastTick > AWAY_MS || restoredNow !== restored) {
      restored = restoredNow;
      away = false;
      void send({ type: "critiqs:open" });
    }
    lastTick = now;
  }, ALIVE_CHECK_MS);
  return running;
}

/** How long Chrome may take a tab's screenshot: it takes well under a second; Critiqs is out of sight meanwhile. */
const CAPTURE_MS = 5_000;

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
