/**
 * Critiqs's text can't be selected, so a page's script can't select it to
 * read it (`window.find`, then extending the selection), except where the
 * person is making or holding a selection of their own:
 *
 * - A press with the person's own pointer on text (not on a button, link or
 *   field), a double or triple click, or a Shift+click makes the part of
 *   Critiqs pressed in (its thread window, sidebar, dialog or card)
 *   selectable, and only that part.
 * - On release, a plain click (no drag, a single click, no Shift) locks
 *   again at once. A selection made by dragging or by a double or triple click
 *   stays selectable and copyable until it collapses, focus moves elsewhere
 *   in the page, the person presses Escape, or presses outside Critiqs; then
 *   it locks again.
 * - Locking clears any selection inside Critiqs, such as one a page's script
 *   made while it was selectable.
 *
 * Fields stay selectable for typing. The rules are a `<style>` element inside
 * Critiqs's root, which goes wherever the root goes (adopted style sheets
 * belong to one document), and they also keep Critiqs out of printing.
 */
export interface SelectionLock {
  /** Locks again and clears any selection inside Critiqs. */
  lock(): void;
  /** Everything selectable, such as for the note Critiqs shows as it leaves. */
  unlockAll(): void;
  /** Removes its listeners. */
  stop(): void;
}

/** Marks the one part of Critiqs the person is selecting in. */
const SELECTABLE = "data-xt-selectable";

const RULES = `* { -webkit-user-select: none !important; user-select: none !important; }
input, textarea, [contenteditable], [contenteditable] *, [${SELECTABLE}], [${SELECTABLE}] * { -webkit-user-select: text !important; user-select: text !important; }
@media print { :host { display: none !important; } }`;

/** Controls a press on which never starts a selection of text. */
const INTERACTIVE = "button, a, [role=button], [role=menuitem], [role=menuitemcheckbox], [role=tab], [role=switch], [role=option], select, label, summary, .pin";
/** The parts of Critiqs a selection stays in. */
const PARTS = ".thread-window, aside, [role=dialog], .popover, .xt-card, .xt-toast, .menu, form, .toolbar";

/** How far the pointer moves before a press counts as a drag. */
const DRAG_PX = 4;

export function lockSelection(shadow: ShadowRoot, document: Document): SelectionLock {
  const style = document.createElement("style");
  style.textContent = RULES;
  shadow.prepend(style);
  let part: Element | null = null;
  let press: { x: number; y: number; dragged: boolean; keep: boolean } | null = null;

  const selection = () => (shadow as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.() ?? null;
  const inside = (node: Node | null) => node !== null && shadow.contains(node);
  const lock = () => {
    press = null;
    if (part !== null) part.removeAttribute(SELECTABLE);
    part = null;
    style.textContent = RULES;
    // A selection inside Critiqs goes, whoever made it.
    const now = selection();
    if (now !== null && now.rangeCount > 0 && (inside(now.anchorNode) || inside(now.focusNode))) document.getSelection()?.removeAllRanges();
  };

  const onDown = (event: MouseEvent) => {
    if (!event.isTrusted || event.button !== 0) return;
    const target = event.composedPath()[0];
    if (!(target instanceof Element) && !(target instanceof Text)) return;
    const element = target instanceof Element ? target : target.parentElement;
    if (element === null) return;
    const selecting = event.detail >= 2 || event.shiftKey || element.closest(INTERACTIVE) === null;
    if (!selecting) return lock();
    // Never a wrapper around several parts: outside the known parts, only the element pressed.
    const next = element.closest(PARTS) ?? element;
    if (part !== next) {
      part?.removeAttribute(SELECTABLE);
      part = next;
      part.setAttribute(SELECTABLE, "");
    }
    press = { x: event.clientX, y: event.clientY, dragged: false, keep: event.detail >= 2 || event.shiftKey };
  };
  const onMove = (event: MouseEvent) => {
    if (press !== null && event.isTrusted && !press.dragged && Math.hypot(event.clientX - press.x, event.clientY - press.y) >= DRAG_PX) press.dragged = true;
  };
  const onUp = (event: MouseEvent) => {
    if (!event.isTrusted || press === null) return;
    const kept = press.dragged || press.keep;
    press = null;
    // A plain click leaves nothing selectable.
    if (!kept) return lock();
    const now = selection();
    if (now === null || now.isCollapsed) lock();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.isTrusted && event.key === "Escape" && part !== null) lock();
  };
  const onFocusOut = (event: FocusEvent) => {
    if (part === null || inside(event.relatedTarget as Node | null)) return;
    // Focus moved elsewhere in the page (not the window losing focus, such as to the context menu or another app).
    setTimeout(() => {
      if (part !== null && document.hasFocus() && document.activeElement !== shadow.host) lock();
    }, 0);
  };
  const onSelectionChange = () => {
    if (part === null || press !== null) return;
    const now = selection();
    if (now === null || now.isCollapsed || !(inside(now.anchorNode) && inside(now.focusNode))) lock();
  };
  const onDownOutside = (event: PointerEvent) => {
    const host = shadow.host;
    if (event.isTrusted && part !== null && !event.composedPath().includes(host)) lock();
  };

  shadow.addEventListener("mousedown", onDown as EventListener, true);
  shadow.addEventListener("mousemove", onMove as EventListener, true);
  window.addEventListener("mouseup", onUp, true);
  shadow.addEventListener("keydown", onKey as EventListener, true);
  shadow.addEventListener("focusout", onFocusOut as EventListener, true);
  document.addEventListener("selectionchange", onSelectionChange);
  window.addEventListener("pointerdown", onDownOutside, true);

  return {
    lock,
    unlockAll() {
      style.textContent = RULES.replace(/^\* \{[^}]*\}\n/, "");
    },
    stop() {
      shadow.removeEventListener("mousedown", onDown as EventListener, true);
      shadow.removeEventListener("mousemove", onMove as EventListener, true);
      window.removeEventListener("mouseup", onUp, true);
      shadow.removeEventListener("keydown", onKey as EventListener, true);
      shadow.removeEventListener("focusout", onFocusOut as EventListener, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("pointerdown", onDownOutside, true);
    },
  };
}
