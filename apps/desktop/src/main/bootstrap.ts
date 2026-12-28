import { HOSTED_BACKEND_URL } from "@critiqs/core";
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from "electron";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXTENSION_NAMESPACES,
  PREVIEW_CHANNELS,
  SHELL_CHANNELS,
  type DesktopExtensionNamespace,
} from "../shared/ipc.ts";
import type { DesktopExtensionHandlerMap } from "../shared/slots.ts";
import type {
  ActivePreviewTarget,
  CreateLocalProjectInput,
  DesktopSettings,
  LocalFetchRequest,
  PreviewBounds,
  UpsertProjectLinkInput,
  ViewportPresetId,
} from "../shared/types.ts";
import { DesktopAuthManager, EncryptedAuthStore, type SecretBox } from "./auth.ts";
import { DeepLinkQueue, extractDeepLinkFromArgv } from "./deep-link.ts";
import { DesktopExtensionHost } from "./extensions.ts";
import { startLocalSqliteServer, type LocalSqliteServer } from "./local-sqlite-server.ts";
import {
  PreviewManager,
  isTrustedMainFrameSender,
  isTrustedShellFrameUrl,
  parseExternalHttpUrl,
  parseOverlayStatusReport,
} from "./preview-manager.ts";
import { ProjectStore } from "./project-store.ts";
import { applyLoginShellPath, buildEnvironmentInfo } from "./shell-path.ts";

const PROTOCOL_SCHEME = "critiqs";
const HERE = fileURLToPath(new URL(".", import.meta.url));
const SHELL_PRELOAD_PATH = join(HERE, "../preload/shell.cjs");
const PREVIEW_PRELOAD_PATH = join(HERE, "../preload/preview.cjs");
const RENDERER_HTML_PATH = join(HERE, "../renderer/index.html");

const EXTENSION_NAMESPACE_SET: ReadonlySet<string> = new Set(EXTENSION_NAMESPACES);
const VIEWPORT_PRESET_SET: ReadonlySet<string> = new Set(["mobile", "tablet", "desktop", "fit"]);

function isExtensionNamespace(value: unknown): value is DesktopExtensionNamespace {
  return typeof value === "string" && EXTENSION_NAMESPACE_SET.has(value);
}

function isViewportPresetId(value: unknown): value is ViewportPresetId {
  return typeof value === "string" && VIEWPORT_PRESET_SET.has(value);
}

function parsePreviewBoundsInput(value: unknown): PreviewBounds | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    x < 0 ||
    y < 0 ||
    width < 0 ||
    height < 0
  ) {
    return null;
  }
  return { x, y, width, height };
}

function isActiveTargetInput(value: unknown): value is ActivePreviewTarget {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.mode === "none") return true;
  if (candidate.mode === "local") {
    return typeof candidate.projectId === "string" && candidate.projectId.length > 0;
  }
  if (candidate.mode === "cloud") {
    return (
      typeof candidate.projectId === "string" &&
      candidate.projectId.length > 0 &&
      typeof candidate.signInUrl === "string"
    );
  }
  return false;
}

function resolveUserDataDir(): string {
  const override = process.env.CRITIQS_DESKTOP_USER_DATA?.trim();
  if (override && override.length > 0) {
    mkdirSync(override, { recursive: true, mode: 0o700 });
    return override;
  }
  return app.getPath("userData");
}

function electronSecretBox(): SecretBox {
  return {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (value) => safeStorage.encryptString(value),
    decryptString: (data) => safeStorage.decryptString(data),
  };
}

function registerProtocolClient(): void {
  if (process.defaultApp && process.argv.length >= 2) {
    app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [process.argv[1]!]);
  } else {
    app.setAsDefaultProtocolClient(PROTOCOL_SCHEME);
  }
}

export interface DesktopMainOptions {
  extensionHandlers?: DesktopExtensionHandlerMap;
  backendUrl?: string;
}

/**
 * Default main-process extension handler map.
 * Track B (`packages/desktop-workflows`) and Track C (`packages/local-ai`) register
 * handlers here (or pass `extensionHandlers` to `startDesktopMain`).
 */
export function createDefaultExtensionHandlers(): DesktopExtensionHandlerMap {
  return {};
}

