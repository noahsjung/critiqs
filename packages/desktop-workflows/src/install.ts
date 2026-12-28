// Programmatic GUI Install Critiqs engine for @critiqs/desktop-workflows.
// Imports Critiqs's setup modules directly without shelling out to `npx critiqs`.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import {
  chooseWiring,
  envTargetOf,
  isFile,
  isFolder,
  readLocalValue,
  shown,
  UNRECOGNIZED,
  workspaceApps,
  workspaceRefusal,
  writeConnection,
  type Wiring,
  type Written,
} from "../../critiqs/bin/app.mjs";
import {
  findWorkspace,
  isCodeFile,
  planEnv,
  UnreadableEnvFile,
  workspaceMembers,
  type EnvPlan,
} from "../../critiqs/bin/env.mjs";
import { detectApp } from "../../critiqs/bin/frameworks/index.mjs";
import type { FrameworkAdapter } from "../../critiqs/bin/frameworks/types.d.mts";
import { doctor, doctorReport, projectInCode, type Check } from "../../critiqs/bin/setup.mjs";
import {
  isValidCritiqsProjectId,
  type ApplyCritiqsInstallInput,
  type ApplyCritiqsInstallResult,
  type DoctorCheck,
  type DoctorSummary,
  type ExistingCritiqsWiring,
  type InstallPackagePlan,
  type InstallProgressEvent,
  type PackageEcosystem,
  type PackageManager,
  type PreviewCritiqsInstallInput,
  type PreviewCritiqsInstallResult,
  type ProjectInspection,
  type UnifiedFileDiff,
  type WorkspaceAppInfo,
} from "./client.ts";
import { buildUnifiedFileDiff, formatCombinedUnifiedDiff } from "./diff.ts";
import { buildChildProcessEnv, findPythonVenvExecutable } from "./path-env.ts";

export interface InspectProjectOptions {
  runDoctor?: boolean;
  backendUrl?: string | null;
  envFile?: string | null;
  fetchFn?: typeof fetch;
  env?: Record<string, string | undefined>;
}

export interface PreviewInstallOptions {
  env?: Record<string, string | undefined>;
}

export interface PackageInstallRunnerInput {
  plan: InstallPackagePlan;
  env: NodeJS.ProcessEnv;
  onOutput: (stream: "stdout" | "stderr", line: string) => void;
}

export interface ApplyInstallOptions {
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  onProgress?: (event: InstallProgressEvent) => void;
  runInstallCommand?: (
    input: PackageInstallRunnerInput,
  ) => Promise<{ exitCode: number | null; output: string }>;
}

const NPM_LOCKFILES: readonly (readonly [string, PackageManager])[] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
];

const CONFIG_FILE_PATTERN =
  /^(?:astro|nuxt|next|vite|svelte)\.config\.[cm]?[jt]s$|^angular\.json$/i;

const UV_TOOL_SECTION_PATTERN = /^\s*\[tool\.uv(?:[.\s\]])/m;

interface PackageJsonShape {
  name?: string;
  packageManager?: string;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readTextSafe(filePath: string): string | null {
  try {
    return existsSync(filePath) ? readFileSync(filePath, "utf8") : null;
  } catch {
    return null;
  }
}

function readPackageJson(dir: string): PackageJsonShape | null {
  const raw = readTextSafe(join(dir, "package.json"));
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) return null;
  return {
    name: typeof parsed.name === "string" ? parsed.name : undefined,
    packageManager: typeof parsed.packageManager === "string" ? parsed.packageManager : undefined,
    dependencies: isPlainRecord(parsed.dependencies) ? parsed.dependencies : undefined,
    devDependencies: isPlainRecord(parsed.devDependencies) ? parsed.devDependencies : undefined,
  };
}

function hasNpmDependency(dir: string, packageName: string): boolean {
  const manifest = readPackageJson(dir);
  if (manifest === null) return false;
  return (
    (manifest.dependencies !== undefined && Object.hasOwn(manifest.dependencies, packageName)) ||
    (manifest.devDependencies !== undefined && Object.hasOwn(manifest.devDependencies, packageName))
  );
}

function shortPackageName(dir: string): string {
  const name = readPackageJson(dir)?.name?.trim();
  if (name !== undefined && name !== "") {
    return name.replace(/^@[^/]+\//, "");
  }
  return basename(resolve(dir));
}

function toPosixPath(value: string): string {
  return value.split(sep).join("/");
}

function quoteDisplayArg(arg: string): string {
  return /^[\w@%+=:,./-]+$/.test(arg) ? arg : `"${arg.replace(/(["\\$`])/g, "\\$1")}"`;
}

