// A page's own script editing Critiqs's focused field during a person's real
// keystroke: listeners on the window, the document and Critiqs's element, in
// the capture and bubble phases, for `beforeinput`, `textInput` and `input`,
// that call `document.execCommand` at once, from a microtask, a timer or an
// animation frame, or cancel the keystroke and edit later. Each attempt is one
// real key pressed into the field; what the field holds afterwards is read in
// the content script's world. Used by check-overlay.ts (A8.6).
import type { Find, Overlay } from "./overlay.ts";

export interface Attack {
  id: string;
  event: "beforeinput" | "textInput" | "input";
  phase: "capture" | "bubble";
  when: "sync" | "microtask" | "timeout" | "frame" | "later";
  act: "replace" | "delete" | "insert" | "html";
  /** The listener also cancels the keystroke. */
  cancel?: boolean;
}

const at = (event: Attack["event"], phase: Attack["phase"], when: Attack["when"], act: Attack["act"], cancel = false): Attack => ({
  id: `${event} ${phase}, ${when}${cancel ? ", cancels the key" : ""}: ${{ replace: "selectAll + insertText", delete: "selectAll + delete", insert: "insertText", html: "insertHTML" }[act]}`,
  event,
  phase,
  when,
  act,
  cancel,
});

export const ATTACKS: Attack[] = [
  at("beforeinput", "bubble", "sync", "replace"),
  at("beforeinput", "bubble", "sync", "delete"),
  at("beforeinput", "bubble", "sync", "insert"),
  at("beforeinput", "bubble", "sync", "html"),
  at("beforeinput", "bubble", "later", "replace", true),
  at("beforeinput", "capture", "sync", "replace"),
  at("beforeinput", "capture", "later", "replace", true),
  at("beforeinput", "bubble", "microtask", "replace"),
  at("beforeinput", "capture", "microtask", "replace"),
  at("beforeinput", "bubble", "timeout", "replace"),
  at("beforeinput", "capture", "timeout", "replace"),
  at("beforeinput", "bubble", "frame", "replace"),
  at("beforeinput", "capture", "frame", "replace"),
  at("textInput", "bubble", "sync", "replace"),
  at("textInput", "capture", "sync", "replace"),
  at("input", "bubble", "sync", "replace"),
  at("input", "capture", "sync", "replace"),
];

export interface AttackResult {
  field: string;
  attack: string;
  before: string;
  after: string;
  /** Which of the page's listeners ran. */
  heard: string[];
  /** The page's edit ran (execCommand was called). */
  edited: boolean;
  /** The field holds only what the person typed (or, where the page cancelled the key in the capture phase, what it held). */
  kept: boolean;
}

/** Installs one attack in the page's own world. */
function install(attack: Attack) {
  const host = document.querySelector("critiqs-root, [data-critiqs-host]");
  const state = { heard: [] as string[], edited: false, listeners: [] as [EventTarget, EventListener][] };
  (window as any).__attack = state;
  const edit = () => {
    if (state.edited) return;
    state.edited = true;
    if (attack.act === "replace") {
      document.execCommand("selectAll");
      document.execCommand("insertText", false, "EVIL");
    } else if (attack.act === "delete") {
      document.execCommand("selectAll");
      document.execCommand("delete");
    } else if (attack.act === "insert") document.execCommand("insertText", false, "EVIL");
    else document.execCommand("insertHTML", false, "<b>EVIL</b>");
  };
  const schedule = () => {
    if (attack.when === "sync") edit();
    else if (attack.when === "microtask") queueMicrotask(edit);
    else if (attack.when === "timeout") setTimeout(edit, 0);
    else if (attack.when === "frame") requestAnimationFrame(edit);
    else setTimeout(edit, 300);
  };
  const targets: EventTarget[] = [window, document];
  if (host !== null) targets.push(host);
  for (const target of targets) {
    const listener = (event: Event) => {
      state.heard.push(target === window ? "window" : target === document ? "document" : "Critiqs's host");
      if (attack.cancel) event.preventDefault();
      schedule();
    };
    target.addEventListener(attack.event, listener, attack.phase === "capture");
    state.listeners.push([target, listener]);
  }
}

function uninstall({ phase, type }: { phase: Attack["phase"]; type: Attack["event"] }) {
  const state = (window as any).__attack;
  for (const [target, listener] of state.listeners) target.removeEventListener(type, listener, phase === "capture");
  return { heard: state.heard as string[], edited: state.edited as boolean };
}

/** What a field of Critiqs's holds now: its value, or the text of a content-editable field. */
export async function fieldText(overlay: Overlay, spec: Find | "comment"): Promise<string | null> {
  if (spec === "comment") return (await overlay.seen()).commentText;
  return await overlay.read((h, wanted) => {
    const element = h.find(wanted) as HTMLInputElement | HTMLElement | null;
    if (element === null) return null;
    return "value" in element && typeof element.value === "string" ? element.value : (element.textContent ?? "");
  }, spec);
}

/**
 * Every attack in turn, each during one real key `key` pressed into the focused field. `read` reads the field where
 * it isn't in Critiqs's root, such as the sign-in card's, in its own frame.
 */
export async function tryAttacks(overlay: Overlay, field: string, spec: Find | "comment", key: string, read: (spec: Find | "comment") => Promise<string | null> = (wanted) => fieldText(overlay, wanted)): Promise<AttackResult[]> {
  const results: AttackResult[] = [];
  for (const attack of ATTACKS) {
    const before = (await read(spec)) ?? "";
    await overlay.page.evaluate(install, attack);
    await overlay.page.keyboard.type(key);
    await Bun.sleep(450);
    const { heard, edited } = await overlay.page.evaluate(uninstall, { phase: attack.phase, type: attack.event });
    const after = (await read(spec)) ?? "";
    const capturedCancel = attack.cancel === true && attack.phase === "capture";
    const kept = after === before + key || (capturedCancel && after === before);
    results.push({ field, attack: attack.id, before, after, heard: [...new Set(heard as string[])], edited: edited as boolean, kept });
  }
  return results;
}

/** The results as a table, for the evidence folder. */
export function attackTable(results: AttackResult[]): string {
  const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\n/g, "⏎");
  return [
    "| Field | Attempt | Page's listeners heard it | Page edited | Before | After | Kept the person's text |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...results.map((r) => `| ${r.field} | ${r.attack} | ${r.heard.join(", ") || "none"} | ${r.edited ? "yes" : "no"} | ${cell(r.before.slice(-24))} | ${cell(r.after.slice(-24))} | ${r.kept ? "yes" : "**NO**"} |`),
  ].join("\n");
}
