import { createRoot } from "react-dom/client";
import { attachHost } from "../../react/src/host-element.ts";
import { type CardNonce, type CardSend, type FrameNote, framePortName, type ResumedStep } from "./card-protocol.ts";
import type { ChromeApi, Port } from "./chrome.ts";
import { SignInCard, type SignInStep } from "./signin/SignInCard.tsx";
import { OVERLAY_STYLES } from "./overlay/styles.ts";

/**
 * Critiqs's sign-in page, `signin.html`: the card a person signs in with,
 * framed by the content script exactly where Critiqs's card sits on the
 * reviewed page. It is an extension page, so the reviewed page can't hear
 * what is typed or pasted here, read it, or reach this frame's window.
 *
 * It talks only to the worker. Its address carries a nonce the worker issued
 * for this tab's card; it opens a port with that nonce, and the worker
 * accepts it only from this extension's sign-in page framed in that tab, and
 * pins this document. Until the worker accepts it, it draws no field: framed
 * anywhere else, it says so and nothing more. Over the port it reports its
 * card's height, whether Chrome says something covers it, and Escape.
 *
 * Two rules keep a page from making this frame show anything else: this page
 * never changes its own address (no hash, no history entries a page could
 * step back through), and it listens for no window messages at all.
 */

const chrome = (globalThis as unknown as { chrome: Pick<ChromeApi, "runtime"> }).chrome;
const nonce = location.hash.slice(1) as CardNonce;

/** How often the frame tells the worker it is still there, which keeps the worker running while the card shows. */
const ALIVE_MS = 20_000;
/** How soon the frame joins the worker again after its port dropped (the worker stopped). */
const REJOIN_MS = 300;

/**
 * The card filling the frame: the frame itself sits where the card sits, with its radius and shadow. The card keeps
 * to the frame's bottom, as the frame keeps to the page's: when a step makes the card shorter, nothing on screen moves
 * while the frame catches up with its new height.
 */
const FRAME_PAGE_STYLES = `
.xt-page { font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--text); text-align: left; height: 100%; overflow: auto;
  display: flex; flex-direction: column; justify-content: safe flex-end; }
.xt-card { position: static; left: auto; bottom: auto; transform: none; width: 100%; max-height: none; overflow: visible; box-shadow: none; flex: none; }
.xt-refused { margin: 0; padding: var(--space-4); color: var(--muted); }
`;

const send: CardSend = async (request) => {
  try {
    return ((await chrome.runtime.sendMessage(request)) ?? null) as never;
  } catch {
    return null;
  }
};

const { host, shadow, container } = attachHost(document.body);
// The page's body is exactly the frame's size (signin.html), and the card scrolls inside it on a short window: a body
// taller than the frame would make Chrome count the frame as not fully visible, as if something covered it.
host.style.setProperty("display", "block", "important");
host.style.setProperty("height", "100%", "important");
container.style.height = "100%";
const sheet = new CSSStyleSheet();
sheet.replaceSync(OVERLAY_STYLES + FRAME_PAGE_STYLES);
shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
const root = createRoot(container);

let port: Port | null = null;
let accepted = false;
/** Whether the card offers Not now: the card asked for after the sign-in ended. */
let closable = false;
let field: HTMLInputElement | null = null;

const note = (message: FrameNote) => {
  try {
    port?.postMessage(message);
  } catch {
    // The port dropped; joining again sends what matters (the height) once more.
  }
};

/** Framed anywhere but in Critiqs's card for this tab: no field, only why. */
function refuse() {
  port = null;
  root.render(
    <div className="xt-page">
      <p className="xt-refused" role="status">Open this from Critiqs on a web page.</p>
    </div>,
  );
}

function join() {
  let acceptedHere = false;
  const joined = chrome.runtime.connect!({ name: framePortName(nonce) });
  port = joined;
  joined.onMessage.addListener((message) => {
    const said = message as { type?: unknown; closable?: unknown } | null;
    if (said?.type !== "accepted") return;
    acceptedHere = true;
    if (accepted) return sendHeight();
    accepted = true;
    closable = said.closable === true;
    void start();
  });
  joined.onDisconnect.addListener(() => {
    if (port !== joined) return;
    port = null;
    // Refused, the first time or when joining again: no field stays.
    if (!acceptedHere) return refuse();
    // The worker stopped: join it again from this same document, which it accepts again.
    setTimeout(join, REJOIN_MS);
  });
}