function formatDisplayCommand(command: string, args: readonly string[]): string {
  return [command, ...args].map(quoteDisplayArg).join(" ");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeOptionalString(value: string | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function collectAncestorFolders(folderPath: string): string[] {
  const folders: string[] = [];
  for (let dir = resolve(folderPath); ; dir = dirname(dir)) {
    folders.push(dir);
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) break;
  }
  return folders;
}

function readOptionalStringArray(target: object, key: "warnings" | "notes"): string[] | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  const value: unknown = descriptor?.value;
  if (!Array.isArray(value)) return undefined;
  const strings = value.filter((item): item is string => typeof item === "string");
  return strings.length > 0 ? strings : undefined;
}

function extractEnvMetadata(
  env: Written["env"],
  includeWriteState: true,
): {
  name: string;
  file: string | null;
  advice: string;
  changed?: boolean;
  ignored?: boolean | null;
  warnings?: string[];
  notes?: string[];
} | null;
function extractEnvMetadata(
  env: Written["env"],
  includeWriteState: false,
): {
  name: string;
  file: string | null;
  advice: string;
  changed: boolean;
  warnings?: string[];
  notes?: string[];
} | null;
function extractEnvMetadata(
  env: Written["env"],
  includeWriteState: boolean,
): {
  name: string;
  file: string | null;
  advice: string;
  changed: boolean;
  ignored?: boolean | null;
  warnings?: string[];
  notes?: string[];
} | null {
  if (env === undefined) return null;
  const warnings = readOptionalStringArray(env, "warnings");
  const notes = readOptionalStringArray(env, "notes");
  const base = {
    name: env.name,
    file: env.file,
    advice: env.advice,
    changed: env.changed ?? false,
    ...(warnings === undefined ? {} : { warnings }),
    ...(notes === undefined ? {} : { notes }),
  };
  if (includeWriteState && env.ignored !== undefined) {
    return { ...base, ignored: env.ignored };
  }
  return base;
}

function toDoctorSummary(checks: Check[]): DoctorSummary {
  const report = doctorReport(checks);
  const mapped: DoctorCheck[] = report.checks.map((check) => ({
    status: check.status,
    name: check.name,
    detail: check.detail,
    stage: check.stage,
    basis: check.basis,
  }));
  return { ok: report.ok, checks: mapped, note: report.note };
}

type PreviewFailureReason = Extract<PreviewCritiqsInstallResult, { ok: false }>["reason"];

function toPreviewFailureReason(reason: string | undefined): PreviewFailureReason {
  switch (reason) {
    case "invalid-project-id":
    case "invalid-folder":
    case "workspace-root":
    case "unreadable-env":
    case "manual":
    case "ambiguous":
    case "unreadable":
    case "expression":
    case "problem":
      return reason;
    default:
      return "problem";
  }
}

function isConfigFile(filePath: string): boolean {
  return CONFIG_FILE_PATTERN.test(basename(filePath));
}

function formatErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim() !== "") return error.message;
  return fallback;
}

function inspectWorkspaceApps(
  root: string,
  env?: Record<string, string | undefined>,
): WorkspaceAppInfo[] {
  let dirs: string[] | null = null;
  try {
    dirs = workspaceApps(root);
  } catch {
    return [];
  }
  if (dirs === null || dirs.length === 0) return [];
  return dirs.map((dir) => {
    const framework = detectApp(dir);
    let hasCritiqs = false;
    try {
      const wiring = chooseWiring(dir, { cwd: root });
      hasCritiqs = wiring.usages.length > 0;
    } catch {
      hasCritiqs = false;
    }
    const existing = projectInCode(dir, { env });
    return {
      folderPath: dir,
      relativePath: toPosixPath(relative(root, dir)) || ".",
      name: shortPackageName(dir),
      frameworkId: framework?.id ?? null,
      frameworkName: framework?.name ?? null,
      hasCritiqs: hasCritiqs || existing !== null,
      existingProjectId: existing?.projectId ?? null,
    };
  });
}

function mapExistingWiring(wiring: Wiring): ExistingCritiqsWiring[] {
  return wiring.usages.map((usage) => ({
    file: usage.file,
    line: usage.line,
    projectId: usage.projectId,
    backend: usage.backend,
    requireProjectId: usage.requireProjectId,
  }));
}

/**
 * Detects the package manager for `folderPath` and `ecosystem`, walking up
 * to the enclosing `.git` boundary (or filesystem root) using the same
 * priority order as `packages/critiqs/bin/app.mjs`.
 */
