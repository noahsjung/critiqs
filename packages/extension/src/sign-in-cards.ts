import { type CardNonce, type CardNote, parseFrameNote, type WorkerToFrame } from "./card-protocol.ts";
import type { ChromeApi, MessageSender, Port, Tab } from "./chrome.ts";

/**
 * The worker's keeper of Critiqs's sign-in frames, one per tab: the frame's
 * one-time nonce, the frame's document (pinned at its first contact), and the
 * two ports that pair the card on the page with its frame. The worker alone
 * says who the frame is: the page can't learn the frame's address, reach its
 * window or send it messages, and anything that makes the frame show another
 * document drops the frame's port, which tells the card at once.
 *
 * What a tab's card is lives in the worker's session storage, so a worker
 * Chrome stopped and started again accepts the same frame document again.
 * The ports live in memory; both ends connect again when theirs drops.
 */

type Api = Pick<ChromeApi, "runtime" | "storage">;

/** The tab's card: its nonce, and once the frame has made contact, the frame's document. `spent` once that document went. */
interface HeldCard {
  nonce: CardNonce;
  /** The card asked for after the sign-in ended, which offers Not now. */
  closable?: true;
  frameDoc?: string;
  issuedAt: number;
  spent?: true;
}

export const cardKey = (tabId: number) => `card:${tabId}`;

/** The page the frame shows, framed in the reviewed page. */
export const SIGN_IN_PAGE = "/signin.html";

/** How long a card waits for its frame to connect again after the worker restarted, before treating it as gone. */
export const REPAIR_MS = 2000;

/** The sign-in frame's sender, once it passes every check: the tab it is framed in and the card it belongs to. */
export interface FrameSender {
  tab: Tab;
  tabId: number;
  card: HeldCard;
}

