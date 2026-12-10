import { HOST_TAG, PLAIN_HOST_ATTRIBUTE } from "./constants.ts";
import { STYLES } from "./styles.ts";

// Critiqs's own element and its shadow root, with Critiqs's styles. Kept apart
// from the panel (`connect.tsx`), so a page that draws only a small part of
// Critiqs, such as the browser extension's sign-in page, doesn't bundle it.

/**
 * Critiqs's styles as a constructed stylesheet, which a page's Content
 * Security Policy doesn't block the way it blocks a <style> element without
 * the page's nonce; a <style> element where constructed stylesheets aren't
 * supported.
 */
function adoptStyles(shadow: ShadowRoot) {
  // Where they aren't supported, setting adoptedStyleSheets throws nothing and styles nothing.
  if ("adoptedStyleSheets" in ShadowRoot.prototype && "replaceSync" in CSSStyleSheet.prototype) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    shadow.adoptedStyleSheets = [sheet];
    return;
  }
  const style = document.createElement("style");
  style.textContent = STYLES;
  shadow.prepend(style);
}

/**
 * Critiqs's element in `parent`, with a shadow root holding Critiqs's styles
 * and an empty container to render into. The root is open unless `mode` says
 * closed, as the browser extension draws it, so the page's code can't open it;
 * either way it is returned, for everything that draws into it.
 */
// Composed UI events that must stay inside Critiqs's shadow root once Critiqs's
// React roots have handled them: keys must not trigger prototype shortcuts, and
// pointer, mouse, and focus transitions must not bubble out to host document or
// window outside-click / focusout listeners and dismiss open host popovers.
const CONTAINED_EVENTS = [
  "keydown",
  "keyup",
  "keypress",
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "contextmenu",
  "focusin",
  "focusout",
] as const;

export function attachHost(parent: Element, { mode = "open", plain = false }: { mode?: ShadowRootMode; plain?: boolean } = {}): { host: HTMLElement; shadow: ShadowRoot; container: HTMLElement } {
  // `plain`: a `div`, marked, rather than Critiqs's own element, which a page could define itself and so reach the root.
  const host = document.createElement(plain ? "div" : HOST_TAG);
  if (plain) host.setAttribute(PLAIN_HOST_ATTRIBUTE, "");
  // Inline and important, so page rules such as `* { font-family: … }` cannot
  // style the host element and be inherited into Critiqs.
  host.style.setProperty("all", "initial", "important");
  // Turbo 8's morph refresh removes elements the server's new page lacks; it
  // leaves permanent ones. (Without an id, the mark does nothing on visits.)
  host.setAttribute("data-turbo-permanent", "");
  // A closed root is attached before the element joins the page, so no page script sees the element without it.
  const early = mode === "closed" ? host.attachShadow({ mode }) : null;
  parent.appendChild(host);
  const shadow = early ?? host.attachShadow({ mode });
  const container = document.createElement("div");
  shadow.append(container);
  adoptStyles(shadow);
  const contain = (event: Event) => event.stopPropagation();
  for (const type of CONTAINED_EVENTS) shadow.addEventListener(type, contain);
  return { host, shadow, container };
}