export function detectPackageManager(
  folderPath: string,
  ecosystem: PackageEcosystem = "npm",
): PackageManager {
  if (ecosystem === "rubygems") return "bundle";

  const folders = collectAncestorFolders(folderPath);

  if (ecosystem === "pypi") {
    for (const dir of folders) {
      if (existsSync(join(dir, "uv.lock"))) return "uv";
    }
    for (const dir of folders) {
      const pyproject = readTextSafe(join(dir, "pyproject.toml"));
      if (pyproject !== null && UV_TOOL_SECTION_PATTERN.test(pyproject)) return "uv";
    }
    return "pip";
  }

  for (const dir of folders) {
    const match = NPM_LOCKFILES.find(([file]) => existsSync(join(dir, file)));
    if (match !== undefined) return match[1];
  }
  for (const dir of folders) {
    const declared = readPackageJson(dir)?.packageManager;
    const manager =
      typeof declared === "string"
        ? /^(npm|pnpm|yarn|bun)@/.exec(declared)?.[1]
        : undefined;
    if (
      manager === "npm" ||
      manager === "pnpm" ||
      manager === "yarn" ||
      manager === "bun"
    ) {
      return manager;
    }
  }
  return folders.some((dir) => existsSync(join(dir, "pnpm-workspace.yaml"))) ? "pnpm" : "npm";
}

/**
 * Builds a structured `shell: false`-safe package install plan for `adapter`
 * in `folderPath`. Returns `null` when no manifest exists for the ecosystem.
 */
export function planPackageInstall(
  folderPath: string,
  adapter: FrameworkAdapter,
): InstallPackagePlan | null {
  const root = resolve(folderPath);
  const { install } = adapter;

  if (install.ecosystem === "npm") {
    const manifest = readPackageJson(root);
    if (manifest === null) return null;
    const manager = detectPackageManager(root, "npm");
    const missingPackages = install.packages.filter((pkg) => !hasNpmDependency(root, pkg));
    if (missingPackages.length === 0) {
      return {
        ecosystem: "npm",
        packageManager: manager,
        command: manager,
        args: [],
        cwd: root,
        displayCommand: "",
        missingPackages: [],
        needed: false,
      };
    }

    const plainArgs = manager === "npm" ? ["install", ...missingPackages] : ["add", ...missingPackages];
    let cwd = root;
    let args = plainArgs;
    let note: string | undefined;

    const workspace = findWorkspace(root);
    const trimmedName = manifest.name?.trim() ?? "";
    if (workspace !== null && manager !== "bun" && trimmedName !== "") {
      const relRaw = toPosixPath(relative(workspace.root, root));
      const relArg = /^\.\.(\/|$)/.test(relRaw) ? relRaw : `./${relRaw}`;
      if (manager === "pnpm") {
        cwd = workspace.root;
        args = ["--filter", relArg, "add", ...missingPackages];
      } else {
        const namesakes = workspaceMembers(workspace.root, workspace.patterns).filter(
          (dir) => dir !== root && (readPackageJson(dir)?.name?.trim() ?? "") === trimmedName,
        );
        if (namesakes.length === 0) {
          cwd = workspace.root;
          args =
            manager === "npm"
              ? ["install", ...missingPackages, "--workspace", trimmedName]
              : ["workspace", trimmedName, "add", ...missingPackages];
        } else if (manager === "npm") {
          cwd = workspace.root;
          args = ["install", ...missingPackages, "--workspace", relArg];
          const others = namesakes.map((dir) => toPosixPath(relative(root, dir)) || dir);
          note = `npm needs each workspace package to have its own name first: ${others.join(", ")} ${others.length === 1 ? "is" : "are"} also ${trimmedName}`;
        }
      }
    }

    return {
      ecosystem: "npm",
      packageManager: manager,
      command: manager,
      args,
      cwd,
      displayCommand: formatDisplayCommand(manager, args),
      missingPackages,
      needed: true,
      ...(note === undefined ? {} : { note }),
    };
  }

  if (install.ecosystem === "rubygems") {
    const gemfile = readTextSafe(join(root, "Gemfile"));
    if (gemfile === null) return null;
    const gemDeclared = new RegExp(`^\\s*gem\\s+["']${escapeRegExp(install.gem)}["']`, "m").test(
      gemfile,
    );
    if (gemDeclared) {
      return {
        ecosystem: "rubygems",
        packageManager: "bundle",
        command: "bundle",
        args: [],
        cwd: root,
        displayCommand: "",
        missingPackages: [],
        needed: false,
      };
    }
    const args = ["add", install.gem];
    return {
      ecosystem: "rubygems",
      packageManager: "bundle",
      command: "bundle",
      args,
      cwd: root,
      displayCommand: formatDisplayCommand("bundle", args),
      missingPackages: [install.gem],
      needed: true,
    };
  }

  const manifests = ["requirements.txt", "pyproject.toml", "Pipfile"].map((file) =>
    readTextSafe(join(root, file)),
  );
  if (manifests.every((text) => text === null)) return null;
  const manager = detectPackageManager(root, "pypi");
  const lowerPackage = install.package.toLowerCase();
  const alreadyListed = manifests.some((text) => text?.toLowerCase().includes(lowerPackage) === true);
  if (alreadyListed) {
    return {
      ecosystem: "pypi",
      packageManager: manager,
      command: manager,
      args: [],
      cwd: root,
      displayCommand: "",
      missingPackages: [],
      needed: false,
    };
  }
  if (manager === "uv") {
    const args = ["add", install.package];
    return {
      ecosystem: "pypi",
      packageManager: manager,
      command: "uv",
      args,
      cwd: root,
      displayCommand: formatDisplayCommand("uv", args),
      missingPackages: [install.package],
      needed: true,
    };
  }

  const venvPython = findPythonVenvExecutable(root);
  if (venvPython !== null) {
    const args = ["-m", "pip", "install", install.package];
    return {
      ecosystem: "pypi",
      packageManager: "pip",
      command: venvPython,
      args,
      cwd: root,
      displayCommand: formatDisplayCommand(shown(root, venvPython), args),
      missingPackages: [install.package],
      needed: true,
    };
  }

  const args = ["install", install.package];
  return {
    ecosystem: "pypi",
    packageManager: manager,
    command: manager,
    args,
    cwd: root,
    displayCommand: formatDisplayCommand(manager, args),
    missingPackages: [install.package],
    needed: true,
  };
}