export async function startDesktopMain(options: DesktopMainOptions = {}): Promise<void> {
  const resolvedPath = applyLoginShellPath();
  const backendUrl = (options.backendUrl ?? process.env.CRITIQS_BACKEND ?? "").trim() || HOSTED_BACKEND_URL;
  const environment = buildEnvironmentInfo(backendUrl, { env: { ...process.env, PATH: resolvedPath } });
  const devServerUrl = app.isPackaged ? null : (process.env.ELECTRON_RENDERER_URL?.trim() || null);

  const userDataDir = resolveUserDataDir();
  if (process.env.CRITIQS_DESKTOP_USER_DATA?.trim()) {
    app.setPath("userData", userDataDir);
  }

  const deepLinks = new DeepLinkQueue();
  const initialDeepLink = extractDeepLinkFromArgv(process.argv);
  if (initialDeepLink !== null) {
    deepLinks.push(`critiqs://open?${new URLSearchParams({
      ...(initialDeepLink.url ? { url: initialDeepLink.url } : {}),
      ...(initialDeepLink.projectId ? { projectId: initialDeepLink.projectId } : {}),
      ...(initialDeepLink.threadId ? { threadId: initialDeepLink.threadId } : {}),
    }).toString()}`);
  }

  const singleInstanceLock = process.env.CRITIQS_DESKTOP_ALLOW_MULTI === "1" ? true : app.requestSingleInstanceLock();
  if (!singleInstanceLock) {
    app.quit();
    return;
  }

  let mainWindow: BrowserWindow | null = null;
  let previewManager: PreviewManager | null = null;
  let localServer: LocalSqliteServer | null = null;
  let activeTarget: ActivePreviewTarget = { mode: "none" };
  let isShuttingDown = false;

  app.on("web-contents-created", (_event, contents) => {
    contents.on("will-attach-webview", (event) => {
      event.preventDefault();
    });
  });

  app.on("select-client-certificate", (event, _webContents, _url, _list, callback) => {
    event.preventDefault();
    callback();
  });

  app.on("open-url", (event, url) => {
    event.preventDefault();
    deepLinks.push(url);
  });

  app.on("second-instance", (_event, argv) => {
    const found = argv.find((arg) => arg.toLowerCase().startsWith(`${PROTOCOL_SCHEME}://`));
    if (found !== undefined) {
      deepLinks.push(found);
    }
    if (mainWindow !== null && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  await app.whenReady();
  registerProtocolClient();

  // Initialize OS keychain-backed storage only after app readiness so Linux and Windows
  // report real safeStorage availability and restore persisted sessions cleanly.
  const projectStore = new ProjectStore(userDataDir);
  const authStore = new EncryptedAuthStore(userDataDir, electronSecretBox());
  const extensionHost = new DesktopExtensionHost();
  if (options.extensionHandlers !== undefined) {
    extensionHost.registerMap(options.extensionHandlers);
  }

  const authManager = new DesktopAuthManager({
    backendUrl,
    store: authStore,
    openVerificationUrl: async (url) => {
      const safeUrl = parseExternalHttpUrl(url);
      if (safeUrl !== null) {
        await shell.openExternal(safeUrl);
      }
    },
    onStateChanged: (state) => {
      if (mainWindow !== null && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(SHELL_CHANNELS.authChanged, state);
      }
      previewManager?.pushAuthState(state);
    },
  });

  projectStore.onChange((state) => {
    if (mainWindow !== null && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(SHELL_CHANNELS.storeChanged, state);
    }
  });

  extensionHost.setEmitter((namespace, event, payload) => {
    if (mainWindow !== null && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(SHELL_CHANNELS.extensionEvent, { namespace, event, payload });
    }
  });

  let deepLinkUnsubscribe: (() => void) | null = null;
  const unsubscribeDeepLinks = () => {
    deepLinkUnsubscribe?.();
    deepLinkUnsubscribe = null;
  };

  const requireShellSender = (event: Electron.IpcMainInvokeEvent): void => {
    if (mainWindow === null || mainWindow.isDestroyed()) {
      throw new Error("Desktop shell window is not available.");
    }
    if (!isTrustedMainFrameSender(event.sender, event.senderFrame, mainWindow.webContents)) {
      throw new Error("Refused IPC call from untrusted shell sender.");
    }
    const frameUrl = event.senderFrame?.url ?? "";
    if (!isTrustedShellFrameUrl(frameUrl, RENDERER_HTML_PATH, devServerUrl)) {
      throw new Error("Refused IPC call from untrusted shell frame URL.");
    }
  };

  const requirePreviewSender = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): void => {
    if (previewManager === null) {
      throw new Error("Preview view is not available.");
    }
    if (!isTrustedMainFrameSender(event.sender, event.senderFrame, previewManager.getWebContents())) {
      throw new Error("Refused IPC call from untrusted preview sender.");
    }
  };

  localServer = await startLocalSqliteServer({
    userDataDir,
    projectStore,
    getReviewer: () => {
      const state = authManager.getPublicState();
      return state.status === "signed-in" ? state.reviewer : null;
    },
  });

  const createMainWindow = () => {
    mainWindow = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 960,
      minHeight: 620,
      title: "Critiqs",
      backgroundColor: "#fbfbfa",
      show: process.env.CRITIQS_DESKTOP_HIDE_WINDOW !== "1",
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        preload: SHELL_PRELOAD_PATH,
      },
    });

    const guardShellNavigation = (event: Electron.Event, url: string) => {
      if (!isTrustedShellFrameUrl(url, RENDERER_HTML_PATH, devServerUrl)) {
        event.preventDefault();
      }
    };
    mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    mainWindow.webContents.on("will-navigate", guardShellNavigation);
    mainWindow.webContents.on("will-redirect", guardShellNavigation);

    previewManager = new PreviewManager(mainWindow, {
      previewPreloadPath: PREVIEW_PRELOAD_PATH,
      initialAllowSelfSignedLocal: projectStore.getState().settings.allowSelfSignedLocal,
      getTarget: () => activeTarget,
      getAuthState: () => authManager.getPublicState(),
      onStateChanged: (state) => {
        if (mainWindow !== null && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(SHELL_CHANNELS.previewStateChanged, state);
        }
      },
      onOpenExternal: async (url) => {
        const safeUrl = parseExternalHttpUrl(url);
        if (safeUrl !== null) {
          await shell.openExternal(safeUrl);
        }
      },
    });

    mainWindow.on("closed", () => {
      unsubscribeDeepLinks();
      previewManager?.destroy();
      previewManager = null;
      mainWindow = null;
    });

    if (devServerUrl !== null) {
      void mainWindow.loadURL(devServerUrl);
    } else if (existsSync(RENDERER_HTML_PATH)) {
      void mainWindow.loadFile(RENDERER_HTML_PATH);
    } else {
      throw new Error(`Missing built renderer HTML at ${RENDERER_HTML_PATH}. Run bun run --filter '@critiqs/desktop' build.`);
    }
  };

  // Shell IPC handlers (strictly limited to trusted shell renderer main frame URL).
  ipcMain.handle(SHELL_CHANNELS.getEnvironment, (event) => {
    requireShellSender(event);
    return environment;
  });
  ipcMain.handle(SHELL_CHANNELS.getAuthState, (event) => {
    requireShellSender(event);
    return authManager.getPublicState();
  });
  ipcMain.handle(SHELL_CHANNELS.startDeviceSignIn, async (event) => {
    requireShellSender(event);
    return await authManager.startDeviceSignIn();
  });
  ipcMain.handle(SHELL_CHANNELS.cancelDeviceSignIn, (event) => {
    requireShellSender(event);
    return authManager.cancelDeviceSignIn();
  });
  ipcMain.handle(SHELL_CHANNELS.signOut, async (event) => {
    requireShellSender(event);
    return await authManager.signOut();
  });
  ipcMain.handle(SHELL_CHANNELS.getAccessToken, async (event, forceRefresh?: boolean) => {
    requireShellSender(event);
    return await authManager.getAccessToken({ forceRefresh: forceRefresh === true });
  });
  ipcMain.handle(SHELL_CHANNELS.setDisplayName, async (event, name: unknown) => {
    requireShellSender(event);
    if (typeof name !== "string") throw new Error("Display name must be a string.");
    return await authManager.setDisplayName(name);
  });

  ipcMain.handle(SHELL_CHANNELS.getStoreState, (event) => {
    requireShellSender(event);
    return projectStore.getState();
  });
  ipcMain.handle(SHELL_CHANNELS.upsertProjectLink, (event, input: UpsertProjectLinkInput) => {
    requireShellSender(event);
    return projectStore.upsertLink(input);
  });
  ipcMain.handle(SHELL_CHANNELS.removeProjectLink, (event, projectId: unknown) => {
    requireShellSender(event);
    if (typeof projectId !== "string") throw new Error("projectId must be a string.");
    projectStore.removeLink(projectId);
  });
  ipcMain.handle(SHELL_CHANNELS.updateSettings, (event, patch: Partial<DesktopSettings>) => {
    requireShellSender(event);
    return projectStore.updateSettings(patch);
  });
  ipcMain.handle(SHELL_CHANNELS.listLocalProjects, async (event) => {
    requireShellSender(event);
    return localServer === null ? [] : await localServer.listLocalProjectsWithActivity();
  });
  ipcMain.handle(SHELL_CHANNELS.createLocalProject, async (event, input: CreateLocalProjectInput) => {
    requireShellSender(event);
    if (localServer === null) throw new Error("Local SQLite server is not running.");
    return await localServer.createLocalProject(input);
  });
  ipcMain.handle(SHELL_CHANNELS.deleteLocalProject, async (event, projectId: unknown) => {
    requireShellSender(event);
    if (typeof projectId !== "string") throw new Error("projectId must be a string.");
    if (localServer === null) throw new Error("Local SQLite server is not running.");
    await localServer.deleteLocalProject(projectId);
  });
  ipcMain.handle(SHELL_CHANNELS.pickFolder, async (event) => {
    requireShellSender(event);
    if (mainWindow === null || mainWindow.isDestroyed()) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "Choose local project folder",
      properties: ["openDirectory", "createDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle(SHELL_CHANNELS.getPreviewState, (event) => {
    requireShellSender(event);
    if (previewManager === null) throw new Error("Preview view is not available.");
    return previewManager.getState();
  });
  ipcMain.handle(SHELL_CHANNELS.previewNavigate, async (event, rawUrl: unknown) => {
    requireShellSender(event);
    if (typeof rawUrl !== "string") throw new Error("URL must be a string.");
    if (previewManager === null) throw new Error("Preview view is not available.");
    const next = await previewManager.loadUrl(rawUrl);
    if (next.url) projectStore.updateSettings({ lastPreviewUrl: next.url });
    return next;
  });
  ipcMain.handle(SHELL_CHANNELS.previewBack, (event) => {
    requireShellSender(event);
    if (previewManager === null) throw new Error("Preview view is not available.");
    return previewManager.goBack();
  });
  ipcMain.handle(SHELL_CHANNELS.previewForward, (event) => {
    requireShellSender(event);
    if (previewManager === null) throw new Error("Preview view is not available.");
    return previewManager.goForward();
  });
  ipcMain.handle(SHELL_CHANNELS.previewReload, (event) => {
    requireShellSender(event);
    if (previewManager === null) throw new Error("Preview view is not available.");
    return previewManager.reload();
  });
  ipcMain.handle(SHELL_CHANNELS.previewSetViewport, (event, preset: unknown) => {
    requireShellSender(event);
    if (!isViewportPresetId(preset)) throw new Error(`Invalid viewport preset: ${String(preset)}`);
    if (previewManager === null) throw new Error("Preview view is not available.");
    return previewManager.setViewport(preset);
  });
  ipcMain.handle(SHELL_CHANNELS.previewSetBounds, (event, rawBounds: unknown) => {
    requireShellSender(event);
    const bounds = parsePreviewBoundsInput(rawBounds);
    if (bounds === null) throw new Error("Invalid preview bounds.");
    previewManager?.setBounds(bounds);
  });
  ipcMain.handle(SHELL_CHANNELS.previewSetVisible, (event, visible: unknown) => {
    requireShellSender(event);
    previewManager?.setVisible(visible === true);
  });
  ipcMain.handle(SHELL_CHANNELS.previewToggleDevTools, (event) => {
    requireShellSender(event);
    if (previewManager === null) throw new Error("Preview view is not available.");
    return previewManager.toggleDevTools();
  });
  ipcMain.handle(SHELL_CHANNELS.previewSetAllowSelfSignedLocal, (event, allow: unknown) => {
    requireShellSender(event);
    if (previewManager === null) throw new Error("Preview view is not available.");
    const allowed = allow === true;
    projectStore.updateSettings({ allowSelfSignedLocal: allowed });
    return previewManager.setAllowSelfSignedLocal(allowed);
  });
  ipcMain.handle(SHELL_CHANNELS.previewSetActiveTarget, (event, target: unknown) => {
    requireShellSender(event);
    if (!isActiveTargetInput(target)) throw new Error("Invalid active preview target.");
    if (previewManager === null) throw new Error("Preview view is not available.");
    if (target.mode === "local") {
      if (localServer === null) throw new Error("Local SQLite server is not running.");
      activeTarget = {
        mode: "local",
        projectId: target.projectId,
        localServerUrl: localServer.getBaseUrl(),
      };
    } else if (target.mode === "cloud") {
      const deployment = authManager.getDeploymentUrls();
      activeTarget = {
        mode: "cloud",
        projectId: target.projectId,
        backendUrl: deployment?.backendUrl ?? backendUrl,
        signInUrl: deployment?.signInUrl ?? target.signInUrl,
      };
    } else {
      activeTarget = { mode: "none" };
    }
    return previewManager.setActiveTarget(activeTarget);
  });
  ipcMain.handle(SHELL_CHANNELS.previewToggleOverlay, (event) => {
    requireShellSender(event);
    previewManager?.toggleOverlay();
  });

  ipcMain.handle(SHELL_CHANNELS.openExternalUrl, async (event, rawUrl: unknown) => {
    requireShellSender(event);
    if (typeof rawUrl !== "string") return false;
    const safeUrl = parseExternalHttpUrl(rawUrl);
    if (safeUrl === null) return false;
    await shell.openExternal(safeUrl);
    return true;
  });

  ipcMain.handle(SHELL_CHANNELS.consumePendingDeepLinks, (event) => {
    requireShellSender(event);
    const drained = deepLinks.consumePending();
    unsubscribeDeepLinks();
    deepLinkUnsubscribe = deepLinks.onTarget((target) => {
      if (mainWindow !== null && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
        mainWindow.webContents.send(SHELL_CHANNELS.deepLink, target);
      }
    });
    return drained;
  });

  ipcMain.handle(
    SHELL_CHANNELS.extensionInvoke,
    async (event, namespace: unknown, action: unknown, payload?: unknown) => {
      requireShellSender(event);
      if (!isExtensionNamespace(namespace)) {
        throw new Error(`Unsupported desktop extension namespace: ${String(namespace)}`);
      }
      if (typeof action !== "string" || action.length === 0) {
        throw new Error("Extension action must be a non-empty string.");
      }
      return await extensionHost.invoke(namespace, action, payload);
    },
  );

  // Preview preload IPC handlers (strictly limited to isolated preview main frame; ZERO refresh tokens).
  ipcMain.handle(PREVIEW_CHANNELS.getTarget, (event) => {
    requirePreviewSender(event);
    return activeTarget;
  });
  ipcMain.handle(PREVIEW_CHANNELS.getSession, (event) => {
    requirePreviewSender(event);
    return authManager.getPublicState();
  });
  ipcMain.handle(PREVIEW_CHANNELS.getToken, async (event, forceRefresh?: boolean) => {
    requirePreviewSender(event);
    if (activeTarget.mode !== "cloud") return null;
    return await authManager.getAccessToken({ forceRefresh: forceRefresh === true });
  });
  ipcMain.handle(PREVIEW_CHANNELS.requestSignIn, (event) => {
    requirePreviewSender(event);
    if (mainWindow !== null && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      mainWindow.webContents.send(SHELL_CHANNELS.signInRequested);
    }
  });
  ipcMain.handle(PREVIEW_CHANNELS.signOut, async (event) => {
    requirePreviewSender(event);
    await authManager.signOut();
  });
  ipcMain.handle(PREVIEW_CHANNELS.setDisplayName, async (event, name: unknown) => {
    requirePreviewSender(event);
    if (activeTarget.mode !== "cloud") return false;
    if (typeof name !== "string") throw new Error("Display name must be a string.");
    return await authManager.setDisplayName(name);
  });
  ipcMain.handle(PREVIEW_CHANNELS.capturePage, async (event) => {
    requirePreviewSender(event);
    return previewManager === null ? null : await previewManager.capturePageDataUrl();
  });
  ipcMain.handle(PREVIEW_CHANNELS.localFetch, async (event, request: LocalFetchRequest) => {
    requirePreviewSender(event);
    if (activeTarget.mode !== "local" || localServer === null) {
      throw new Error("Local SQLite fetch is only allowed when a local project is active.");
    }
    return await localServer.proxyFetch(request);
  });
  ipcMain.on(PREVIEW_CHANNELS.reportOverlayStatus, (event, status: unknown, error?: unknown) => {
    try {
      requirePreviewSender(event);
    } catch {
      return;
    }
    const parsed = parseOverlayStatusReport(status, error);
    if (parsed === null) return;
    previewManager?.reportOverlayStatus(parsed.status, parsed.error);
  });

  createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", (event) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    extensionHost.dispose();
    authManager.cancelDeviceSignIn();
    if (localServer === null) return;
    event.preventDefault();
    const serverToClose = localServer;
    localServer = null;
    void serverToClose.close().finally(() => app.quit());
  });
}
