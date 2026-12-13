import { useEffect, useState, useSyncExternalStore } from "react";
import { CloseIcon } from "../../packages/react/src/ui/icons.tsx";
import { shouldPushViewport } from "../../packages/react/src/ui/viewport-push.ts";
import { useSidebarWidth, useWindowWidth } from "../../packages/react/src/ui/sidebar-width.tsx";
import type { DemoStore } from "./store.ts";

function useSidebarPushActive(): boolean {
  const windowWidth = useWindowWidth();
  const sidebarWidth = useSidebarWidth();
  const [openAttr, setOpenAttr] = useState(() =>
    typeof document !== "undefined" ? document.documentElement.hasAttribute("data-critiqs-sidebar-open") : false,
  );
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const sync = () => setOpenAttr(root.hasAttribute("data-critiqs-sidebar-open"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-critiqs-sidebar-open"] });
    return () => observer.disconnect();
  }, []);
  return openAttr && shouldPushViewport(windowWidth, sidebarWidth);
}

export function DemoBanner({
  store,
  onReset,
  statusMessage,
}: {
  store: DemoStore;
  onReset: () => Promise<void> | void;
  statusMessage: string;
}) {
  const version = useSyncExternalStore(store.subscribe, store.getVersion);
  const dirty = store.isDirty();
  void version;

  const [dismissed, setDismissed] = useState(false);
  const [resetting, setResetting] = useState(false);
  const windowWidth = useWindowWidth();
  const sidebarWidth = useSidebarWidth();
  const sidebarPush = useSidebarPushActive();

  const areaWidth = sidebarPush ? Math.max(320, windowWidth - sidebarWidth) : windowWidth;
  const style = sidebarPush
    ? { left: `${areaWidth / 2}px`, maxWidth: `calc(${areaWidth}px - 24px)` }
    : undefined;

  if (dismissed && !dirty) {
    return (
      <p className="demo-sr-only" role="status" aria-live="polite">
        {statusMessage}
      </p>
    );
  }

  return (
    <div className="layer demo-layer">
      <div className="demo-banner" role="region" aria-label="Interactive demo controls" style={style}>
        {!dismissed && (
          <>
            <span className="demo-dot" aria-hidden="true" />
            <span className="demo-copy demo-copy-desktop">
              Live demo: click any element in Comment mode (C) to pin a note. Your comments stay only in your browser.
            </span>
            <span className="demo-copy demo-copy-mobile">
              Try it live: press C to pin a comment. Notes stay in your browser.
            </span>
          </>
        )}
        {dirty && (
          <button
            type="button"
            className="btn small demo-reset-btn"
            disabled={resetting}
            title="Clear your local demo notes and restore the sample threads"
            aria-label="Clear your local demo notes and restore the sample threads"
            onClick={async () => {
              if (resetting) return;
              setResetting(true);
              try {
                await onReset();
              } finally {
                setResetting(false);
              }
            }}
          >
            Reset demo
          </button>
        )}
        {!dismissed && (
          <button
            type="button"
            className="icon-btn demo-dismiss-btn"
            title="Dismiss demo hint"
            aria-label="Dismiss demo hint"
            onClick={() => setDismissed(true)}
          >
            <CloseIcon />
          </button>
        )}
      </div>
      <p className="demo-sr-only" role="status" aria-live="polite">
        {statusMessage}
      </p>
    </div>
  );
}
