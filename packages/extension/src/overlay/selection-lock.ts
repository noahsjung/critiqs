/**
 * Critiqs's text can't be selected, so a page's script can't select it to
 * read it (`window.find`, then extending the selection). The one exception is
 * a message's own text in a thread, while the person selects it:
 *
 * - A press never unlocks anything, so a plain click leaves nothing for a page
 *   to read, even in its own listeners for that press.
 * - When Critiqs sees the person drag across a message (a trusted press on
 *   its text, then the pointer moving with the button down), double- or
 *   triple-click it, or click in it and then Shift+click in it, Critiqs
 *   unlocks that one message's text and makes the selection itself: from
 *   where the press began to where the pointer is, the word, the whole
 *   message, or from the click to the Shift+click. A Shift+click also extends
 *   a selection the person holds. A plain click only tells Critiqs where it
 *   landed.
 * - That stays only while Critiqs, on its own timer, keeps finding the
 *   person's selection: not collapsed, starting where Critiqs started it, in
 *   that message, Critiqs still holding focus in the page, the tab shown. On
 *   the first check that finds otherwise, the text locks again and any
 *   selection in Critiqs is cleared. An event that didn't arrive (a page can
 *   stop any) can only make it lock sooner or never unlock.
 *
 * Nothing else is ever selectable: not the sidebar, "Who has access",
 * dialogs or the toolbar. Fields stay selectable for typing, and a note
 * Critiqs marks for copying (`data-xt-copyable`) stays selectable. The rules
 * are a `<style>` element inside Critiqs's root, which goes wherever the root
 * goes (adopted style sheets belong to one document), and they also keep
 * Critiqs out of printing.
 */
export interface SelectionLock {
  /** Locks again and clears any selection inside Critiqs. */
  lock(): void;
  /** Removes its listeners and timers. */
  stop(): void;
}

/** Marks the one message whose text the person is selecting. */
const SELECTABLE = "data-xt-selectable";
/** Marks a note Critiqs leaves selectable, such as the text the person hadn't sent when Critiqs left. */
export const COPYABLE = "data-xt-copyable";

const RULES = `* { -webkit-user-select: none !important; user-select: none !important; }
input, textarea, [contenteditable], [contenteditable] *, [${SELECTABLE}], [${SELECTABLE}] *, [${COPYABLE}], [${COPYABLE}] * { -webkit-user-select: text !important; user-select: text !important; }
[${SELECTABLE}], [${SELECTABLE}] * { -webkit-user-drag: none !important; }
@media print { :host { display: none !important; } }`;

/** A message's own text: the only text a person can select. */
const BODIES = ".thread-window .message .body";
/** Controls inside a message, which a press never selects from. */
const INTERACTIVE = "button, a, input, textarea, select, label, [role=button], [role=menuitem], [contenteditable]";

/** How far the pointer moves with the button down before a press is a drag. */
const DRAG_PX = 4;
/** A press Critiqs hears nothing more of for this long ends: it stops following it. */
const PRESS_MS = 1500;
/** How often Critiqs checks, besides each animation frame, while a message is unlocked or a press is under way. */
const CHECK_MS = 100;

type Point = [Node, number];