/**
 * Inspects a local project folder for framework, workspace apps, package
 * manager, existing Critiqs wiring, install plan, and optional `doctor()`.
 */
export async function inspectProjectFolder(
  folderPath: string,
  options: InspectProjectOptions = {},
): Promise<ProjectInspection> {
  const root = resolve(folderPath);
  const exists = existsSync(root);
  const isDirectory = exists && isFolder(root);

  if (!exists || !isDirectory) {
    return {
      folderPath: root,
      exists,
      isDirectory,
      projectName: basename(root) || root,
      workspaceApps: [],
      frameworkId: null,
      frameworkName: null,
      frameworkDetected: false,
      ecosystem: "npm",
      packageManager: "npm",
      wiringMode: "literal",
      envVariable: null,
      envFile: null,
      existingWiring: [],
      existingProjectId: null,
      existingBackendUrl: null,
      installPlan: null,
      problem: exists ? "Path is not a directory." : "Folder does not exist.",
      doctor: null,
    };
  }

  const apps = inspectWorkspaceApps(root, options.env);
  if (apps.length > 0) {
    return {
      folderPath: root,
      exists: true,
      isDirectory: true,
      projectName: shortPackageName(root),
      workspaceApps: apps,
      frameworkId: null,
      frameworkName: null,
      frameworkDetected: false,
      ecosystem: "npm",
      packageManager: detectPackageManager(root, "npm"),
      wiringMode: "literal",
      envVariable: null,
      envFile: null,
      existingWiring: [],
      existingProjectId: null,
      existingBackendUrl: null,
      installPlan: null,
      problem: null,
      doctor: null,
    };
  }

  const envFileOption = normalizeOptionalString(options.envFile) ?? null;
  let wiring: Wiring;
  try {
    wiring = chooseWiring(root, { envFile: envFileOption, cwd: root });
  } catch (error) {
    return {
      folderPath: root,
      exists: true,
      isDirectory: true,
      projectName: shortPackageName(root),
      workspaceApps: [],
      frameworkId: null,
      frameworkName: null,
      frameworkDetected: false,
      ecosystem: "npm",
      packageManager: detectPackageManager(root, "npm"),
      wiringMode: "literal",
      envVariable: null,
      envFile: null,
      existingWiring: [],
      existingProjectId: null,
      existingBackendUrl: null,
      installPlan: null,
      problem: formatErrorMessage(error, `Couldn't inspect ${root}.`),
      doctor: null,
    };
  }

  const ecosystem = wiring.adapter.install.ecosystem;
  const packageManager = detectPackageManager(root, ecosystem);
  const installPlan = planPackageInstall(root, wiring.adapter);
  const existingWiring = mapExistingWiring(wiring);
  const target = wiring.mode === "env" ? envTargetOf(wiring) : null;
  const resolvedEnvFile =
    target?.local === null || target?.local === undefined ? null : shown(root, target.local);

  let problem = wiring.problem;
  let existingProjectId: string | null = null;
  let existingBackendUrl: string | null = null;

  const inCode = projectInCode(root, { env: options.env });
  if (inCode !== null) {
    existingProjectId = inCode.projectId;
    existingBackendUrl = inCode.backendUrl;
  } else {
    if (wiring.usages.length === 1) {
      const usage = wiring.usages[0];
      if (usage?.backend?.kind === "literal") {
        existingBackendUrl = usage.backend.value.replace(/\/$/, "");
      }
      if (usage?.projectId?.kind === "literal") {
        existingProjectId = usage.projectId.value;
      }
    }
    if (existingProjectId === null && wiring.mode === "env") {
      try {
        existingProjectId = readLocalValue(wiring, options.env)?.value ?? null;
      } catch (error) {
        if (error instanceof UnreadableEnvFile) {
          problem =
            problem ??
            `Couldn't read ${shown(root, error.file)}, a .env file this app loads.`;
        } else {
          problem = problem ?? formatErrorMessage(error, "Couldn't read local environment settings.");
        }
      }
    }
  }

  let doctorSummary: DoctorSummary | null = null;
  if (options.runDoctor !== false) {
    try {
      const checks = await doctor({
        root,
        cwd: root,
        envFile: envFileOption,
        backendUrl: normalizeOptionalString(options.backendUrl),
        fetchFn: options.fetchFn,
        env: options.env,
      });
      doctorSummary = toDoctorSummary(checks);
    } catch (error) {
      doctorSummary = {
        ok: false,
        checks: [
          {
            status: "fail",
            name: "Doctor",
            detail: formatErrorMessage(error, "Doctor checks failed to run."),
            stage: "code",
            basis: "configuration",
          },
        ],
        note: "",
      };
    }
  }

  return {
    folderPath: root,
    exists: true,
    isDirectory: true,
    projectName: wiring.app.projectName || shortPackageName(root),
    workspaceApps: [],
    frameworkId: wiring.detected ? wiring.adapter.id : null,
    frameworkName: wiring.detected ? wiring.adapter.name : null,
    frameworkDetected: wiring.detected,
    ecosystem,
    packageManager,
    wiringMode: wiring.mode,
    envVariable: wiring.mode === "env" ? wiring.env.variable : null,
    envFile: resolvedEnvFile,
    existingWiring,
    existingProjectId,
    existingBackendUrl,
    installPlan,
    problem,
    doctor: doctorSummary,
  };
}

