/** Elements with this attribute are covered in captures. */
export const MASK_ATTRIBUTE = "data-critiqs-mask";

/** The element each mounted `<Critiqs />` puts its shadow root on. */
export const HOST_TAG = "critiqs-root";

/**
 * Marks the plain element the browser extension puts its closed shadow root
 * on instead: a page can define a custom element named `critiqs-root` and so
 * reach a root attached to it, but no page can define or upgrade a `div`.
 */
export const PLAIN_HOST_ATTRIBUTE = "data-critiqs-host";

/** Whether an element holds a Critiqs: its own element, or the extension's plain host. */
export function isCritiqsHostElement(element: Element): boolean {
  return element.localName === HOST_TAG || element.hasAttribute(PLAIN_HOST_ATTRIBUTE);
}