export function lockSelection(shadow: ShadowRoot, document: Document): SelectionLock {
  const style = document.createElement("style");
  style.textContent = RULES;
  shadow.prepend(style);
  /** The message unlocked for the person's selection. */
  let body: Element | null = null;
  /** Where Critiqs started the person's selection. */
  let anchor: Point | null = null;
  /** The person's press on a message's text, seen by Critiqs. */
  let press: { body: Element; x: number; y: number; dragging: boolean; from?: Point; seen: number } | null = null;
  /** Where the person's last plain click in a message's text landed: a Shift+click in it selects from there. */
  let clicked: { body: Element; x: number; y: number } | null = null;
  let frame = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const selection = (): Selection | null => (shadow as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.() ?? document.getSelection();
  const inside = (node: Node | null) => node !== null && shadow.contains(node);
  const bodyOf = (target: EventTarget | null | undefined): Element | null => {
    const element = target instanceof Element ? target : target instanceof Text ? target.parentElement : null;
    if (element === null || element.closest(INTERACTIVE) !== null) return null;
    return element.closest(BODIES);
  };

  const lock = () => {
    if (body !== null) body.removeAttribute(SELECTABLE);
    body = null;
    anchor = null;
    // A selection inside Critiqs goes, whoever made it.
    const now = selection();
    if (now !== null && now.rangeCount > 0 && (inside(now.anchorNode) || inside(now.focusNode))) document.getSelection()?.removeAllRanges();
    if (press === null) idle();
  };
  const unlock = (next: Element) => {
    if (body !== next) {
      body?.removeAttribute(SELECTABLE);
      body = next;
      body.setAttribute(SELECTABLE, "");
    }
    watch();
  };

  /** Selects from one point to another, and keeps where the selection starts as the browser holds it. */
  const select = (from: Point, to: Point) => {
    document.getSelection()?.setBaseAndExtent(from[0], from[1], to[0], to[1]);
    const now = selection();
    anchor = now === null || now.anchorNode === null ? null : [now.anchorNode, now.anchorOffset];
  };

  /** Where in the message a point is: the text position under it, or the message's start or end. */
  const pointIn = (message: Element, x: number, y: number): Point => {
    const found = caretAt(x, y, shadow, document);
    if (found !== null && message.contains(found[0])) return found;
    const rect = message.getBoundingClientRect();
    return y < rect.top || (y <= rect.bottom && x < rect.left) ? startOf(message) : endOf(message);
  };

  // The checks on Critiqs's own schedule: each animation frame and every 100 ms, while there is anything to check.
  const tick = () => {
    // A press Critiqs no longer hears of (its mouseup or moves stopped by a page, or the person holding still) ends.
    if (press !== null && performance.now() - press.seen > PRESS_MS) press = null;
    if (body === null) {
      if (press === null) idle();
      return;
    }
    if (press?.dragging) return;
    const now = selection();
    const host = shadow.host as HTMLElement;
    const held =
      now !== null &&
      now.rangeCount > 0 &&
      !now.isCollapsed &&
      anchor !== null &&
      now.anchorNode === anchor[0] &&
      now.anchorOffset === anchor[1] &&
      body.contains(now.focusNode) &&
      !document.hidden &&
      host.isConnected &&
      (!document.hasFocus() || document.activeElement === host);
    if (!held) lock();
  };
  const onFrame = () => {
    frame = 0;
    tick();
    if (timer !== null) frame = requestAnimationFrame(onFrame);
  };
  const watch = () => {
    if (timer === null) timer = setInterval(tick, CHECK_MS);
    if (frame === 0) frame = requestAnimationFrame(onFrame);
  };
  function idle() {
    if (timer !== null) clearInterval(timer);
    timer = null;
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
  }

  const onDown = (event: MouseEvent) => {
    if (!event.isTrusted || event.button !== 0) return;
    const target = event.composedPath()[0];
    const message = bodyOf(target);
    // Shift with a press in the message being selected extends it; any other press starts over.
    if (event.shiftKey && message !== null && message === body) return;
    lock();
    if (message === null || !(target instanceof Node)) return;
    press = { body: message, x: event.clientX, y: event.clientY, dragging: false, seen: performance.now() };
    watch();
  };
  const onMove = (event: MouseEvent) => {
    if (press === null || !event.isTrusted) return;
    if ((event.buttons & 1) === 0) {
      press = null;
      return;
    }
    press.seen = performance.now();
    if (!press.dragging) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_PX) return;
      press.dragging = true;
      unlock(press.body);
      press.from = pointIn(press.body, press.x, press.y);
    }
    select(press.from!, pointIn(press.body, event.clientX, event.clientY));
  };
  const onUp = (event: MouseEvent) => {
    if (event.isTrusted && event.button === 0) press = null;
  };
  const onClick = (event: MouseEvent) => {
    if (!event.isTrusted || event.button !== 0) return;
    const message = bodyOf(event.composedPath()[0]);
    if (message === null) {
      clicked = null;
      return;
    }
    if (event.detail >= 3) {
      unlock(message);
      select(startOf(message), endOf(message));
    } else if (event.detail === 2) {
      unlock(message);
      const [start, end] = wordAt(pointIn(message, event.clientX, event.clientY));
      select(start, end);
    } else if (event.shiftKey && message === body && anchor !== null) {
      select(anchor, pointIn(message, event.clientX, event.clientY));
    } else if (event.shiftKey && clicked?.body === message) {
      // A click, then a Shift+click, in one message: Critiqs selects from the first to the second itself.
      unlock(message);
      select(pointIn(message, clicked.x, clicked.y), pointIn(message, event.clientX, event.clientY));
    } else if (!event.shiftKey) {
      // A plain click unlocks nothing; Critiqs only remembers where it landed.
      clicked = { body: message, x: event.clientX, y: event.clientY };
    }
  };
  // The selection Critiqs makes under the pointer would otherwise be dragged as text on the next move.
  const onDragStart = (event: DragEvent) => {
    if (press?.dragging || (body !== null && body.contains(event.composedPath()[0] as Node))) event.preventDefault();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.isTrusted && event.key === "Escape" && body !== null) lock();
  };
  const onDownOutside = (event: PointerEvent) => {
    if (!event.isTrusted || event.composedPath().includes(shadow.host)) return;
    clicked = null;
    if (body !== null) lock();
  };

  shadow.addEventListener("mousedown", onDown as EventListener, true);
  shadow.addEventListener("mousemove", onMove as EventListener, true);
  shadow.addEventListener("mouseup", onUp as EventListener, true);
  shadow.addEventListener("click", onClick as EventListener, true);
  shadow.addEventListener("keydown", onKey as EventListener, true);
  shadow.addEventListener("dragstart", onDragStart as EventListener, true);
  window.addEventListener("pointerdown", onDownOutside, true);

  return {
    lock,
    stop() {
      idle();
      shadow.removeEventListener("mousedown", onDown as EventListener, true);
      shadow.removeEventListener("mousemove", onMove as EventListener, true);
      shadow.removeEventListener("mouseup", onUp as EventListener, true);
      shadow.removeEventListener("click", onClick as EventListener, true);
      shadow.removeEventListener("keydown", onKey as EventListener, true);
      shadow.removeEventListener("dragstart", onDragStart as EventListener, true);
      window.removeEventListener("pointerdown", onDownOutside, true);
    },
  };
}

