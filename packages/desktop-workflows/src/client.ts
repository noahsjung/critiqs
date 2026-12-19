// Shared renderer- and Node-safe contracts for Critiqs Desktop workflows.
// Zero Node imports, zero Electron imports, zero React imports.

export type FrameworkId =
  | "react"
  | "next"
  | "vue"
  | "nuxt"
  | "svelte"
  | "sveltekit"
  | "angular"
  | "astro"
  | "solid"
  | "rails"
  | "django"
  | "flask";

export type PackageEcosystem = "npm" | "rubygems" | "pypi";

export type PackageManager = "bun" | "pnpm" | "yarn" | "npm" | "uv" | "pip" | "bundle";

export type DoctorCheckStatus = "pass" | "warn" | "fail" | "info";

export interface DoctorCheck {
  status: DoctorCheckStatus;
  name: string;
  detail: string;
  stage: "code" | "service" | "project" | "reviewers" | "optional";
  basis: "configuration" | "observed";
}

export interface DoctorSummary {
  ok: boolean;
  checks: DoctorCheck[];
  note: string;
}

export interface WorkspaceAppInfo {
  /** Absolute folder path of the workspace sub-app. */
  folderPath: string;
  /** Path relative to the inspected workspace root. */
  relativePath: string;
  /** Short display name from package.json or folder basename. */
  name: string;
  frameworkId: FrameworkId | null;
  frameworkName: string | null;
  hasCritiqs: boolean;
  existingProjectId: string | null;
}

export interface ExistingCritiqsWiring {
  file: string;
  line: number;
  projectId:
    | { kind: "literal"; value: string }
    | { kind: "env"; variable: string }
    | { kind: "expression"; text: string }
    | null;
  backend:
    | { kind: "literal"; value: string }
    | { kind: "env"; variable: string }
    | { kind: "expression"; text: string }
    | null;
  requireProjectId: boolean;
}

export interface InstallPackagePlan {
  ecosystem: PackageEcosystem;
  packageManager: PackageManager;
  /** Executable name (no shell string interpolation). */
  command: string;
  /** Argument vector passed directly to spawn with shell: false. */
  args: string[];
  /** Absolute working directory where the command should run. */
  cwd: string;
  /** Human-readable command shown in the UI and diffs. */
  displayCommand: string;
  /** Packages that are not yet declared in the app's manifest. */
  missingPackages: string[];
  /** True when at least one required package must be installed. */
  needed: boolean;
  /** Optional note (e.g. workspace name collision warning for npm). */
  note?: string;
}

export interface ProjectInspection {
  folderPath: string;
  exists: boolean;
  isDirectory: boolean;
  projectName: string;
  /** Non-empty when `folderPath` is a monorepo workspace root containing apps. */
  workspaceApps: WorkspaceAppInfo[];
  frameworkId: FrameworkId | null;
  frameworkName: string | null;
  /** True when setup recognized the framework; false when falling back to React. */
  frameworkDetected: boolean;
  ecosystem: PackageEcosystem;
  packageManager: PackageManager;
  wiringMode: "env" | "literal";
  envVariable: string | null;
  envFile: string | null;
  /** Existing Critiqs mounts discovered in the app's code. */
  existingWiring: ExistingCritiqsWiring[];
  /** Active project ID resolved from code or local .env files, if any. */
  existingProjectId: string | null;
  existingBackendUrl: string | null;
  installPlan: InstallPackagePlan | null;
  /** Non-null when setup cannot safely modify this folder without user action. */
  problem: string | null;
  /** Baseline `doctor()` report when inspected with doctor enabled. */
  doctor: DoctorSummary | null;
}

export interface UnifiedFileDiff {
  /** Absolute path on disk. */
  filePath: string;
  /** Path relative to the app folder. */
  relativePath: string;
  /** True when the file does not yet exist on disk. */
  isNewFile: boolean;
  /** Standard unified diff text (`---`, `+++`, `@@`, context, `+`/`-`). */
  unifiedDiff: string;
  additions: number;
  deletions: number;
  /** Role of the file in the install plan. */
  kind: "source" | "env" | "env-example" | "config";
}

export interface PreviewCritiqsInstallInput {
  folderPath: string;
  projectId: string;
  entry?: string | null;
  mount?: string | null;
  envFile?: string | null;
  backendUrl?: string | null;
}

