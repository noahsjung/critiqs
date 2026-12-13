import { inReviewFrame } from "../../packages/core/src/index.ts";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../packages/react/src/App.tsx";
import { attachHost } from "../../packages/react/src/host-element.ts";
import { TransportContext } from "../../packages/react/src/transport.ts";
import { DemoBanner } from "./DemoBanner.tsx";
import { exitCommentMode } from "./mode.ts";
import { DEMO_DEFAULT_PAGE_URL, DEMO_PROJECT_ID, DEMO_VERSION } from "./seed.ts";
import { createBrowserBlobStore, DemoStore } from "./store.ts";
import { createDemoSession, createDemoTransport, DEMO_DEPLOYMENT } from "./transport.tsx";

const DEMO_STYLES = `
/* Perch pins cleanly above-right of anchored elements so Thread 1 never covers hero buttons or copy icons. */
.pin:not(.cross-site) {
  margin: -28px 0 0 -26px;
  border-radius: 50% 50% 4px 50%;
  transform-origin: bottom right;
}

/* Sit below the main Critiqs UI layer (2147483000) so menus, dialogs, and thread popovers stay on top. */
.layer.demo-layer {
  z-index: 2147482999;
}

.demo-banner {
  position: fixed;
  left: 50%;
  bottom: 64px;
  transform: translateX(-50%);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  width: max-content;
  max-width: calc(100vw - 24px);
  padding: 5px 8px 5px 12px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: rgb(255 255 255 / 0.94);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  box-shadow: 0 4px 16px rgb(0 0 0 / 0.08), 0 1px 2px rgb(0 0 0 / 0.05);
  color: var(--text);
  font-size: 12px;
  line-height: 16px;
}

.demo-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
}

.demo-copy {
  color: var(--muted);
  min-width: 0;
  overflow-wrap: anywhere;
}

.demo-copy-mobile {
  display: none;
}

.demo-reset-btn {
  flex: none;
  border-radius: 999px;
  font-weight: 600;
  color: var(--text);
}

.demo-dismiss-btn {
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 999px;
}

.demo-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  pointer-events: none;
}

.toasts {
  bottom: 108px;
  left: calc((100vw - var(--critiqs-sidebar-width, 0px)) / 2);
  max-width: calc(100vw - var(--critiqs-sidebar-width, 0px) - 24px);
}

.mode-hint {
  top: 76px;
}

@media (max-width: 767px) {
  .demo-copy-desktop {
    display: none;
  }
  .demo-copy-mobile {
    display: inline;
  }
  .demo-banner {
    padding: 5px 6px 5px 10px;
    gap: 6px;
  }
}
`;

function injectDemoStyles(shadow: ShadowRoot) {
  if ("adoptedStyleSheets" in ShadowRoot.prototype && "replaceSync" in CSSStyleSheet.prototype) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(DEMO_STYLES);
    shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
    return;
  }
  const style = document.createElement("style");
  style.textContent = DEMO_STYLES;
  shadow.prepend(style);
}

function currentPageUrl(): string {
  try {
    return `${window.location.origin}${window.location.pathname}`;
  } catch {
    return DEMO_DEFAULT_PAGE_URL;
  }
}

function DemoRoot({
  store,
  host,
  shadow,
}: {
  store: DemoStore;
  host: HTMLElement;
  shadow: ShadowRoot;
}) {
  const [resetKey, setResetKey] = useState(0);
  const [statusMessage, setStatusMessage] = useState("");
  const session = useMemo(() => createDemoSession(store), [store]);
  const transport = useMemo(
    () =>
      createDemoTransport(store, {
        onThreadCreated: () => {
          if (host.isConnected) exitCommentMode(shadow);
        },
      }),
    [store, host, shadow],
  );
  const version = useSyncExternalStore(store.subscribe, store.getVersion);
  const dirty = store.isDirty();
  void version;

  const handleReset = useCallback(async () => {
    await store.reset();
    try {
      window.localStorage.removeItem("critiqs:sidebar-open");
      window.localStorage.removeItem("critiqs:toolbar-collapsed");
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    setResetKey((k) => k + 1);
    setStatusMessage("");
    setTimeout(() => setStatusMessage("Demo reset to the 4 sample threads."), 40);
  }, [store]);

  const props = useMemo(
    () => ({
      projectId: DEMO_PROJECT_ID,
      version: DEMO_VERSION,
      getContext: () => ({ screen: "/" }),
    }),
    [],
  );

  const accountItems = useMemo(
    () => (dirty ? [{ label: "Reset demo", onSelect: () => void handleReset() }] : []),
    [dirty, handleReset],
  );

  return (
    <TransportContext.Provider value={transport}>
      <DemoBanner store={store} onReset={handleReset} statusMessage={statusMessage} />
      <App
        key={resetKey}
        props={props}
        deployment={DEMO_DEPLOYMENT}
        session={session}
        host={host}
        shadow={shadow}
        accountItems={accountItems}
      />
    </TransportContext.Provider>
  );
}

function mountLandingDemo() {
  if (typeof document === "undefined" || inReviewFrame()) return;
  const globalMark = "__critiqsLandingDemoMounted";
  if ((window as unknown as Record<string, unknown>)[globalMark]) return;
  (window as unknown as Record<string, unknown>)[globalMark] = true;

  // Sidebar always starts collapsed and toolbar visible on every page load.
  try {
    window.localStorage.removeItem("critiqs:sidebar-open");
    window.localStorage.removeItem("critiqs:toolbar-collapsed");
  } catch {
    // Ignore storage failures in restricted contexts.
  }

  const store = new DemoStore({
    storage: (() => {
      try {
        return window.localStorage;
      } catch {
        return null;
      }
    })(),
    blobs: createBrowserBlobStore(),
    pageUrl: currentPageUrl(),
  });

  const { host, shadow, container } = attachHost(document.body);
  injectDemoStyles(shadow);
  createRoot(container).render(<DemoRoot store={store} host={host} shadow={shadow} />);
}

if (typeof document !== "undefined") {
  if (document.body !== null) mountLandingDemo();
  else document.addEventListener("DOMContentLoaded", mountLandingDemo, { once: true });
}
