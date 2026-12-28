import type {
  ActivePreviewTarget,
  CreateLocalProjectInput,
  DeepLinkTarget,
  DesktopAuthState,
  DesktopSettings,
  EnvironmentInfo,
  LocalFetchRequest,
  LocalFetchResponse,
  LocalProjectLink,
  LocalSqliteProject,
  OverlayStatus,
  PreviewBounds,
  PreviewState,
  ProjectStoreState,
  UpsertProjectLinkInput,
  ViewportPresetId,
} from "./types.ts";

export const SHELL_CHANNELS = {
  getEnvironment: "critiqs:shell/get-environment",
  getAuthState: "critiqs:shell/get-auth-state",
  startDeviceSignIn: "critiqs:shell/start-device-sign-in",
  cancelDeviceSignIn: "critiqs:shell/cancel-device-sign-in",
  signOut: "critiqs:shell/sign-out",
  getAccessToken: "critiqs:shell/get-access-token",
  setDisplayName: "critiqs:shell/set-display-name",
  authChanged: "critiqs:shell/auth-changed",
  signInRequested: "critiqs:shell/sign-in-requested",
  getStoreState: "critiqs:shell/get-store-state",
  upsertProjectLink: "critiqs:shell/upsert-project-link",
  removeProjectLink: "critiqs:shell/remove-project-link",
  updateSettings: "critiqs:shell/update-settings",
  listLocalProjects: "critiqs:shell/list-local-projects",
  createLocalProject: "critiqs:shell/create-local-project",
  deleteLocalProject: "critiqs:shell/delete-local-project",
  pickFolder: "critiqs:shell/pick-folder",
  storeChanged: "critiqs:shell/store-changed",
  getPreviewState: "critiqs:shell/get-preview-state",
  previewNavigate: "critiqs:shell/preview-navigate",
  previewBack: "critiqs:shell/preview-back",
  previewForward: "critiqs:shell/preview-forward",
  previewReload: "critiqs:shell/preview-reload",
  previewSetViewport: "critiqs:shell/preview-set-viewport",
  previewSetBounds: "critiqs:shell/preview-set-bounds",
  previewSetVisible: "critiqs:shell/preview-set-visible",
  previewToggleDevTools: "critiqs:shell/preview-toggle-devtools",
  previewSetAllowSelfSignedLocal: "critiqs:shell/preview-set-allow-self-signed-local",
  previewSetActiveTarget: "critiqs:shell/preview-set-active-target",
  previewToggleOverlay: "critiqs:shell/preview-toggle-overlay",
  previewStateChanged: "critiqs:shell/preview-state-changed",
  openExternalUrl: "critiqs:shell/open-external-url",
  consumePendingDeepLinks: "critiqs:shell/consume-pending-deep-links",
  deepLink: "critiqs:shell/deep-link",
  extensionInvoke: "critiqs:shell/extension-invoke",
  extensionEvent: "critiqs:shell/extension-event",
} as const;

export const PREVIEW_CHANNELS = {
  getTarget: "critiqs:preview/get-target",
  getSession: "critiqs:preview/get-session",
  getToken: "critiqs:preview/get-token",
  requestSignIn: "critiqs:preview/request-sign-in",
  signOut: "critiqs:preview/sign-out",
  setDisplayName: "critiqs:preview/set-display-name",
  capturePage: "critiqs:preview/capture-page",
  localFetch: "critiqs:preview/local-fetch",
  reportOverlayStatus: "critiqs:preview/report-overlay-status",
  targetChanged: "critiqs:preview/target-changed",
  authChanged: "critiqs:preview/auth-changed",
  toggleOverlay: "critiqs:preview/toggle-overlay",
} as const;

export const EXTENSION_NAMESPACES = ["workflows", "local-ai"] as const;
export type DesktopExtensionNamespace = (typeof EXTENSION_NAMESPACES)[number];

export interface DesktopExtensionBridge {
  invoke<TResult = unknown>(namespace: DesktopExtensionNamespace, action: string, payload?: unknown): Promise<TResult>;
  subscribe(namespace: DesktopExtensionNamespace, listener: (event: string, payload: unknown) => void): () => void;
}

export interface DesktopShellApi {
  getEnvironment(): Promise<EnvironmentInfo>;
  getAuthState(): Promise<DesktopAuthState>;
  startDeviceSignIn(): Promise<DesktopAuthState>;
  cancelDeviceSignIn(): Promise<DesktopAuthState>;
  signOut(): Promise<DesktopAuthState>;
  getAccessToken(forceRefresh?: boolean): Promise<string | null>;
  setDisplayName(name: string): Promise<boolean>;
  onAuthChanged(listener: (state: DesktopAuthState) => void): () => void;
  onSignInRequested(listener: () => void): () => void;

  getStoreState(): Promise<ProjectStoreState>;
  upsertProjectLink(input: UpsertProjectLinkInput): Promise<LocalProjectLink>;
  removeProjectLink(projectId: string): Promise<void>;
  updateSettings(patch: Partial<DesktopSettings>): Promise<DesktopSettings>;
  listLocalProjects(): Promise<LocalSqliteProject[]>;
  createLocalProject(input: CreateLocalProjectInput): Promise<LocalSqliteProject>;
  deleteLocalProject(projectId: string): Promise<void>;
  pickFolder(): Promise<string | null>;
  onStoreChanged(listener: (state: ProjectStoreState) => void): () => void;

  getPreviewState(): Promise<PreviewState>;
  previewNavigate(url: string): Promise<PreviewState>;
  previewBack(): Promise<PreviewState>;
  previewForward(): Promise<PreviewState>;
  previewReload(): Promise<PreviewState>;
  previewSetViewport(viewport: ViewportPresetId): Promise<PreviewState>;
  previewSetBounds(bounds: PreviewBounds): Promise<void>;
  previewSetVisible(visible: boolean): Promise<void>;
  previewToggleDevTools(): Promise<PreviewState>;
  previewSetAllowSelfSignedLocal(allow: boolean): Promise<PreviewState>;
  previewSetActiveTarget(target: ActivePreviewTarget): Promise<PreviewState>;
  previewToggleOverlay(): Promise<void>;
  onPreviewStateChanged(listener: (state: PreviewState) => void): () => void;

  openExternalUrl(url: string): Promise<boolean>;
  consumePendingDeepLinks(): Promise<DeepLinkTarget[]>;
  onDeepLink(listener: (target: DeepLinkTarget) => void): () => void;

  extensions: DesktopExtensionBridge;
}

export interface DesktopPreviewApi {
  getTarget(): Promise<ActivePreviewTarget>;
  getSession(): Promise<DesktopAuthState>;
  getToken(forceRefresh?: boolean): Promise<string | null>;
  requestSignIn(): Promise<void>;
  signOut(): Promise<void>;
  setDisplayName(name: string): Promise<boolean>;
  capturePage(): Promise<string | null>;
  localFetch(request: LocalFetchRequest): Promise<LocalFetchResponse>;
  reportOverlayStatus(status: OverlayStatus, error?: string | null): void;
  onTargetChanged(listener: (target: ActivePreviewTarget) => void): () => void;
  onAuthChanged(listener: (state: DesktopAuthState) => void): () => void;
  onToggleOverlay(listener: () => void): () => void;
}