/**
 * Computes a complete read-only preview of installing Critiqs into a folder,
 * including unified diffs for source, config, `.env`, and `.env.example` files.
 */
export async function previewCritiqsInstall(
  input: PreviewCritiqsInstallInput,
  options: PreviewInstallOptions = {},
): Promise<PreviewCritiqsInstallResult> {
  const root = resolve(input.folderPath);
  const projectId = input.projectId.trim();

  if (!isValidCritiqsProjectId(projectId)) {
    return {
      ok: false,
      folderPath: root,
      reason: "invalid-project-id",
      message:
        `"${input.projectId}" is not a Critiqs project ID. ` +
        "Use 16 to 64 lowercase letters and digits, or p_ and 32 hex digits for a self-hosted server.",
    };
  }

  if (!isFolder(root)) {
    return {
      ok: false,
      folderPath: root,
      reason: "invalid-folder",
      message: `${root} is not a folder.`,
    };
  }

  const apps = inspectWorkspaceApps(root, options.env);
  if (apps.length > 0) {
    return {
      ok: false,
      folderPath: root,
      reason: "workspace-root",
      message: workspaceRefusal(
        apps.map((app) => app.folderPath),
        shown(root, root),
        (dir) => toPosixPath(relative(root, dir)) || ".",
        `critiqs init ${projectId}`,
      ),
      workspaceApps: apps,
    };
  }

  const envFile = normalizeOptionalString(input.envFile) ?? null;
  const entry = normalizeOptionalString(input.entry) ?? null;
  const mount = normalizeOptionalString(input.mount) ?? null;
  const backend = normalizeOptionalString(input.backendUrl);

  let wiring: Wiring;
  try {
    wiring = chooseWiring(root, { envFile, cwd: root, entry, mount });
  } catch (error) {
    return {
      ok: false,
      folderPath: root,
      reason: "unreadable",
      message: formatErrorMessage(error, `Couldn't read ${root}.`),
    };
  }

  if (entry !== null && wiring.usages.length === 0 && !isFile(resolve(root, entry))) {
    return {
      ok: false,
      folderPath: root,
      reason: "problem",
      message: `${entry} is not a file in ${root}. Name the file where the app renders, relative to that folder.`,
    };
  }

  if (wiring.problem !== null) {
    return {
      ok: false,
      folderPath: root,
      reason: "problem",
      message: wiring.problem,
    };
  }

  let written: Written;
  try {
    written = writeConnection({
      root,
      cwd: root,
      wiring,
      projectId,
      backend,
      dryRun: true,
      entry,
      mount,
      shell: options.env ?? process.env,
    });
  } catch (error) {
    return {
      ok: false,
      folderPath: root,
      reason: error instanceof UnreadableEnvFile ? "unreadable-env" : "unreadable",
      message: formatErrorMessage(error, `Couldn't preview Critiqs install in ${root}.`),
    };
  }

  if (!written.ok) {
    const extra = written.reason === "manual" && !wiring.detected ? `\n${UNRECOGNIZED}` : "";
    return {
      ok: false,
      folderPath: root,
      reason: toPreviewFailureReason(written.reason),
      message: `${written.message}${extra}`,
    };
  }

  const diffs: UnifiedFileDiff[] = [];
  const seenFiles = new Set<string>();

  for (const write of written.writes ?? []) {
    const absPath = resolve(write.file);
    seenFiles.add(absPath);
    diffs.push(
      buildUnifiedFileDiff({
        filePath: absPath,
        relativePath: toPosixPath(relative(root, absPath)),
        original: write.original,
        updated: write.source,
        kind: isConfigFile(absPath) ? "config" : "source",
      }),
    );
  }

  if (wiring.mode === "env") {
    const target = envTargetOf(wiring);
    if (target !== null && target.local !== null) {
      let envPlan: EnvPlan;
      try {
        envPlan = planEnv(target, wiring.env.variable, projectId);
      } catch (error) {
        if (error instanceof UnreadableEnvFile) {
          return {
            ok: false,
            folderPath: root,
            reason: "unreadable-env",
            message: `Couldn't read ${shown(root, error.file)}, a .env file this app loads.`,
          };
        }
        return {
          ok: false,
          folderPath: root,
          reason: "unreadable",
          message: formatErrorMessage(error, "Couldn't plan local environment file changes."),
        };
      }

      const envAbsPath = resolve(envPlan.file);
      if (envPlan.changed && !seenFiles.has(envAbsPath)) {
        seenFiles.add(envAbsPath);
        diffs.push(
          buildUnifiedFileDiff({
            filePath: envAbsPath,
            relativePath: toPosixPath(relative(root, envAbsPath)),
            original: envPlan.original,
            updated: envPlan.source,
            kind: isCodeFile(envAbsPath) ? "config" : "env",
          }),
        );
      }

      if (envPlan.example !== null) {
        const exampleAbsPath = resolve(envPlan.example.file);
        if (
          envPlan.example.original !== envPlan.example.source &&
          !seenFiles.has(exampleAbsPath)
        ) {
          seenFiles.add(exampleAbsPath);
          diffs.push(
            buildUnifiedFileDiff({
              filePath: exampleAbsPath,
              relativePath: toPosixPath(relative(root, exampleAbsPath)),
              original: envPlan.example.original,
              updated: envPlan.example.source,
              kind: "env-example",
            }),
          );
        }
      }
    }
  }

  return {
    ok: true,
    folderPath: root,
    projectId,
    frameworkId: wiring.adapter.id,
    frameworkName: wiring.adapter.name,
    action: written.action ?? "unchanged",
    message: written.message,
    targetFile: written.file ?? root,
    targetLine: written.line ?? 1,
    changed: written.changed ?? [],
    diffs,
    combinedDiff: formatCombinedUnifiedDiff(diffs),
    installPlan: planPackageInstall(root, wiring.adapter),
    env: extractEnvMetadata(written.env, false),
    nextSteps: written.next ?? [],
  };
}

