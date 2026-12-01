import { useSyncExternalStore } from "react";
import { HOSTED_BACKEND_URL } from "../../../packages/react/src/deployment.ts";

// Whether this browser has Critiqs's extension, so the website offers it only
// to people without it. The website asks the extension itself: Chromium lets
// a page message an extension whose manifest lists the page's origin
// (`externally_connectable`), and the extension answers only Critiqs's
// website, only this question, with its version and nothing else
// (packages/extension/src/worker.ts).

export type ExtensionPresence = "present" | "absent" | "unknown";

/** The development build's ID, which its manifest `key` gives it (packages/extension/README.md). */
const DEVELOPMENT_ID = "pfdpnmmiemejphfghkalofichdcoandg";

/** How long the extension has to answer, waking its worker included, before the website takes it as absent. */
const ANSWER_WITHIN_MS = 1500;

/**
 * The extension to ask: the one `VITE_CRITIQS_EXTENSION_ID` names (the Chrome
 * Web Store's ID, on Critiqs Cloud); on a website for another backend that
 * names none, the development build. Null on Critiqs Cloud's website (no
 * backend named, or Critiqs Cloud's named) until the store's ID is set, so the
 * website asks nothing.
 */
function extensionId(): string | null {
  const named = (import.meta.env.VITE_CRITIQS_EXTENSION_ID as string | undefined)?.trim();
  if (named) return named;
  const backend = (import.meta.env.VITE_CRITIQS_BACKEND as string | undefined)?.trim().replace(/\/+$/, "");
  return backend && backend !== HOSTED_BACKEND_URL.replace(/\/+$/, "") ? DEVELOPMENT_ID : null;
}

/** `chrome.runtime` as Chromium gives it to a web page. */
interface PageRuntime {
  sendMessage(extensionId: string, message: unknown, respond: (answer: unknown) => void): void;
  lastError?: unknown;
}

/** Asks the extension once. Anything but its answer in time, from an error to silence, is "absent". */
export function askExtension(): Promise<"present" | "absent"> {
  const id = extensionId();
  // Chromium gives a page `chrome.runtime` only while some installed extension lists the page; other browsers never do.
  const runtime = (globalThis as { chrome?: { runtime?: Partial<PageRuntime> } }).chrome?.runtime;
  if (id === null || typeof runtime?.sendMessage !== "function") return Promise.resolve("absent");
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("absent"), ANSWER_WITHIN_MS);
    const answer = (presence: "present" | "absent") => {
      clearTimeout(timer);
      resolve(presence);
    };
    try {
      runtime.sendMessage!(id, { type: "critiqs:presence" }, (reply) => {
        // Set when no extension with that ID is here to answer; reading it also keeps Chrome from logging it.
        const failed = runtime.lastError != null;
        answer(!failed && typeof reply === "object" && reply !== null && (reply as { present?: unknown }).present === true ? "present" : "absent");
      });
    } catch {
      answer("absent");
    }
  });
}

// One answer for the whole page, asked when the first component wants it and
// again whenever the page comes back into view, as after installing the
// extension in another tab. The last answer stands while the next is asked.
let presence: ExtensionPresence = "unknown";
let asking = false;
/** Set when the page comes back into view while an earlier question is still out: that answer may predate an install. */
let askAgain = false;
const listeners = new Set<() => void>();

function ask() {
  if (asking) {
    askAgain = true;
    return;
  }
  asking = true;
  void askExtension().then((answer) => {
    asking = false;
    if (answer !== presence) {
      presence = answer;
      for (const listener of listeners) listener();
    }
    if (askAgain) {
      askAgain = false;
      if (listeners.size > 0) ask();
    }
  });
}

function askWhenShown() {
  if (document.visibilityState === "visible") ask();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", askWhenShown);
    ask();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) document.removeEventListener("visibilitychange", askWhenShown);
  };
}

/** Whether this browser has Critiqs's extension: "unknown" until it has been asked, then "present" or "absent". */
export function useExtensionPresence(): ExtensionPresence {
  return useSyncExternalStore(subscribe, () => presence, () => "unknown");
}
