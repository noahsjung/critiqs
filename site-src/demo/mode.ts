import type { NewThread } from "../../packages/core/src/index.ts";
import type { DemoStore } from "./store.ts";

/**
 * Leaves Comment mode back to Browse mode after a landing-demo comment is posted
 * so page controls like "Get started" navigate normally instead of opening another composer.
 */
export function exitCommentMode(shadow: ShadowRoot, win: Window = window): boolean {
  const browseButton = shadow.querySelector<HTMLButtonElement>('button[aria-label="Browse mode"]');
  if (browseButton !== null) {
    if (browseButton.getAttribute("aria-pressed") !== "true") {
      browseButton.click();
    }
    return true;
  }
  // When the toolbar is collapsed, `.mode-hint` may not have re-mounted yet right after
  // cancelComment(). Dispatching `v` directly on `win` exits Comment mode safely without
  // disturbing ThreadWindow focus (and is a no-op if Browse mode is already active).
  const KeyEvent = (win as unknown as { KeyboardEvent?: typeof KeyboardEvent }).KeyboardEvent ?? globalThis.KeyboardEvent;
  if (typeof KeyEvent !== "function") return false;
  win.dispatchEvent(new KeyEvent("keydown", { key: "v", bubbles: true, cancelable: true }));
  return true;
}

/**
 * Wraps `DemoStore.createThread` for the demo transport and defers `onThreadCreated`
 * by one macrotask so `App.tsx` completes `cancelComment()` and `select(threadId)` first.
 */
export function createDemoThreadCreator(
  store: DemoStore,
  onThreadCreated?: (threadId: string) => void,
): (thread: NewThread) => Promise<string> {
  return async (thread) => {
    const threadId = store.createThread(thread);
    if (onThreadCreated !== undefined) {
      setTimeout(() => onThreadCreated(threadId), 0);
    }
    return threadId;
  };
}
