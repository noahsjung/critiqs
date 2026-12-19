import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  type DesktopExtensionNamespace,
  type DesktopShellApi,
  EXTENSION_NAMESPACES,
  SHELL_CHANNELS,
} from "../shared/ipc.ts";

const ALLOWED_NAMESPACES = new Set<string>(EXTENSION_NAMESPACES);

function assertNamespace(namespace: DesktopExtensionNamespace): void {
  if (!ALLOWED_NAMESPACES.has(namespace)) {
    throw new Error(`Unsupported desktop extension namespace: ${String(namespace)}`);
  }
}

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

interface ExtensionEventMessage {
  namespace?: unknown;
  event?: unknown;
  payload?: unknown;
}

const api: DesktopShellApi = {
  getEnvironment: () => ipcRenderer.invoke(SHELL_CHANNELS.getEnvironment),
  getAuthState: () => ipcRenderer.invoke(SHELL_CHANNELS.getAuthState),
  startDeviceSignIn: () => ipcRenderer.invoke(SHELL_CHANNELS.startDeviceSignIn),
  cancelDeviceSignIn: () => ipcRenderer.invoke(SHELL_CHANNELS.cancelDeviceSignIn),
  signOut: () => ipcRenderer.invoke(SHELL_CHANNELS.signOut),
  getAccessToken: (forceRefresh = false) => ipcRenderer.invoke(SHELL_CHANNELS.getAccessToken, Boolean(forceRefresh)),
  setDisplayName: (name) => ipcRenderer.invoke(SHELL_CHANNELS.setDisplayName, name),
  onAuthChanged: (listener) => subscribe(SHELL_CHANNELS.authChanged, listener),
  onSignInRequested: (listener) => subscribe(SHELL_CHANNELS.signInRequested, () => listener()),

  getStoreState: () => ipcRenderer.invoke(SHELL_CHANNELS.getStoreState),
  upsertProjectLink: (input) => ipcRenderer.invoke(SHELL_CHANNELS.upsertProjectLink, input),
  removeProjectLink: (projectId) => ipcRenderer.invoke(SHELL_CHANNELS.removeProjectLink, projectId),
  updateSettings: (patch) => ipcRenderer.invoke(SHELL_CHANNELS.updateSettings, patch),
  listLocalProjects: () => ipcRenderer.invoke(SHELL_CHANNELS.listLocalProjects),
  createLocalProject: (input) => ipcRenderer.invoke(SHELL_CHANNELS.createLocalProject, input),
  deleteLocalProject: (projectId) => ipcRenderer.invoke(SHELL_CHANNELS.deleteLocalProject, projectId),
  pickFolder: () => ipcRenderer.invoke(SHELL_CHANNELS.pickFolder),
  onStoreChanged: (listener) => subscribe(SHELL_CHANNELS.storeChanged, listener),

  getPreviewState: () => ipcRenderer.invoke(SHELL_CHANNELS.getPreviewState),
  previewNavigate: (url) => ipcRenderer.invoke(SHELL_CHANNELS.previewNavigate, url),
  previewBack: () => ipcRenderer.invoke(SHELL_CHANNELS.previewBack),
  previewForward: () => ipcRenderer.invoke(SHELL_CHANNELS.previewForward),
  previewReload: () => ipcRenderer.invoke(SHELL_CHANNELS.previewReload),
  previewSetViewport: (viewport) => ipcRenderer.invoke(SHELL_CHANNELS.previewSetViewport, viewport),
  previewSetBounds: (bounds) => ipcRenderer.invoke(SHELL_CHANNELS.previewSetBounds, bounds),
  previewSetVisible: (visible) => ipcRenderer.invoke(SHELL_CHANNELS.previewSetVisible, visible),
  previewToggleDevTools: () => ipcRenderer.invoke(SHELL_CHANNELS.previewToggleDevTools),
  previewSetAllowSelfSignedLocal: (allow) => ipcRenderer.invoke(SHELL_CHANNELS.previewSetAllowSelfSignedLocal, allow),
  previewSetActiveTarget: (target) => ipcRenderer.invoke(SHELL_CHANNELS.previewSetActiveTarget, target),
  previewToggleOverlay: () => ipcRenderer.invoke(SHELL_CHANNELS.previewToggleOverlay),
  onPreviewStateChanged: (listener) => subscribe(SHELL_CHANNELS.previewStateChanged, listener),

  openExternalUrl: (url) => ipcRenderer.invoke(SHELL_CHANNELS.openExternalUrl, url),
  consumePendingDeepLinks: () => ipcRenderer.invoke(SHELL_CHANNELS.consumePendingDeepLinks),
  onDeepLink: (listener) => subscribe(SHELL_CHANNELS.deepLink, listener),

  extensions: {
    invoke: (namespace, action, payload) => {
      assertNamespace(namespace);
      return ipcRenderer.invoke(SHELL_CHANNELS.extensionInvoke, namespace, action, payload);
    },
    subscribe: (namespace, listener) => {
      assertNamespace(namespace);
      const handler = (_event: IpcRendererEvent, message: ExtensionEventMessage) => {
        if (message?.namespace !== namespace || typeof message.event !== "string") return;
        listener(message.event, message.payload);
      };
      ipcRenderer.on(SHELL_CHANNELS.extensionEvent, handler);
      return () => {
        ipcRenderer.removeListener(SHELL_CHANNELS.extensionEvent, handler);
      };
    },
  },
};

contextBridge.exposeInMainWorld("critiqsDesktop", api);
