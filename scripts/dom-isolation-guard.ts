// Preloaded by the test setup of every workspace whose tests render into Happy DOM.
//
// Happy DOM registers one shared window/document per worker context. Without an
// explicit reset between tests, mutations to window.location/history,
// document.title, document.referrer, document.cookie, localStorage,
// sessionStorage, or document.body leak across tests (and across files when a
// workspace runs without `--isolate`).
import { afterEach, beforeAll } from "bun:test";

interface HappyDomWindow extends Window {
  happyDOM?: {
    setURL?(url: string): void;
    browserContext?: {
      cookieContainer?: {
        clearCookies?(): void;
      };
    };
  };
}

interface DomBaseline {
  initialUrl: string;
  replaceState: History["replaceState"];
  pushState: History["pushState"];
  referrerDescriptor: PropertyDescriptor | undefined;
  localStorageDescriptor: PropertyDescriptor | undefined;
  sessionStorageDescriptor: PropertyDescriptor | undefined;
}

let baseline: DomBaseline | null = null;
let preserveAcrossTests = false;

/**
 * Opts one isolated test file out of per-test DOM resets when its tests
 * intentionally model one continuous browser visit in order (for example
 * `packages/astro/test/client.test.ts`). Requires `--isolate` so state never
 * escapes the file.
 */
export function preserveDomBetweenTests(): void {
  preserveAcrossTests = true;
}

/** Captures the freshly registered Happy DOM baseline once per worker context. */
export function captureDomBaseline(): DomBaseline | null {
  if (baseline !== null) return baseline;
  const scope = globalThis as { window?: HappyDomWindow; document?: Document };
  if (scope.window === undefined || scope.document === undefined) return null;
  baseline = {
    initialUrl: scope.window.location.href,
    replaceState: scope.window.history.replaceState,
    pushState: scope.window.history.pushState,
    referrerDescriptor: Object.getOwnPropertyDescriptor(scope.document, "referrer"),
    localStorageDescriptor: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
    sessionStorageDescriptor: Object.getOwnPropertyDescriptor(globalThis, "sessionStorage"),
  };
  return baseline;
}

function restoreDescriptor(target: object, key: PropertyKey, descriptor: PropertyDescriptor | undefined): void {
  const current = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor === undefined) {
    if (current !== undefined && current.configurable) {
      Reflect.deleteProperty(target, key);
    }
    return;
  }
  if (
    current !== undefined &&
    current.configurable &&
    (current.value !== descriptor.value || current.get !== descriptor.get || current.set !== descriptor.set)
  ) {
    Object.defineProperty(target, key, descriptor);
  }
}

function clearCookies(win: HappyDomWindow, doc: Document): void {
  win.happyDOM?.browserContext?.cookieContainer?.clearCookies?.();
  if (!doc.cookie) return;
  for (const entry of doc.cookie.split(";")) {
    const eq = entry.indexOf("=");
    const name = (eq >= 0 ? entry.slice(0, eq) : entry).trim();
    if (name) {
      doc.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
    }
  }
}

/** Resets shared Happy DOM browser globals back to their freshly registered baseline. */
export function resetDomState(): void {
  const state = captureDomBaseline();
  if (state === null) return;
  const win = globalThis.window as HappyDomWindow;
  const doc = globalThis.document;

  if (win.history.replaceState !== state.replaceState) {
    win.history.replaceState = state.replaceState;
  }
  if (win.history.pushState !== state.pushState) {
    win.history.pushState = state.pushState;
  }

  restoreDescriptor(globalThis, "localStorage", state.localStorageDescriptor);
  restoreDescriptor(globalThis, "sessionStorage", state.sessionStorageDescriptor);
  try {
    win.localStorage?.clear();
  } catch {
    // Ignore storage implementations that refuse access in the current origin.
  }
  try {
    win.sessionStorage?.clear();
  } catch {
    // Ignore storage implementations that refuse access in the current origin.
  }

  clearCookies(win, doc);

  if (typeof win.happyDOM?.setURL === "function") {
    win.happyDOM.setURL(state.initialUrl);
  }
  try {
    win.history.replaceState(null, "", state.initialUrl);
  } catch {
    // Ignore when the configured initial URL disallows replaceState.
  }

  doc.title = "";
  restoreDescriptor(doc, "referrer", state.referrerDescriptor);
  if (doc.body !== null) {
    doc.body.innerHTML = "";
  }
}

beforeAll(() => {
  captureDomBaseline();
});

afterEach(() => {
  if (!preserveAcrossTests) {
    resetDomState();
  }
});
