import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { DesktopApp } from "../src/renderer/DesktopApp.tsx";
import type { DesktopShellApi } from "../src/shared/ipc.ts";
import type {
  ActivePreviewTarget,
  CreateLocalProjectInput,
  DeepLinkTarget,
  DesktopAuthState,
  DesktopSettings,
  LocalProjectLink,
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

interface MockShellHandle {
  api: DesktopShellApi;
  visibilityCalls: boolean[];
  navigatedUrls: string[];
  activeTargets: ActivePreviewTarget[];
  createdInputs: CreateLocalProjectInput[];
  savedLinks: LocalProjectLink[];
  emitSignInRequested(): void;
  emitDeepLink(target: DeepLinkTarget): void;
}

function createMockShell(options: {
  initialAuth?: DesktopAuthState;
  initialLocalProjects?: LocalSqliteProject[];
  pendingDeepLinks?: DeepLinkTarget[];
} = {}): MockShellHandle {
  let auth: DesktopAuthState = options.initialAuth ?? {
    status: "signed-out",
    encryptionAvailable: true,
    error: null,
  };
  let localProjects: LocalSqliteProject[] = [...(options.initialLocalProjects ?? [])];
  let storeState: ProjectStoreState = {
    links: {},
    localProjects,
    settings: {
      allowSelfSignedLocal: false,
      lastSelectedProjectId: null,
      lastPreviewUrl: null,
      sidebarWidth: 268,
    },
  };
  let preview: PreviewState = {
    url: "",
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    viewport: "fit",
    visible: true,
    devToolsOpen: false,
    allowSelfSignedLocal: false,
    overlayStatus: "inactive",
    overlayError: null,
    certificateErrorUrl: null,
    lastError: null,
  };

  const authListeners = new Set<(state: DesktopAuthState) => void>();
  const signInListeners = new Set<() => void>();
  const storeListeners = new Set<(state: ProjectStoreState) => void>();
  const previewListeners = new Set<(state: PreviewState) => void>();
  const deepLinkListeners = new Set<(target: DeepLinkTarget) => void>();
  let pendingDeepLinks = [...(options.pendingDeepLinks ?? [])];

  const visibilityCalls: boolean[] = [];
  const navigatedUrls: string[] = [];
  const activeTargets: ActivePreviewTarget[] = [];
  const createdInputs: CreateLocalProjectInput[] = [];
  const savedLinks: LocalProjectLink[] = [];

  const api: DesktopShellApi = {
    getEnvironment: async () => ({
      platform: "linux",
      path: "/usr/bin",
      tools: [],
      backendUrl: "",
    }),
    getAuthState: async () => auth,
    startDeviceSignIn: async () => {
      auth = {
        status: "awaiting-approval",
        encryptionAvailable: true,
        prompt: {
          userCode: "WXYZ-1234",
          verificationUrl: "https://auth.example.com/auth/device",
          expiresAt: Date.now() + 300_000,
          backendOrigin: "https://backend.example.com",
          siteOrigin: "https://site.example.com",
        },
      };
      for (const listener of authListeners) listener(auth);
      return auth;
    },
    cancelDeviceSignIn: async () => {
      auth = { status: "signed-out", encryptionAvailable: true, error: null };
      for (const listener of authListeners) listener(auth);
      return auth;
    },
    signOut: async () => {
      auth = { status: "signed-out", encryptionAvailable: true, error: null };
      for (const listener of authListeners) listener(auth);
      return auth;
    },
    getAccessToken: async () => null,
    setDisplayName: async () => true,
    onAuthChanged: (listener) => {
      authListeners.add(listener);
      return () => authListeners.delete(listener);
    },
    onSignInRequested: (listener) => {
      signInListeners.add(listener);
      return () => signInListeners.delete(listener);
    },

    getStoreState: async () => storeState,
    upsertProjectLink: async (input) => {
      const saved: LocalProjectLink = {
        projectId: input.projectId,
        localFolderPath: input.localFolderPath ?? null,
        devCommand: input.devCommand ?? null,
        previewUrl: input.previewUrl ?? null,
        framework: input.framework ?? "unknown",
        doctorStatus: input.doctorStatus ?? "unknown",
        updatedAt: Date.now(),
      };
      savedLinks.push(saved);
      storeState = { ...storeState, links: { ...storeState.links, [saved.projectId]: saved } };
      for (const listener of storeListeners) listener(storeState);
      return saved;
    },
    removeProjectLink: async (projectId) => {
      const nextLinks = { ...storeState.links };
      delete nextLinks[projectId];
      storeState = { ...storeState, links: nextLinks };
      for (const listener of storeListeners) listener(storeState);
    },
    updateSettings: async (patch: Partial<DesktopSettings>) => {
      storeState = { ...storeState, settings: { ...storeState.settings, ...patch } };
      for (const listener of storeListeners) listener(storeState);
      return storeState.settings;
    },
    listLocalProjects: async () => localProjects,
    createLocalProject: async (input) => {
      createdInputs.push(input);
      const created: LocalSqliteProject = {
        id: `local_${createdInputs.length}`,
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
      };
      localProjects = [created, ...localProjects];
      storeState = { ...storeState, localProjects };
      for (const listener of storeListeners) listener(storeState);
      return created;
    },
    deleteLocalProject: async (projectId) => {
      localProjects = localProjects.filter((project) => project.id !== projectId);
      storeState = { ...storeState, localProjects };
      for (const listener of storeListeners) listener(storeState);
    },
    pickFolder: async () => "/home/dev/picked-app",
    onStoreChanged: (listener) => {
      storeListeners.add(listener);
      return () => storeListeners.delete(listener);
    },

    getPreviewState: async () => preview,
    previewNavigate: async (url) => {
      navigatedUrls.push(url);
      preview = { ...preview, url };
      for (const listener of previewListeners) listener(preview);
      return preview;
    },
    previewBack: async () => preview,
    previewForward: async () => preview,
    previewReload: async () => preview,
    previewSetViewport: async (viewport) => {
      preview = { ...preview, viewport };
      for (const listener of previewListeners) listener(preview);
      return preview;
    },
    previewSetBounds: async () => {},
    previewSetVisible: async (visible) => {
      visibilityCalls.push(visible);
      preview = { ...preview, visible };
    },
    previewToggleDevTools: async () => {
      preview = { ...preview, devToolsOpen: !preview.devToolsOpen };
      return preview;
    },
    previewSetAllowSelfSignedLocal: async (allow) => {
      preview = { ...preview, allowSelfSignedLocal: allow };
      return preview;
    },
    previewSetActiveTarget: async (target) => {
      activeTargets.push(target);
      preview = { ...preview, overlayStatus: target.mode === "none" ? "inactive" : "active" };
      for (const listener of previewListeners) listener(preview);
      return preview;
    },
    previewToggleOverlay: async () => {},
    onPreviewStateChanged: (listener) => {
      previewListeners.add(listener);
      return () => previewListeners.delete(listener);
    },

    openExternalUrl: async () => true,
    consumePendingDeepLinks: async () => {
      const drained = pendingDeepLinks;
      pendingDeepLinks = [];
      return drained;
    },
    onDeepLink: (listener) => {
      deepLinkListeners.add(listener);
      return () => deepLinkListeners.delete(listener);
    },

    extensions: {
      invoke: async <TResult,>() => undefined as TResult,
      subscribe: () => () => {},
    },
  };

  return {
    api,
    visibilityCalls,
    navigatedUrls,
    activeTargets,
    createdInputs,
    savedLinks,
    emitSignInRequested() {
      for (const listener of signInListeners) listener();
    },
    emitDeepLink(target) {
      for (const listener of deepLinkListeners) listener(target);
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("DesktopApp", () => {
  test("renders calm fallback when desktop bridge is missing", () => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(<DesktopApp />);
    });
    expect(container.textContent).toContain("Desktop bridge unavailable");
  });

  test("hides preview WebContentsView while modals are open and restores visibility on Escape/close", async () => {
    const shell = createMockShell();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(<DesktopApp shell={shell.api} />);
    });
    await flushMicrotasks();

    expect(shell.visibilityCalls[shell.visibilityCalls.length - 1]).toBe(true);

    // Open sign-in via preview overlay IPC signal.
    act(() => {
      shell.emitSignInRequested();
    });
    expect(container.querySelector('[role="dialog"][aria-label="Sign in to Critiqs Cloud"]')).not.toBeNull();
    expect(shell.visibilityCalls[shell.visibilityCalls.length - 1]).toBe(false);

    // Escape closes the modal and restores WebContentsView visibility.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(shell.visibilityCalls[shell.visibilityCalls.length - 1]).toBe(true);

    // Open local project dialog, create a project, verify preview hides and restores.
    const newBtn = container.querySelector<HTMLButtonElement>('button[aria-label="New local project"]')!;
    act(() => newBtn.click());
    expect(shell.visibilityCalls[shell.visibilityCalls.length - 1]).toBe(false);

    const nameInput = container.querySelector<HTMLInputElement>("#local-project-name")!;
    const urlInput = container.querySelector<HTMLInputElement>("#local-project-url")!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(nameInput, "Offline Demo");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
      setter.call(urlInput, "localhost:4173");
      urlInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const form = nameInput.closest("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(shell.createdInputs.length).toBe(1);
    expect(shell.createdInputs[0]?.name).toBe("Offline Demo");
    expect(shell.createdInputs[0]?.previewUrl).toBe("http://localhost:4173/");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(shell.visibilityCalls[shell.visibilityCalls.length - 1]).toBe(true);
    expect(container.textContent).toContain("Offline Demo");
    expect(shell.navigatedUrls).toContain("http://localhost:4173/");
  });

  test("drains pending deep links on mount and handles live deep links", async () => {
    const localProject: LocalSqliteProject = {
      id: "local_dl",
      name: "Deep Link App",
      previewUrl: "http://localhost:3005/",
      localFolderPath: "/home/dev/dl",
      devCommand: "bun dev",
      framework: "vite",
      doctorStatus: "healthy",
      createdAt: 100,
      lastActivityAt: 200,
      openCount: 1,
      unreadCount: 1,
    };
    const shell = createMockShell({
      initialLocalProjects: [localProject],
      pendingDeepLinks: [{ url: "http://localhost:3005/pricing", projectId: "local_dl", threadId: null }],
    });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(<DesktopApp shell={shell.api} />);
    });
    await flushMicrotasks();

    expect(shell.navigatedUrls).toContain("http://localhost:3005/pricing");
    expect(container.querySelector('[data-testid="project-header"]')?.textContent).toContain("Deep Link App");
    expect(shell.activeTargets.some((target) => target.mode === "local" && target.projectId === "local_dl")).toBe(true);

    act(() => {
      shell.emitDeepLink({ url: "http://localhost:3005/about", projectId: "local_dl", threadId: "t1" });
    });
    await flushMicrotasks();
    expect(shell.navigatedUrls).toContain("http://localhost:3005/about");
  });

  test("links a folder via the Link Folder dialog while hiding the preview view", async () => {
    const localProject: LocalSqliteProject = {
      id: "local_link",
      name: "Linkable App",
      previewUrl: "http://localhost:5173/",
      localFolderPath: null,
      devCommand: null,
      framework: "unknown",
      doctorStatus: "unknown",
      createdAt: 100,
      lastActivityAt: null,
      openCount: 0,
      unreadCount: 0,
    };
    const shell = createMockShell({ initialLocalProjects: [localProject] });

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(<DesktopApp shell={shell.api} />);
    });
    await flushMicrotasks();

    const rowBtn = container.querySelector<HTMLButtonElement>('[data-project-id="local_link"] button.workspace-row-name')!;
    act(() => rowBtn.click());
    await flushMicrotasks();

    const folderBtn = container.querySelector<HTMLButtonElement>(".project-header-folder")!;
    act(() => folderBtn.click());
    expect(shell.visibilityCalls[shell.visibilityCalls.length - 1]).toBe(false);

    const chooseBtn = Array.from(container.querySelectorAll("button")).find((button) =>
      button.textContent?.includes("Choose folder"),
    )!;
    await act(async () => {
      chooseBtn.click();
      await Promise.resolve();
    });

    const form = container.querySelector<HTMLFormElement>('[role="dialog"] form')!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    expect(shell.savedLinks.length).toBe(1);
    expect(shell.savedLinks[0]?.localFolderPath).toBe("/home/dev/picked-app");
    expect(shell.visibilityCalls[shell.visibilityCalls.length - 1]).toBe(true);
  });

  test("deep link to an unavailable project detaches previous overlay target before navigating and shows an alert", async () => {
    const projectA: LocalSqliteProject = {
      id: "local_a",
      name: "Project A",
      previewUrl: "http://localhost:3001/",
      localFolderPath: null,
      devCommand: null,
      framework: "vite",
      doctorStatus: "unknown",
      createdAt: 100,
      lastActivityAt: null,
      openCount: 0,
      unreadCount: 0,
    };
    const events: string[] = [];
    const shell = createMockShell({ initialLocalProjects: [projectA] });
    const origSetTarget = shell.api.previewSetActiveTarget;
    const origNavigate = shell.api.previewNavigate;
    shell.api.previewSetActiveTarget = async (target) => {
      events.push(`target:${target.mode === "none" ? "none" : target.projectId}`);
      return await origSetTarget(target);
    };
    shell.api.previewNavigate = async (url) => {
      events.push(`nav:${url}`);
      return await origNavigate(url);
    };

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(<DesktopApp shell={shell.api} />);
    });
    await flushMicrotasks();

    // Select Project A first so overlay is bound to A.
    const rowBtn = container.querySelector<HTMLButtonElement>('[data-project-id="local_a"] button.workspace-row-name')!;
    act(() => rowBtn.click());
    await flushMicrotasks();
    events.length = 0;

    // Deep-link to an unavailable project B with a URL.
    await act(async () => {
      shell.emitDeepLink({ url: "http://localhost:4000/secret", projectId: "missing_proj_b", threadId: null });
      await Promise.resolve();
      await Promise.resolve();
    });
    await flushMicrotasks();

    // Active target MUST be cleared to "none" BEFORE navigating to the new URL.
    expect(events).toEqual(["target:none", "nav:http://localhost:4000/secret"]);
    expect(container.querySelector('[data-testid="deep-link-missing-project"]')?.textContent).toContain("missing_proj_b");
  });
});
