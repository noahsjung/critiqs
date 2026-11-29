import type { SignInState } from "./sign-in-state.ts";
import type { ManageableProjects, PanelSignInErrorCode, ProjectInfo } from "@critiqs/core";
import type { CardNonce } from "./card-protocol.ts";
import { parseWindowScreen, type WindowScreen } from "./window-protocol.ts";

/**
 * Messages between Critiqs drawn on a page (a content script) and the
 * extension's worker, which alone holds the sign-in. The worker answers only
 * the top frame of a tab, from this extension, and takes the page's address
 * from Chrome's own record of the tab, never from a message. No answer
 * carries a refresh token or a sign-in attempt key; only `critiqs:token`
 * carries an access token, and only to a tab Critiqs is open in.
 *
 * Signing in isn't among them: the content script draws Critiqs's sign-in
 * page in a frame (`critiqs:card`), and only that page may ask for sign-in
 * (`card-protocol.ts`), so the reviewed page never sees what is typed there.
 */
export type OverlayRequest =
  | { type: "critiqs:session" }
  | { type: "critiqs:token"; force: boolean }
  /** The sign-in frame's one-time address in this tab: a new nonce each time, replacing the tab's last. `closable`: the card asked for after the sign-in ended, with Not now. */
  | { type: "critiqs:card"; closable: boolean }
  | { type: "critiqs:sign-out" }
  | { type: "critiqs:set-name"; name: string }
  | { type: "critiqs:project" }
  | { type: "critiqs:project/choose"; projectId: string }
  | { type: "critiqs:project/start" }
  | { type: "critiqs:project/manageable" }
  | { type: "critiqs:project/add"; projectId: string }
  | { type: "critiqs:capture" }
  | { type: "critiqs:auto" }
  /** Stops showing this site's comments automatically; turning it on needs Chrome's prompt, which only `allow.html` can ask for. */
  | { type: "critiqs:auto/off" }
  | { type: "critiqs:hidden"; hidden: boolean }
  /** Whether Critiqs is still open in this tab, as the worker counts it; refused with `notOpen` when it isn't. */
  | { type: "critiqs:open" }
  /**
   * Opens the Critiqs window at a screen that takes a key or token, or at the sign-in (`window-protocol.ts`); a
   * screen the worker doesn't know is null, and refused. `ticket` names this opening in `critiqs:window/ended`.
   */
  | { type: "critiqs:window/open"; screen: WindowScreen | null };

/**
 * What the worker knows about the sign-in (`SignInState`: good, ended, or
 * can't tell), which any answer may carry: the session and token answers
 * always, and any other answer instead of its own when the sign-in or the
 * service stood in the way.
 */
export type SignInAnswer = { signIn: SignInState };
/** The worker's answer about the reviewer: no tokens. */
export type SessionView = SignInAnswer;

/** An opaque key the worker maps to the sign-in attempt it holds; the attempt key itself never leaves the worker. */
export type SignInHandle = string & { readonly __brand: "SignInHandle" };

export type SignInFailure = { status: "failed"; code: PanelSignInErrorCode; message: string; guessesLeft?: number; retryAfter?: number };

export type ProjectView =
  | { kind: "show"; project: ProjectInfo; choices: ProjectInfo[] | null; origin: string }
  | { kind: "choose"; projects: ProjectInfo[]; origin: string }
  | { kind: "none"; origin: string }
  /** An address no project can list, such as `file://`. */
  | { kind: "unsupported" };

/** The worker won't answer this sender: a frame, another extension, no tab, or a tab Critiqs isn't open in. */
export type OverlayRefusal = { refused: string; notOpen?: true };

/** The worker tried and the backend refused or couldn't be reached; `message` is Critiqs's own sentence. */
export type OverlayFailure = { failed: string };

