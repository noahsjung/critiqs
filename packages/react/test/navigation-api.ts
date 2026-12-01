/**
 * The browser's Navigation API, which happy-dom lacks, as Chrome runs it for
 * a page's own address changes: `navigation` fires `currententrychange` inside
 * `history.pushState` and `replaceState`, before they return. Start it before
 * the page layer, which looks for `navigation` when it starts. Returns a
 * function that removes it.
 */
export function withNavigationApi(): () => void {
  const navigation = new EventTarget();
  const { history } = window;
  const { pushState, replaceState } = history;
  const changing =
    (method: History["pushState"]) =>
    (...args: Parameters<History["pushState"]>) => {
      method.apply(history, args);
      navigation.dispatchEvent(new Event("currententrychange"));
    };
  Object.defineProperty(history, "pushState", { configurable: true, writable: true, value: changing(pushState) });
  Object.defineProperty(history, "replaceState", { configurable: true, writable: true, value: changing(replaceState) });
  Object.defineProperty(window, "navigation", { configurable: true, value: navigation });
  return () => {
    delete (history as Partial<History>).pushState;
    delete (history as Partial<History>).replaceState;
    delete (window as { navigation?: unknown }).navigation;
  };
}
