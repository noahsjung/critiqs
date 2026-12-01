import { applyEdits, cleanPageCopy, MOCKUP_STYLE_ATTRIBUTE, type MockupEdit, parsePageCopy, prioritizeMockupSheet, prioritizeMockupStyles, type SkippedEdit } from "@critiqs/core";
import { SCROLL_ATTRIBUTE } from "./freeze.ts";

/** Longest wait for the copy's images and stylesheets before scrolling it anyway. */
const LOAD_TIMEOUT_MS = 10_000;

/**
 * Shows a page copy with a version's changes in `iframe`, where nothing in the
 * copy can run: the frame is sandboxed without scripts, and the copy is
 * cleaned of scripts, frames, and anything that navigates first
 * (`cleanPageCopy`), whoever made it, into HTML that the frame parses back
 * into exactly the cleaned document. The changes are applied before the copy
 * loads, so the unchanged copy never flashes. The frame stays scrolled where
 * it was unless `scrollY` is given. Resolves once the copy's document is in
 * the frame and has loaded, or 10 seconds after it arrived.
 */
export async function renderSnapshot(
  iframe: HTMLIFrameElement,
  html: string,
  edits: readonly MockupEdit[],
  scrollY?: number,
): Promise<{ skipped: SkippedEdit[] }> {
  // A parsed document has no window, so nothing in it loads or runs; it's parsed outside this window (see `parsePageCopy`).
  const doc = parsePageCopy(html);
  const { skipped } = applyEdits(doc, edits);
  const cleaned = cleanPageCopy(doc, null);
  const top = scrollY ?? iframe.contentWindow?.scrollY ?? 0;

  iframe.setAttribute("sandbox", "allow-same-origin");
  // Past the timeout, the copy counts as shown only once its own document has replaced this one, so what the
  // caller then guards (Mockup mode stops clicks in it) is the document in the frame.
  const before = iframe.contentDocument;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => iframe.contentDocument !== before && resolve(), LOAD_TIMEOUT_MS);
    iframe.addEventListener("load", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
    iframe.srcdoc = cleaned;
  });

  const shown = iframe.contentDocument;
  if (shown !== null) {
    prioritizeMockupStyles(shown);
    applyRefusedStyles(shown);
    for (const element of Array.from(shown.querySelectorAll(`[${SCROLL_ATTRIBUTE}]`))) {
      const [left = 0, scrollTop = 0] = (element.getAttribute(SCROLL_ATTRIBUTE) ?? "").split(",").map(Number);
      element.scrollTo(left, scrollTop);
    }
    shown.defaultView?.scrollTo(0, top);
  }
  return { skipped };
}

/**
 * Applies the copy's styles that the page's Content-Security-Policy refused.
 * A `srcdoc` copy takes the page's policy, and a strict `style-src` refuses
 * its <style> elements (their `sheet` stays null) and its style attributes
 * (their declarations stay empty). Constructed stylesheets and declarations
 * set through the CSS object model aren't governed by it. Only what was
 * refused moves, each refused <style> into a stylesheet adopted by its own
 * root, in order and with its media, so a copy the policy let through stays
 * exactly as it was.
 */
function applyRefusedStyles(doc: Document): void {
  const view = doc.defaultView;
  if (view === null || !("replaceSync" in view.CSSStyleSheet.prototype)) return;
  for (const root of [doc, ...shadowRoots(doc)]) {
    const refused = Array.from(root.querySelectorAll("style")).filter((style) => style.sheet === null);
    if (refused.length > 0) {
      const sheets = refused.map((style) => {
        const sheet = new view.CSSStyleSheet({ media: style.media });
        sheet.replaceSync(style.textContent ?? "");
        // A version's changes win over the page's own rules, as they do when the policy allows them.
        if (style.hasAttribute(MOCKUP_STYLE_ATTRIBUTE)) prioritizeMockupSheet(sheet);
        return sheet;
      });
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, ...sheets];
      for (const style of refused) style.remove();
    }
    for (const element of Array.from(root.querySelectorAll("[style]"))) {
      if (!(element instanceof view.HTMLElement || element instanceof view.SVGElement)) continue;
      const declared = element.getAttribute("style") ?? "";
      if (element.style.length === 0 && declared.trim() !== "") element.style.cssText = declared;
    }
  }
}

/** The open shadow roots in the copy, such as those its frozen web components declare, at any depth. */
function shadowRoots(doc: Document): ShadowRoot[] {
  const found: ShadowRoot[] = [];
  const visit = (scope: ParentNode) => {
    for (const element of Array.from(scope.querySelectorAll("*"))) {
      if (element.shadowRoot === null) continue;
      found.push(element.shadowRoot);
      visit(element.shadowRoot);
    }
  };
  visit(doc);
  return found;
}
