import { useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { within, withoutCritiqs } from "../../../../packages/extension/src/overlay/conceal.ts";
import { type EditGuard, guardEdits } from "../../../../packages/extension/src/overlay/edits.ts";
import { lockSelection, type SelectionLock } from "../../../../packages/extension/src/overlay/selection-lock.ts";
import { OVERLAY_STYLES } from "../../../../packages/extension/src/overlay/styles.ts";
import { Connect } from "../../../../packages/react/src/connect.tsx";
import { HOST_TAG } from "../../../../packages/react/src/constants.ts";
import { type Deployment, resolveDeployment, siteUrlOf } from "../../../../packages/react/src/deployment.ts";
import { attachHost } from "../../../../packages/react/src/host-element.ts";
import { CritiqsRootContext } from "../../../../packages/react/src/root.ts";
import type { DesktopPreviewApi } from "../shared/ipc.ts";
import type { ActivePreviewTarget, DesktopAuthState, LocalFetchRequest, LocalFetchResponse, OverlayStatus } from "../shared/types.ts";
import { DesktopOverlaySession } from "./desktop-session.ts";

const ELEMENT_TAG = "critiqs-app";
const CAPTURE_MS = 5_000;

const DESKTOP_PILL_STYLES = `
.critiqs-desktop-pill {
  position: fixed;
  left: 50%;
  bottom: 16px;
  transform: translateX(-50%);
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
  font: 12px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  pointer-events: auto;
}
`;

const GUARDED = [
  "click",
  "dblclick",
  "auxclick",
  "contextmenu",
  "pointerdown",
  "pointerup",
  "pointermove",
  "mousedown",
  "mouseup",
  "mousemove",
  "keydown",
  "keyup",
  "keypress",
  "beforeinput",
  "input",
  "change",
  "submit",
  "paste",
  "cut",
  "drop",
  "dragstart",
  "dragover",
  "focus",
  "focusin",
  "compositionstart",
  "compositionend",
] as const;

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

interface Store<T> {
  get(): T;
  subscribe(listener: () => void): () => void;
  set(next: T): void;
}

function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Detects whether the page already embeds Critiqs via `<critiqs-app>` or a foreign `<critiqs-root>`. */
export function installedCritiqs(root: ParentNode, own: ReadonlySet<Element>): boolean {
  if (root.querySelector(ELEMENT_TAG) !== null) return true;
  return Array.from(root.querySelectorAll(HOST_TAG)).some((host) => !own.has(host));
}

function bringsCritiqs(nodes: Iterable<Node>, own: ReadonlySet<Element>): boolean {
  for (const node of nodes) {
    if (!(node instanceof Element)) continue;
    if (node.localName === ELEMENT_TAG || (node.localName === HOST_TAG && !own.has(node))) return true;
    if (node.firstElementChild !== null && installedCritiqs(node, own)) return true;
  }
  return false;
}

function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  if (base64.length === 0) return new Uint8Array(new ArrayBuffer(0));
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = /^data:([^;,]+);base64,(.*)$/.exec(dataUrl);
  if (match === null) return null;
  try {
    return new Blob([decodeBase64(match[2]!)], { type: match[1] });
  } catch {
    return null;
  }
}

/** Creates a `supplyCapture` callback that conceals `host` while capturing real pixels. */
export function createCaptureSupplier(
  host: HTMLElement,
  capturePage: () => Promise<string | null>,
  painted?: () => Promise<void>,
): () => Promise<Blob | null> {
  return async () => {
    const dataUrl = await withoutCritiqs(host, () => within(capturePage(), CAPTURE_MS), painted);
    return dataUrl === null ? null : dataUrlToBlob(dataUrl);
  };
}

