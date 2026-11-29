import type { TrackerId } from "@critiqs/core";
import type { SecretScreen } from "../../react/src/secrets.ts";
import type { SignInAnswer } from "./overlay-protocol.ts";

/**
 * The Critiqs window (`secrets.html`): one popup window of the extension's
 * own, where every screen that takes a key or token is drawn, and the
 * sign-in when something on the page covers Critiqs's card. It is not
 * web-accessible, and the worker holds which screen it shows and for whom:
 * Critiqs on the page asks the worker to open it (`critiqs:window/open`),
 * the window asks the worker what to draw (`critiqs:window/screen`), and says
 * when the person saved or left (`critiqs:window/done`), which the worker
 * tells the tab that asked (`critiqs:window/ended`). The reviewed page takes
 * no part in any of it.
 */

/** Why the Critiqs window won't work any more: the sign-in it opened with has ended or changed. */
export const WINDOW_SIGNED_OUT = "You signed out of Critiqs, or another account signed in, after this window opened, so it won't save. Close it, and start again from the page.";

/** What the window can show: a secret screen, or the sign-in. */
export type WindowScreen = SecretScreen | { kind: "sign-in" };

/** What the window asks the worker. Sign-in requests (`CardRequest`) too, while it shows the sign-in. */
export type WindowRequest =
  | { type: "critiqs:window/screen" }
  | { type: "critiqs:window/done"; outcome: "saved" | "closed" };

export interface WindowAnswers {
  /** The screen, and who it is for; or, while the worker can't tell whether anyone is signed in, only that. */
  "critiqs:window/screen": { screen: WindowScreen; reviewer: { id: string; name: string; email: string } | null } | SignInAnswer;
  "critiqs:window/done": { done: true };
}

/** A tracker's ID as the worker accepts it in a screen: a short lowercase name, which the backend checks. */
const TRACKER = /^[a-z][a-z0-9-]{1,31}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A screen read field by field, keeping only the fields its kind names; null for anything else. */
export function parseWindowScreen(value: unknown): WindowScreen | null {
  if (typeof value !== "object" || value === null) return null;
  const screen = value as Record<string, unknown>;
  switch (screen.kind) {
    case "your-ai-key":
    case "sign-in":
      return { kind: screen.kind };
    case "project-ai-key":
      return typeof screen.projectId === "string" && ID.test(screen.projectId) ? { kind: screen.kind, projectId: screen.projectId } : null;
    case "tracker-token":
      return typeof screen.tracker === "string" && TRACKER.test(screen.tracker) ? { kind: screen.kind, tracker: screen.tracker as TrackerId } : null;
    default:
      return null;
  }
}

/** A window request read field by field; null for anything else. */
export function parseWindowRequest(value: unknown): WindowRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case "critiqs:window/screen":
      return { type: message.type };
    case "critiqs:window/done":
      return message.outcome === "saved" || message.outcome === "closed" ? { type: message.type, outcome: message.outcome } : null;
    default:
      return null;
  }
}

/** The window's title for a screen: what the person is about to do, after Critiqs's name. */
export function windowTitle(screen: WindowScreen): string {
  switch (screen.kind) {
    case "sign-in":
      return "Critiqs · Sign in";
    case "your-ai-key":
      return "Critiqs · Your AI key";
    case "project-ai-key":
      return "Critiqs · The project's AI key";
    case "tracker-token":
      return "Critiqs · Connect a tracker";
  }
}
