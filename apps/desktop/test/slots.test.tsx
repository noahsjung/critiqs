import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DesktopApp } from "../src/renderer/DesktopApp.tsx";
import type { DesktopShellApi } from "../src/shared/ipc.ts";
import type { DesktopPluginRegistry, DesktopSlotContext } from "../src/shared/slots.ts";
import type {
  DesktopAuthState,
  LocalSqliteProject,
  PreviewState,
  ProjectStoreState,
} from "../src/shared/types.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root !== null) {
    act(() => root!.unmount());
    root = null;
  }
  container?.remove();
  container = null;
});

function createMinimalShell(project: LocalSqliteProject): { api: DesktopShellApi; visibilityCalls: boolean[] } {
  const auth: DesktopAuthState = { status: "signed-out", encryptionAvailable: true, error: null };
  const storeState: ProjectStoreState = {
    links: {},
    localProjects: [project],
    settings: {
      allowSelfSignedLocal: false,
      lastSelectedProjectId: project.id,
      lastPreviewUrl: project.previewUrl,
      sidebarWidth: 268,
    },
  };
  const preview: PreviewState = {
    url: project.previewUrl ?? "",
    title: "Slot Demo",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    viewport: "fit",
    visible: true,
    devToolsOpen: false,
    allowSelfSignedLocal: false,
    overlayStatus: "active",
    overlayError: null,
    certificateErrorUrl: null,
    lastError: null,
  };
  const visibilityCalls: boolean[] = [];

  const api: DesktopShellApi = {
    getEnvironment: async () => ({ platform: "linux", path: "/usr/bin", tools: [], backendUrl: "" }),
    getAuthState: async () => auth,
    startDeviceSignIn: async () => auth,
    cancelDeviceSignIn: async () => auth,
    signOut: async () => auth,
    getAccessToken: async () => null,
    setDisplayName: async () => true,
    onAuthChanged: () => () => {},
    onSignInRequested: () => () => {},
    getStoreState: async () => storeState,
    upsertProjectLink: async (input) => ({
      projectId: input.projectId,
      localFolderPath: input.localFolderPath ?? null,
      devCommand: input.devCommand ?? null,
      previewUrl: input.previewUrl ?? null,
      framework: input.framework ?? "unknown",
      doctorStatus: input.doctorStatus ?? "unknown",
      updatedAt: Date.now(),
    }),
    removeProjectLink: async () => {},
    updateSettings: async (patch) => ({ ...storeState.settings, ...patch }),
    listLocalProjects: async () => [project],
    createLocalProject: async (input) => ({
      id: "new_1",
      name: input.name,
      previewUrl: input.previewUrl ?? null,
      localFolderPath: input.localFolderPath ?? null,
      devCommand: input.devCommand ?? null,
      framework: input.framework ?? "unknown",
      doctorStatus: "unknown",
      createdAt: Date.now(),
      lastActivityAt: null,
      openCount: 0,
      unreadCount: 0,
    }),
    deleteLocalProject: async () => {},
    pickFolder: async () => null,
    onStoreChanged: () => () => {},
    getPreviewState: async () => preview,
    previewNavigate: async (url) => ({ ...preview, url }),
    previewBack: async () => preview,
    previewForward: async () => preview,
    previewReload: async () => preview,
    previewSetViewport: async (viewport) => ({ ...preview, viewport }),
    previewSetBounds: async () => {},
    previewSetVisible: async (visible) => {
      visibilityCalls.push(visible);
    },
    previewToggleDevTools: async () => preview,
    previewSetAllowSelfSignedLocal: async (allow) => ({ ...preview, allowSelfSignedLocal: allow }),
    previewSetActiveTarget: async () => preview,
    previewToggleOverlay: async () => {},
    onPreviewStateChanged: () => () => {},
    openExternalUrl: async () => true,
    consumePendingDeepLinks: async () => [],
    onDeepLink: () => () => {},
    extensions: {
      invoke: async <TResult,>() => undefined as TResult,
      subscribe: () => () => {},
    },
  };

  return { api, visibilityCalls };
}

describe("DesktopPluginRegistry slots", () => {
  test("renders all Track B and Track C custom slots and honors setOverlayModalOpen", async () => {
    const project: LocalSqliteProject = {
      id: "local_slot",
      name: "Plugin Host",
      previewUrl: "http://localhost:5173/",
      localFolderPath: "/home/dev/host",
      devCommand: "bun run dev",
      framework: "vite",
      doctorStatus: "healthy",
      createdAt: 1,
      lastActivityAt: 2,
      openCount: 1,
      unreadCount: 0,
    };
    const { api, visibilityCalls } = createMinimalShell(project);
    let capturedContext: DesktopSlotContext | null = null;

    const plugins: DesktopPluginRegistry = {
      workflows: {
        renderInstallCritiqsAction: () => <button type="button" data-testid="slot-install">Custom Install</button>,
        renderCreateProjectAction: () => <button type="button" data-testid="slot-create">Custom Create</button>,
        renderDevServerTrigger: () => <button type="button" data-testid="slot-dev-trigger">Start Dev</button>,
        renderDevServerDrawer: () => <div data-testid="slot-dev-drawer">Dev Server Logs</div>,
        renderDoctorBadge: (_ctx, active) => (
          <span data-testid="slot-doctor">{active.doctorStatus}</span>
        ),
      },
      localAi: {
        renderLocalAiSettingsAction: (ctx) => {
          capturedContext = ctx;
          return (
            <button
              type="button"
              data-testid="slot-ai-settings"
              onClick={() => ctx.setOverlayModalOpen(true)}
            >
              AI Settings
            </button>
          );
        },
        renderFixWithAgentAction: () => <button type="button" data-testid="slot-fix-agent">Fix with Agent</button>,
        renderLocalAiStatus: () => <span data-testid="slot-ai-status">Claude Ready</span>,
      },
    };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(<DesktopApp shell={api} plugins={plugins} />);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="slot-install"]')?.textContent).toBe("Custom Install");
    expect(container.querySelector('[data-testid="slot-create"]')?.textContent).toBe("Custom Create");
    expect(container.querySelector('[data-testid="slot-dev-trigger"]')?.textContent).toBe("Start Dev");
    expect(container.querySelector('[data-testid="slot-dev-drawer"]')?.textContent).toBe("Dev Server Logs");
    expect(container.querySelector('[data-testid="slot-doctor"]')?.textContent).toBe("healthy");
    expect(container.querySelector('[data-testid="slot-ai-settings"]')?.textContent).toBe("AI Settings");
    expect(container.querySelector('[data-testid="slot-fix-agent"]')?.textContent).toBe("Fix with Agent");
    expect(container.querySelector('[data-testid="slot-ai-status"]')?.textContent).toBe("Claude Ready");

    expect(visibilityCalls[visibilityCalls.length - 1]).toBe(true);
    const aiSettingsBtn = container.querySelector<HTMLButtonElement>('[data-testid="slot-ai-settings"]')!;
    act(() => aiSettingsBtn.click());
    expect(visibilityCalls[visibilityCalls.length - 1]).toBe(false);

    act(() => capturedContext!.setOverlayModalOpen(false));
    expect(visibilityCalls[visibilityCalls.length - 1]).toBe(true);
  });
});