function toHeaderRecord(input: RequestInfo | URL, init?: RequestInit): Record<string, string> {
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  if (init?.headers !== undefined) {
    new Headers(init.headers).forEach((value, key) => {
      headers.set(key, value);
    });
  }
  const record: Record<string, string> = {};
  headers.forEach((value, key) => {
    record[key.toLowerCase()] = value;
  });
  return record;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function readRequestBody(
  method: string,
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<{ body: string | null; bodyBase64?: string }> {
  if (method === "GET" || method === "HEAD") return { body: null };
  if (init !== undefined && "body" in init) {
    const raw = init.body;
    if (raw == null) return { body: null };
    if (typeof raw === "string") return { body: raw };
    if (raw instanceof URLSearchParams) return { body: raw.toString() };
    if (raw instanceof Blob) {
      return { body: null, bodyBase64: encodeBase64(new Uint8Array(await raw.arrayBuffer())) };
    }
    if (raw instanceof ArrayBuffer) {
      return { body: null, bodyBase64: encodeBase64(new Uint8Array(raw)) };
    }
    if (ArrayBuffer.isView(raw)) {
      return { body: null, bodyBase64: encodeBase64(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)) };
    }
    throw new TypeError("Unsupported streaming request body over localFetch.");
  }
  if (input instanceof Request && input.body !== null) {
    return { body: null, bodyBase64: encodeBase64(new Uint8Array(await input.clone().arrayBuffer())) };
  }
  return { body: null };
}

/**
 * Intercepts `fetch` calls aimed at `localServerUrl` and routes them through
 * the desktop main process via `localFetch`, passing all other URLs through
 * to `fallbackFetch`.
 */
export function createLocalFetchInterceptor(
  localServerUrl: string,
  localFetch: (request: LocalFetchRequest) => Promise<LocalFetchResponse>,
  fallbackFetch: typeof fetch,
): typeof fetch {
  const base = new URL(localServerUrl);
  const baseOrigin = base.origin;
  const basePath = base.pathname.replace(/\/+$/, "");

  const intercepted = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    let parsed: URL;
    try {
      const originBase = globalThis.location?.href;
      parsed = originBase === undefined ? new URL(rawUrl) : new URL(rawUrl, originBase);
    } catch {
      return await fallbackFetch(input, init);
    }

    const matchesOrigin = parsed.origin === baseOrigin;
    const matchesPath = basePath === "" || parsed.pathname === basePath || parsed.pathname.startsWith(`${basePath}/`);
    if (!matchesOrigin || !matchesPath) {
      return await fallbackFetch(input, init);
    }

    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    // Preserve the full pathname (e.g. `/critiqs/api/threads`) so local-sqlite-server's strict `/critiqs/` validator matches directly.
    const pathAndQuery = `${parsed.pathname}${parsed.search}`;
    const headers = toHeaderRecord(input, init);
    const payload = await readRequestBody(method, input, init);

    const response = await localFetch({ method, pathAndQuery, headers, ...payload });
    const responseBody = NULL_BODY_STATUSES.has(response.status) ? null : decodeBase64(response.bodyBase64);
    return new Response(responseBody, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };

  return intercepted as typeof fetch;
}

function adoptOverlayStyles(shadow: ShadowRoot, css: string): void {
  if ("adoptedStyleSheets" in ShadowRoot.prototype && "replaceSync" in CSSStyleSheet.prototype) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
    return;
  }
  const style = shadow.ownerDocument.createElement("style");
  style.textContent = css;
  shadow.append(style);
}

/**
 * Resolves deployment metadata from a local SQLite server without bumping
 * root-origin ports (`siteUrlOf` increments port for non-Convex root URLs).
 */
async function readLocalSettings(backendUrl: string): Promise<Deployment> {
  const base = backendUrl.replace(/\/+$/, "");
  const parsed = new URL(base);
  const expectedSite = siteUrlOf(base);
  const deployment = await resolveDeployment(
    base,
    ((input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const rewritten =
        parsed.pathname === "/" && raw.startsWith(expectedSite) ? `${base}${raw.slice(expectedSite.length)}` : raw;
      return globalThis.fetch(rewritten, init);
    }) as typeof fetch,
  );
  return parsed.pathname === "/" ? { ...deployment, backendUrl: base, siteUrl: base } : deployment;
}

interface OverlayViewProps {
  targetStore: Store<ActivePreviewTarget>;
  authStore: Store<DesktopAuthState>;
  hiddenStore: Store<boolean>;
  session: DesktopOverlaySession;
  host: HTMLElement;
  shadow: ShadowRoot;
  supplyCapture: () => Promise<Blob | null>;
  onRequestSignIn: () => void;
}