/** What the worker answers to each request, besides a refusal or a failure. */
export interface OverlayAnswers {
  "critiqs:session": SessionView;
  /** A token only while the sign-in is good. */
  "critiqs:token": SignInAnswer & { token: string | null };
  "critiqs:card": { url: string; nonce: CardNonce };
  "critiqs:sign-out": { signedOut: true };
  "critiqs:set-name": { applied: boolean };
  "critiqs:project": ProjectView;
  "critiqs:project/choose": ProjectView;
  "critiqs:project/start": ProjectView;
  "critiqs:project/manageable": ManageableProjects;
  "critiqs:project/add": ProjectView;
  "critiqs:capture": { image: string | null };
  "critiqs:auto": { on: boolean };
  "critiqs:auto/off": { on: boolean };
  "critiqs:hidden": { hidden: boolean };
  "critiqs:open": { open: true };
  "critiqs:window/open": { opened: true; ticket: number };
}

export type OverlayAnswer<T extends OverlayRequest["type"]> = OverlayAnswers[T] | SignInAnswer | OverlayRefusal | OverlayFailure;

/**
 * Worker to page (`chrome.tabs.sendMessage`). `session-changed`: the reviewer
 * signed in or out, changed their name, or this site's automatic comments
 * were turned on or off; ask again. `toggle`: the icon was clicked again,
 * answered with `{ toggled: true }`. `present`: whether Critiqs already runs
 * in the page, answered with `{ present: true }`. `window/ended`: the Critiqs
 * window this tab opened (its `ticket`) was saved or closed.
 */
export type WorkerMessage =
  | { type: "critiqs:session-changed" }
  | { type: "critiqs:toggle" }
  | { type: "critiqs:present" }
  | { type: "critiqs:window/ended"; outcome: "saved" | "closed"; ticket: number };

export const SESSION_CHANGED = { type: "critiqs:session-changed" } as const satisfies WorkerMessage;
export const TOGGLE = { type: "critiqs:toggle" } as const satisfies WorkerMessage;
export const PRESENT = { type: "critiqs:present" } as const satisfies WorkerMessage;

/** Longest strings the worker accepts; anything longer is not a request it answers. */
const LIMITS = { name: 200, id: 64 } as const;

const text = (value: unknown, limit: number): value is string => typeof value === "string" && value.length > 0 && value.length <= limit;

/**
 * A request the worker answers, read field by field: only the fields its
 * type names are kept, so anything else a page put in the message (such as
 * another site's address) never reaches the worker's code. Null for anything
 * that isn't one.
 */
export function parseOverlayRequest(value: unknown): OverlayRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case "critiqs:session":
    case "critiqs:sign-out":
    case "critiqs:project":
    case "critiqs:project/start":
    case "critiqs:project/manageable":
    case "critiqs:capture":
    case "critiqs:auto":
    case "critiqs:auto/off":
    case "critiqs:open":
      return { type: message.type };
    case "critiqs:card":
      return { type: message.type, closable: message.closable === true };
    case "critiqs:token":
      return { type: message.type, force: message.force === true };
    case "critiqs:hidden":
      return typeof message.hidden === "boolean" ? { type: message.type, hidden: message.hidden } : null;
    case "critiqs:set-name":
      return text(message.name, LIMITS.name) ? { type: message.type, name: message.name } : null;
    case "critiqs:window/open":
      return { type: message.type, screen: parseWindowScreen(message.screen) };
    case "critiqs:project/choose":
    case "critiqs:project/add":
      return text(message.projectId, LIMITS.id) ? { type: message.type, projectId: message.projectId } : null;
    default:
      return null;
  }
}

/** Whether a message to the page is the worker's, from this extension. */
export function isWorkerMessage(value: unknown): value is WorkerMessage {
  if (typeof value !== "object" || value === null) return false;
  const { type, outcome, ticket } = value as { type?: unknown; outcome?: unknown; ticket?: unknown };
  if (type === "critiqs:window/ended") return (outcome === "saved" || outcome === "closed") && typeof ticket === "number";
  return type === "critiqs:session-changed" || type === "critiqs:toggle" || type === "critiqs:present";
}
