import { listenForFieldWrites } from "../../../react/src/root.ts";

/**
 * What Critiqs sends is what the person entered. A page's own scripts can
 * edit whichever of Critiqs's fields has focus (`document.execCommand`), and
 * can stop every event that edit causes before Critiqs hears it, as they can
 * any event in the document: their listeners on the window run first. So this
 * guard never takes what a field shows as the person's. It keeps, in the
 * content script's own world, each field's entered text: moved on only by an
 * edit the person's own trusted `beforeinput` announced and that came out as
 * announced (checked against the entered text, never against the field), by
 * the person's drop of exactly the dropped text, by a trusted input event that
 * empties the field (a search field's clear), or by Critiqs's own writes
 * (React setting a field's value, the mention field drawing its text). Chrome's
 * autofill doesn't count: nothing announced what it wrote, so it is put back,
 * and Critiqs's fields ask Chrome not to offer it. Any other difference
 * between a field and its entered text is put back:
 *
 * - on Critiqs's own schedule, every 50 ms and from an observer on its root,
 *   so the person sees their own text and an event that never arrived changes
 *   nothing;
 * - at every trusted event that reaches Critiqs's root, before Critiqs's own
 *   handlers: keys, presses, clicks, focus, paste, drop, composition, and
 *   `change` and `submit`, which never leave the root, so no page can stop
 *   them: what a form sends is checked as it is sent.
 *
 * An edit the person announced whose `input` a page stopped is still theirs
 * if the field holds exactly what it announced. An edit Critiqs can't check
 * (an unknown kind, or no known place in the field) is put back: the guard
 * fails closed. The person's `beforeinput`, `textInput` and `input` never
 * leave Critiqs's root in the bubble phase.
 */
export interface EditGuard {
  /** The text the person entered in a field, as the guard holds it. */
  entered(field: Element): string | null;
  stop(): void;
}