export type PreviewCritiqsInstallResult =
  | {
      ok: true;
      folderPath: string;
      projectId: string;
      frameworkId: FrameworkId;
      frameworkName: string;
      action: "install" | "update" | "unchanged";
      message: string;
      targetFile: string;
      targetLine: number;
      changed: string[];
      diffs: UnifiedFileDiff[];
      combinedDiff: string;
      installPlan: InstallPackagePlan | null;
      env: {
        name: string;
        file: string | null;
        advice: string;
        changed: boolean;
        warnings?: string[];
        notes?: string[];
      } | null;
      nextSteps: string[];
    }
  | {
      ok: false;
      folderPath: string;
      reason:
        | "invalid-project-id"
        | "invalid-folder"
        | "workspace-root"
        | "unreadable-env"
        | "manual"
        | "ambiguous"
        | "unreadable"
        | "expression"
        | "problem";
      message: string;
      workspaceApps?: WorkspaceAppInfo[];
    };

export type InstallStage =
  | "validating"
  | "writing-files"
  | "installing-packages"
  | "running-doctor"
  | "complete"
  | "error";

export type InstallProgressEvent =
  | {
      kind: "stage";
      stage: InstallStage;
      message: string;
      timestamp: number;
    }
  | {
      kind: "output";
      stream: "stdout" | "stderr";
      line: string;
      timestamp: number;
    }
  | {
      kind: "done";
      ok: boolean;
      message: string;
      timestamp: number;
    };

export interface ApplyCritiqsInstallInput extends PreviewCritiqsInstallInput {
  /** When true (default), runs the detected package manager if packages are missing. */
  installPackages?: boolean;
  /** When true (default), runs `doctor()` after writing wiring and installing packages. */
  runDoctor?: boolean;
}

export type ApplyCritiqsInstallResult =
  | {
      ok: true;
      folderPath: string;
      projectId: string;
      frameworkId: FrameworkId;
      frameworkName: string;
      action: "install" | "update" | "unchanged";
      message: string;
      targetFile: string;
      targetLine: number;
      changed: string[];
      writtenFiles: string[];
      installPlan: InstallPackagePlan | null;
      packageInstall: {
        attempted: boolean;
        succeeded: boolean;
        exitCode: number | null;
        output: string;
      };
      env: {
        name: string;
        file: string | null;
        advice: string;
        changed?: boolean;
        ignored?: boolean | null;
        warnings?: string[];
        notes?: string[];
      } | null;
      doctor: DoctorSummary | null;
      nextSteps: string[];
    }
  | {
      ok: false;
      folderPath: string;
      stage: "validating" | "writing-files" | "installing-packages";
      reason: string;
      message: string;
      writtenFiles?: string[];
      packageInstall?: {
        attempted: boolean;
        succeeded: boolean;
        exitCode: number | null;
        output: string;
      };
      doctor?: DoctorSummary | null;
    };

export type ProjectStorageKind = "cloud" | "local-sqlite";

export type StarterTemplateId = "react-vite" | "nextjs-app" | "plain-html";

export interface StarterTemplateInfo {
  id: StarterTemplateId;
  name: string;
  tagline: string;
  frameworkLabel: string;
  defaultDevCommand: string;
  requiresInstall: boolean;
  filesSummary: string[];
}

export interface OrganizationOption {
  id: string;
  name: string;
  role: "admin" | "member";
  plan: string | null;
}

export interface LocalProjectRecord {
  projectId: string;
  name: string;
  storage: ProjectStorageKind;
  organizationId: string | null;
  folderPath: string | null;
  reviewUrl: string | null;
  templateId: StarterTemplateId | null;
  critiqsInstalled: boolean;
  createdAt: number;
  updatedAt: number;
  devCommand: string | null;
}

export type CreateProjectTarget =
  | {
      kind: "attach-folder";
      folderPath: string;
      installCritiqs?: boolean;
      entry?: string | null;
      mount?: string | null;
      envFile?: string | null;
      installPackages?: boolean;
    }
  | {
      kind: "attach-url";
      reviewUrl: string;
    }
  | {
      kind: "starter-template";
      templateId: StarterTemplateId;
      /** Parent directory or exact destination folder for the scaffolded project. */
      targetDir: string;
      /** Allow writing into an existing non-empty directory. Must be explicitly confirmed. */
      allowNonEmpty?: boolean;
      /** Run package manager install after scaffolding when the template requires dependencies. */
      installPackages?: boolean;
    };

export interface CreateProjectInput {
  name: string;
  storage: ProjectStorageKind;
  organizationId?: string | null;
  reviewUrl?: string | null;
  backendUrl?: string | null;
  target: CreateProjectTarget;
}

