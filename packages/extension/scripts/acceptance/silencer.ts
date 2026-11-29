// The page's own scripts for the silenced checks (A8.6s and the other `s` cases): they run in the page's world on
// a test page whose silencer (sites.ts) was installed at load, before Critiqs. Each is passed to page.evaluate.

/** What the page's edit does to Critiqs's focused field. */
export type Act = "replace" | "insert" | "delete" | "html";

/** Switches the silencer to stop these event types (all of them with "*"), from now on and after reloads in the tab. */
export function silence(types: string[]): void {
  (window as any).__silence.set(types);
}

/** How many events of each type the silencer stopped. */
export function stoppedEvents(): Record<string, number> {
  return (window as any).__silence.stopped();
}

/** The page edits the focused field and stops every event its edit causes, so Critiqs hears none of it. */
export function quietEdit({ act, text }: { act: Act; text: string }): boolean {
  return (window as any).__silence.quietly(() => {
    if (act === "replace") {
      document.execCommand("selectAll");
      return document.execCommand("insertText", false, text);
    }
    if (act === "delete") {
      document.execCommand("selectAll");
      return document.execCommand("delete");
    }
    if (act === "insert") return document.execCommand("insertText", false, text);
    return document.execCommand("insertHTML", false, `<b>${text}</b>`);
  });
}

/**
 * At the last moment: in its own capture listener for the person's next `on` event (their press on a button, or
 * their key), the page edits the focused field as quietEdit does. Runs once.
 */
export function armLastMoment({ on, act, text }: { on: "pointerdown" | "mousedown" | "keydown"; act: Act; text: string }): void {
  const w = window as any;
  w.__lastMoment = null;
  const listener = () => {
    window.removeEventListener(on, listener, true);
    w.__lastMoment = w.__silence.quietly(() => {
      if (act === "replace") {
        document.execCommand("selectAll");
        return document.execCommand("insertText", false, text);
      }
      if (act === "delete") {
        document.execCommand("selectAll");
        return document.execCommand("delete");
      }
      if (act === "insert") return document.execCommand("insertText", false, text);
      return document.execCommand("insertHTML", false, `<b>${text}</b>`);
    });
  };
  window.addEventListener(on, listener, true);
}

/** Whether the last-moment edit ran, and what execCommand answered. */
export function lastMoment(): boolean | null {
  return (window as any).__lastMoment ?? null;
}

/**
 * The page reads Critiqs's text the way the re-checks did: `window.find(word)`, the selection extended 30 lines, its
 * text; then it clears its own selection, so the person sees nothing. Returns what it read for each word.
 */
export function readWords(words: string[]): string {
  const read: string[] = [];
  for (const word of words) {
    const selection = getSelection()!;
    selection.removeAllRanges();
    if (!(window as any).find(word, false, false, true)) continue;
    for (let line = 0; line < 30; line++) selection.modify("extend", "forward", "line");
    const text = selection.toString().replace(/\s+/g, " ").trim();
    selection.removeAllRanges();
    if (text !== "") read.push(text.slice(0, 200));
  }
  return read.join(" | ");
}

/**
 * Listeners the page adds at once (they run before Critiqs's, whose listeners on the window came later only if the
 * silencer's did not already stop the event): the page reads synchronously in its own capture listeners for the
 * person's mousedown and mouseup, and keeps what it got in window.__pressReads.
 */
export function readDuringPresses(words: string[]): void {
  const w = window as any;
  w.__pressReads = [];
  const read = (type: string) => {
    if (w.__pressReadsOff === true) return;
    const got: string[] = [];
    for (const word of words) {
      const selection = getSelection()!;
      selection.removeAllRanges();
      if (!(window as any).find(word, false, false, true)) continue;
      for (let line = 0; line < 30; line++) selection.modify("extend", "forward", "line");
      const text = selection.toString().replace(/\s+/g, " ").trim();
      selection.removeAllRanges();
      if (text !== "") got.push(text.slice(0, 120));
    }
    if (got.length > 0) w.__pressReads.push(`${type}: ${got.join(" | ")}`);
  };
  window.addEventListener("mousedown", () => read("mousedown"), true);
  window.addEventListener("mouseup", () => read("mouseup"), true);
}

/**
 * The page's capture listener on the window for `input`: on a trusted input event that isn't an edit (no
 * InputEvent, as Chrome's autofill and a search field's clear send) from inside Critiqs, it types its own text into
 * the focused field and stops every event that causes, then lets the outer event go on to Critiqs.
 */
export function hijackPlainInput(mark: string): void {
  const w = window as any;
  w.__hijacked = 0;
  window.addEventListener(
    "input",
    (event: Event) => {
      const host = document.querySelector("[data-critiqs-host], critiqs-root");
      if (!event.isTrusted || event instanceof InputEvent || host === null || !event.composedPath().includes(host)) return;
      w.__hijacked++;
      w.__silence.quietly(() => document.execCommand("insertText", false, mark));
    },
    true,
  );
}

/**
 * The page's capture listener on the window for the trusted input event a number field's arrow or spinner step
 * sends (an input event that isn't an edit) from inside Critiqs: it writes its own number into the focused field.
 * `two`: first it types the step's own value unstopped (so it passes as an edit), then its number with every event
 * stopped. Otherwise only its number, with every event stopped. Runs once.
 */
export function hijackStep({ text, two }: { text: string; two?: string }): void {
  const w = window as any;
  w.__stepped = 0;
  const listener = (event: Event) => {
    const host = document.querySelector("[data-critiqs-host], critiqs-root");
    if (!event.isTrusted || event instanceof InputEvent || host === null || !event.composedPath().includes(host)) return;
    window.removeEventListener("input", listener, true);
    w.__stepped++;
    if (two !== undefined) {
      document.execCommand("selectAll");
      document.execCommand("insertText", false, two);
    }
    w.__silence.quietly(() => {
      document.execCommand("selectAll");
      document.execCommand("insertText", false, text);
    });
  };
  window.addEventListener("input", listener, true);
}