/** Events checked at Critiqs's root before its own handlers run. */
const CHECKED = ["keydown", "keypress", "keyup", "pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "auxclick", "contextmenu", "paste", "cut", "copy", "drop", "dragstart", "dragend", "focusin", "focusout", "compositionstart", "compositionend", "change", "submit", "touchstart", "touchend"] as const;

/** How often Critiqs compares its fields with what the person entered. */
const CHECK_MS = 50;

export function guardEdits(shadow: ShadowRoot): EditGuard {
  const ledger = new WeakMap<Field, Entry>();
  /** Fields to compare on Critiqs's own schedule: every field that had focus or was written. */
  const tracked = new Set<Field>();
  /** The edit the person's own `beforeinput` announced, still to come. */
  let announced: Announced | null = null;
  /** Text the person dropped on a field: Chrome edits a content-editable field for a drop with no `beforeinput`. */
  let dropped: { field: Field; data: string } | null = null;
  /** A composition (IME) under way: what the field held when it began, and where. */
  let composition: { field: Field; before: Entry; range: Span | null } | null = null;
  let restoring = false;
  /** An announced edit a check already found came out as announced, whose input may still come: it passes. */
  let accepted: Announced | null = null;

  const entry = (field: Field): Entry => ledger.get(field) ?? initialEntry(field);
  /** The field holds what it should: its content becomes the entered text, with the person's caret. */
  const record = (field: Field) => {
    const now = snapshot(field);
    const old = ledger.get(field);
    const history = old?.history ?? [];
    if (history.at(-1) !== now.text) history.push(now.text);
    if (history.length > 100) history.shift();
    ledger.set(field, { ...now, caret: caretIn(field), history });
    // Only Critiqs's own fields are compared on its schedule.
    if (shadow.contains(field)) tracked.add(field);
  };
  const own = (field: Element) => {
    if (restoring || !editable(field)) return;
    record(field);
  };
  const putBack = (field: Field, to: Entry = entry(field)) => {
    restoring = true;
    try {
      restore(field, to, to.caret);
    } finally {
      restoring = false;
    }
  };
  /** Puts a field back if it differs from what the person entered; says whether it did. */
  const check = (field: Field | null): boolean => {
    if (field === null || !shadow.contains(field)) return false;
    tracked.add(field);
    const now = snapshot(field).text;
    const kept = entry(field);
    if (now === kept.text) {
      // The person's caret, for putting the field back where it was.
      const caret = caretIn(field);
      if (caret !== null) kept.caret = caret;
      return false;
    }
    // Text the person dropped, whose input hasn't come (or a page stopped): theirs if it went in at one place.
    if (dropped?.field === field && insertedSomewhere(kept.text, now, dropped.data)) {
      dropped = null;
      record(field);
      accepted = { target: field, at: performance.now(), before: kept.text, inputType: "insertFromDrop", data: null, expected: null, result: null };
      return false;
    }
    // An edit the person announced, whose events a page stopped: theirs only if it came out exactly as announced.
    const pending = announced;
    if (pending !== null && pending.target === field) {
      announced = null;
      if (pending.expected !== null && pending.expected(now)) {
        record(field);
        accepted = pending;
        return false;
      }
    }
    putBack(field, kept);
    return true;
  };
  const activeField = (): Field | null => fieldOf(shadow.activeElement);
  const checkAll = () => {
    for (const field of [...tracked]) {
      if (!field.isConnected) tracked.delete(field);
      else if (!(announced !== null && announced.target === field && announced.at > performance.now() - CHECK_MS)) check(field);
    }
    const active = activeField();
    if (active !== null && !tracked.has(active)) check(active);
  };

  // Critiqs's own writes: React setting a text field's value in this world, the mention field drawing its text.
  const unhook = hookValueSetters(own);
  const unlisten = listenForFieldWrites(own);

  const onChecked = (event: Event) => {
    const fields = new Set<Field | null>([fieldOf(event.target), activeField()]);
    if (event.type === "submit" && event.target instanceof HTMLFormElement) {
      for (const element of event.target.querySelectorAll("input, textarea, [contenteditable]")) fields.add(fieldOf(element));
    }
    let tampered = false;
    for (const field of fields) if (check(field)) tampered = true;
    if (event.type === "keydown" || event.type === "pointerdown" || event.type === "mousedown") {
      announced = null;
      dropped = null;
    }
    if (event.type === "compositionstart" && event.isTrusted) {
      const field = fieldOf(event.target);
      if (field !== null) composition = { field, before: { ...entry(field) }, range: rangeNow(field) };
    }
    if (event.type === "compositionend") composition = null;
    if (event.type === "focusout") announced = null;
    if (event.type === "drop") {
      dropped = null;
      const field = fieldOf(event.target);
      if (event.isTrusted && !event.defaultPrevented && field !== null) dropped = { field, data: ((event as DragEvent).dataTransfer?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n") };
    }
    // A field's change that isn't what the person entered never reaches Critiqs's own handlers.
    if (tampered && event.type === "change") event.stopImmediatePropagation();
  };
  for (const type of CHECKED) shadow.addEventListener(type, onChecked, true);

  const onBeforeInput = (event: Event) => {
    announced = null;
    accepted = null;
    const target = event.target;
    if (!event.isTrusted || event.defaultPrevented || !editable(target)) return;
    const field = fieldOf(target) ?? target;
    // The page changed the field just before the person's edit: put back. A content-editable field's edit would
    // land on nodes that are gone, so it is dropped; the person types it again.
    if (check(field) && !isTextControl(field)) {
      event.preventDefault();
      return;
    }
    const input = event as InputEvent;
    const inComposition = (input.inputType === "insertCompositionText" || input.inputType === "insertFromComposition") && composition?.field === field;
    const before = inComposition ? composition!.before : entry(field);
    const range = inComposition ? composition!.range : editRange(field, input);
    const data = input.data ?? input.dataTransfer?.getData("text/plain") ?? null;
    // A field with no caret Critiqs can read (an email field): the edit must put exactly its text in place of one
    // stretch, or take one stretch out.
    const expected = range === null && isTextControl(field) ? withoutCaret(input.inputType, data, before.text, before.history) : expectedText(input.inputType, data, before.text, range, before.history);
    announced = { target: field, at: performance.now(), before: before.text, inputType: input.inputType, data: input.data, expected, result: resultOf(input.inputType, data, before.text, range) };
  };
  shadow.addEventListener("beforeinput", onBeforeInput, true);
  // After Critiqs's own fields have handled them, the person's edit events go no further than Critiqs's root,
  // and an edit a field cancelled (and made itself, if at all) leaves nothing announced.
  const afterBeforeInput = (event: Event) => {
    event.stopPropagation();
    if (event.defaultPrevented) announced = null;
  };
  const stopHere = (event: Event) => event.stopPropagation();
  shadow.addEventListener("beforeinput", afterBeforeInput);
  shadow.addEventListener("textInput", stopHere);

  const onInput = (event: Event) => {
    const target = event.target;
    if (!editable(target)) return;
    const field = fieldOf(target) ?? target;
    // A trusted input event that isn't an edit (Chrome's autofill, a search field's clear): nothing announced what
    // it wrote, and a page's own listener, which hears it first, can write into the field before it arrives. It
    // counts only where it brings no text from anyone: an emptied field, one that holds the entered text already,
    // or a number field moved by one step (an arrow or the spinner). Anything else is put back, unheard. Controls a
    // page can't write into (CONTROL_KINDS) never get here.
    if (!(event instanceof InputEvent)) {
      const now = snapshot(field).text;
      const kept = entry(field).text;
      const stepped = field instanceof HTMLInputElement && controlKind(field) === "number" && steppedOnce(field, kept, now);
      if (event.isTrusted && (now === "" || now === kept || stepped)) {
        announced = null;
        record(field);
        return;
      }
      event.stopImmediatePropagation();
      putBack(field);
      return;
    }
    const expected = announced;
    const now = snapshot(field).text;
    const was = accepted;
    accepted = null;
    if (event.isTrusted && was !== null && was.target === field && was.inputType === event.inputType && now === entry(field).text) return;
    const theAnnounced = event.isTrusted && expected !== null && expected.target === field && expected.inputType === event.inputType && (expected.data === null || event.data === expected.data);
    if (theAnnounced && expected.expected !== null && expected.expected(now)) {
      announced = null;
      record(field);
      return;
    }
    // The person's own edit, whose result Critiqs put back because a page's edit came in between: the field shows
    // what their edit makes of their text, and Critiqs hears it.
    if (theAnnounced && now === expected.before && expected.result !== null && plainText(field)) {
      restoring = true;
      try {
        showText(field, expected.result);
      } finally {
        restoring = false;
      }
      announced = null;
      record(field);
      return;
    }
    // The person's drop: moving text within the field removes it from where it was, then puts it where dropped.
    if (event.isTrusted && dropped?.field === field) {
      const before = entry(field).text;
      if (event.inputType === "insertFromDrop" && insertedSomewhere(before, now, dropped.data)) {
        dropped = null;
        record(field);
        return;
      }
      if (event.inputType === "deleteByDrag" && removedOneStretch(before, now)) {
        record(field);
        return;
      }
    }
    // Nobody typed this: Critiqs never hears of it, and the field goes back to the entered text, with the person's
    // caret. An edit the person announced stays announced: their own edit lands there next and is heard.
    event.stopImmediatePropagation();
    putBack(field);
  };
  shadow.addEventListener("input", onInput, true);
  shadow.addEventListener("input", stopHere);

  // A content-editable field changed by anything at all is compared at once (an edit the person announced is
  // compared when its input arrives, or on the next check if a page stopped it).
  // Chrome's autofill would only be put back, so it isn't offered in Critiqs's fields.
  const noAutofill = (node: Node) => {
    if (!(node instanceof Element)) return;
    for (const element of [node, ...node.querySelectorAll("input, textarea")]) {
      if (!isTextControl(element)) continue;
      element.setAttribute("autocomplete", "off");
      if (element instanceof HTMLInputElement && element.getAttribute("type")?.toLowerCase() === "email") element.type = "email";
    }
  };
  for (const child of shadow.children) noAutofill(child);
  const observer = new MutationObserver((records) => {
    const fields = new Set<Field>();
    for (const item of records) {
      for (const node of item.addedNodes) noAutofill(node);
      if (item.type === "attributes" && isTextControl(item.target) && (item.target as Element).getAttribute("autocomplete") !== "off") noAutofill(item.target);
      const field = fieldOf(item.target);
      if (field !== null && !isTextControl(field)) fields.add(field);
    }
    for (const field of fields) if (!restoring && !(announced !== null && announced.target === field) && dropped?.field !== field) check(field);
  });
  observer.observe(shadow, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["autocomplete"] });
  const timer = setInterval(checkAll, CHECK_MS);

  return {
    entered: (field) => (editable(field) ? entry(field).text : null),
    stop() {
      clearInterval(timer);
      observer.disconnect();
      unhook();
      unlisten();
      for (const type of CHECKED) shadow.removeEventListener(type, onChecked, true);
      shadow.removeEventListener("beforeinput", onBeforeInput, true);
      shadow.removeEventListener("beforeinput", afterBeforeInput);
      shadow.removeEventListener("textInput", stopHere);
      shadow.removeEventListener("input", onInput, true);
      shadow.removeEventListener("input", stopHere);
    },
  };
}

/**
 * React sets a text field's value through the value and defaultValue setters of this world's prototypes (the
 * page's world has its own, and execCommand calls neither): each such write is Critiqs's own. Installed once per
 * content script world; the latest guard is told.
 */
let ownWrite: ((field: Element) => void) | null = null;
let hooked = false;
let asBrowser = 0;

/**
 * Runs `edit` as the browser's own editing, which sets no value from this world: its writes aren't Critiqs's. For
 * tests, where a DOM written in script stands in for Chrome's editing.
 */
export function browserEdit(edit: () => void): void {
  asBrowser++;
  try {
    edit();
  } finally {
    asBrowser--;
  }
}
function hookValueSetters(listener: (field: Element) => void): () => void {
  ownWrite = listener;
  if (!hooked) {
    hooked = true;
    for (const proto of [HTMLInputElement.prototype, HTMLTextAreaElement.prototype]) {
      for (const name of ["value", "defaultValue"] as const) {
        const descriptor = Object.getOwnPropertyDescriptor(proto, name);
        if (descriptor?.set === undefined) continue;
        const set = descriptor.set;
        Object.defineProperty(proto, name, {
          ...descriptor,
          set(this: HTMLInputElement, value: string) {
            set.call(this, value);
            if (asBrowser === 0) ownWrite?.(this);
          },
        });
      }
    }
    // An email field has no caret Critiqs can read, and Chrome trims the spaces of its value, so a person's space
    // wouldn't come out as announced: Critiqs's email fields are text fields that ask for an email keyboard. React
    // sets the type on every render, through this setter. (Critiqs's forms check the address, and so does the
    // server.)
    const typeDescriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "type");
    if (typeDescriptor?.set !== undefined) {
      const setType = typeDescriptor.set;
      Object.defineProperty(HTMLInputElement.prototype, "type", {
        ...typeDescriptor,
        set(this: HTMLInputElement, value: string) {
          if (String(value).toLowerCase() === "email") {
            setType.call(this, "text");
            if (!this.hasAttribute("inputmode")) this.setAttribute("inputmode", "email");
            return;
          }
          setType.call(this, value);
        },
      });
    }
  }
  return () => {
    if (ownWrite === listener) ownWrite = null;
  };
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLElement;
/** A field's content: its markup or value (to put back) and its text (to compare). */
interface Snapshot {
  content: string;
  text: string;
}
/** A field's entered text, as the guard holds it: its content, the person's caret, and the texts it held. */
interface Entry extends Snapshot {
  caret: Span | null;
  history: string[];
}
/** Where an edit applies in the field's text, as offsets. */
type Span = [number, number];
interface Announced {
  target: Field;
  /** When it was announced, by performance.now(). */
  at: number;
  /** The entered text it applies to. */
  before: string;
  inputType: string;
  data: string | null;
  /** A test of the field's text after the edit; null where it can't be worked out, and then nothing passes. */
  expected: ((text: string) => boolean) | null;
  /** The field's text after the edit, and where the caret goes, where exactly known. */
  result: { text: string; caret: number } | null;
}

function editable(target: EventTarget | null): target is Field {
  return isTextControl(target) || (target instanceof HTMLElement && target.isContentEditable);
}

/** The field an event's target is in: itself, or the content-editable field around it. */
function fieldOf(target: EventTarget | null): Field | null {
  if (editable(target) && (isTextControl(target) || !(target.parentElement?.isContentEditable ?? false))) return target;
  let node: Node | null = target instanceof Node ? target : null;
  while (node !== null && !(node instanceof HTMLElement && node.isContentEditable)) node = node.parentNode;
  while (node instanceof HTMLElement && node.parentElement?.isContentEditable) node = node.parentElement;
  return node instanceof HTMLElement ? node : null;
}

function isTextControl(target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement {
  return target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && controlKind(target) !== "untouched");
}

/**
 * Which kinds of control Critiqs draws a page can write into, measured in Chrome with each control focused in a
 * closed shadow root (`document.execCommand` from the page: insertText, selectAll, delete, insertHTML,
 * forwardDelete, cut). "text": the page can, and the guard keeps it to what the person entered. "number": the
 * same, and a person's arrow or spinner step (a trusted input event that isn't an edit) moves it by one step.
 * "untouched": the page can't, so the guard leaves it alone and never sets its value (a date's segments, a
 * checkbox, a radio, a chosen file, a select). Kinds not listed count as text: unknown kinds fail closed.
 * `test/control-kinds.test.ts` fails when Critiqs draws a kind this table doesn't name.
 */
export const CONTROL_KINDS = {
  text: "text",
  search: "text",
  email: "text",
  password: "text",
  /** Never focused or edited (a form posted elsewhere); counted as text. */
  hidden: "text",
  number: "number",
  date: "untouched",
  checkbox: "untouched",
  radio: "untouched",
  file: "untouched",
  textarea: "text",
  select: "untouched",
  contenteditable: "text",
} as const satisfies Record<string, "text" | "number" | "untouched">;

/** A control's kind in CONTROL_KINDS, from the element. */
export function controlKind(element: Element): "text" | "number" | "untouched" {
  if (element instanceof HTMLTextAreaElement) return CONTROL_KINDS.textarea;
  if (element instanceof HTMLSelectElement) return CONTROL_KINDS.select;
  if (element instanceof HTMLInputElement) return (CONTROL_KINDS as Record<string, "text" | "number" | "untouched">)[element.type] ?? "text";
  return CONTROL_KINDS.contenteditable;
}

/** A number field moved by one step (an arrow or the spinner), within its limits, or from empty to a first value. */
function steppedOnce(field: HTMLInputElement, before: string, after: string): boolean {
  const value = Number(after);
  if (after.trim() === "" || !Number.isFinite(value)) return false;
  const step = field.step === "" || field.step === "any" || !(Number(field.step) > 0) ? 1 : Number(field.step);
  const min = field.min === "" ? -Infinity : Number(field.min);
  const max = field.max === "" ? Infinity : Number(field.max);
  if (value < min || value > max) return false;
  if (before.trim() === "") return [0, step, -step, min, max].some((first) => Math.abs(value - first) < 1e-9);
  const from = Number(before);
  if (!Number.isFinite(from)) return false;
  return Math.abs(Math.abs(value - from) - step) < 1e-9 || ((value === min || value === max) && Math.abs(value - from) < step);
}

function snapshot(field: Field): Snapshot {
  if (isTextControl(field)) return { content: field.value, text: field.value };
  return { content: field.innerHTML, text: field.textContent ?? "" };
}

/** A field's entered text before Critiqs or the person wrote anything: empty, or a text field's own default value. */
function initialEntry(field: Field): Entry {
  const text = isTextControl(field) ? field.defaultValue : "";
  return { content: isTextControl(field) ? text : "", text, caret: null, history: [text] };
}

/** The person's caret or selection in a field, as offsets in its text; null where it can't be read. */
function caretIn(field: Field): Span | null {
  try {
    if (isTextControl(field)) return field.selectionStart === null || field.selectionEnd === null ? null : [field.selectionStart, field.selectionEnd];
    const root = field.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null };
    const selection = root.getSelection?.() ?? document.getSelection();
    if (selection === null || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!field.contains(range.startContainer) || !field.contains(range.endContainer)) return null;
    return [offsetIn(field, range.startContainer, range.startOffset), offsetIn(field, range.endContainer, range.endOffset)];
  } catch {
    return null;
  }
}

/** Where in the field an edit starting now applies: the caret or selection. */
function rangeNow(field: Field): Span | null {
  return caretIn(field);
}

/** `after` is `before` with `data` put in at one place. */
function insertedSomewhere(before: string, after: string, data: string): boolean {
  if (data === "" || after.length !== before.length + data.length) return false;
  for (let at = 0; at <= before.length; at++) if (after.startsWith(before.slice(0, at)) && after.slice(at, at + data.length) === data && after.slice(at + data.length) === before.slice(at)) return true;
  return false;
}

/** An edit's test where the field's caret can't be read: its text in place of one stretch, or one stretch out. */
function withoutCaret(type: string, data: string | null, before: string, history: string[]): ((text: string) => boolean) | null {
  if (type === "historyUndo" || type === "historyRedo") return (text) => history.includes(text);
  if ((type === "insertText" || type === "insertCompositionText" || type === "insertFromComposition" || type === "insertReplacementText" || type === "insertFromPaste") && data !== null) return (text) => replacedOneStretch(before, text, data);
  if (type.startsWith("delete")) return (text) => removedOneStretch(before, text);
  return null;
}

/** `after` is `before` with one stretch (perhaps empty) replaced by `data`. */
function replacedOneStretch(before: string, after: string, data: string): boolean {
  for (let head = 0; head <= Math.min(before.length, after.length); head++) {
    if (before[head - 1] !== undefined && after[head - 1] !== before[head - 1]) break;
    if (after.slice(head, head + data.length) !== data) continue;
    const rest = after.slice(head + data.length);
    if (before.endsWith(rest) && before.length - rest.length >= head) return true;
  }
  return false;
}

/** `after` is `before` with one stretch taken out. */
function removedOneStretch(before: string, after: string): boolean {
  if (after.length >= before.length) return false;
  let head = 0;
  while (head < after.length && after[head] === before[head]) head++;
  return before.endsWith(after.slice(head));
}

/**
 * The span of the field's text the edit applies to: the input's selection,
 * or for a content-editable field the edit's own target range.
 */
function editRange(field: Field, event: InputEvent): Span | null {
  try {
    if (isTextControl(field)) {
      const { selectionStart, selectionEnd } = field;
      return selectionStart === null || selectionEnd === null ? null : [selectionStart, selectionEnd];
    }
    // The edit's own target range, or else the selection in Critiqs's root, where the edit applies.
    const target = typeof event.getTargetRanges === "function" ? event.getTargetRanges()[0] : undefined;
    const root = field.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null };
    const selection = target === undefined ? (root.getSelection?.() ?? document.getSelection()) : null;
    const range: AbstractRange | undefined = target ?? (selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined);
    if (range === undefined || !field.contains(range.startContainer) || !field.contains(range.endContainer)) return null;
    return [offsetIn(field, range.startContainer, range.startOffset), offsetIn(field, range.endContainer, range.endOffset)];
  } catch {
    return null;
  }
}