export type CreateProjectResult =
  | {
      ok: true;
      project: LocalProjectRecord;
      createdFiles: string[];
      installResult: ApplyCritiqsInstallResult | null;
      packageInstall: {
        attempted: boolean;
        succeeded: boolean;
        exitCode: number | null;
        output: string;
      } | null;
    }
  | {
      ok: false;
      reason:
        | "invalid-name"
        | "invalid-url"
        | "invalid-folder"
        | "non-empty-directory"
        | "path-traversal"
        | "cloud-error"
        | "install-failed"
        | "scaffold-failed";
      message: string;
      /** True when retrying with `allowNonEmpty: true` after user confirmation is allowed. */
      needsOverwriteConfirmation?: boolean;
      /** Partial project ID if a cloud project was already created before a later step failed. */
      createdProjectId?: string;
    };

export type DevServerStatus = "stopped" | "starting" | "running" | "error";

export interface DevServerLogLine {
  id: number;
  stream: "stdout" | "stderr" | "system";
  text: string;
  timestamp: number;
}

export interface DetectedDevCommand {
  kind: "npm-script" | "rails" | "django" | "flask" | "static-html" | "custom";
  command: string;
  args: string[];
  displayCommand: string;
  cwd: string;
  packageManager: PackageManager | null;
  /** Folder served by the built-in static HTTP fallback server when `kind === "static-html"`. */
  staticRoot?: string;
}

export interface DevServerState {
  sessionId: string;
  folderPath: string;
  status: DevServerStatus;
  url: string | null;
  pid: number | null;
  command: DetectedDevCommand | null;
  exitCode: number | null;
  signal: string | null;
  error: string | null;
  startedAt: number | null;
  stoppedAt: number | null;
}

export type DevServerEvent =
  | {
      kind: "status";
      sessionId: string;
      status: DevServerStatus;
      state: DevServerState;
      timestamp: number;
    }
  | {
      kind: "url-detected";
      sessionId: string;
      url: string;
      timestamp: number;
    }
  | {
      kind: "log";
      sessionId: string;
      entry: DevServerLogLine;
      timestamp: number;
    }
  | {
      kind: "exit";
      sessionId: string;
      code: number | null;
      signal: string | null;
      intentional: boolean;
      timestamp: number;
    };

export interface StartDevServerInput {
  sessionId: string;
  folderPath: string;
  /** Optional user override command string (e.g. `npm run dev -- --port 4000`). */
  customCommand?: string | null;
  /** Optional preferred port for the built-in static HTML fallback server. */
  port?: number;
  /** Extra environment variables passed to the dev server process. */
  env?: Record<string, string>;
}

/**
 * Typed service contract shared by Electron IPC (`apps/desktop`), local Node
 * hosts, and browser test harnesses. All React wizard/drawer components talk
 * exclusively through this interface.
 */
export interface DesktopWorkflowClient {
  inspectProjectFolder(
    folderPath: string,
    options?: { runDoctor?: boolean; backendUrl?: string | null; envFile?: string | null },
  ): Promise<ProjectInspection>;
  previewCritiqsInstall(input: PreviewCritiqsInstallInput): Promise<PreviewCritiqsInstallResult>;
  applyCritiqsInstall(
    input: ApplyCritiqsInstallInput,
    onProgress?: (event: InstallProgressEvent) => void,
  ): Promise<ApplyCritiqsInstallResult>;
  listStarterTemplates(): Promise<StarterTemplateInfo[]>;
  createProject(input: CreateProjectInput): Promise<CreateProjectResult>;
  detectDevServer(
    folderPath: string,
    customCommand?: string | null,
  ): Promise<DetectedDevCommand | null>;
  startDevServer(input: StartDevServerInput): Promise<DevServerState>;
  stopDevServer(sessionId: string): Promise<DevServerState>;
  restartDevServer(sessionId: string): Promise<DevServerState>;
  getDevServerState(sessionId: string): Promise<DevServerState | null>;
  getDevServerLogs(sessionId: string): Promise<DevServerLogLine[]>;
  subscribeDevServer(sessionId: string, listener: (event: DevServerEvent) => void): () => void;
  /** Optional native folder picker provided by Electron main/preload. */
  pickFolder?(options?: { title?: string; defaultPath?: string }): Promise<string | null>;
  /** Optional callback to open a URL or project inside the desktop Critique view. */
  openInCritique?(target: { url?: string | null; project?: LocalProjectRecord }): void;
  /** Optional callback to open a URL in the user's default system browser. */
  openExternal?(url: string): void;
}

/** Matches Convex document IDs (16-64 lowercase alphanumeric) or self-hosted IDs (`p_` + 32 hex). */
export const CRITIQS_PROJECT_ID_PATTERN = /^([a-z0-9]{16,64}|p_[0-9a-f]{32})$/;

export function isValidCritiqsProjectId(id: string): boolean {
  return CRITIQS_PROJECT_ID_PATTERN.test(id.trim());
}

export function isValidHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "") return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}
