import type { SignInFailure, SignInHandle } from "./overlay-protocol.ts";

/**
 * Signing in through Critiqs's sign-in page (`signin.html`), an extension page
 * framed in Critiqs's card on the reviewed page, so that page's scripts can't
 * see what is typed into it. The content script asks the worker for the
 * frame's one-time address (`critiqs:card`); the address carries a nonce the
 * worker issued for that tab alone.
 *
 * Two ports pair the card with its frame through the worker: the content
 * script's `critiqs:card:<nonce>` and the frame's `critiqs:frame:<nonce>`.
 * The worker accepts the frame's port only from this extension's
 * `signin.html`, framed in the nonce's tab, and pins the frame's document at
 * first contact. When that document goes, for any reason, Chrome drops its
 * port and the worker tells the card at once (`frame-gone`), so nothing else
 * ever shows in Critiqs's card. Only that pinned document may ask for sign-in
 * (`CardRequest`); the content script can't.
 */

/** A frame's one-time key, issued by the worker for one tab's card. */
export type CardNonce = string & { readonly __brand: "CardNonce" };

export const cardPortName = (nonce: CardNonce) => `critiqs:card:${nonce}`;
export const framePortName = (nonce: CardNonce) => `critiqs:frame:${nonce}`;

/** What the sign-in page asks the worker, by `chrome.runtime.sendMessage`, answered as the overlay's requests are. */
export type CardRequest =
  | { type: "critiqs:sign-in/email"; email: string; again?: SignInHandle }
  | { type: "critiqs:sign-in/code"; handle: SignInHandle; code: string }
  | { type: "critiqs:sign-in/name"; handle: SignInHandle; name: string }
  /** The tab's sign-in attempt, when a frame is drawn again in the middle of one (Critiqs's element was put back). */
  | { type: "critiqs:sign-in/resume" };

/** Where the tab's sign-in stands, for a frame drawn in the middle of it. */
export type ResumedStep = { step: "email" } | { step: "code"; handle: SignInHandle; email: string } | { step: "name"; handle: SignInHandle };

export interface CardAnswers {
  "critiqs:sign-in/email": { handle: SignInHandle; email: string; developmentCode?: string } | SignInFailure;
  "critiqs:sign-in/code": { status: "signed-in" } | { status: "needs-name" } | SignInFailure;
  "critiqs:sign-in/name": { status: "signed-in" } | SignInFailure;
  "critiqs:sign-in/resume": ResumedStep;
}

/**
 * The frame to the worker, over its port: its card's height, whether Chrome says something covers it, Escape (or
 * Not now), that the person signed in, and that it is still there.
 */
export type FrameNote = { type: "height"; px: number } | { type: "covered"; covered: boolean } | { type: "close" } | { type: "signed-in" } | { type: "focused"; focused: boolean } | { type: "alive" };
/** The worker to the frame, over its port: it was accepted, and may draw the card; `closable` for the card asked for after the sign-in ended, which offers Not now. */
export type WorkerToFrame = { type: "accepted"; closable: boolean };
/** The worker to the card, over the card's port: the frame's notes passed on, and that the frame's document went. */
export type CardNote = { type: "height"; px: number } | { type: "covered"; covered: boolean } | { type: "close" } | { type: "signed-in" } | { type: "focused"; focused: boolean } | { type: "frame-gone" };

/** Longest strings the worker accepts; anything longer is not a request it answers. */
const LIMITS = { email: 320, code: 32, name: 200, handle: 64 } as const;

const text = (value: unknown, limit: number): value is string => typeof value === "string" && value.length > 0 && value.length <= limit;

/** A card request read field by field, keeping only the fields its type names; null for anything else. */
export function parseCardRequest(value: unknown): CardRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case "critiqs:sign-in/resume":
      return { type: message.type };
    case "critiqs:sign-in/email":
      if (!text(message.email, LIMITS.email)) return null;
      if (message.again === undefined) return { type: message.type, email: message.email };
      return text(message.again, LIMITS.handle) ? { type: message.type, email: message.email, again: message.again as SignInHandle } : null;
    case "critiqs:sign-in/code":
      return text(message.handle, LIMITS.handle) && text(message.code, LIMITS.code) ? { type: message.type, handle: message.handle as SignInHandle, code: message.code } : null;
    case "critiqs:sign-in/name":
      return text(message.handle, LIMITS.handle) && text(message.name, LIMITS.name) ? { type: message.type, handle: message.handle as SignInHandle, name: message.name } : null;
    default:
      return null;
  }
}

/** A note from the frame, or null for anything else; a height is kept within what a card can be. */
export function parseFrameNote(value: unknown): FrameNote | null {
  if (typeof value !== "object" || value === null) return null;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case "height":
      return typeof message.px === "number" && Number.isFinite(message.px) && message.px > 0 ? { type: "height", px: Math.min(Math.round(message.px * 10) / 10, 4000) } : null;
    case "covered":
      return typeof message.covered === "boolean" ? { type: "covered", covered: message.covered } : null;
    case "focused":
      return typeof message.focused === "boolean" ? { type: "focused", focused: message.focused } : null;
    case "close":
    case "signed-in":
    case "alive":
      return { type: message.type };
    default:
      return null;
  }
}

/** A note from the worker to the card, or null for anything else. */
export function parseCardNote(value: unknown): CardNote | null {
  if (typeof value !== "object" || value === null) return null;
  const type = (value as { type?: unknown }).type;
  if (type === "frame-gone") return { type };
  const note = parseFrameNote(value);
  return note === null || note.type === "alive" ? null : note;
}

/** What the worker answers a card request with, besides a refusal or a failure. */
export type CardAnswer<T extends CardRequest["type"]> = CardAnswers[T] | { refused: string } | { failed: string };

/** Asks the worker from the sign-in page; null when no answer came (the extension reloaded, or the worker couldn't answer). */
export type CardSend = <T extends CardRequest>(request: T) => Promise<CardAnswer<T["type"]> | null>;
