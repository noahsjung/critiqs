import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type {
  BaseWindow,
  Event,
  Session,
  WebContents,
  WebContentsView,
  WebContentsWillNavigateEventParams,
} from "electron";
import { PREVIEW_CHANNELS } from "../shared/ipc.ts";
import {
  type ActivePreviewTarget,
  type DesktopAuthState,
  type OverlayStatus,
  type PreviewBounds,
  type PreviewState,
  VIEWPORT_PRESETS,
  type ViewportPresetId,
} from "../shared/types.ts";

export const PREVIEW_PARTITION = "persist:preview";

const ALLOWED_PERMISSIONS = new Set<string>(["clipboard-sanitized-write", "fullscreen"]);

const LOCAL_IPV4_LOOPBACK = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
const PRIVATE_IPV4 = /^(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})$/;
const EXPLICIT_SCHEME_PREFIX = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const BLOCKED_SCHEME_PREFIX = /^(?:javascript|data|vbscript|file|critiqs|about|blob|mailto|tel|chrome|electron|ftp):/i;
const HOST_PORT_CANDIDATE = /^(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(?::\d+)?(?:[/?#]|$)/;

const EMPTY_BOUNDS: PreviewBounds = { x: 0, y: 0, width: 0, height: 0 };
const OVERLAY_STATUS_SET: ReadonlySet<string> = new Set([
  "inactive",
  "loading",
  "active",
  "hidden",
  "built-in",
  "error",
]);
const MAX_OVERLAY_ERROR_LENGTH = 500;

/** Validates an overlay status IPC report from the untrusted preview renderer. */
export function parseOverlayStatusReport(
  status: unknown,
  error: unknown,
): { status: OverlayStatus; error: string | null } | null {
  if (typeof status !== "string" || !OVERLAY_STATUS_SET.has(status)) return null;
  let safeError: string | null = null;
  if (typeof error === "string") {
    safeError = error.length > MAX_OVERLAY_ERROR_LENGTH ? error.slice(0, MAX_OVERLAY_ERROR_LENGTH) : error;
  } else if (error !== null && error !== undefined) {
    return null;
  }
  return { status: status as OverlayStatus, error: safeError };
}

const configuredSessions = new WeakSet<Session>();

export interface MainFrameSenderCheckTarget {
  readonly mainFrame: unknown;
}

export interface PreviewManagerOptions {
  previewPreloadPath: string;
  initialAllowSelfSignedLocal: boolean;
  getTarget: () => ActivePreviewTarget;
  getAuthState: () => DesktopAuthState;
  onStateChanged: (state: PreviewState) => void;
  onOpenExternal: (url: string) => void;
}

/** Computes rounded `WebContentsView` bounds inside `stage` for the selected viewport preset. */
export function computeViewportBounds(stage: PreviewBounds, preset: ViewportPresetId): PreviewBounds {
  const x = Math.max(0, Math.round(stage.x));
  const y = Math.max(0, Math.round(stage.y));
  const stageWidth = Math.max(0, Math.round(stage.width));
  const stageHeight = Math.max(0, Math.round(stage.height));

  if (preset === "fit") {
    return { x, y, width: stageWidth, height: stageHeight };
  }

  const presetWidth = VIEWPORT_PRESETS.find((entry) => entry.id === preset)?.width ?? null;
  if (presetWidth === null) {
    return { x, y, width: stageWidth, height: stageHeight };
  }

  const width = Math.min(presetWidth, stageWidth);
  const offsetX = Math.round((stageWidth - width) / 2);
  return { x: x + offsetX, y, width, height: stageHeight };
}

/**
 * Returns true only for `https:` URLs targeting loopback, `*.localhost`, or
 * `*.local` hosts where a developer self-signed certificate may be opted into.
 */
export function isAllowedSelfSignedLocalHost(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1") {
    return true;
  }
  if (host.endsWith(".localhost") && host.length > ".localhost".length) {
    return true;
  }
  if (host.endsWith(".local") && host.length > ".local".length) {
    return true;
  }
  return false;
}

function isLocalHttpDefaultHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.$/, "");
  if (host.endsWith(".ts.net")) return false;
  if (host === "localhost" || host === "0.0.0.0" || host === "[::1]" || host === "::1") return true;
  if (host.endsWith(".localhost") && host.length > ".localhost".length) return true;
  if (host.endsWith(".local") && host.length > ".local".length) return true;
  return LOCAL_IPV4_LOOPBACK.test(host) || PRIVATE_IPV4.test(host);
}

/**
 * Normalizes and validates user-entered preview navigation URLs.
 * Only `http:` and `https:` URLs without embedded credentials are accepted.
 */