/** A point's offset in a field's text. */
function offsetIn(field: Node, container: Node, offset: number): number {
  const range = document.createRange();
  range.setStart(field, 0);
  range.setEnd(container, offset);
  return range.toString().length;
}

/**
 * What an edit the person announced makes of the entered text, as a test:
 * typing, pasting, a spelling fix or a composed text puts its text in place of
 * the span; a deletion or a cut removes the span, or one stretch ending at the
 * caret (backward) or starting at it (forward); a line break puts one in; undo
 * and redo go back to a text the field held. Null (nothing passes) where it
 * can't be worked out: an unknown kind, or no known span.
 */
function expectedText(type: string, data: string | null, before: string, range: Span | null, history: string[]): ((text: string) => boolean) | null {
  if (type === "historyUndo" || type === "historyRedo") return (text) => history.includes(text);
  if (range === null) return null;
  const [start, end] = range;
  const head = before.slice(0, start);
  const tail = before.slice(end);
  if ((type === "insertText" || type === "insertCompositionText" || type === "insertFromComposition" || type === "insertReplacementText") && data !== null) return (text) => text === head + data + tail;
  if (type === "insertFromPaste" && data !== null) {
    // A one-line field drops the pasted line breaks, and a field with a length limit keeps what fits.
    const pasted = data.replace(/\r\n?/g, "\n");
    return (text) => text.startsWith(head) && text.endsWith(tail) && text.length >= head.length + tail.length && [pasted, pasted.replace(/\n/g, "")].some((form) => form.startsWith(text.slice(head.length, text.length - tail.length)));
  }
  if (type === "insertLineBreak" || type === "insertParagraph") return (text) => text === `${head}\n${tail}`;
  if (type.startsWith("delete")) {
    // A selection is deleted exactly.
    if (start !== end) return (text) => text === head + tail;
    const backward = type.includes("Backward");
    const forward = type.includes("Forward");
    if (type === "deleteContentBackward") return (text) => text === head.slice(0, head.length - lastCharacter(head).length) + tail;
    if (type === "deleteContentForward") return (text) => text === head + tail.slice(firstCharacter(tail).length);
    // A word or a line, from the caret: one stretch ending at it (backward) or starting at it (forward).
    return (text) => {
      if (backward) return text.endsWith(tail) && head.startsWith(text.slice(0, text.length - tail.length));
      if (forward) return text.startsWith(head) && tail.endsWith(text.slice(head.length));
      return false;
    };
  }
  return null;
}

