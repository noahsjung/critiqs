export { DesktopApp, type DesktopAppProps } from "./renderer/DesktopApp.tsx";
export { EXTENSION_NAMESPACES, PREVIEW_CHANNELS, SHELL_CHANNELS } from "./shared/ipc.ts";
export type {
  DesktopExtensionBridge,
  DesktopExtensionNamespace,
  DesktopPreviewApi,
  DesktopShellApi,
} from "./shared/ipc.ts";
export type {
  DesktopExtensionHandler,
  DesktopExtensionHandlerMap,
  DesktopLocalAiSlots,
  DesktopPluginRegistry,
  DesktopSlotContext,
  DesktopWorkflowSlots,
} from "./shared/slots.ts";
export { VIEWPORT_PRESETS } from "./shared/types.ts";
export type {
  ActivePreviewTarget,
  CliToolStatus,
  CreateLocalProjectInput,
  DeepLinkTarget,
  DesktopAuthState,
  DesktopReviewer,
  DesktopSettings,
  DeviceSignInPrompt,
  DoctorStatus,
  EnvironmentInfo,
  LocalFetchRequest,
  LocalFetchResponse,
  LocalProjectLink,
  LocalSqliteProject,
  OverlayStatus,
  PreviewBounds,
  PreviewState,
  ProjectFramework,
  ProjectStoreState,
  UnifiedProject,
  UpsertProjectLinkInput,
  ViewportPreset,
  ViewportPresetId,
} from "./shared/types.ts";
export { DesktopExtensionHost } from "./main/extensions.ts";
