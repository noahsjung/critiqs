import { ExternalLinkIcon, RefreshIcon, ShieldIcon } from "@critiqs/workspace-ui";
import { useEffect, useRef } from "react";
import type { DesktopPluginRegistry, DesktopSlotContext } from "../../shared/slots.ts";
import {
  type DesktopAuthState,
  type PreviewBounds,
  type PreviewState,
  VIEWPORT_PRESETS,
} from "../../shared/types.ts";
import { isLocalHttpsUrl } from "../format.ts";

export interface PreviewStageProps {
  preview: PreviewState;
  auth: DesktopAuthState;
  layoutKey: string;
  plugins?: DesktopPluginRegistry;
  slotContext: DesktopSlotContext;
  onBoundsChange(bounds: PreviewBounds): void;
  onOpenPreviewUrl(url: string): void;
  onOpenCreateLocal(): void;
  onOpenSignIn(): void;
  onReload(): void;
  onOpenExternal(url: string): void;
  onTrustLocalHttps(): void;
}

/**
 * Dot-grid stage hosting Chromium's `WebContentsView`. Measures its inner
 * viewport container and reports exact pixel bounds on resize/layout changes.
 */
export function PreviewStage({
  preview,
  auth,
  layoutKey,
  plugins,
  slotContext,
  onBoundsChange,
  onOpenPreviewUrl,
  onOpenCreateLocal,
  onOpenSignIn,
  onReload,
  onOpenExternal,
  onTrustLocalHttps,
}: PreviewStageProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const boundsCallbackRef = useRef(onBoundsChange);
  boundsCallbackRef.current = onBoundsChange;

  const activePreset = VIEWPORT_PRESETS.find((preset) => preset.id === preview.viewport) ?? null;
  const drawer = plugins?.workflows?.renderDevServerDrawer?.(slotContext);
  const canTrustCert =
    preview.certificateErrorUrl !== null && isLocalHttpsUrl(preview.certificateErrorUrl);

  useEffect(() => {
    const element = viewportRef.current;
    if (element === null) return;

    let lastKey = "";
    const report = () => {
      const rect = element.getBoundingClientRect();
      const bounds: PreviewBounds = {
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.max(0, Math.round(rect.width)),
        height: Math.max(0, Math.round(rect.height)),
      };
      const nextKey = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
      if (nextKey === lastKey) return;
      lastKey = nextKey;
      boundsCallbackRef.current(bounds);
    };

    report();
    window.addEventListener("resize", report);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(report);
      observer.observe(element);
    }
    return () => {
      window.removeEventListener("resize", report);
      observer?.disconnect();
    };
  }, [layoutKey, preview.viewport, preview.certificateErrorUrl, preview.lastError, drawer !== undefined]);

  return (
    <main className="preview-stage" aria-label="Preview stage">
      {preview.certificateErrorUrl !== null && (
        <div className="stage-banner caution" role="alert">
          <span>
            {canTrustCert
              ? "A local self-signed HTTPS certificate was blocked for this preview."
              : "This site's HTTPS certificate could not be verified. Public certificate errors are never bypassed."}
          </span>
          <div className="stage-banner-actions">
            {canTrustCert && !preview.allowSelfSignedLocal && (
              <button type="button" className="btn small" onClick={onTrustLocalHttps}>
                <ShieldIcon />
                Trust localhost HTTPS
              </button>
            )}
            <button
              type="button"
              className="btn small"
              onClick={() => onOpenExternal(preview.certificateErrorUrl!)}
            >
              <ExternalLinkIcon />
              Open in Browser
            </button>
          </div>
        </div>
      )}

      {preview.lastError !== null && (
        <div className="stage-banner error" role="alert">
          <span>{preview.lastError}</span>
          <div className="stage-banner-actions">
            <button type="button" className="btn small" onClick={onReload}>
              <RefreshIcon />
              Reload
            </button>
            {preview.url !== "" && (
              <button type="button" className="btn small" onClick={() => onOpenExternal(preview.url)}>
                <ExternalLinkIcon />
                Open in Browser
              </button>
            )}
          </div>
        </div>
      )}

      {activePreset !== null && activePreset.width !== null && (
        <div className="stage-frame-strip">
          <div className="stage-frame-label" style={{ maxWidth: activePreset.width }}>
            <span>
              {activePreset.width}px · {activePreset.label}
            </span>
            <span>{preview.viewport}</span>
          </div>
        </div>
      )}

      <div ref={viewportRef} className="stage-viewport" data-testid="preview-viewport">
        {preview.url === "" && (
          <section className="stage-empty" aria-label="Get started">
            <h1>Open a prototype to review</h1>
            <p>
              Enter a local dev server or preview URL above, select a project from the sidebar, or start offline in
              Local SQLite.
            </p>
            <div className="stage-empty-actions">
              <button
                type="button"
                className="btn primary small"
                onClick={() => onOpenPreviewUrl("http://localhost:3000")}
              >
                Open localhost:3000
              </button>
              <button
                type="button"
                className="btn small"
                onClick={() => onOpenPreviewUrl("http://localhost:5173")}
              >
                Open localhost:5173
              </button>
              <button type="button" className="btn small" onClick={onOpenCreateLocal}>
                New local project
              </button>
              {auth.status !== "signed-in" && (
                <button type="button" className="btn ghost small" onClick={onOpenSignIn}>
                  Sign in to Critiqs Cloud
                </button>
              )}
            </div>
          </section>
        )}
      </div>

      {drawer !== undefined && (
        <div className="stage-drawer" data-slot="dev-server-drawer">
          {drawer}
        </div>
      )}
    </main>
  );
}
