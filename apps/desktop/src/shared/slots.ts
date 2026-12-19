import type { ReactNode } from "react";
import type { DesktopExtensionBridge, DesktopExtensionNamespace } from "./ipc.ts";
import type { DesktopAuthState, EnvironmentInfo, PreviewState, UnifiedProject } from "./types.ts";

/** Context passed into Track B and Track C plugin slots inside the desktop shell. */
export interface DesktopSlotContext {
  auth: DesktopAuthState;
  environment: EnvironmentInfo | null;
  projects: readonly UnifiedProject[];
  activeProject: UnifiedProject | null;
  preview: PreviewState;
  extensions: DesktopExtensionBridge;
  /** Opens a URL inside the embedded critique browser. */
  openPreviewUrl(url: string): void;
  /** Selects a project in the unified sidebar. */
  selectProject(projectId: string): void;
  /** Opens the built-in folder linking dialog for the given project. */
  openLinkFolderDialog(projectId: string): void;
  /** Opens the built-in create-local-project dialog. */
  openCreateLocalProjectDialog(): void;
  /** Opens the device sign-in dialog. */
  openSignInDialog(): void;
  /** Requests a modal visibility lock so WebContentsView stays hidden underneath plugin modals/drawers. */
  setOverlayModalOpen(open: boolean): void;
}

/**
 * Extension slots owned by Track B (`packages/desktop-workflows`):
 * programmatic `critiqs init`/`doctor` install wizard, new-project scaffolding,
 * and managed dev-server runner + drawer.
 */
export interface DesktopWorkflowSlots {
  renderInstallCritiqsAction?(context: DesktopSlotContext): ReactNode;
  renderCreateProjectAction?(context: DesktopSlotContext): ReactNode;
  renderDevServerTrigger?(context: DesktopSlotContext): ReactNode;
  renderDevServerDrawer?(context: DesktopSlotContext): ReactNode;
  renderDoctorBadge?(context: DesktopSlotContext, project: UnifiedProject): ReactNode;
}

/**
 * Extension slots owned by Track C (`packages/local-ai`):
 * client-assisted Local AI bridge (Claude, Codex, Gemini/Antigravity)
 * settings and 1-click thread handoff actions.
 */
export interface DesktopLocalAiSlots {
  renderLocalAiSettingsAction?(context: DesktopSlotContext): ReactNode;
  renderFixWithAgentAction?(context: DesktopSlotContext): ReactNode;
  renderLocalAiStatus?(context: DesktopSlotContext): ReactNode;
}

/** Combined optional plugin slot registry passed to `<DesktopApp plugins={...} />`. */
export interface DesktopPluginRegistry {
  workflows?: DesktopWorkflowSlots;
  localAi?: DesktopLocalAiSlots;
}

export interface DesktopExtensionHandlerContext {
  emit(event: string, payload?: unknown): void;
  signal: AbortSignal;
}

export type DesktopExtensionHandler = (
  payload: unknown,
  context: DesktopExtensionHandlerContext,
) => unknown | Promise<unknown>;

export type DesktopExtensionHandlerMap = Partial<Record<DesktopExtensionNamespace, Record<string, DesktopExtensionHandler>>>;