function DesktopOverlayView({
  targetStore,
  authStore,
  hiddenStore,
  session,
  host,
  shadow,
  supplyCapture,
  onRequestSignIn,
}: OverlayViewProps) {
  const target = useSyncExternalStore(targetStore.subscribe, targetStore.get);
  const auth = useSyncExternalStore(authStore.subscribe, authStore.get);
  const hidden = useSyncExternalStore(hiddenStore.subscribe, hiddenStore.get);
  const rootContext = useMemo(() => ({ shadow, trustedEventsOnly: true }), [shadow]);

  useLayoutEffect(() => {
    if (target.mode === "cloud" && auth.status === "signed-in") return;
    if (hidden) host.style.setProperty("display", "none", "important");
    else host.style.removeProperty("display");
  }, [target.mode, auth.status, hidden, host]);

  if (target.mode === "local") {
    return (
      <Connect
        key={`local:${target.localServerUrl}:${target.projectId}`}
        props={{ projectId: target.projectId, backend: target.localServerUrl }}
        host={host}
        shadow={shadow}
        supplyCapture={supplyCapture}
        surface="extension"
        trustedEventsOnly
        hidden={hidden}
        onHiddenChange={(next) => hiddenStore.set(next)}
        readSettings={readLocalSettings}
      />
    );
  }

  if (target.mode === "cloud") {
    if (auth.status !== "signed-in") {
      return (
        <CritiqsRootContext.Provider value={rootContext}>
          <div className="layer">
            <section className="xt-card alone" aria-label="Sign in to Critiqs">
              <h1>Sign in to comment</h1>
              <p className="xt-line">Sign in to your Critiqs account in the desktop app to review this project.</p>
              <div className="ds-actions">
                <button type="button" className="btn primary" onClick={onRequestSignIn}>
                  Sign in
                </button>
              </div>
            </section>
          </div>
        </CritiqsRootContext.Provider>
      );
    }

    return (
      <Connect
        key={`cloud:${target.backendUrl}:${target.projectId}:${auth.reviewer.id}`}
        props={{ projectId: target.projectId, backend: target.backendUrl }}
        host={host}
        shadow={shadow}
        session={session}
        supplyCapture={supplyCapture}
        surface="extension"
        trustedEventsOnly
        hidden={hidden}
        onHiddenChange={(next) => hiddenStore.set(next)}
      />
    );
  }

  return null;
}

export interface DesktopOverlayOptions {
  /** Custom frame waiter for `withoutCritiqs`, useful for deterministic tests. */
  painted?: () => Promise<void>;
}

export interface RunningDesktopOverlay {
  stop(): void;
  toggle(): void;
}

const SIGNED_OUT_DEFAULT: DesktopAuthState = {
  status: "signed-out",
  encryptionAvailable: false,
  error: null,
};