export function signInCards(chrome: Api, options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const extensionOrigin = () => `chrome-extension://${chrome.runtime.id}`;
  /** The two ports of each nonce now connected to this run of the worker. */
  const pairs = new Map<string, { card?: Port; frame?: Port; repair?: ReturnType<typeof setTimeout> }>();
  const pairOf = (nonce: string) => {
    let pair = pairs.get(nonce);
    if (pair === undefined) pairs.set(nonce, (pair = {}));
    return pair;
  };
  /** A pair with neither port left, and no wait for the frame, is forgotten. */
  const tidy = (nonce: string) => {
    const pair = pairs.get(nonce);
    if (pair !== undefined && pair.card === undefined && pair.frame === undefined && pair.repair === undefined) pairs.delete(nonce);
  };

  const read = async (tabId: number): Promise<HeldCard | null> => {
    const key = cardKey(tabId);
    const held = (await chrome.storage.session.get(key))[key] as HeldCard | undefined;
    return held === undefined || typeof held.nonce !== "string" ? null : held;
  };
  /** Changes the tab's card, unless a newer card replaced it meanwhile. */
  const update = async (tabId: number, nonce: string, change: Partial<HeldCard>) => {
    const held = await read(tabId);
    if (held?.nonce === nonce) await chrome.storage.session.set({ [cardKey(tabId)]: { ...held, ...change } });
  };

  /** The nonce in a sign-in frame's address, if the address is exactly this extension's sign-in page and a nonce. */
  const nonceIn = (url: string | undefined): string | null => {
    const prefix = `${extensionOrigin()}${SIGN_IN_PAGE}#`;
    if (url === undefined || !url.startsWith(prefix)) return null;
    const nonce = url.slice(prefix.length);
    return /^[A-Za-z0-9_-]{16,128}$/.test(nonce) ? nonce : null;
  };

  /**
   * The sign-in frame, if `sender` is one: this extension's sign-in page, in a frame (never a tab's top page) of a
   * tab whose card has this nonce and hasn't been spent. `document` also requires the frame's document to be the
   * one pinned for the card.
   */
  const frameOf = async (sender: MessageSender, document: "pinned" | "any"): Promise<FrameSender | null> => {
    const tab = sender.tab;
    const tabId = tab?.id;
    if (sender.id !== chrome.runtime.id || sender.origin !== extensionOrigin() || typeof sender.frameId !== "number" || sender.frameId <= 0) return null;
    if (tab === undefined || tabId === undefined || (sender.documentLifecycle !== undefined && sender.documentLifecycle !== "active")) return null;
    const nonce = nonceIn(sender.url);
    if (nonce === null) return null;
    const card = await read(tabId);
    if (card === null || card.spent === true || card.nonce !== nonce) return null;
    if (document === "pinned" && (card.frameDoc === undefined || card.frameDoc !== sender.documentId)) return null;
    return { tab, tabId, card };
  };

  const post = (port: Port | undefined, message: CardNote | WorkerToFrame) => {
    try {
      port?.postMessage(message);
    } catch {
      // That end went; its own disconnect says so.
    }
  };
  const drop = (port: Port | undefined) => {
    try {
      port?.disconnect();
    } catch {
      // Already gone.
    }
  };

  /** The frame's document went: its nonce is spent, and the card hears it. */
  const gone = async (tabId: number, nonce: string) => {
    const pair = pairOf(nonce);
    if (pair.repair !== undefined) clearTimeout(pair.repair);
    pair.repair = undefined;
    pair.frame = undefined;
    await update(tabId, nonce, { spent: true });
    post(pair.card, { type: "frame-gone" });
    tidy(nonce);
  };

  const acceptFrame = async (port: Port, sender: MessageSender, nonce: string) => {
    const found = await frameOf(sender, "any");
    if (found === null || found.card.nonce !== nonce) return drop(port);
    // One document per nonce: the first to make contact. A second, even in the same frame, is refused.
    if (found.card.frameDoc !== undefined && found.card.frameDoc !== sender.documentId) return drop(port);
    if (sender.documentId === undefined) return drop(port);
    if (found.card.frameDoc === undefined) await update(found.tabId, nonce, { frameDoc: sender.documentId });
    const pair = pairOf(nonce);
    if (pair.frame !== undefined && pair.frame !== port) drop(pair.frame);
    pair.frame = port;
    if (pair.repair !== undefined) clearTimeout(pair.repair);
    pair.repair = undefined;
    port.onMessage.addListener((message) => {
      const note = parseFrameNote(message);
      // `alive` only keeps the worker running while the card shows.
      if (note !== null && note.type !== "alive" && pair.frame === port) post(pair.card, note);
    });
    port.onDisconnect.addListener(() => {
      if (pair.frame === port) void gone(found.tabId, nonce);
    });
    post(port, { type: "accepted", closable: found.card.closable === true });
  };

  const acceptCard = async (port: Port, sender: MessageSender, nonce: string) => {
    const tab = sender.tab;
    const tabId = tab?.id;
    // Only the content script in a tab's top page, from this extension.
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || tabId === undefined || (sender.url ?? "").startsWith(`${extensionOrigin()}/`)) return drop(port);
    const card = await read(tabId);
    if (card === null || card.nonce !== nonce) return drop(port);
    const pair = pairOf(nonce);
    if (pair.card !== undefined && pair.card !== port) drop(pair.card);
    pair.card = port;
    port.onDisconnect.addListener(() => {
      if (pair.card === port) pair.card = undefined;
      tidy(nonce);
    });
    if (card.spent === true) return post(port, { type: "frame-gone" });
    // The worker restarted while the frame showed: the frame connects again from the same document, or it is gone.
    if (card.frameDoc !== undefined && pair.frame === undefined && pair.repair === undefined) {
      pair.repair = setTimeout(() => {
        pair.repair = undefined;
        if (pair.frame === undefined) void gone(tabId, nonce);
      }, REPAIR_MS);
    }
  };

  return {
    frameOf,

    /** A new card for the tab: a fresh nonce, replacing the tab's last card, whose ports are dropped. */
    async issue(tabId: number, closable = false): Promise<{ url: string; nonce: CardNonce }> {
      const old = await read(tabId);
      if (old !== null) {
        const pair = pairs.get(old.nonce);
        if (pair !== undefined) {
          if (pair.repair !== undefined) clearTimeout(pair.repair);
          pairs.delete(old.nonce);
          drop(pair.frame);
          drop(pair.card);
        }
      }
      const nonce = newNonce();
      await chrome.storage.session.set({ [cardKey(tabId)]: { nonce, issuedAt: now(), ...(closable ? { closable: true as const } : {}) } satisfies HeldCard });
      return { url: `${chrome.runtime.getURL(SIGN_IN_PAGE.slice(1))}#${nonce}`, nonce };
    },

    /** A port the worker was asked to accept: the card's or the frame's, by name; anything else is dropped. */
    connect(port: Port) {
      const match = /^critiqs:(card|frame):([A-Za-z0-9_-]{16,128})$/.exec(port.name);
      const sender = port.sender;
      if (match === null || sender === undefined) {
        // Not a port of the sign-in card's: another part of Critiqs may own it.
        return false;
      }
      void (match[1] === "frame" ? acceptFrame(port, sender, match[2]!) : acceptCard(port, sender, match[2]!)).catch(() => drop(port));
      return true;
    },

    /** What the worker forgets with a tab's page. */
    keys: (tabId: number) => [cardKey(tabId)],
  };
}

export type SignInCards = ReturnType<typeof signInCards>;

/** 32 random bytes, base64url: a frame's one-time nonce. */
function newNonce(): CardNonce {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") as CardNonce;
}
