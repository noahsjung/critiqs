import type { ProjectActivity, ProjectSite, StartupVisibility } from "@critiqs/core";

export type ProjectFramework =
  | "nextjs"
  | "vite"
  | "react"
  | "vue"
  | "nuxt"
  | "svelte"
  | "angular"
  | "astro"
  | "solid"
  | "rails"
  | "django"
  | "flask"
  | "html"
  | "unknown";

export type DoctorStatus = "unknown" | "healthy" | "warning" | "error";

export interface DesktopReviewer {
  id: string;
  name: string;
  email: string;
  pictureUrl: string | null;
}

export interface DeviceSignInPrompt {
  userCode: string;
  verificationUrl: string;
  expiresAt: number;
  backendOrigin: string;
  siteOrigin: string;
}

export type DesktopAuthState =
  | { status: "signed-out"; encryptionAvailable: boolean; error: string | null }
  | { status: "awaiting-approval"; encryptionAvailable: boolean; prompt: DeviceSignInPrompt }
  | { status: "signed-in"; encryptionAvailable: boolean; reviewer: DesktopReviewer; sessionEndsAt: number; persisted: boolean };

export interface LocalProjectLink {
  projectId: string;
  localFolderPath: string | null;
  devCommand: string | null;
  previewUrl: string | null;
  framework: ProjectFramework;
  doctorStatus: DoctorStatus;
  updatedAt: number;
}

export interface LocalSqliteProject {
  id: string;
  name: string;
  previewUrl: string | null;
  localFolderPath: string | null;
  devCommand: string | null;
  framework: ProjectFramework;
  doctorStatus: DoctorStatus;
  createdAt: number;
  lastActivityAt: number | null;
  openCount: number;
  unreadCount: number;
}

export interface UnifiedProject {
  id: string;
  source: "cloud" | "local";
  name: string;
  organization: { id: string; name: string } | null;
  reviewUrl: string | null;
  previewUrl: string | null;
  localFolderPath: string | null;
  devCommand: string | null;
  framework: ProjectFramework;
  doctorStatus: DoctorStatus;
  isOwner: boolean;
  lastActivityAt: number | null;
  activity: ProjectActivity | null;
  thumbnailUrl: string | null;
  startupVisibility?: StartupVisibility;
  sites?: readonly ProjectSite[] | null;
}

export type ViewportPresetId = "mobile" | "tablet" | "desktop" | "fit";

export interface ViewportPreset {
  id: ViewportPresetId;
  label: string;
  width: number | null;
}

export const VIEWPORT_PRESETS: readonly ViewportPreset[] = [
  { id: "mobile", label: "Mobile", width: 390 },
  { id: "tablet", label: "Tablet", width: 768 },
  { id: "desktop", label: "Desktop", width: 1440 },
  { id: "fit", label: "Fit", width: null },
] as const;

export interface PreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type OverlayStatus = "inactive" | "loading" | "active" | "built-in" | "hidden" | "error";

export interface PreviewState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  viewport: ViewportPresetId;
  visible: boolean;
  devToolsOpen: boolean;
  allowSelfSignedLocal: boolean;
  overlayStatus: OverlayStatus;
  overlayError: string | null;
  certificateErrorUrl: string | null;
  lastError: string | null;
}

export type ActivePreviewTarget =
  | { mode: "none" }
  | { mode: "cloud"; projectId: string; backendUrl: string; signInUrl: string }
  | { mode: "local"; projectId: string; localServerUrl: string };

export interface DesktopSettings {
  allowSelfSignedLocal: boolean;
  lastSelectedProjectId: string | null;
  lastPreviewUrl: string | null;
  sidebarWidth: number;
}

export interface ProjectStoreState {
  links: Record<string, LocalProjectLink>;
  localProjects: LocalSqliteProject[];
  settings: DesktopSettings;
}

export interface DeepLinkTarget {
  url: string | null;
  projectId: string | null;
  threadId: string | null;
}

export interface CliToolStatus {
  name: string;
  found: boolean;
  path: string | null;
}

export interface EnvironmentInfo {
  platform: NodeJS.Platform;
  path: string;
  tools: CliToolStatus[];
  backendUrl: string;
}

export interface LocalFetchRequest {
  method: string;
  pathAndQuery: string;
  headers: Record<string, string>;
  body: string | null;
  bodyBase64?: string | null;
}

export interface LocalFetchResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  bodyBase64: string;
}

export interface CreateLocalProjectInput {
  name: string;
  previewUrl?: string | null;
  localFolderPath?: string | null;
  devCommand?: string | null;
  framework?: ProjectFramework;
}

export interface UpsertProjectLinkInput {
  projectId: string;
  localFolderPath?: string | null;
  devCommand?: string | null;
  previewUrl?: string | null;
  framework?: ProjectFramework;
  doctorStatus?: DoctorStatus;
}
