import {
  addressToCheck,
  ArrowLeftIcon,
  ArrowRightIcon,
  ExternalLinkIcon,
  MonitorIcon,
  RefreshIcon,
  ShieldIcon,
  SidebarIcon,
  SmartphoneIcon,
  TabletIcon,
  TerminalIcon,
} from "@critiqs/workspace-ui";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import {
  type OverlayStatus,
  type PreviewState,
  VIEWPORT_PRESETS,
  type ViewportPresetId,
} from "../../shared/types.ts";

function viewportIcon(id: ViewportPresetId): ReactNode {
  switch (id) {
    case "mobile":
      return <SmartphoneIcon />;
    case "tablet":
      return <TabletIcon />;
    case "desktop":
      return <MonitorIcon />;
    case "fit":
      return (
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 6V3.5a1 1 0 0 1 1-1H6M10 2.5h2.5a1 1 0 0 1 1 1V6M13.5 10v2.5a1 1 0 0 1-1 1H10M6 13.5H3.5a1 1 0 0 1-1-1V10" />
        </svg>
      );
  }
}

function overlayMeta(status: OverlayStatus): { label: string; className: string; interactive: boolean } {
  switch (status) {
    case "built-in":
      return { label: "Built-in Critiqs", className: "status-pill overlay-btn built-in", interactive: false };
    case "active":
      return { label: "Overlay active", className: "status-pill overlay-btn active", interactive: true };
    case "hidden":
      return { label: "Overlay hidden", className: "status-pill overlay-btn", interactive: true };
    case "loading":
      return { label: "Loading overlay…", className: "status-pill overlay-btn", interactive: false };
    case "error":
      return { label: "Overlay error", className: "status-pill overlay-btn error", interactive: true };
    case "inactive":
      return { label: "Overlay off", className: "status-pill overlay-btn", interactive: false };
  }
}

export interface BrowserToolbarProps {
  preview: PreviewState;
  sidebarOpen: boolean;
  onToggleSidebar(): void;
  onBack(): void;
  onForward(): void;
  onReload(): void;
  onNavigate(url: string): void;
  onSetViewport(viewport: ViewportPresetId): void;
  onToggleOverlay(): void;
  onToggleSelfSignedLocal(): void;
  onToggleDevTools(): void;
  onOpenExternal(url: string): void;
}

/** Top embedded-browser toolbar with address bar, overlay status, viewport presets, and External Browser fallback. */
export function BrowserToolbar({
  preview,
  sidebarOpen,
  onToggleSidebar,
  onBack,
  onForward,
  onReload,
  onNavigate,
  onSetViewport,
  onToggleOverlay,
  onToggleSelfSignedLocal,
  onToggleDevTools,
  onOpenExternal,
}: BrowserToolbarProps) {
  const [draftUrl, setDraftUrl] = useState(preview.url);
  const [addressError, setAddressError] = useState<string | null>(null);

  useEffect(() => {
    setDraftUrl(preview.url);
    setAddressError(null);
  }, [preview.url]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = addressToCheck(draftUrl);
    if (parsed === null) {
      setAddressError("Enter a valid http:// or https:// address.");
      return;
    }
    setAddressError(null);
    onNavigate(parsed.href);
  };

  const overlay = overlayMeta(preview.overlayStatus);
  const externalTarget = preview.url || draftUrl.trim();
  const canOpenExternal = externalTarget !== "" && addressToCheck(externalTarget) !== null;

  return (
    <header className="browser-toolbar" aria-label="Browser toolbar">
      <div className="toolbar-group">
        <button
          type="button"
          className="icon-btn"
          aria-label="Toggle sidebar"
          aria-pressed={sidebarOpen}
          title="Toggle sidebar"
          onClick={onToggleSidebar}
        >
          <SidebarIcon />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Back"
          title="Back"
          disabled={!preview.canGoBack}
          onClick={onBack}
        >
          <ArrowLeftIcon />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Forward"
          title="Forward"
          disabled={!preview.canGoForward}
          onClick={onForward}
        >
          <ArrowRightIcon />
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Reload"
          title="Reload"
          disabled={preview.url === ""}
          onClick={onReload}
        >
          <RefreshIcon />
        </button>
      </div>

      <form className="address-form" onSubmit={handleSubmit} noValidate>
        <input
          type="text"
          className="address-input"
          aria-label="Preview URL"
          aria-invalid={addressError !== null ? "true" : undefined}
          placeholder="http://localhost:5173 or preview URL"
          value={draftUrl}
          onChange={(event) => {
            setDraftUrl(event.currentTarget.value);
            if (addressError !== null) setAddressError(null);
          }}
        />
        {addressError !== null && (
          <div className="address-error" role="alert">
            {addressError}
          </div>
        )}
      </form>

      <button
        type="button"
        className={overlay.className}
        data-testid="overlay-status"
        data-overlay-status={preview.overlayStatus}
        disabled={!overlay.interactive}
        title={preview.overlayError ?? (overlay.interactive ? "Toggle Critiqs overlay visibility" : overlay.label)}
        onClick={onToggleOverlay}
      >
        <span className="status-dot" aria-hidden="true" />
        {overlay.label}
      </button>

      <button
        type="button"
        className={`icon-btn${preview.certificateErrorUrl !== null ? " caution" : ""}`}
        aria-label="Local HTTPS"
        aria-pressed={preview.allowSelfSignedLocal}
        title={
          preview.certificateErrorUrl !== null
            ? "Self-signed localhost certificate blocked. Click to trust local HTTPS."
            : "Allow self-signed HTTPS certificates on localhost, *.localhost, and *.local"
        }
        onClick={onToggleSelfSignedLocal}
      >
        <ShieldIcon />
      </button>

      <div className="viewport-segmented" role="group" aria-label="Viewport preset">
        {VIEWPORT_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            data-viewport={preset.id}
            aria-pressed={preview.viewport === preset.id}
            aria-label={preset.width !== null ? `${preset.label} (${preset.width}px)` : preset.label}
            title={preset.width !== null ? `${preset.label} · ${preset.width}px` : "Fit window"}
            onClick={() => onSetViewport(preset.id)}
          >
            {viewportIcon(preset.id)}
            <span>{preset.label}</span>
          </button>
        ))}
      </div>

      <button
        type="button"
        className="icon-btn"
        aria-label="Toggle DevTools"
        aria-pressed={preview.devToolsOpen}
        title="Toggle DevTools"
        onClick={onToggleDevTools}
      >
        <TerminalIcon />
      </button>

      <button
        type="button"
        className="btn external-browser-btn"
        aria-label="Open in External Browser"
        disabled={!canOpenExternal}
        onClick={() => {
          const parsed = addressToCheck(externalTarget);
          if (parsed !== null) onOpenExternal(parsed.href);
        }}
      >
        <ExternalLinkIcon />
        <span>Open in Browser</span>
      </button>
    </header>
  );
}
