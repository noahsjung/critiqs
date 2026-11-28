/**
 * Edits no person made, put back. The page's own scripts can edit whichever
 * of Critiqs's fields has focus, with `document.execCommand("insertText")`,
 * `"delete"` and the like, and Chrome marks the resulting `input` event as
 * trusted. But such an edit never comes with a `beforeinput` event, while
 * every edit a person makes does (typing, deleting, pasting, dropping, a
 * composed character, a spelling fix), and a page can't make a trusted one.
 * So an edit inside Critiqs's root with no trusted `beforeinput` before it is
 * put back as it was, before Critiqs's own fields hear of it.
 *
 * Chrome's autofill fills fields with a plain `input` event, not an edit, so
 * it isn't put back.
 */
export function guardEdits(shadow: ShadowRoot): void {
  /** Each field's content as the person last left it. */
  const kept = new WeakMap<Element, string>();
  /** The edit the person's own `beforeinput` announced, still to come. */
  let announced: { target: EventTarget; inputType: string } | null = null;

  const keep = (target: EventTarget | null) => {
    if (editable(target)) kept.set(target, contentOf(target));
  };
  // Before anything a person does to a field, its content is theirs.
  for (const type of ["focusin", "keydown", "pointerdown", "compositionend"] as const) {
    shadow.addEventListener(
      type,
      (event) => {
        if (!event.isTrusted) return;
        if (type === "keydown" || type === "pointerdown") announced = null;
        keep(event.target);
      },
      true,
    );
  }
  shadow.addEventListener(
    "beforeinput",
    (event) => {
      if (event.isTrusted) announced = { target: event.target!, inputType: (event as InputEvent).inputType };
    },
    true,
  );
  // A field that handles the edit itself (and cancels it) gets no input event: the announcement lapses.
  shadow.addEventListener("beforeinput", (event) => {
    if (event.defaultPrevented) announced = null;
  });
  shadow.addEventListener(
    "input",
    (event) => {
      const target = event.target;
      if (!(event instanceof InputEvent) || !editable(target)) return;
      const expected = announced;
      announced = null;
      if (event.isTrusted && expected !== null && expected.target === target && expected.inputType === event.inputType) return;
      // Nobody typed this: Critiqs never hears of it, and the field shows what it held.
      event.stopImmediatePropagation();
      const before = kept.get(target);
      if (before !== undefined) restore(target, before);
    },
    true,
  );
  // After Critiqs's own field has handled the person's edit, that is what the field holds.
  shadow.addEventListener("input", (event) => {
    if (event.isTrusted) keep(event.target);
  });
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

function editable(target: EventTarget | null): target is Field {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);
}

function contentOf(field: Field): string {
  return field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : field.innerHTML;
}

/** Puts a field's content back, with the caret at its end. */
function restore(field: Field, content: string) {
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    field.value = content;
    try {
      field.setSelectionRange(content.length, content.length);
    } catch {
      // Some input types have no caret, such as email in some browsers.
    }
    return;
  }
  field.innerHTML = content;
  document.getSelection()?.collapse(field, field.childNodes.length);
}