/** The text position under a point, inside Critiqs's root. */
function caretAt(x: number, y: number, shadow: ShadowRoot, document: Document): Point | null {
  const withRoots = document as Document & { caretPositionFromPoint?: (x: number, y: number, options?: { shadowRoots?: ShadowRoot[] }) => { offsetNode: Node; offset: number } | null };
  try {
    const found = withRoots.caretPositionFromPoint?.(x, y, { shadowRoots: [shadow] }) ?? null;
    if (found !== null && shadow.contains(found.offsetNode)) return [found.offsetNode, found.offset];
  } catch {
    // Older Chrome: measured below.
  }
  // The nearest character, measured: each text node's characters under the point's line.
  let best: { point: Point; distance: number } | null = null;
  const walker = document.createTreeWalker(shadow, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    for (let offset = 0; offset <= length; offset++) {
      range.setStart(node, Math.min(offset, length));
      range.setEnd(node, Math.min(offset + 1, length));
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;
      const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
      const dx = Math.abs(x - (rect.left + rect.width / 2));
      const distance = dy * 1000 + dx;
      if (best === null || distance < best.distance) best = { point: [node, x > rect.left + rect.width / 2 ? Math.min(offset + 1, length) : offset], distance };
    }
  }
  return best?.point ?? null;
}

function startOf(element: Element): Point {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const first = walker.nextNode();
  return first === null ? [element, 0] : [first, 0];
}

function endOf(element: Element): Point {
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let last: Node | null = null;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) last = node;
  return last === null ? [element, element.childNodes.length] : [last, last.textContent?.length ?? 0];
}

const words = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "word" }) : null;

/** The word around a text position, as a double click selects it. */
function wordAt([node, offset]: Point): [Point, Point] {
  const text = node.nodeType === Node.TEXT_NODE ? (node.textContent ?? "") : "";
  if (text === "" || words === null) return [[node, offset], [node, offset]];
  for (const part of words.segment(text)) {
    const end = part.index + part.segment.length;
    if (offset >= part.index && offset <= end && (offset < end || end === text.length)) return [[node, part.index], [node, end]];
  }
  return [[node, offset], [node, offset]];
}