/** Mounts and manages the isolated closed-Shadow-DOM Critiqs overlay inside the preview page. */
export function startDesktopOverlay(
  bridge: DesktopPreviewApi,
  doc: Document,
  options: DesktopOverlayOptions = {},
): RunningDesktopOverlay {
  const own = new Set<Element>();
  const targetStore = createStore<ActivePreviewTarget>({ mode: "none" });
  const authStore = createStore<DesktopAuthState>(SIGNED_OUT_DEFAULT);
  const hiddenStore = createStore(false);

  const session = new DesktopOverlaySession({
    getSession: () => bridge.getSession(),
    getToken: (forceRefresh) => bridge.getToken(forceRefresh),
    signOut: () => bridge.signOut(),
    setDisplayName: (name) => bridge.setDisplayName(name),
    requestSignIn: () => bridge.requestSignIn(),
  });

  let stopped = false;
  let builtInMode = false;
  let root: Root | null = null;
  let host: HTMLElement | null = null;
  let selectionLock: SelectionLock | null = null;
  let editGuard: EditGuard | null = null;
  let observer: MutationObserver | null = null;
  let activeLocalServerUrl: string | null = null;
  let originalFetch: typeof fetch | null = null;
  let activeInterceptor: typeof fetch | null = null;
  let lastReportedStatus: OverlayStatus | null = null;
  let lastReportedError: string | null = null;
  let builtInUnsubscribe: (() => void) | null = null;
  const unsubscribers: (() => void)[] = [];

  const reportStatus = (status: OverlayStatus, error: string | null = null) => {
    if (lastReportedStatus === status && lastReportedError === error) return;
    lastReportedStatus = status;
    lastReportedError = error;
    bridge.reportOverlayStatus(status, error);
  };

  const restoreFetch = () => {
    if (originalFetch !== null && activeInterceptor !== null && globalThis.fetch === activeInterceptor) {
      globalThis.fetch = originalFetch;
    }
    originalFetch = null;
    activeInterceptor = null;
    activeLocalServerUrl = null;
  };

  const ensureLocalFetch = (target: ActivePreviewTarget) => {
    if (target.mode !== "local") {
      restoreFetch();
      return;
    }
    if (activeLocalServerUrl === target.localServerUrl && activeInterceptor !== null) return;
    restoreFetch();
    const baseFetch = globalThis.fetch;
    const interceptor = createLocalFetchInterceptor(
      target.localServerUrl,
      (request) => bridge.localFetch(request),
      baseFetch,
    );
    originalFetch = baseFetch;
    activeInterceptor = interceptor;
    activeLocalServerUrl = target.localServerUrl;
    globalThis.fetch = interceptor;
  };

  const unmountHost = () => {
    selectionLock?.stop();
    selectionLock = null;
    editGuard?.stop();
    editGuard = null;
    root?.unmount();
    root = null;
    if (host !== null) {
      own.delete(host);
      host.remove();
      host = null;
    }
  };

  const ensureMounted = () => {
    if (stopped || root !== null) return;
    try {
      const parent = doc.body ?? doc.documentElement;
      const attached = attachHost(parent, { mode: "closed", plain: true });
      host = attached.host;
      own.add(attached.host);
      adoptOverlayStyles(attached.shadow, `${OVERLAY_STYLES}\n${DESKTOP_PILL_STYLES}`);
      selectionLock = lockSelection(attached.shadow, doc);
      for (const type of GUARDED) {
        attached.shadow.addEventListener(
          type,
          (event) => {
            if (!event.isTrusted) event.stopImmediatePropagation();
          },
          true,
        );
      }
      editGuard = guardEdits(attached.shadow);

      const supplyCapture = createCaptureSupplier(
        attached.host,
        () => bridge.capturePage(),
        options.painted,
      );

      root = createRoot(attached.container);
      root.render(
        <DesktopOverlayView
          targetStore={targetStore}
          authStore={authStore}
          hiddenStore={hiddenStore}
          session={session}
          host={attached.host}
          shadow={attached.shadow}
          supplyCapture={supplyCapture}
          onRequestSignIn={() => void bridge.requestSignIn()}
        />,
      );
    } catch (error) {
      unmountHost();
      reportStatus("error", error instanceof Error ? error.message : String(error));
    }
  };

  const syncStatus = () => {
    if (stopped) return;
    const target = targetStore.get();
    if (target.mode === "none") {
      reportStatus("inactive", null);
      return;
    }
    if (root === null) return;
    reportStatus(hiddenStore.get() ? "hidden" : "active", null);
  };

  const applyTarget = (target: ActivePreviewTarget) => {
    if (stopped || builtInMode) return;
    // PreviewManager resets overlayStatus to "loading" on every target switch, so
    // force a fresh report even when the overlay stays in the same status.
    lastReportedStatus = null;
    lastReportedError = null;
    ensureLocalFetch(target);
    targetStore.set(target);
    if (target.mode === "none") {
      unmountHost();
      reportStatus("inactive", null);
      return;
    }
    ensureMounted();
    syncStatus();
  };

  const applyAuth = (state: DesktopAuthState) => {
    if (stopped || builtInMode) return;
    authStore.set(state);
    session.updateAuthState(state);
  };

  const teardownOverlay = () => {
    observer?.disconnect();
    observer = null;
    while (unsubscribers.length > 0) {
      const unsubscribe = unsubscribers.pop();
      unsubscribe?.();
    }
    restoreFetch();
    unmountHost();
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    builtInUnsubscribe?.();
    builtInUnsubscribe = null;
    teardownOverlay();
  };

  const enterBuiltInMode = () => {
    if (stopped || builtInMode) return;
    builtInMode = true;
    teardownOverlay();
    lastReportedStatus = null;
    lastReportedError = null;
    reportStatus("built-in", null);
    builtInUnsubscribe = bridge.onTargetChanged((target) => {
      if (stopped) return;
      bridge.reportOverlayStatus(target.mode === "none" ? "inactive" : "built-in", null);
    });
  };

  const toggle = () => {
    if (stopped || builtInMode) return;
    hiddenStore.set(!hiddenStore.get());
    syncStatus();
  };

  if (installedCritiqs(doc, own)) {
    enterBuiltInMode();
    return { stop, toggle: () => undefined };
  }

  unsubscribers.push(
    hiddenStore.subscribe(syncStatus),
    bridge.onTargetChanged(applyTarget),
    bridge.onAuthChanged(applyAuth),
    bridge.onToggleOverlay(toggle),
  );

  observer = new MutationObserver((records) => {
    if (records.some((record) => bringsCritiqs(record.addedNodes, own))) {
      enterBuiltInMode();
    }
  });
  observer.observe(doc.documentElement, { childList: true, subtree: true });

  void Promise.all([bridge.getTarget(), bridge.getSession()])
    .then(([target, auth]) => {
      if (stopped || builtInMode) return;
      if (installedCritiqs(doc, own)) {
        enterBuiltInMode();
        return;
      }
      applyAuth(auth);
      applyTarget(target);
    })
    .catch((error) => {
      if (stopped || builtInMode) return;
      reportStatus("error", error instanceof Error ? error.message : String(error));
    });

  return { stop, toggle };
}