function createLineEmitter(
  stream: "stdout" | "stderr",
  onOutput: (stream: "stdout" | "stderr", line: string) => void,
  outputChunks: string[],
): { push: (chunk: string) => void; flush: () => void } {
  let remainder = "";
  return {
    push(chunk: string): void {
      if (chunk === "") return;
      remainder += chunk;
      const lines = remainder.split(/\r?\n/);
      remainder = lines.pop() ?? "";
      for (const line of lines) {
        outputChunks.push(line);
        onOutput(stream, line);
      }
    },
    flush(): void {
      if (remainder !== "") {
        outputChunks.push(remainder);
        onOutput(stream, remainder);
        remainder = "";
      }
    },
  };
}

/** Spawns `plan.command` with `plan.args` (`shell: false`) and streams line-buffered output. */
export function runPackageInstallCommand(
  input: PackageInstallRunnerInput,
): Promise<{ exitCode: number | null; output: string }> {
  const { plan, env, onOutput } = input;
  return new Promise((resolvePromise) => {
    const outputChunks: string[] = [];
    const stdoutEmitter = createLineEmitter("stdout", onOutput, outputChunks);
    const stderrEmitter = createLineEmitter("stderr", onOutput, outputChunks);
    let settled = false;

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      stdoutEmitter.flush();
      stderrEmitter.flush();
      resolvePromise({ exitCode, output: outputChunks.join("\n") });
    };

    let child;
    try {
      child = spawn(plan.command, plan.args, {
        cwd: plan.cwd,
        env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      stderrEmitter.push(`${formatErrorMessage(error, `Failed to start ${plan.command}.`)}\n`);
      finish(null);
      return;
    }

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => stdoutEmitter.push(chunk));
    child.stderr?.on("data", (chunk: string) => stderrEmitter.push(chunk));

    child.on("error", (error: Error) => {
      stderrEmitter.push(`${formatErrorMessage(error, `Failed to run ${plan.command}.`)}\n`);
      finish(null);
    });
    child.on("close", (code: number | null) => {
      finish(code);
    });
  });
}

