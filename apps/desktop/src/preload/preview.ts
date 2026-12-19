import { ipcRenderer, type IpcRendererEvent } from "electron";
import { type DesktopPreviewApi, PREVIEW_CHANNELS } from "../shared/ipc.ts";
import type { ActivePreviewTarget, DesktopAuthState } from "../shared/types.ts";
import { type RunningDesktopOverlay, startDesktopOverlay } from "./overlay-runtime.tsx";

const RUNNING_KEY = Symbol.for("critiqs.desktop.preview");

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

function createPreviewBridge(): DesktopPreviewApi {
  return {
    getTarget: () => ipcRenderer.invoke(PREVIEW_CHANNELS.getTarget),
    getSession: () => ipcRenderer.invoke(PREVIEW_CHANNELS.getSession),
    getToken: (forceRefresh = false) => ipcRenderer.invoke(PREVIEW_CHANNELS.getToken, Boolean(forceRefresh)),
    requestSignIn: () => ipcRenderer.invoke(PREVIEW_CHANNELS.requestSignIn),
    signOut: () => ipcRenderer.invoke(PREVIEW_CHANNELS.signOut),
    setDisplayName: (name) => ipcRenderer.invoke(PREVIEW_CHANNELS.setDisplayName, name),
    capturePage: () => ipcRenderer.invoke(PREVIEW_CHANNELS.capturePage),
    localFetch: (request) => ipcRenderer.invoke(PREVIEW_CHANNELS.localFetch, request),
    reportOverlayStatus: (status, error = null) => {
      ipcRenderer.send(PREVIEW_CHANNELS.reportOverlayStatus, status, error);
    },
    onTargetChanged: (listener: (target: ActivePreviewTarget) => void) =>
      subscribe(PREVIEW_CHANNELS.targetChanged, listener),
    onAuthChanged: (listener: (state: DesktopAuthState) => void) =>
      subscribe(PREVIEW_CHANNELS.authChanged, listener),
    onToggleOverlay: (listener: () => void) => {
      const handler = () => listener();
      ipcRenderer.on(PREVIEW_CHANNELS.toggleOverlay, handler);
      return () => {
        ipcRenderer.removeListener(PREVIEW_CHANNELS.toggleOverlay, handler);
      };
    },
  };
}

// Never expose anything into the reviewed page's main world and never run in subframes.
function bootstrap(): void {
  if (typeof window === "undefined" || window !== window.top) return;
  const scope = globalThis as { [RUNNING_KEY]?: RunningDesktopOverlay };
  if (scope[RUNNING_KEY] !== undefined) return;

  const bridge = createPreviewBridge();
  const launch = () => {
    if (scope[RUNNING_KEY] !== undefined) return;
    scope[RUNNING_KEY] = startDesktopOverlay(bridge, document);
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", launch, { once: true });
  } else {
    launch();
  }
}

bootstrap();
