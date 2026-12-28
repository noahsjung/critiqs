import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { siteUrlOf } from "../../../../packages/react/src/deployment.ts";
import type { DesktopShellApi } from "../shared/ipc.ts";
import type { DesktopPluginRegistry, DesktopSlotContext } from "../shared/slots.ts";
import type {
  ActivePreviewTarget,
  CreateLocalProjectInput,
  DeepLinkTarget,
  DesktopAuthState,
  EnvironmentInfo,
  LocalSqliteProject,
  PreviewBounds,
  PreviewState,
  ProjectStoreState,
  UnifiedProject,
  UpsertProjectLinkInput,
  ViewportPresetId,
} from "../shared/types.ts";
import { CloudProjectsProvider, useCloudProjects } from "./cloud-client.tsx";
import { BrowserToolbar } from "./components/BrowserToolbar.tsx";
import { DeviceSignInView } from "./components/DeviceSignInView.tsx";
import { LinkFolderDialog } from "./components/LinkFolderDialog.tsx";
import { LocalProjectDialog } from "./components/LocalProjectDialog.tsx";
import { PreviewStage } from "./components/PreviewStage.tsx";
import { ProjectHeaderBar } from "./components/ProjectHeaderBar.tsx";
import { Sidebar } from "./components/Sidebar.tsx";
import { isLocalHttpsUrl, projectDisplayUrl } from "./format.ts";

export interface DesktopAppProps {
  shell?: DesktopShellApi;
  plugins?: DesktopPluginRegistry;
  backendUrl?: string;
}

const INITIAL_AUTH_STATE: DesktopAuthState = {
  status: "signed-out",
  encryptionAvailable: true,
  error: null,
};

const INITIAL_STORE_STATE: ProjectStoreState = {
  links: {},
  localProjects: [],
  settings: {
    allowSelfSignedLocal: false,
    lastSelectedProjectId: null,
    lastPreviewUrl: null,
    sidebarWidth: 268,
  },
};