function isPackageInstallStep(step: string, adapter: FrameworkAdapter): boolean {
  const { install } = adapter;
  if (install.ecosystem === "npm") {
    return step.startsWith("Install ") && step.includes(" with the app's package manager");
  }
  if (install.ecosystem === "rubygems") {
    return step.startsWith(`Add the ${install.gem} gem`);
  }
  return step.startsWith(`Install ${install.package} and add it to the app's requirements`);
}

function addUniquePath(list: string[], seen: Set<string>, filePath: string): void {
  const abs = resolve(filePath);
  if (seen.has(abs)) return;
  seen.add(abs);
  list.push(abs);
}

/**
 * Applies Critiqs wiring and env updates to a project folder, optionally
 * installs missing packages with `shell: false` streaming output, and runs
 * `doctor()` checks.
 */
export async function applyCritiqsInstall(
  input: ApplyCritiqsInstallInput,
  options: ApplyInstallOptions = {},
): Promise<ApplyCritiqsInstallResult> {
  const emit = (event: InstallProgressEvent): void => {
    options.onProgress?.(event);
  };
  const fail = (
    stage: "validating" | "writing-files" | "installing-packages",
    reason: string,
    message: string,
    extra: {
      writtenFiles?: string[];
      packageInstall?: {
        attempted: boolean;
        succeeded: boolean;
        exitCode: number | null;
        output: string;
      };
      doctor?: DoctorSummary | null;
    } = {},
  ): ApplyCritiqsInstallResult => {
    emit({ kind: "stage", stage: "error", message, timestamp: Date.now() });
    emit({ kind: "done", ok: false, message, timestamp: Date.now() });
    return { ok: false, folderPath: resolve(input.folderPath), stage, reason, message, ...extra };
  };

  emit({
    kind: "stage",
    stage: "validating",
    message: "Validating project folder and project ID...",
    timestamp: Date.now(),
  });

  const root = resolve(input.folderPath);
  const projectId = input.projectId.trim();

  if (!isValidCritiqsProjectId(projectId)) {
    return fail(
      "validating",
      "invalid-project-id",
      `"${input.projectId}" is not a Critiqs project ID. ` +
        "Use 16 to 64 lowercase letters and digits, or p_ and 32 hex digits for a self-hosted server.",
    );
  }

  if (!isFolder(root)) {
    return fail("validating", "invalid-folder", `${root} is not a folder.`);
  }

  const apps = inspectWorkspaceApps(root, options.env);
  if (apps.length > 0) {
    return fail(
      "validating",
      "workspace-root",
      workspaceRefusal(
        apps.map((app) => app.folderPath),
        shown(root, root),
        (dir) => toPosixPath(relative(root, dir)) || ".",
        `critiqs init ${projectId}`,
      ),
    );
  }

  const envFile = normalizeOptionalString(input.envFile) ?? null;
  const entry = normalizeOptionalString(input.entry) ?? null;
  const mount = normalizeOptionalString(input.mount) ?? null;
  const backend = normalizeOptionalString(input.backendUrl);

  let wiring: Wiring;
  try {
    wiring = chooseWiring(root, { envFile, cwd: root, entry, mount });
  } catch (error) {
    return fail("validating", "unreadable", formatErrorMessage(error, `Couldn't read ${root}.`));
  }

  if (entry !== null && wiring.usages.length === 0 && !isFile(resolve(root, entry))) {
    return fail(
      "validating",
      "problem",
      `${entry} is not a file in ${root}. Name the file where the app renders, relative to that folder.`,
    );
  }

  if (wiring.problem !== null) {
    return fail("validating", "problem", wiring.problem);
  }

  let plannedEnv: EnvPlan | null = null;
  if (wiring.mode === "env") {
    const target = envTargetOf(wiring);
    if (target !== null && target.local !== null) {
      try {
        plannedEnv = planEnv(target, wiring.env.variable, projectId);
      } catch (error) {
        if (error instanceof UnreadableEnvFile) {
          return fail(
            "validating",
            "unreadable-env",
            `Couldn't read ${shown(root, error.file)}, a .env file this app loads.`,
          );
        }
        return fail(
          "validating",
          "unreadable",
          formatErrorMessage(error, "Couldn't plan local environment file changes."),
        );
      }
    }
  }

  emit({
    kind: "stage",
    stage: "writing-files",
    message: "Writing Critiqs wiring and environment files...",
    timestamp: Date.now(),
  });

  let written: Written;
  try {
    written = writeConnection({
      root,
      cwd: root,
      wiring,
      projectId,
      backend,
      dryRun: false,
      entry,
      mount,
      shell: options.env ?? process.env,
    });
  } catch (error) {
    return fail(
      "writing-files",
      error instanceof UnreadableEnvFile ? "unreadable-env" : "write-failed",
      formatErrorMessage(error, `Couldn't write Critiqs wiring in ${root}.`),
    );
  }

  const writtenFiles: string[] = [];
  const writtenSet = new Set<string>();
  if (written.action !== undefined) {
    for (const write of written.writes ?? []) {
      addUniquePath(writtenFiles, writtenSet, write.file);
    }
  }

  if (!written.ok) {
    const extra = written.reason === "manual" && !wiring.detected ? `\n${UNRECOGNIZED}` : "";
    return fail("writing-files", written.reason ?? "problem", `${written.message}${extra}`, {
      writtenFiles,
    });
  }

  if (plannedEnv !== null) {
    if (plannedEnv.changed && written.env?.changed !== false) {
      addUniquePath(writtenFiles, writtenSet, plannedEnv.file);
    }
    if (
      plannedEnv.example !== null &&
      readTextSafe(plannedEnv.example.file) === plannedEnv.example.source
    ) {
      addUniquePath(writtenFiles, writtenSet, plannedEnv.example.file);
    }
  }

  const installPlan = planPackageInstall(root, wiring.adapter);
  let packageInstall: {
    attempted: boolean;
    succeeded: boolean;
    exitCode: number | null;
    output: string;
  } = {
    attempted: false,
    succeeded: true,
    exitCode: null,
    output: "",
  };

  if (input.installPackages !== false && installPlan !== null && installPlan.needed) {
    emit({
      kind: "stage",
      stage: "installing-packages",
      message: `Running ${installPlan.displayCommand}...`,
      timestamp: Date.now(),
    });

    const childEnv = buildChildProcessEnv(options.env ?? process.env);
    const onOutput = (stream: "stdout" | "stderr", line: string): void => {
      emit({ kind: "output", stream, line, timestamp: Date.now() });
    };

    try {
      const result = options.runInstallCommand
        ? await options.runInstallCommand({ plan: installPlan, env: childEnv, onOutput })
        : await runPackageInstallCommand({ plan: installPlan, env: childEnv, onOutput });
      packageInstall = {
        attempted: true,
        succeeded: result.exitCode === 0,
        exitCode: result.exitCode,
        output: result.output,
      };
    } catch (error) {
      const errMessage = formatErrorMessage(error, `Failed to run ${installPlan.displayCommand}.`);
      packageInstall = {
        attempted: true,
        succeeded: false,
        exitCode: null,
        output: errMessage,
      };
    }

    if (!packageInstall.succeeded) {
      const exitLabel =
        packageInstall.exitCode === null ? "error" : `exit code ${packageInstall.exitCode}`;
      return fail(
        "installing-packages",
        "install-failed",
        `Package install failed (${installPlan.displayCommand}, ${exitLabel}).`,
        { writtenFiles, packageInstall, doctor: null },
      );
    }
  }

  let doctorSummary: DoctorSummary | null = null;
  if (input.runDoctor !== false) {
    emit({
      kind: "stage",
      stage: "running-doctor",
      message: "Running Critiqs doctor checks...",
      timestamp: Date.now(),
    });
    try {
      const checks = await doctor({
        root,
        cwd: root,
        envFile,
        backendUrl: backend,
        fetchFn: options.fetchFn,
        env: options.env,
      });
      doctorSummary = toDoctorSummary(checks);
    } catch (error) {
      doctorSummary = {
        ok: false,
        checks: [
          {
            status: "fail",
            name: "Doctor",
            detail: formatErrorMessage(error, "Doctor checks failed to run."),
            stage: "code",
            basis: "configuration",
          },
        ],
        note: "",
      };
    }
  }

  emit({ kind: "stage", stage: "complete", message: written.message, timestamp: Date.now() });
  emit({ kind: "done", ok: true, message: written.message, timestamp: Date.now() });

  const rawNextSteps = written.next ?? [];
  let nextSteps = rawNextSteps;
  if (packageInstall.attempted && packageInstall.succeeded) {
    if (installPlan?.packageManager === "pip") {
      // `pip install` installs into the environment but does not update requirements.txt / pyproject.toml.
      const requirementsStep = `Add ${installPlan.missingPackages.join(" and ")} to the app's requirements (such as requirements.txt).`;
      nextSteps = rawNextSteps.map((step) =>
        isPackageInstallStep(step, wiring.adapter) ? requirementsStep : step,
      );
    } else {
      nextSteps = rawNextSteps.filter((step) => !isPackageInstallStep(step, wiring.adapter));
    }
  }

  return {
    ok: true,
    folderPath: root,
    projectId,
    frameworkId: wiring.adapter.id,
    frameworkName: wiring.adapter.name,
    action: written.action ?? "unchanged",
    message: written.message,
    targetFile: written.file ?? root,
    targetLine: written.line ?? 1,
    changed: written.changed ?? [],
    writtenFiles,
    installPlan,
    packageInstall,
    env: extractEnvMetadata(written.env, true),
    doctor: doctorSummary,
    nextSteps,
  };
}