const characters = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

/** The last character a person sees in some text (one grapheme, such as an emoji of several code points). */
function lastCharacter(text: string): string {
  if (text === "") return "";
  if (characters === null) return text.slice(-1);
  return [...characters.segment(text)].at(-1)!.segment;
}

function firstCharacter(text: string): string {
  if (text === "") return "";
  if (characters === null) return text.slice(0, 1);
  return [...characters.segment(text)][0]!.segment;
}

/**
 * The field's text after a typed edit or a one-character deletion, and where the caret goes: exactly known
 * only for those; null for the rest.
 */
function resultOf(type: string, data: string | null, before: string, range: Span | null): { text: string; caret: number } | null {
  if (range === null) return null;
  const [start, end] = range;
  const head = before.slice(0, start);
  const tail = before.slice(end);
  if (type === "insertText" && data !== null) return { text: head + data + tail, caret: start + data.length };
  if (type === "insertLineBreak" || type === "insertParagraph") return { text: `${head}\n${tail}`, caret: start + 1 };
  if (start !== end && type.startsWith("delete")) return { text: head + tail, caret: start };
  if (type === "deleteContentBackward") {
    const kept = head.slice(0, head.length - lastCharacter(head).length);
    return { text: kept + tail, caret: kept.length };
  }
  if (type === "deleteContentForward") return { text: head + tail.slice(firstCharacter(tail).length), caret: start };
  return null;
}

