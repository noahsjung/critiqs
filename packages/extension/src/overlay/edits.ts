/**
 * Edits no person made, put back. The page's own scripts can edit whichever
 * of Critiqs's fields has focus, with `document.execCommand("insertText")`,
 * `"delete"` and the like, and Chrome marks the resulting `input` event as
 * trusted. Such an edit never comes with a `beforeinput` event of its own,
 * while every edit a person makes does (typing, deleting, pasting, dropping,
 * a composed character, a spelling fix, undo), and a page can't make a
 * trusted one. So:
 *
 * - The person's `beforeinput`, `textInput` and `input` never leave
 *   Critiqs's root: nothing on the page hears them in the bubble phase, so no
 *   page script runs between the person's announcement and their edit.
 *   (Listeners in the capture phase on the window, the document or Critiqs's
 *   element run before Critiqs's own, while nothing is announced.)
 * - A `beforeinput` already cancelled announces nothing, and a cancelled one
 *   leaves nothing announced.
 * - An `input` is the person's only if it is the edit announced: same field,
 *   same kind, same text, and, where it can be worked out, the field now holds
 *   exactly what that edit makes of what it held before. Anything else is put
 *   back, with the caret where it was, before Critiqs's fields hear of it; the
 *   announcement stays for the person's own edit, which follows.
 *
 * Chrome's autofill fills fields with a plain `input` event, not an edit, so
 * it isn't put back.
 */
export function guardEdits(shadow: ShadowRoot): void {
  /** Each field's content (for putting it back) and text (for comparing) as the person last left it. */
  const kept = new WeakMap<Element, Snapshot>();
  /** The edit the person's own `beforeinput` announced, still to come. */
  let announced: Announced | null = null;
  /** The field the person just dropped text on: Chrome edits a content-editable field for a drop with no `beforeinput`. */
  let dropped: EventTarget | null = null;

  const keep = (target: EventTarget | null) => {
    if (editable(target)) kept.set(target, snapshot(target));
  };
  // Before anything a person does to a field, its content is theirs.
  for (const type of ["focusin", "keydown", "pointerdown", "compositionend"] as const) {
    shadow.addEventListener(
      type,
      (event) => {
        if (!event.isTrusted) return;
        if (type === "keydown" || type === "pointerdown") {
          announced = null;
          dropped = null;
        }
        keep(event.target);
      },
      true,
    );
  }
  shadow.addEventListener("focusout", () => (announced = null), true);
  shadow.addEventListener(
    "drop",
    (event) => {
      dropped = null;
      if (!event.isTrusted || event.defaultPrevented) return;
      const field = fieldOf(event.target);
      if (field === null) return;
      kept.set(field, snapshot(field));
      dropped = field;
    },
    true,
  );

  shadow.addEventListener(
    "beforeinput",
    (event) => {
      announced = null;
      const target = event.target;
      if (!event.isTrusted || event.defaultPrevented || !editable(target)) return;
      const input = event as InputEvent;
      const before = snapshot(target);
      kept.set(target, before);
      const range = editRange(target, input);
      announced = { target, inputType: input.inputType, data: input.data, before, range, expected: expectedText(input, before.text, range), result: resultOf(input, before.text, range) };
    },
    true,
  );
  // After Critiqs's own fields have handled them, the person's edit events go no further than Critiqs's root,
  // and an edit a field cancelled (and made itself, if at all) leaves nothing announced.
  shadow.addEventListener("beforeinput", (event) => {
    event.stopPropagation();
    if (event.defaultPrevented) announced = null;
  });
  shadow.addEventListener("textInput", (event) => event.stopPropagation());

  shadow.addEventListener(
    "input",
    (event) => {
      const target = event.target;
      if (!(event instanceof InputEvent) || !editable(target)) return;
      const expected = announced;
      if (event.isTrusted && expected !== null && isTheAnnounced(expected, target, event)) {
        announced = null;
        return;
      }
      // The person's drop: moving text within the field removes it from where it was, then puts it where dropped.
      if (event.isTrusted && dropped === target && (event.inputType === "insertFromDrop" || event.inputType === "deleteByDrag")) {
        if (event.inputType === "insertFromDrop") dropped = null;
        return;
      }
      // Nobody typed this: Critiqs never hears of it. The field shows what the person's announced edit makes of it,
      // where that can be worked out, so their own key still lands; otherwise what it held, with the caret where it was.
      event.stopImmediatePropagation();
      if (expected?.target === target && expected.result !== null && plainText(target)) return showText(target, expected.result);
      const before = expected?.target === target ? expected.before : kept.get(target);
      if (before !== undefined) restore(target, before, expected?.target === target ? expected.range : null);
    },
    true,
  );
  // After Critiqs's own field has handled the person's edit, that is what the field holds; the event stays in the root.
  shadow.addEventListener("input", (event) => {
    event.stopPropagation();
    if (event.isTrusted) keep(event.target);
  });
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLElement;
/** A field's content: its markup or value (to put back) and its text (to compare). */
interface Snapshot {
  content: string;
  text: string;
}
/** Where an edit applies in the field's text, as offsets. */
type Span = [number, number];
interface Announced {
  target: EventTarget;
  inputType: string;
  data: string | null;
  before: Snapshot;
  range: Span | null;
  /** What the field's text must be after the edit, or a test of it; null where it can't be worked out. */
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
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

function snapshot(field: Field): Snapshot {
  if (isTextControl(field)) return { content: field.value, text: field.value };
  return { content: field.innerHTML, text: field.textContent ?? "" };
}

function isTheAnnounced(expected: Announced, target: EventTarget, event: InputEvent): boolean {
  if (expected.target !== target || expected.inputType !== event.inputType) return false;
  if (expected.data !== null && event.data !== expected.data) return false;
  return expected.expected === null || expected.expected(snapshot(target as Field).text);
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
    const target = event.getTargetRanges()[0];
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
 * What a typed or deleted edit makes of the field's text, as a test: typing
 * puts its text in place of the span; a deletion removes one stretch that
 * holds the span, ending at it (backward) or starting at it (forward). Other
 * edits (paste, drop, composition, spelling, undo) are matched by kind and
 * text only.
 */
function expectedText(event: InputEvent, before: string, range: Span | null): ((text: string) => boolean) | null {
  const type = event.inputType;
  if (range === null) return null;
  const [start, end] = range;
  const head = before.slice(0, start);
  const tail = before.slice(end);
  if (type === "insertText" && event.data !== null) return (text) => text === head + event.data + tail;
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
function resultOf(event: InputEvent, before: string, range: Span | null): { text: string; caret: number } | null {
  if (range === null) return null;
  const [start, end] = range;
  const head = before.slice(0, start);
  const tail = before.slice(end);
  const type = event.inputType;
  if (type === "insertText" && event.data !== null) return { text: head + event.data + tail, caret: start + event.data.length };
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