const INITIAL_PREVIEW_STATE: PreviewState = {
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

function safeSignInUrl(backendUrl: string): string {
  try {
    return siteUrlOf(backendUrl);
  } catch {
    return backendUrl;
  }
}

function toTargetForProject(project: UnifiedProject, backendUrl: string): ActivePreviewTarget {
  if (project.source === "local") {
    return {
      mode: "local",
      projectId: project.id,
      localServerUrl: "",
    };
  }
  return {
    mode: "cloud",
    projectId: project.id,
    backendUrl,
    signInUrl: safeSignInUrl(backendUrl),
  };
}

function toUnifiedLocalProject(
  project: LocalSqliteProject,
  storeState: ProjectStoreState,
): UnifiedProject {
  const link = storeState.links[project.id];
  return {
    id: project.id,
    source: "local",
    name: project.name,
    organization: null,
    reviewUrl: null,
    previewUrl: link?.previewUrl ?? project.previewUrl,
    localFolderPath: link?.localFolderPath ?? project.localFolderPath,
    devCommand: link?.devCommand ?? project.devCommand,
    framework: link && link.framework !== "unknown" ? link.framework : project.framework,
    doctorStatus: link && link.doctorStatus !== "unknown" ? link.doctorStatus : project.doctorStatus,
    isOwner: true,
    lastActivityAt: project.lastActivityAt,
    activity: {
      open: project.openCount,
      unread: project.unreadCount,
      partial: false,
    },
    thumbnailUrl: null,
  };
}

interface DesktopShellContentProps {
  shell: DesktopShellApi;
  plugins?: DesktopPluginRegistry;
  auth: DesktopAuthState;
  environment: EnvironmentInfo | null;
  storeState: ProjectStoreState;
  localProjects: readonly LocalSqliteProject[];
  localProjectsLoaded: boolean;
  preview: PreviewState;
  resolvedBackendUrl: string;
  onAuthUpdate(state: DesktopAuthState): void;
  onStoreUpdate(updater: (current: ProjectStoreState) => ProjectStoreState): void;
  onLocalProjectsUpdate(updater: (current: readonly LocalSqliteProject[]) => LocalSqliteProject[]): void;
  onPreviewUpdate(state: PreviewState): void;
}

function DesktopShellContent({
  shell,
  plugins,
  auth,
  environment,
  storeState,
  localProjects,
  localProjectsLoaded,
  preview,
  resolvedBackendUrl,
  onAuthUpdate,
  onStoreUpdate,
  onLocalProjectsUpdate,
  onPreviewUpdate,
}: DesktopShellContentProps) {
  const cloud = useCloudProjects();
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    () => storeState.settings.lastSelectedProjectId,
  );
  const [deepLinkProjectId, setDeepLinkProjectId] = useState<string | null>(null);
  const [signInOpen, setSignInOpen] = useState(false);
  const [localProjectModalOpen, setLocalProjectModalOpen] = useState(false);
  const [linkFolderProjectId, setLinkFolderProjectId] = useState<string | null>(null);
  const [pluginModalCount, setPluginModalCount] = useState(0);
  const restoredSelectionRef = useRef(false);
  const appliedTargetKeyRef = useRef<string>("none");
  const projectsRef = useRef<UnifiedProject[]>([]);

  const projects = useMemo<UnifiedProject[]>(() => {
    const mergedCloud = cloud.projects.map((project): UnifiedProject => {
      const link = storeState.links[project.id];
      if (link === undefined) return project;
      return {
        ...project,
        previewUrl: link.previewUrl ?? project.previewUrl,
        localFolderPath: link.localFolderPath ?? project.localFolderPath,
        devCommand: link.devCommand ?? project.devCommand,
        framework: link.framework !== "unknown" ? link.framework : project.framework,
        doctorStatus: link.doctorStatus !== "unknown" ? link.doctorStatus : project.doctorStatus,
      };
    });
    const mergedLocal = localProjects.map((project) => toUnifiedLocalProject(project, storeState));
    return [...mergedCloud, ...mergedLocal];
  }, [cloud.projects, localProjects, storeState]);
  projectsRef.current = projects;

  const activeProject = useMemo(
    () => (selectedProjectId === null ? null : (projects.find((project) => project.id === selectedProjectId) ?? null)),
    [projects, selectedProjectId],
  );

  const linkFolderProject = useMemo(
    () =>
      linkFolderProjectId === null
        ? null
        : (projects.find((project) => project.id === linkFolderProjectId) ?? null),
    [projects, linkFolderProjectId],
  );

  // Restore lastSelectedProjectId once store settings arrive, unless user already picked a project.
  useEffect(() => {
    if (restoredSelectionRef.current) return;
    if (storeState.settings.lastSelectedProjectId !== null) {
      restoredSelectionRef.current = true;
      setSelectedProjectId((current) => current ?? storeState.settings.lastSelectedProjectId);
    }
  }, [storeState.settings.lastSelectedProjectId]);

  // Keep Chromium's native WebContentsView hidden underneath any open React modal dialog.
  const anyModalOpen =
    signInOpen || localProjectModalOpen || linkFolderProject !== null || pluginModalCount > 0;
  useEffect(() => {
    void shell.previewSetVisible(!anyModalOpen);
  }, [shell, anyModalOpen]);

  // Sync active preview target whenever the selected project resolves or clears.
  // Clearing to `none` when `activeProject === null` guarantees comments never land in a prior project.
  useEffect(() => {
    if (activeProject === null) {
      if (appliedTargetKeyRef.current !== "none") {
        appliedTargetKeyRef.current = "none";
        void shell.previewSetActiveTarget({ mode: "none" }).then(onPreviewUpdate, () => {});
      }
      return;
    }
    if (deepLinkProjectId === activeProject.id) {
      setDeepLinkProjectId(null);
      void shell.updateSettings({ lastSelectedProjectId: activeProject.id }).catch(() => {});
    }
    const target = toTargetForProject(activeProject, resolvedBackendUrl);
    const key = `${target.mode}:${activeProject.id}:${target.mode === "cloud" ? target.backendUrl : ""}`;
    if (appliedTargetKeyRef.current === key) return;
    appliedTargetKeyRef.current = key;
    void shell.previewSetActiveTarget(target).then(onPreviewUpdate, () => {});
  }, [activeProject, deepLinkProjectId, resolvedBackendUrl, shell, onPreviewUpdate]);

  // Listen for sign-in prompts coming from the embedded preview overlay.
  useEffect(() => {
    return shell.onSignInRequested(() => {
      setSignInOpen(true);
    });
  }, [shell]);

  const applyDeepLink = useCallback(
    async (target: DeepLinkTarget) => {
      if (target.projectId !== null) {
        restoredSelectionRef.current = true;
        setSelectedProjectId(target.projectId);
        const matched = projectsRef.current.find((entry) => entry.id === target.projectId) ?? null;
        if (matched !== null) {
          setDeepLinkProjectId(null);
          const resolvedTarget = toTargetForProject(matched, resolvedBackendUrl);
          appliedTargetKeyRef.current = `${resolvedTarget.mode}:${matched.id}:${resolvedTarget.mode === "cloud" ? resolvedTarget.backendUrl : ""}`;
          void shell.updateSettings({ lastSelectedProjectId: matched.id }).catch(() => {});
          await shell.previewSetActiveTarget(resolvedTarget).then(onPreviewUpdate, () => {});
        } else {
          setDeepLinkProjectId(target.projectId);
          appliedTargetKeyRef.current = "none";
          await shell.previewSetActiveTarget({ mode: "none" }).then(onPreviewUpdate, () => {});
        }
      }
      if (target.url !== null) {
        void shell.previewNavigate(target.url).then(onPreviewUpdate, () => {});
      }
    },
    [resolvedBackendUrl, shell, onPreviewUpdate],
  );

  // Drain queued deep links once on mount and subscribe to live ones.
  useEffect(() => {
    let active = true;
    const unsubscribe = shell.onDeepLink((target) => {
      if (active) void applyDeepLink(target);
    });
    void shell.consumePendingDeepLinks().then(
      (pending) => {
        if (!active) return;
        for (const target of pending) {
          void applyDeepLink(target);
        }
      },
      () => {},
    );
    return () => {
      active = false;
      unsubscribe();
    };
  }, [shell, applyDeepLink]);

  // Escape closes the topmost built-in modal.
  useEffect(() => {
    if (!signInOpen && !localProjectModalOpen && linkFolderProject === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (linkFolderProject !== null) {
        setLinkFolderProjectId(null);
      } else if (localProjectModalOpen) {
        setLocalProjectModalOpen(false);
      } else if (signInOpen) {
        setSignInOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [signInOpen, localProjectModalOpen, linkFolderProject]);

  const openPreviewUrl = useCallback(
    (url: string) => {
      void shell.previewNavigate(url).then(onPreviewUpdate, () => {});
    },
    [shell, onPreviewUpdate],
  );

  const selectProject = useCallback(
    (projectId: string) => {
      restoredSelectionRef.current = true;
      setDeepLinkProjectId(null);
      setSelectedProjectId(projectId);
      void shell.updateSettings({ lastSelectedProjectId: projectId }).catch(() => {});
      const project = projects.find((entry) => entry.id === projectId);
      if (project === undefined) return;
      const target = toTargetForProject(project, resolvedBackendUrl);
      appliedTargetKeyRef.current = `${target.mode}:${project.id}:${target.mode === "cloud" ? target.backendUrl : ""}`;
      void shell.previewSetActiveTarget(target).then(onPreviewUpdate, () => {});
      const url = projectDisplayUrl(project);
      if (url !== null) {
        void shell.previewNavigate(url).then(onPreviewUpdate, () => {});
      }
    },
    [projects, resolvedBackendUrl, shell, onPreviewUpdate],
  );

  const setOverlayModalOpen = useCallback((open: boolean) => {
    setPluginModalCount((count) => (open ? count + 1 : Math.max(0, count - 1)));
  }, []);

  const openLinkFolderDialog = useCallback((projectId: string) => {
    setLinkFolderProjectId(projectId);
  }, []);

  const openCreateLocalProjectDialog = useCallback(() => {
    setLocalProjectModalOpen(true);
  }, []);

  const openSignInDialog = useCallback(() => {
    setSignInOpen(true);
  }, []);

  const slotContext = useMemo<DesktopSlotContext>(
    () => ({
      auth,
      environment,
      projects,
      activeProject,
      preview,
      extensions: shell.extensions,
      openPreviewUrl,
      selectProject,
      openLinkFolderDialog,
      openCreateLocalProjectDialog,
      openSignInDialog,
      setOverlayModalOpen,
    }),
    [
      auth,
      environment,
      projects,
      activeProject,
      preview,
      shell.extensions,
      openPreviewUrl,
      selectProject,
      openLinkFolderDialog,
      openCreateLocalProjectDialog,
      openSignInDialog,
      setOverlayModalOpen,
    ],
  );

  const handleCreateLocal = useCallback(
    async (input: CreateLocalProjectInput) => {
      const created = await shell.createLocalProject(input);
      onLocalProjectsUpdate((current) => [
        created,
        ...current.filter((entry) => entry.id !== created.id),
      ]);
      restoredSelectionRef.current = true;
      setSelectedProjectId(created.id);
      const target: ActivePreviewTarget = {
        mode: "local",
        projectId: created.id,
        localServerUrl: "",
      };
      appliedTargetKeyRef.current = `local:${created.id}:`;
      void shell.updateSettings({ lastSelectedProjectId: created.id }).catch(() => {});
      void shell.previewSetActiveTarget(target).then(onPreviewUpdate, () => {});
      if (created.previewUrl !== null) {
        void shell.previewNavigate(created.previewUrl).then(onPreviewUpdate, () => {});
      }
    },
    [shell, onLocalProjectsUpdate, onPreviewUpdate],
  );

  const handleDeleteLocal = useCallback(
    (projectId: string) => {
      void shell.deleteLocalProject(projectId).then(() => {
        onLocalProjectsUpdate((current) => current.filter((entry) => entry.id !== projectId));
        if (selectedProjectId === projectId) {
          setSelectedProjectId(null);
          appliedTargetKeyRef.current = "none";
          void shell.previewSetActiveTarget({ mode: "none" }).then(onPreviewUpdate, () => {});
        }
      }, () => {});
    },
    [shell, onLocalProjectsUpdate, selectedProjectId, onPreviewUpdate],
  );

  const handleSaveLink = useCallback(
    async (input: UpsertProjectLinkInput) => {
      const saved = await shell.upsertProjectLink(input);
      onStoreUpdate((current) => ({
        ...current,
        links: { ...current.links, [saved.projectId]: saved },
      }));
    },
    [shell, onStoreUpdate],
  );

  const handleRemoveLink = useCallback(
    async (projectId: string) => {
      await shell.removeProjectLink(projectId);
      onStoreUpdate((current) => {
        const nextLinks = { ...current.links };
        delete nextLinks[projectId];
        return { ...current, links: nextLinks };
      });
    },
    [shell, onStoreUpdate],
  );

  const handleBoundsChange = useCallback(
    (bounds: PreviewBounds) => {
      void shell.previewSetBounds(bounds);
    },
    [shell],
  );

  const handleViewportChange = useCallback(
    (viewport: ViewportPresetId) => {
      void shell.previewSetViewport(viewport).then(onPreviewUpdate, () => {});
    },
    [shell, onPreviewUpdate],
  );

  const handleToggleSelfSignedLocal = useCallback(() => {
    const nextAllow = !preview.allowSelfSignedLocal;
    void shell.previewSetAllowSelfSignedLocal(nextAllow).then((updated) => {
      onPreviewUpdate(updated);
      if (nextAllow && preview.certificateErrorUrl !== null && isLocalHttpsUrl(preview.certificateErrorUrl)) {
        void shell.previewNavigate(preview.certificateErrorUrl).then(onPreviewUpdate, () => {});
      }
    }, () => {});
  }, [shell, preview.allowSelfSignedLocal, preview.certificateErrorUrl, onPreviewUpdate]);

  const handleTrustLocalHttps = useCallback(() => {
    const certUrl = preview.certificateErrorUrl;
    void shell.previewSetAllowSelfSignedLocal(true).then((updated) => {
      onPreviewUpdate(updated);
      if (certUrl !== null && isLocalHttpsUrl(certUrl)) {
        void shell.previewNavigate(certUrl).then(onPreviewUpdate, () => {});
      }
    }, () => {});
  }, [shell, preview.certificateErrorUrl, onPreviewUpdate]);

  const handleStartSignIn = useCallback(() => {
    void shell.startDeviceSignIn().then(onAuthUpdate, () => {});
  }, [shell, onAuthUpdate]);

  const handleCancelSignIn = useCallback(() => {
    void shell.cancelDeviceSignIn().then(onAuthUpdate, () => {});
  }, [shell, onAuthUpdate]);

  const handleSignOut = useCallback(() => {
    void shell.signOut().then(onAuthUpdate, () => {});
  }, [shell, onAuthUpdate]);

  const handleOpenExternal = useCallback(
    (url: string) => {
      void shell.openExternalUrl(url);
    },
    [shell],
  );

  return (
    <div className="desktop-shell">
      {sidebarOpen && (
        <Sidebar
          auth={auth}
          projects={projects}
          organizations={cloud.organizations}
          selectedProjectId={selectedProjectId}
          cloudLoading={cloud.loading}
          cloudError={cloud.error}
          plugins={plugins}
          slotContext={slotContext}
          onSelectProject={selectProject}
          onOpenSignIn={openSignInDialog}
          onSignOut={handleSignOut}
          onOpenCreateLocal={openCreateLocalProjectDialog}
          onOpenLinkFolder={openLinkFolderDialog}
          onDeleteLocalProject={handleDeleteLocal}
        />
      )}

      <div className="workspace-column">
        <BrowserToolbar
          preview={preview}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((open) => !open)}
          onBack={() => {
            void shell.previewBack().then(onPreviewUpdate, () => {});
          }}
          onForward={() => {
            void shell.previewForward().then(onPreviewUpdate, () => {});
          }}
          onReload={() => {
            void shell.previewReload().then(onPreviewUpdate, () => {});
          }}
          onNavigate={openPreviewUrl}
          onSetViewport={handleViewportChange}
          onToggleOverlay={() => {
            void shell.previewToggleOverlay();
          }}
          onToggleSelfSignedLocal={handleToggleSelfSignedLocal}
          onToggleDevTools={() => {
            void shell.previewToggleDevTools().then(onPreviewUpdate, () => {});
          }}
          onOpenExternal={handleOpenExternal}
        />

        {activeProject !== null && (
          <ProjectHeaderBar
            project={activeProject}
            plugins={plugins}
            slotContext={slotContext}
            onOpenLinkFolder={openLinkFolderDialog}
            onOpenPreviewUrl={openPreviewUrl}
          />
        )}

        {activeProject === null &&
          deepLinkProjectId !== null &&
          selectedProjectId === deepLinkProjectId &&
          localProjectsLoaded &&
          !cloud.loading && (
            <div className="project-header" role="alert" data-testid="deep-link-missing-project">
              <span className="error">
                Project {deepLinkProjectId} is unavailable or you don&apos;t have access to it. Overlay comments are detached.
              </span>
              <button type="button" className="btn small" onClick={() => setDeepLinkProjectId(null)}>
                Dismiss
              </button>
            </div>
          )}

        <PreviewStage
          preview={preview}
          auth={auth}
          layoutKey={`${sidebarOpen ? "1" : "0"}:${activeProject !== null ? "1" : "0"}:${deepLinkProjectId !== null && activeProject === null ? "1" : "0"}`}
          plugins={plugins}
          slotContext={slotContext}
          onBoundsChange={handleBoundsChange}
          onOpenPreviewUrl={openPreviewUrl}
          onOpenCreateLocal={openCreateLocalProjectDialog}
          onOpenSignIn={openSignInDialog}
          onReload={() => {
            void shell.previewReload().then(onPreviewUpdate, () => {});
          }}
          onOpenExternal={handleOpenExternal}
          onTrustLocalHttps={handleTrustLocalHttps}
        />
      </div>

      {signInOpen && (
        <DeviceSignInView
          auth={auth}
          onStart={handleStartSignIn}
          onCancel={handleCancelSignIn}
          onOpenApprovalUrl={handleOpenExternal}
          onClose={() => setSignInOpen(false)}
        />
      )}

      {localProjectModalOpen && (
        <LocalProjectDialog
          onPickFolder={() => shell.pickFolder()}
          onCreate={handleCreateLocal}
          onClose={() => setLocalProjectModalOpen(false)}
        />
      )}

      {linkFolderProject !== null && (
        <LinkFolderDialog
          project={linkFolderProject}
          onPickFolder={() => shell.pickFolder()}
          onSave={handleSaveLink}
          onRemove={handleRemoveLink}
          onClose={() => setLinkFolderProjectId(null)}
        />
      )}
    </div>
  );
}

/** Root Critiqs Desktop shell UI wired to `window.critiqsDesktop`, Convex Cloud live queries, and plugin slots. */
export function DesktopApp({ shell: providedShell, plugins, backendUrl }: DesktopAppProps = {}) {
  const shell = providedShell ?? (typeof window !== "undefined" ? window.critiqsDesktop : undefined);
  const [auth, setAuth] = useState<DesktopAuthState>(INITIAL_AUTH_STATE);
  const [environment, setEnvironment] = useState<EnvironmentInfo | null>(null);
  const [storeState, setStoreState] = useState<ProjectStoreState>(INITIAL_STORE_STATE);
  const [localProjects, setLocalProjects] = useState<LocalSqliteProject[]>([]);
  const [localProjectsLoaded, setLocalProjectsLoaded] = useState(false);
  const [preview, setPreview] = useState<PreviewState>(INITIAL_PREVIEW_STATE);

  useEffect(() => {
    if (shell === undefined) return;
    let active = true;

    const offAuth = shell.onAuthChanged((next) => {
      if (active) setAuth(next);
    });
    const offStore = shell.onStoreChanged((next) => {
      if (!active) return;
      setStoreState(next);
      setLocalProjects((current) => {
        const previousById = new Map(current.map((project) => [project.id, project]));
        return next.localProjects.map((project) => {
          const previous = previousById.get(project.id);
          if (previous === undefined) return project;
          return {
            ...project,
            lastActivityAt: previous.lastActivityAt ?? project.lastActivityAt,
            openCount: Math.max(previous.openCount, project.openCount),
            unreadCount: Math.max(previous.unreadCount, project.unreadCount),
          };
        });
      });
      void shell.listLocalProjects().then((rows) => {
        if (active) setLocalProjects(rows);
      }, () => {});
    });
    const offPreview = shell.onPreviewStateChanged((next) => {
      if (active) setPreview(next);
    });

    void shell.getEnvironment().then((info) => {
      if (active) setEnvironment(info);
    }, () => {});
    void shell.getAuthState().then((state) => {
      if (active) setAuth(state);
    }, () => {});
    void shell.getStoreState().then((state) => {
      if (!active) return;
      setStoreState(state);
      setLocalProjects((current) => (current.length > 0 ? current : state.localProjects));
    }, () => {});
    void shell.listLocalProjects().then(
      (rows) => {
        if (!active) return;
        setLocalProjects(rows);
        setLocalProjectsLoaded(true);
      },
      () => {
        if (active) setLocalProjectsLoaded(true);
      },
    );
    void shell.getPreviewState().then((state) => {
      if (active) setPreview(state);
    }, () => {});

    return () => {
      active = false;
      offAuth();
      offStore();
      offPreview();
    };
  }, [shell]);

  const handleStoreUpdate = useCallback((updater: (current: ProjectStoreState) => ProjectStoreState) => {
    setStoreState(updater);
  }, []);

  const handleLocalProjectsUpdate = useCallback(
    (updater: (current: readonly LocalSqliteProject[]) => LocalSqliteProject[]) => {
      setLocalProjects(updater);
    },
    [],
  );

  if (shell === undefined) {
    return (
      <div className="desktop-fallback" role="alert">
        <div className="desktop-fallback-card">
          <h1 style={{ margin: 0, fontSize: 16 }}>Desktop bridge unavailable</h1>
          <p className="modal-note">
            Start Critiqs Desktop from the Electron app so the window can connect to local storage and sign-in.
          </p>
        </div>
      </div>
    );
  }

  const resolvedBackendUrl = backendUrl ?? environment?.backendUrl ?? "";

  return (
    <CloudProjectsProvider shell={shell} auth={auth} backendUrl={resolvedBackendUrl}>
      <DesktopShellContent
        shell={shell}
        plugins={plugins}
        auth={auth}
        environment={environment}
        storeState={storeState}
        localProjects={localProjects}
        localProjectsLoaded={localProjectsLoaded}
        preview={preview}
        resolvedBackendUrl={resolvedBackendUrl}
        onAuthUpdate={setAuth}
        onStoreUpdate={handleStoreUpdate}
        onLocalProjectsUpdate={handleLocalProjectsUpdate}
        onPreviewUpdate={setPreview}
      />
    </CloudProjectsProvider>
  );
}