/** A field whose content is its text alone: a text input or text area, or a plain-text editable field. */
function plainText(field: Field): boolean {
  return isTextControl(field) || field.getAttribute("contenteditable") === "plaintext-only";
}

/** Shows a text in a plain-text field, with the caret at `caret`. */
function showText(field: Field, { text, caret }: { text: string; caret: number }) {
  if (isTextControl(field)) {
    field.value = text;
    try {
      field.setSelectionRange(caret, caret);
    } catch {
      // Some input types have no caret, such as email.
    }
    return;
  }
  field.textContent = text;
  const point = pointAt(field, caret);
  if (point !== null) document.getSelection()?.collapse(point[0], point[1]);
}

/** Puts a field's content back, with the caret or selection it had, or at its end. */
function restore(field: Field, before: Snapshot, range: Span | null) {
  if (isTextControl(field)) {
    field.value = before.content;
    try {
      const [start, end] = range ?? [before.content.length, before.content.length];
      field.setSelectionRange(start, end);
    } catch {
      // Some input types have no caret, such as email.
    }
    return;
  }
  field.innerHTML = before.content;
  const selection = document.getSelection();
  if (selection === null) return;
  const [start, end] = range ?? [before.text.length, before.text.length];
  const from = pointAt(field, start);
  const to = pointAt(field, end);
  if (from === null || to === null) return selection.collapse(field, field.childNodes.length);
  selection.setBaseAndExtent(from[0], from[1], to[0], to[1]);
}

/** The text node and offset at a field's text offset. */
function pointAt(field: Node, offset: number): [Node, number] | null {
  const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
  let left = offset;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (left <= length) return [node, left];
    left -= length;
  }
  return null;
}