export function parsePreviewNavigationUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(trimmed)) {
    if (EXPLICIT_SCHEME_PREFIX.test(trimmed) || BLOCKED_SCHEME_PREFIX.test(trimmed)) {
      return null;
    }
    if (!HOST_PORT_CANDIDATE.test(trimmed)) {
      return null;
    }
    const hostToken = extractCandidateHost(trimmed);
    if (hostToken === null) return null;
    const scheme = isLocalHttpDefaultHost(hostToken) ? "http://" : "https://";
    candidate = `${scheme}${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.hostname.length === 0) return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  return parsed.toString();
}

function extractCandidateHost(value: string): string | null {
  const authorityEnd = value.search(/[/?#]/);
  const authority = authorityEnd === -1 ? value : value.slice(0, authorityEnd);
  if (authority.includes("@")) return null;
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    return close === -1 ? null : authority.slice(0, close + 1);
  }
  const colon = authority.indexOf(":");
  if (colon !== -1) {
    const port = authority.slice(colon + 1);
    if (!/^\d+$/.test(port)) return null;
    return authority.slice(0, colon);
  }
  return authority;
}

/** Strictly validates an `http:` or `https:` URL before opening it in the OS browser. */
export function parseExternalHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.hostname.length === 0) return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  return parsed.toString();
}

/** Returns false when going back would return to the initial internal `about:blank` entry. */
export function canNavigateBack(history: {
  canGoBack(): boolean;
  getActiveIndex?(): number;
  getEntryAtIndex?(index: number): { url: string } | undefined;
}): boolean {
  if (!history.canGoBack()) return false;
  if (typeof history.getActiveIndex !== "function" || typeof history.getEntryAtIndex !== "function") {
    return true;
  }
  const prevIndex = history.getActiveIndex() - 1;
  if (prevIndex < 0) return false;
  return history.getEntryAtIndex(prevIndex)?.url !== "about:blank";
}

/** Confirms an IPC message came directly from the expected `WebContents`'s main frame. */
export function isTrustedMainFrameSender(
  sender: unknown,
  senderFrame: unknown,
  expectedWebContents: MainFrameSenderCheckTarget | null | undefined,
): boolean {
  if (expectedWebContents == null) return false;
  return sender === expectedWebContents && senderFrame != null && senderFrame === expectedWebContents.mainFrame;
}

/** Confirms a shell frame URL matches the packaged renderer HTML file or the dev server origin. */
export function isTrustedShellFrameUrl(
  frameUrl: string,
  rendererHtmlPath: string,
  devServerUrl?: string | null,
): boolean {
  if (typeof frameUrl !== "string" || frameUrl === "") return false;
  let frame: URL;
  try {
    frame = new URL(frameUrl);
  } catch {
    return false;
  }
  const trimmedDev = devServerUrl?.trim() ?? "";
  if (trimmedDev !== "") {
    let dev: URL;
    try {
      dev = new URL(trimmedDev);
    } catch {
      return false;
    }
    return (frame.protocol === "http:" || frame.protocol === "https:") && frame.origin === dev.origin;
  }
  const expectedPath = pathToFileURL(rendererHtmlPath).pathname;
  return frame.protocol === "file:" && frame.host === "" && frame.pathname === expectedPath;
}

/** Allows opening an external popup tab only shortly after user input, with a burst rate limit. */
export function shouldAllowPreviewPopup(now: number, lastInputAt: number, lastPopupAt: number): boolean {
  return lastInputAt > 0 && now - lastInputAt <= 2_000 && (lastPopupAt === 0 || now - lastPopupAt >= 500);
}

export interface PreviewPopupGuardTarget {
  on(event: "before-input-event", listener: (event: unknown, input: { type: string }) => void): unknown;
  on(event: "before-mouse-event", listener: (event: unknown, mouse: { type: string }) => void): unknown;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }): void;
}

/** Wires keyboard + mouse input tracking and rate-limited external popup handling on a preview `WebContents`. */
export function bindPreviewPopupGuard(
  wc: PreviewPopupGuardTarget,
  onOpenExternal: (url: string) => void,
  now: () => number = Date.now,
): void {
  let lastInputAt = 0;
  let lastPopupAt = 0;

  wc.on("before-input-event", (_event, input) => {
    if (input.type === "keyDown" || input.type === "keyUp") {
      lastInputAt = now();
    }
  });

  wc.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type === "mouseDown" || mouse.type === "mouseUp") {
      lastInputAt = now();
    }
  });

  wc.setWindowOpenHandler((details) => {
    const externalUrl = parseExternalHttpUrl(details.url);
    const current = now();
    if (externalUrl !== null && shouldAllowPreviewPopup(current, lastInputAt, lastPopupAt)) {
      lastPopupAt = current;
      onOpenExternal(externalUrl);
    }
    return { action: "deny" };
  });
}

function isHttpOrHttpsUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function configurePreviewSession(previewSession: Session): void {
  if (configuredSessions.has(previewSession)) return;
  configuredSessions.add(previewSession);

  previewSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });
  previewSession.setPermissionCheckHandler((_webContents, permission) => {
    return ALLOWED_PERMISSIONS.has(permission);
  });
}

/** Manages the sandboxed `WebContentsView` preview surface inside the desktop shell window. */
export class PreviewManager {
  private readonly view: WebContentsView;
  private readonly options: PreviewManagerOptions;
  private readonly window: BaseWindow;
  private activeTarget: ActivePreviewTarget;
  private stageBounds: PreviewBounds = { ...EMPTY_BOUNDS };
  private destroyed = false;
  private state: PreviewState;

  constructor(window: BaseWindow, options: PreviewManagerOptions) {
    // Load Electron lazily so importing pure helpers in unit tests never triggers Electron's binary installer.
    const { session, WebContentsView: ElectronWebContentsView } = createRequire(import.meta.url)(
      "electron",
    ) as typeof import("electron");
    this.window = window;
    this.options = options;
    this.activeTarget = options.getTarget();

    const previewSession = session.fromPartition(PREVIEW_PARTITION);
    configurePreviewSession(previewSession);

    this.view = new ElectronWebContentsView({
      webPreferences: {
        partition: PREVIEW_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        preload: options.previewPreloadPath,
      },
    });

    this.state = {
      url: "",
      title: "",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      viewport: "fit",
      visible: true,
      devToolsOpen: false,
      allowSelfSignedLocal: options.initialAllowSelfSignedLocal,
      overlayStatus: this.activeTarget.mode === "none" ? "inactive" : "loading",
      overlayError: null,
      certificateErrorUrl: null,
      lastError: null,
    };

    this.window.contentView.addChildView(this.view);
    this.view.setBounds({ ...EMPTY_BOUNDS });
    this.view.setVisible(false);
    this.bindWebContentsEvents(this.view.webContents);
    // Initialize the embedded Chromium target immediately so CDP/Playwright tools can attach
    // instead of stalling on an uninitialized empty WebContentsView.
    void this.view.webContents.loadURL("about:blank").catch(() => undefined);
  }

  getWebContents(): WebContents {
    return this.view.webContents;
  }

  getState(): PreviewState {
    return { ...this.state };
  }

  loadUrl(raw: string): PreviewState {
    if (this.destroyed) return this.getState();
    const parsed = parsePreviewNavigationUrl(raw);
    if (parsed === null) {
      this.updateState({ lastError: "Enter a valid http:// or https:// URL." });
      return this.getState();
    }
    this.updateState({
      url: parsed,
      lastError: null,
      certificateErrorUrl: null,
    });
    this.applyBounds();
    void this.view.webContents.loadURL(parsed).catch(() => {
      // Main-frame load errors are reported through `did-fail-load`.
    });
    return this.getState();
  }

  goBack(): PreviewState {
    if (this.destroyed) return this.getState();
    if (canNavigateBack(this.view.webContents.navigationHistory)) {
      this.view.webContents.navigationHistory.goBack();
    }
    this.syncNavigationState();
    return this.getState();
  }

  goForward(): PreviewState {
    if (this.destroyed) return this.getState();
    if (this.view.webContents.navigationHistory.canGoForward()) {
      this.view.webContents.navigationHistory.goForward();
    }
    this.syncNavigationState();
    return this.getState();
  }

  reload(): PreviewState {
    if (this.destroyed) return this.getState();
    this.updateState({ lastError: null, certificateErrorUrl: null });
    this.view.webContents.reload();
    return this.getState();
  }

  setViewport(preset: ViewportPresetId): PreviewState {
    if (this.destroyed) return this.getState();
    this.updateState({ viewport: preset });
    this.applyBounds();
    return this.getState();
  }

  setBounds(bounds: PreviewBounds): void {
    if (this.destroyed) return;
    this.stageBounds = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height)),
    };
    this.applyBounds();
  }

  setVisible(visible: boolean): void {
    if (this.destroyed) return;
    this.updateState({ visible });
    this.applyBounds();
  }

  toggleDevTools(): PreviewState {
    if (this.destroyed) return this.getState();
    const wc = this.view.webContents;
    if (wc.isDevToolsOpened()) {
      wc.closeDevTools();
    } else {
      wc.openDevTools({ mode: "detach" });
    }
    return this.getState();
  }

  setAllowSelfSignedLocal(allow: boolean): PreviewState {
    if (this.destroyed) return this.getState();
    this.updateState({ allowSelfSignedLocal: allow });
    return this.getState();
  }

  async capturePageDataUrl(): Promise<string | null> {
    if (this.destroyed || this.view.webContents.isDestroyed()) return null;
    try {
      const image = await this.view.webContents.capturePage();
      if (image.isEmpty()) return null;
      return image.toDataURL();
    } catch {
      return null;
    }
  }

  setActiveTarget(target: ActivePreviewTarget): PreviewState {
    this.activeTarget = target;
    this.updateState({
      overlayStatus: target.mode === "none" ? "inactive" : "loading",
      overlayError: null,
    });
    this.sendToPreview(PREVIEW_CHANNELS.targetChanged, target);
    return this.getState();
  }

  pushAuthState(state: DesktopAuthState): void {
    this.sendToPreview(PREVIEW_CHANNELS.authChanged, state);
  }

  reportOverlayStatus(status: OverlayStatus, error: string | null = null): void {
    if (this.destroyed) return;
    this.updateState({ overlayStatus: status, overlayError: error ?? null });
  }

  toggleOverlay(): void {
    this.sendToPreview(PREVIEW_CHANNELS.toggleOverlay);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    const wc = this.view.webContents;
    try {
      this.window.contentView.removeChildView(this.view);
    } catch {
      // The parent window may already be closing.
    }
    if (!wc.isDestroyed()) {
      wc.removeAllListeners();
      wc.setWindowOpenHandler(() => ({ action: "deny" }));
      wc.close();
    }
  }

  private shouldBeVisible(): boolean {
    return this.state.visible && this.state.url !== "";
  }

  private applyBounds(): void {
    if (!this.shouldBeVisible()) {
      this.view.setVisible(false);
      this.view.setBounds({ ...EMPTY_BOUNDS });
      return;
    }
    const computed = computeViewportBounds(this.stageBounds, this.state.viewport);
    this.view.setBounds(computed);
    this.view.setVisible(true);
  }

  private sendToPreview(channel: string, ...args: unknown[]): void {
    if (this.destroyed || this.view.webContents.isDestroyed()) return;
    this.view.webContents.send(channel, ...args);
  }

  private syncNavigationState(overrides: Partial<PreviewState> = {}): void {
    const wc = this.view.webContents;
    if (this.destroyed || wc.isDestroyed()) return;
    this.updateState({
      canGoBack: canNavigateBack(wc.navigationHistory),
      canGoForward: wc.navigationHistory.canGoForward(),
      ...overrides,
    });
  }

  private updateState(patch: Partial<PreviewState>): void {
    const next: PreviewState = { ...this.state, ...patch };
    const unchanged = (Object.keys(next) as (keyof PreviewState)[]).every(
      (key) => Object.is(next[key], this.state[key]),
    );
    if (unchanged) return;
    this.state = next;
    this.options.onStateChanged(this.getState());
  }

  private bindWebContentsEvents(wc: WebContents): void {
    bindPreviewPopupGuard(wc, this.options.onOpenExternal);

    const blockNonHttp = (event: Event<WebContentsWillNavigateEventParams>) => {
      if (!isHttpOrHttpsUrl(event.url)) {
        event.preventDefault();
      }
    };
    wc.on("will-navigate", blockNonHttp);
    wc.on("will-redirect", blockNonHttp);

    wc.on("certificate-error", (event, url, _error, _certificate, callback, isMainFrame) => {
      if (this.state.allowSelfSignedLocal && isAllowedSelfSignedLocalHost(url)) {
        event.preventDefault();
        callback(true);
        return;
      }
      if (isMainFrame !== false) {
        this.updateState({ certificateErrorUrl: url });
      }
      callback(false);
    });

    wc.on("did-start-loading", () => {
      this.syncNavigationState({ loading: true, lastError: null, certificateErrorUrl: null });
    });

    wc.on("did-stop-loading", () => {
      this.syncNavigationState({ loading: false });
    });

    wc.on("did-navigate", (_event, url) => {
      if (url === "about:blank") return;
      this.syncNavigationState({ url, lastError: null, certificateErrorUrl: null });
    });

    wc.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (!isMainFrame) return;
      this.syncNavigationState({ url });
    });

    wc.on("page-title-updated", (_event, title) => {
      this.updateState({ title });
    });

    wc.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      this.syncNavigationState({
        loading: false,
        url: validatedURL || this.state.url,
        lastError: errorDescription || `Failed to load (${errorCode}).`,
      });
    });

    wc.on("devtools-opened", () => {
      this.updateState({ devToolsOpen: true });
    });

    wc.on("devtools-closed", () => {
      this.updateState({ devToolsOpen: false });
    });
  }
}
