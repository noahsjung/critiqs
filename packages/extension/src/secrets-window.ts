import type { ChromeApi, MessageSender, Tab } from "./chrome.ts";
import type { WorkerMessage } from "./overlay-protocol.ts";
import type { WindowScreen } from "./window-protocol.ts";

/**
 * The worker's keeper of the Critiqs window: at most one popup window of the
 * extension's own (`secrets.html`), the screen it shows, and the tab that
 * asked for it. A second request for the same screen brings the window
 * forward; one for another screen draws that screen instead, and the tab
 * that asked first hears its window closed. The window's ending (saved, or
 * closed by the person) goes to the tab that asked last; both tabs see a
 * saved key through their own live queries anyway.
 *
 * What it holds lives in the worker's session storage, so a worker Chrome
 * stopped meanwhile still knows the window when it speaks again.
 */

type Api = Pick<ChromeApi, "runtime" | "storage" | "tabs" | "windows">;

export interface HeldWindow {
  windowId: number;
  openerTabId: number;
  screen: WindowScreen;
  /** Names this opening in `critiqs:window/ended`, so the tab knows which of its requests ended. */
  ticket: number;
  /** Who was signed in when the window opened (null for the sign-in screen): the window works for them only. */
  reviewerId: string | null;
}

const WINDOW_KEY = "secrets-window";
const TICKET_KEY = "secrets-window-ticket";
/** The window's size; Chrome keeps a popup on screen, and the screens fit 360 px. */
const SIZE = { width: 480, height: 640 };

/** The page the window shows. */
export const SECRETS_PAGE = "secrets.html";

/** The worker tells the window its screen changed, and the window draws the new one. */
export const SCREEN_CHANGED = { type: "critiqs:window/screen-changed" } as const;
/** The worker tells the window the sign-in changed: the window asks again whether it may still work. */
export const WINDOW_SESSION_CHANGED = { type: "critiqs:window/session-changed" } as const;

export function secretsWindow(chrome: Api) {
  const read = async (): Promise<HeldWindow | null> => {
    const held = (await chrome.storage.session.get(WINDOW_KEY))[WINDOW_KEY] as HeldWindow | undefined;
    return held === undefined || typeof held.windowId !== "number" ? null : held;
  };
  const forget = () => chrome.storage.session.remove(WINDOW_KEY);
  const nextTicket = async () => {
    const last = (await chrome.storage.session.get(TICKET_KEY))[TICKET_KEY];
    const ticket = (typeof last === "number" ? last : 0) + 1;
    await chrome.storage.session.set({ [TICKET_KEY]: ticket });
    return ticket;
  };
  const tell = (held: Pick<HeldWindow, "openerTabId" | "ticket">, outcome: "saved" | "closed") =>
    void chrome.tabs.sendMessage(held.openerTabId, { type: "critiqs:window/ended", outcome, ticket: held.ticket } satisfies WorkerMessage, { frameId: 0 }).catch(() => undefined);
  const page = () => chrome.runtime.getURL(SECRETS_PAGE);

  /** A new window over the opener's window, centred where Chrome allows; Chrome places it itself otherwise. */
  const create = async (opener: Tab) => {
    const windows = chrome.windows!;
    const options = { type: "popup" as const, url: page(), ...SIZE, focused: true };
    const over = await windows.get(opener.windowId).catch(() => null);
    if (over?.left !== undefined && over.top !== undefined && over.width !== undefined && over.height !== undefined) {
      const placed = { left: Math.max(0, Math.round(over.left + (over.width - SIZE.width) / 2)), top: Math.max(0, Math.round(over.top + (over.height - SIZE.height) / 2)) };
      // Chrome refuses a place mostly off its screen.
      const made = await windows.create({ ...options, ...placed }).catch(() => null);
      if (made !== null) return made;
    }
    return await windows.create(options);
  };

  return {
    read,

    /** Opens the window at `screen` for the tab that asked, or brings the open one forward. */
    async open(screen: WindowScreen, opener: Tab & { id: number }, reviewerId: string | null): Promise<{ opened: true; ticket: number } | { failed: string }> {
      if (chrome.windows === undefined) return { failed: "Chrome didn't let Critiqs open its window." };
      const held = await read();
      if (held !== null) {
        const same = JSON.stringify(held.screen) === JSON.stringify(screen);
        const reached = await chrome.windows.update(held.windowId, { focused: true }).then(
          () => true,
          () => false,
        );
        if (reached) {
          if (same && held.openerTabId === opener.id && held.reviewerId === reviewerId) return { opened: true, ticket: held.ticket };
          // Another screen, or another tab: the window is the new request's now, and the first hears it closed.
          tell(held, "closed");
          const ticket = await nextTicket();
          await chrome.storage.session.set({ [WINDOW_KEY]: { ...held, openerTabId: opener.id, screen, ticket, reviewerId } satisfies HeldWindow });
          if (!same || held.reviewerId !== reviewerId) void chrome.runtime.sendMessage(SCREEN_CHANGED).catch(() => undefined);
          return { opened: true, ticket };
        }
        // The window went without the worker hearing (it was stopped then).
        await forget();
      }
      try {
        const made = await create(opener);
        if (made.id === undefined) return { failed: "Chrome didn't let Critiqs open its window." };
        const ticket = await nextTicket();
        await chrome.storage.session.set({ [WINDOW_KEY]: { windowId: made.id, openerTabId: opener.id, screen, ticket, reviewerId } satisfies HeldWindow });
        return { opened: true, ticket };
      } catch {
        return { failed: "Chrome didn't let Critiqs open its window." };
      }
    },

    /** The window, if `sender` is the page the worker opened in it: never another tab or window showing the same page. */
    async windowOf(sender: MessageSender): Promise<HeldWindow | null> {
      const held = await read();
      if (held === null || sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.windowId !== held.windowId) return null;
      const url = sender.url ?? "";
      return url === page() || url.startsWith(`${page()}#`) || url.startsWith(`${page()}?`) ? held : null;
    },

    /** The person saved or left the screen: the tab that asked hears it, and the window closes. */
    async done(held: HeldWindow, outcome: "saved" | "closed") {
      // Forgotten first, so closing it isn't heard as the person closing it.
      await forget();
      tell(held, outcome);
      await chrome.windows?.remove(held.windowId).catch(() => undefined);
    },

    /** A window closed: if it was the Critiqs window, the tab that asked hears it closed. */
    async removed(windowId: number) {
      const held = await read();
      if (held === null || held.windowId !== windowId) return;
      await forget();
      tell(held, "closed");
    },
  };
}

export type SecretsWindow = ReturnType<typeof secretsWindow>;
