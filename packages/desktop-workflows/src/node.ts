// Node / Electron main-process entrypoint for @critiqs/desktop-workflows.
// Zero Electron runtime dependency.
import type {
  ApplyCritiqsInstallInput,
  DesktopWorkflowClient,
  DevServerEvent,
  DevServerLogLine,
  DevServerState,
  LocalProjectRecord,
  PreviewCritiqsInstallInput,
  StartDevServerInput,
} from "./client.ts";
import { createProject, type CreateProjectDependencies } from "./create.ts";
import {
  detectDevServerCommand,
  DevServerManager,
  type DevServerManagerOptions,
} from "./dev-server.ts";
import {
  applyCritiqsInstall,
  type ApplyInstallOptions,
  inspectProjectFolder,
  previewCritiqsInstall,
} from "./install.ts";
import { listStarterTemplates } from "./templates.ts";

export * from "./client.ts";
export {
  buildChildProcessEnv,
  findPythonVenvExecutable,
  resetLoginShellPathCache,
  resolveLoginShellPath,
  type ResolvePathOptions,
} from "./path-env.ts";
export {
  buildUnifiedFileDiff,
  type BuildUnifiedFileDiffInput,
  formatCombinedUnifiedDiff,
} from "./diff.ts";
export {
  applyCritiqsInstall,
  type ApplyInstallOptions,
  detectPackageManager,
  inspectProjectFolder,
  type InspectProjectOptions,
  type PackageInstallRunnerInput,
  planPackageInstall,
  previewCritiqsInstall,
  type PreviewInstallOptions,
  runPackageInstallCommand,
} from "./install.ts";
export {
  DEFAULT_CRITIQS_VERSION,
  listStarterTemplates,
  type RenderStarterTemplateInput,
  renderStarterTemplateFiles,
  slugifyProjectName,
  STARTER_TEMPLATES,
  type StarterTemplateFile,
} from "./templates.ts";
export {
  createProject,
  type CreateProjectDependencies,
  generateLocalProjectId,
} from "./create.ts";
export {
  detectDevServerCommand,
  DevServerManager,
  type DevServerManagerOptions,
  extractLocalServerUrl,
  parseCommandString,
  stripAnsi,
} from "./dev-server.ts";

export interface DesktopWorkflowServiceOptions {
  /** Base environment variables passed to package installs, doctor, and dev servers. */
  env?: NodeJS.ProcessEnv;
  /** Optional fetch implementation for doctor checks and tests. */
  fetchFn?: typeof fetch;
  /** Callback wired to the authenticated Critiqs Cloud API for cloud project creation. */
  createCloudProject?: CreateProjectDependencies["createCloudProject"];
  /** Optional persistence callback invoked after local or cloud project records are created. */
  saveLocalProject?: CreateProjectDependencies["saveLocalProject"];
  /** Optional override for package installation during `applyCritiqsInstall`. */
  runInstallCommand?: ApplyInstallOptions["runInstallCommand"];
  /** Optional override for package installation during template scaffolding. */
  runTemplatePackageInstall?: CreateProjectDependencies["runPackageInstall"];
  /** Optional pinned Critiqs package version for starter templates. */
  critiqsVersion?: string;
  /** Options forwarded to `DevServerManager`. */
  devServer?: DevServerManagerOptions;
  /** Optional native folder picker provided by Electron main. */
  pickFolder?: DesktopWorkflowClient["pickFolder"];
  /** Optional hook to navigate the Critique view to a URL or project. */
  openInCritique?: (target: { url?: string | null; project?: LocalProjectRecord }) => void;
  /** Optional hook to open a URL in the system browser. */
  openExternal?: (url: string) => void;
}

export interface DesktopWorkflowService extends DesktopWorkflowClient {
  readonly devServerManager: DevServerManager;
  dispose(): Promise<void>;
}

/**
 * Creates a ready-to-bind Node/Electron-main workflow service implementing
 * `DesktopWorkflowClient`.
 */
export function createDesktopWorkflowService(
  options: DesktopWorkflowServiceOptions = {},
): DesktopWorkflowService {
  const devServerManager = new DevServerManager({
    ...options.devServer,
    baseEnv: options.devServer?.baseEnv ?? options.env,
  });

  const service: DesktopWorkflowService = {
    devServerManager,
    inspectProjectFolder: (folderPath, inspectOptions) =>
      inspectProjectFolder(folderPath, {
        ...inspectOptions,
        fetchFn: options.fetchFn,
        env: options.env,
      }),
    previewCritiqsInstall: (input: PreviewCritiqsInstallInput) =>
      previewCritiqsInstall(input, { env: options.env }),
    applyCritiqsInstall: (input: ApplyCritiqsInstallInput, onProgress) =>
      applyCritiqsInstall(input, {
        env: options.env,
        fetchFn: options.fetchFn,
        onProgress,
        runInstallCommand: options.runInstallCommand,
      }),
    listStarterTemplates: async () => listStarterTemplates(),
    createProject: (input) =>
      createProject(input, {
        createCloudProject: options.createCloudProject,
        saveLocalProject: options.saveLocalProject,
        previewInstall: (previewInput) =>
          previewCritiqsInstall(previewInput, { env: options.env }),
        applyInstall: (installInput) =>
          applyCritiqsInstall(installInput, {
            env: options.env,
            fetchFn: options.fetchFn,
            runInstallCommand: options.runInstallCommand,
          }),
        detectDevCommand: (folderPath) => detectDevServerCommand(folderPath),
        runPackageInstall: options.runTemplatePackageInstall,
        env: options.env,
        critiqsVersion: options.critiqsVersion,
      }),
    detectDevServer: async (folderPath, customCommand) =>
      detectDevServerCommand(folderPath, customCommand),
    startDevServer: (input: StartDevServerInput): Promise<DevServerState> =>
      devServerManager.start(input),
    stopDevServer: (sessionId: string): Promise<DevServerState> =>
      devServerManager.stop(sessionId),
    restartDevServer: (sessionId: string): Promise<DevServerState> =>
      devServerManager.restart(sessionId),
    getDevServerState: async (sessionId: string): Promise<DevServerState | null> =>
      devServerManager.getState(sessionId),
    getDevServerLogs: async (sessionId: string): Promise<DevServerLogLine[]> =>
      devServerManager.getLogs(sessionId),
    subscribeDevServer: (sessionId: string, listener: (event: DevServerEvent) => void) =>
      devServerManager.subscribe(sessionId, listener),
    ...(options.pickFolder !== undefined ? { pickFolder: options.pickFolder } : {}),
    ...(options.openInCritique !== undefined ? { openInCritique: options.openInCritique } : {}),
    ...(options.openExternal !== undefined ? { openExternal: options.openExternal } : {}),
    dispose: () => devServerManager.dispose(),
  };

  return service;
}
