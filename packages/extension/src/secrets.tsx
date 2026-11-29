import { createRoot } from "react-dom/client";
import { attachHost } from "../../react/src/host-element.ts";
import { mountSecretScreen } from "../../react/src/secret-screen.tsx";
import type { Reviewer, TokenSession } from "../../react/src/session.ts";
import type { CardSend } from "./card-protocol.ts";
import type { ChromeApi, MessageSender } from "./chrome.ts";
import { BACKEND_URL } from "./config.ts";
import { OVERLAY_STYLES } from "./overlay/styles.ts";
import { SCREEN_CHANGED, WINDOW_SESSION_CHANGED } from "./secrets-window.ts";
import { SignInCard } from "./signin/SignInCard.tsx";
import { WINDOW_SIGNED_OUT, type WindowScreen, windowTitle } from "./window-protocol.ts";

/**
 * The Critiqs window, `secrets.html`: a popup window of the extension's own,
 * where Critiqs on a page sends every screen that takes a key or token (and
 * the sign-in, when something on the page covers Critiqs's card). The
 * reviewed page can't see it or what is typed here. It asks the worker which
 * screen to draw (the worker answers only the window it opened), draws it as
 * the dialog's own page, and tells the worker when the person saved or left;
 * the tab that asked hears it, and its dialog shows the result through its
 * own live query.
 *
 * Its entry keeps `mountSecretScreen` by name in the built file, so a check of
 * the build can tell that this page, and not the content script, draws the
 * secret screens.
 */
export { mountSecretScreen };

const chrome = (globalThis as unknown as { chrome: Pick<ChromeApi, "runtime"> }).chrome;

/** Said instead of a screen while the worker can't reach Critiqs's service. */
const WINDOW_UNREACHABLE = "Critiqs can't reach its service. Close this window, and try again from the page in a moment.";

/** This window's own: whose window it is, under every screen. */
const FOOTER = "This window belongs to the Critiqs extension. Critiqs never asks for keys or tokens inside a web page.";

const WINDOW_STYLES = `
.secret-screen-footer { position: fixed; left: 0; right: 0; bottom: 0; margin: 0; padding: var(--space-2) var(--space-4);
  font: 12px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--muted); text-align: center; pointer-events: auto; }
.xt-window { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; padding: var(--space-4) var(--space-4) 56px; box-sizing: border-box; }
.xt-window .xt-card { position: static; transform: none; left: auto; bottom: auto; }
.xt-window .xt-refused { color: var(--muted); font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
`;

const ask = async (request: unknown): Promise<unknown> => {
  try {
    return (await chrome.runtime.sendMessage(request)) ?? null;
  } catch {
    return null;
  }
};
const cardSend: CardSend = (request) => ask(request) as never;
const done = (outcome: "saved" | "closed") => void ask({ type: "critiqs:window/done", outcome });

/** The reviewer's sign-in as this window holds it: the worker's, which hands it 15-minute access tokens. */
class WindowSession implements TokenSession {
  /** One snapshot for the window's life: the reviewer doesn't change while it shows. */
  readonly #snapshot: { reviewer: Reviewer | null };
  constructor(reviewer: Reviewer | null) {
    this.#snapshot = { reviewer };
  }
  getSnapshot = () => this.#snapshot;
  subscribe = () => () => undefined;
  signIn = async () => undefined;
  signOut = async () => undefined;
  setDisplayName = async () => false;
  fetchAccessToken = async ({ forceRefreshToken }: { forceRefreshToken: boolean }) => {
    const answer = (await ask({ type: "critiqs:token", force: forceRefreshToken })) as { token?: unknown } | null;
    return typeof answer?.token === "string" ? answer.token : null;
  };
}

const { shadow, container } = attachHost(document.body);
const sheet = new CSSStyleSheet();
sheet.replaceSync(OVERLAY_STYLES + WINDOW_STYLES);
shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];

let unmount: (() => void) | null = null;

/** Opened any other way than by Critiqs on a page, or no longer for the person signed in: no field, only why. */
function refuse(why = "Open this from Critiqs on a web page.") {
  unmount?.();
  unmount = null;
  document.title = "Critiqs";
  const root = createRoot(container);
  root.render(
    <div className="layer xt-window">
      <p className="xt-refused" role="status">
        {why}
      </p>
    </div>,
  );
  unmount = () => root.unmount();
}

async function draw() {
  const answer = (await ask({ type: "critiqs:window/screen" })) as { screen?: WindowScreen; reviewer?: { id: string; name: string; email: string } | null; refused?: string; signIn?: { state: string } } | null;
  // The worker can't tell right now whether anyone is signed in (its service unreachable): say so, change nothing.
  if (answer?.signIn?.state === "unknown") return refuse(WINDOW_UNREACHABLE);
  if (answer?.screen === undefined) return refuse(answer?.refused === WINDOW_SIGNED_OUT ? WINDOW_SIGNED_OUT : undefined);
  const { screen } = answer;
  document.title = windowTitle(screen);
  if (screen.kind === "sign-in") {
    const root = createRoot(container);
    unmount = () => root.unmount();
    root.render(
      <div className="layer xt-window">
        <SignInCard send={cardSend} onSignedIn={() => done("saved")} />
        <p className="secret-screen-footer">{FOOTER}</p>
      </div>,
    );
    return;
  }
  const reviewer = answer.reviewer ?? null;
  unmount = mountSecretScreen(container, {
    screen,
    backend: BACKEND_URL,
    session: new WindowSession(reviewer === null ? null : { ...reviewer, pictureUrl: null }),
    onDone: done,
    shadow,
    footer: FOOTER,
  });
}

// Another key row asked for the window: the worker holds the new screen, which this window draws.
chrome.runtime.onMessage.addListener((message: unknown, sender: MessageSender) => {
  if (sender.id !== chrome.runtime.id || sender.tab !== undefined) return;
  const type = (message as { type?: unknown } | null)?.type;
  if (type === SCREEN_CHANGED.type) location.reload();
  // The sign-in changed: a key or token screen still works only for the reviewer it opened with.
  if (type === WINDOW_SESSION_CHANGED.type) {
    void ask({ type: "critiqs:window/screen" }).then((answer) => {
      if ((answer as { refused?: unknown } | null)?.refused === WINDOW_SIGNED_OUT) refuse(WINDOW_SIGNED_OUT);
    });
  }
});

void draw();