async function start() {
  const answer = (await send({ type: "critiqs:sign-in/resume" })) as ResumedStep | null;
  if (port === null) return;
  const initial: SignInStep | undefined =
    answer !== null && "step" in answer && answer.step === "code"
      ? { name: "code", handle: answer.handle, email: answer.email }
      : answer !== null && "step" in answer && answer.step === "name"
        ? { name: "name", handle: answer.handle }
        : undefined;
  root.render(
    <div className="xt-page">
      <SignInCard
        send={send}
        initial={initial}
        fieldRef={(element) => void (field = element)}
        onSignedIn={() => note({ type: "signed-in" })}
        onClose={closable ? () => note({ type: "close" }) : undefined}
      />
    </div>,
  );
  watchSize();
  watchVisibility();
  setInterval(() => note({ type: "alive" }), ALIVE_MS);
}

/** The card's height, for the content script to size the frame. */
let lastHeight = 0;
function sendHeight() {
  const card = shadow.querySelector<HTMLElement>(".xt-card");
  const px = card === null ? 0 : card.getBoundingClientRect().height;
  if (px > 0) {
    lastHeight = px;
    note({ type: "height", px });
  }
}
function watchSize() {
  const sizes = new ResizeObserver(() => sendHeight());
  let watched: Element | null = null;
  const watch = () => {
    const card = shadow.querySelector(".xt-card");
    if (card === watched) return;
    if (watched !== null) sizes.unobserve(watched);
    watched = card;
    if (card !== null) sizes.observe(card);
    sendHeight();
  };
  // Each step draws a new card.
  new MutationObserver(watch).observe(shadow, { childList: true, subtree: true });
  watch();
  if (lastHeight === 0) requestAnimationFrame(sendHeight);
}

/**
 * Whether Chrome says the frame is fully visible (IntersectionObserver v2): false under anything painted over it,
 * and when Critiqs's element is faded or blurred. The content script shows a line about it.
 */
function watchVisibility() {
  let covered: boolean | null = null;
  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries.at(-1) as (IntersectionObserverEntry & { isVisible?: boolean }) | undefined;
      if (entry?.isVisible === undefined) return;
      const now = !entry.isVisible;
      if (now === covered) return;
      covered = now;
      note({ type: "covered", covered: now });
    },
    { threshold: [1], trackVisibility: true, delay: 100 } as IntersectionObserverInit,
  );
  observer.observe(document.body);
}

// Escape closes the card asked for when the sign-in ended, as Not now does. Heard first, before the card's own handling.
window.addEventListener(
  "keydown",
  (event) => {
    if (event.key === "Escape") note({ type: "close" });
  },
  true,
);
// Focus coming into the frame (Tab from the page, or Critiqs's own Sign in) lands in the step's field once Chrome has placed it.
// The frame's own focus, for the card: the browser can leave Critiqs's iframe focused while this document has no focus.
window.addEventListener("blur", () => note({ type: "focused", focused: false }));
window.addEventListener("focus", () => {
  note({ type: "focused", focused: true });
  setTimeout(() => {
    const active = shadow.activeElement;
    if (!(active instanceof HTMLInputElement)) field?.focus();
  }, 0);
});

/** Whether something in the card that takes keys has focus: a field, or a button or link the person moved to. */
const keysHaveSomewhere = () => {
  const active = shadow.activeElement;
  return active instanceof HTMLInputElement || active instanceof HTMLButtonElement || active instanceof HTMLAnchorElement || active instanceof HTMLTextAreaElement;
};
// A press on the card's own background leaves no field focused, as the second click of a double-click on Send code
// does, landing as the code step arrives: the caret goes back to the step's field, so what the person types next lands
// there. A key typed while nothing in the card has focus goes to the field the same way.
document.addEventListener(
  "pointerup",
  () =>
    setTimeout(() => {
      if (document.hasFocus() && !keysHaveSomewhere()) field?.focus();
    }, 0),
  true,
);
window.addEventListener(
  "keydown",
  (event) => {
    if (keysHaveSomewhere() || event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return;
    field?.focus();
  },
  true,
);

join();
