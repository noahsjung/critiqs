// Project creation and starter-template scaffolding engine for Critiqs Desktop.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { MAX_PROJECT_NAME_LENGTH } from "../../core/src/project-name.ts";
import {
  type ApplyCritiqsInstallInput,
  type ApplyCritiqsInstallResult,
  type CreateProjectInput,
  type CreateProjectResult,
  type DetectedDevCommand,
  isValidCritiqsProjectId,
  isValidHttpUrl,
  type LocalProjectRecord,
  type PreviewCritiqsInstallInput,
  type PreviewCritiqsInstallResult,
  type StarterTemplateInfo,
} from "./client.ts";
import { detectDevServerCommand } from "./dev-server.ts";
import { applyCritiqsInstall, previewCritiqsInstall } from "./install.ts";
import { buildChildProcessEnv } from "./path-env.ts";
import {
  DEFAULT_CRITIQS_VERSION,
  renderStarterTemplateFiles,
  STARTER_TEMPLATES,
  type StarterTemplateFile,
} from "./templates.ts";

/** Generates a local SQLite project ID matching `CRITIQS_PROJECT_ID_PATTERN` (`p_` + 32 hex chars). */
export function generateLocalProjectId(): string {
  return `p_${randomBytes(16).toString("hex")}`;
}

export interface CreateProjectDependencies {
  createCloudProject?: (
    name: string,
    reviewUrl: string | null,
    orgId?: string,
  ) => Promise<{ projectId: string; reviewUrl?: string | null } | string>;
  saveLocalProject?: (record: LocalProjectRecord) => Promise<void> | void;
  previewInstall?: (input: PreviewCritiqsInstallInput) => Promise<PreviewCritiqsInstallResult>;
  applyInstall?: (input: ApplyCritiqsInstallInput) => Promise<ApplyCritiqsInstallResult>;
  detectDevCommand?: (folderPath: string) => DetectedDevCommand | null;
  runPackageInstall?: (input: {
    folderPath: string;
    command: string;
    args: string[];
    env: NodeJS.ProcessEnv;
  }) => Promise<{ exitCode: number | null; output: string }>;
  generateId?: () => string;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  critiqsVersion?: string;
}

type PackageInstallOutcome = {
  attempted: boolean;
  succeeded: boolean;
  exitCode: number | null;
  output: string;
};

function readDirectoryStat(targetPath: string) {
  try {
    return statSync(targetPath);
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

function resolveSafeChildPath(baseDir: string, relativePath: string): string | null {
  if (relativePath === "" || relativePath.includes("\0") || relativePath.includes("\\")) {
    return null;
  }
  if (isAbsolute(relativePath)) {
    return null;
  }
  const resolvedBase = resolve(baseDir);
  const resolvedTarget = resolve(resolvedBase, relativePath);
  const rel = relative(resolvedBase, resolvedTarget);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
    return null;
  }
  // Reject any existing symlink along the path (directory segment or target file)
  // so scaffolding with `allowNonEmpty: true` can never overwrite files outside baseDir.
  let current = resolvedBase;
  for (const segment of rel.split(sep)) {
    current = join(current, segment);
    try {
      if (lstatSync(current).isSymbolicLink()) return null;
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
        break;
      }
      return null;
    }
  }
  return resolvedTarget;
}

function defaultRunPackageInstall(input: {
  folderPath: string;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}): Promise<{ exitCode: number | null; output: string }> {
  return new Promise((resolvePromise) => {
    let output = "";
    let settled = false;
    const finish = (result: { exitCode: number | null; output: string }) => {
      if (settled) return;
      settled = true;
      resolvePromise(result);
    };

    try {
      const child = spawn(input.command, input.args, {
        cwd: input.folderPath,
        env: input.env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout?.on("data", (chunk: Buffer | string) => {
        output += chunk.toString();
      });
      child.stderr?.on("data", (chunk: Buffer | string) => {
        output += chunk.toString();
      });
      child.on("error", (error: Error) => {
        finish({ exitCode: null, output: output === "" ? error.message : `${output}\n${error.message}` });
      });
      child.on("close", (exitCode: number | null) => {
        finish({ exitCode, output });
      });
    } catch (error) {
      finish({ exitCode: null, output: error instanceof Error ? error.message : String(error) });
    }
  });
}

function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeOptionalUrl(value: string | null | undefined, label: string):
  | { ok: true; value: string | null }
  | { ok: false; message: string } {
  if (value == null) return { ok: true, value: null };
  const trimmed = value.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!isValidHttpUrl(trimmed)) {
    return { ok: false, message: `${label} must be a valid http:// or https:// URL.` };
  }
  return { ok: true, value: trimmed };
}

type ValidatedTarget =
  | { kind: "attach-folder"; folderPath: string }
  | { kind: "attach-url"; reviewUrl: string }
  | { kind: "starter-template"; targetDir: string; templateInfo: StarterTemplateInfo };

function validateTargetBeforeCloud(
  input: CreateProjectInput,
  trimmedName: string,
  normalizedBackendUrl: string | null,
  critiqsVersion: string,
): { ok: true; target: ValidatedTarget } | { ok: false; result: Extract<CreateProjectResult, { ok: false }> } {
  const { target } = input;
  switch (target.kind) {
    case "attach-folder": {
      const rawFolder = target.folderPath.trim();
      if (rawFolder === "") {
        return {
          ok: false,
          result: { ok: false, reason: "invalid-folder", message: "Choose a project folder to attach." },
        };
      }
      const folderPath = resolve(rawFolder);
      let stats;
      try {
        stats = readDirectoryStat(folderPath);
      } catch (error) {
        return {
          ok: false,
          result: { ok: false, reason: "invalid-folder", message: `Cannot inspect ${folderPath}: ${messageFromError(error)}` },
        };
      }
      if (stats === null || !stats.isDirectory()) {
        return {
          ok: false,
          result: { ok: false, reason: "invalid-folder", message: `${folderPath} is not an existing directory.` },
        };
      }
      return { ok: true, target: { kind: "attach-folder", folderPath } };
    }
    case "attach-url": {
      const trimmedUrl = target.reviewUrl.trim();
      if (!isValidHttpUrl(trimmedUrl)) {
        return {
          ok: false,
          result: { ok: false, reason: "invalid-url", message: "Review URL must be a valid http:// or https:// URL." },
        };
      }
      return { ok: true, target: { kind: "attach-url", reviewUrl: trimmedUrl } };
    }
    case "starter-template": {
      const templateInfo = STARTER_TEMPLATES.find((entry) => entry.id === target.templateId);
      if (templateInfo === undefined) {
        return {
          ok: false,
          result: {
            ok: false,
            reason: "scaffold-failed",
            message: `Unknown starter template "${String(target.templateId)}".`,
          },
        };
      }
      const rawTargetDir = target.targetDir.trim();
      if (rawTargetDir === "") {
        return {
          ok: false,
          result: { ok: false, reason: "invalid-folder", message: "Choose a destination folder for the new project." },
        };
      }
      const targetDir = resolve(rawTargetDir);
      let stats;
      try {
        stats = readDirectoryStat(targetDir);
      } catch (error) {
        return {
          ok: false,
          result: { ok: false, reason: "invalid-folder", message: `Cannot inspect ${targetDir}: ${messageFromError(error)}` },
        };
      }
      if (stats !== null) {
        if (!stats.isDirectory()) {
          return {
            ok: false,
            result: { ok: false, reason: "invalid-folder", message: `${targetDir} already exists and is not a directory.` },
          };
        }
        let entries: string[];
        try {
          entries = readdirSync(targetDir);
        } catch (error) {
          return {
            ok: false,
            result: { ok: false, reason: "invalid-folder", message: `Cannot read ${targetDir}: ${messageFromError(error)}` },
          };
        }
        if (entries.length > 0 && !target.allowNonEmpty) {
          return {
            ok: false,
            result: {
              ok: false,
              reason: "non-empty-directory",
              message: `${targetDir} is not empty. Confirm overwriting matching starter files to continue.`,
              needsOverwriteConfirmation: true,
            },
          };
        }
      }

      // Pre-validate template rendering and destination paths before any cloud call or disk write.
      let previewFiles: StarterTemplateFile[];
      try {
        previewFiles = renderStarterTemplateFiles({
          templateId: target.templateId,
          projectName: trimmedName,
          projectId: `p_${"0".repeat(32)}`,
          backendUrl: normalizedBackendUrl,
          critiqsVersion,
        });
      } catch (error) {
        return {
          ok: false,
          result: { ok: false, reason: "scaffold-failed", message: messageFromError(error) },
        };
      }
      for (const file of previewFiles) {
        if (resolveSafeChildPath(targetDir, file.relativePath) === null) {
          return {
            ok: false,
            result: {
              ok: false,
              reason: "path-traversal",
              message: `Refusing to write "${file.relativePath}" outside ${targetDir}.`,
            },
          };
        }
      }
      return { ok: true, target: { kind: "starter-template", targetDir, templateInfo } };
    }
    default: {
      const _exhaustive: never = target;
      return {
        ok: false,
        result: { ok: false, reason: "scaffold-failed", message: `Unsupported project target: ${String(_exhaustive)}` },
      };
    }
  }
}

/**
 * Validates local inputs, resolves a local or cloud project ID, executes the
 * requested target (attach folder, attach URL, or scaffold starter template),
 * detects the dev command, and persists the resulting `LocalProjectRecord`.
 *
 * All local validation completes before `deps.createCloudProject` is called so
 * invalid requests never leave orphan cloud projects behind.
 */
export async function createProject(
  input: CreateProjectInput,
  deps: CreateProjectDependencies = {},
): Promise<CreateProjectResult> {
  const trimmedName = input.name.trim();
  if (trimmedName === "") {
    return { ok: false, reason: "invalid-name", message: "Project name is required." };
  }
  if (trimmedName.length > MAX_PROJECT_NAME_LENGTH) {
    return {
      ok: false,
      reason: "invalid-name",
      message: `Project name can have at most ${MAX_PROJECT_NAME_LENGTH} characters.`,
    };
  }

  const reviewUrlCheck = normalizeOptionalUrl(input.reviewUrl, "Review URL");
  if (!reviewUrlCheck.ok) {
    return { ok: false, reason: "invalid-url", message: reviewUrlCheck.message };
  }
  const backendUrlCheck = normalizeOptionalUrl(input.backendUrl, "Backend URL");
  if (!backendUrlCheck.ok) {
    return { ok: false, reason: "invalid-url", message: backendUrlCheck.message };
  }

  const critiqsVersion = deps.critiqsVersion ?? DEFAULT_CRITIQS_VERSION;
  const targetValidation = validateTargetBeforeCloud(input, trimmedName, backendUrlCheck.value, critiqsVersion);
  if (!targetValidation.ok) {
    return targetValidation.result;
  }

  const validatedTarget = targetValidation.target;
  let effectiveReviewUrl =
    validatedTarget.kind === "attach-url" ? validatedTarget.reviewUrl : reviewUrlCheck.value;

  // Dry-run attach-and-install preflight before creating a cloud project so
  // workspace roots, manual/ambiguous setups, or unreadable .env files never
  // leave an orphaned cloud project behind.
  if (
    validatedTarget.kind === "attach-folder" &&
    input.target.kind === "attach-folder" &&
    input.target.installCritiqs
  ) {
    const previewInstall =
      deps.previewInstall ??
      (deps.applyInstall === undefined
        ? (previewInput: PreviewCritiqsInstallInput) =>
            previewCritiqsInstall(previewInput, { env: deps.env })
        : undefined);
    if (previewInstall !== undefined) {
      let preview: PreviewCritiqsInstallResult;
      try {
        preview = await previewInstall({
          folderPath: validatedTarget.folderPath,
          projectId: "p_00000000000000000000000000000000",
          entry: input.target.entry ?? null,
          mount: input.target.mount ?? null,
          envFile: input.target.envFile ?? null,
          backendUrl: backendUrlCheck.value,
        });
      } catch (error) {
        return {
          ok: false,
          reason: "install-failed",
          message: messageFromError(error),
        };
      }
      if (!preview.ok) {
        return {
          ok: false,
          reason: "install-failed",
          message: preview.message,
        };
      }
    }
  }

  if (input.storage === "cloud" && deps.createCloudProject === undefined) {
    return { ok: false, reason: "cloud-error", message: "Cloud project creation is not configured." };
  }

  const organizationId =
    input.organizationId != null && input.organizationId.trim() !== ""
      ? input.organizationId.trim()
      : null;

  let projectId: string;
  if (input.storage === "local-sqlite") {
    const candidate = (deps.generateId ?? generateLocalProjectId)().trim();
    if (!isValidCritiqsProjectId(candidate)) {
      return {
        ok: false,
        reason: "scaffold-failed",
        message: `Generated local project ID "${candidate}" is invalid.`,
      };
    }
    projectId = candidate;
  } else {
    const createCloud = deps.createCloudProject;
    if (createCloud === undefined) {
      return { ok: false, reason: "cloud-error", message: "Cloud project creation is not configured." };
    }
    let rawId: string;
    try {
      const created = await createCloud(trimmedName, effectiveReviewUrl, organizationId ?? undefined);
      if (typeof created === "string") {
        rawId = created;
      } else {
        rawId = created.projectId;
        if (created.reviewUrl != null && created.reviewUrl.trim() !== "" && isValidHttpUrl(created.reviewUrl)) {
          effectiveReviewUrl = created.reviewUrl.trim();
        }
      }
    } catch (error) {
      return { ok: false, reason: "cloud-error", message: messageFromError(error) };
    }
    const trimmedId = rawId.trim();
    if (!isValidCritiqsProjectId(trimmedId)) {
      return {
        ok: false,
        reason: "cloud-error",
        message: `Cloud returned an invalid project ID "${rawId}".`,
      };
    }
    projectId = trimmedId;
  }

  const timestamp = (deps.now ?? Date.now)();
  const partialCloudId = input.storage === "cloud" ? { createdProjectId: projectId } : {};

  switch (validatedTarget.kind) {
    case "attach-folder": {
      if (input.target.kind !== "attach-folder") {
        return { ok: false, reason: "scaffold-failed", message: "Target mismatch." };
      }
      let installResult: ApplyCritiqsInstallResult | null = null;
      let critiqsInstalled = false;
      if (input.target.installCritiqs) {
        const applyInstall =
          deps.applyInstall ??
          ((installInput: ApplyCritiqsInstallInput) =>
            applyCritiqsInstall(installInput, { env: deps.env }));
        try {
          installResult = await applyInstall({
            folderPath: validatedTarget.folderPath,
            projectId,
            entry: input.target.entry ?? null,
            mount: input.target.mount ?? null,
            envFile: input.target.envFile ?? null,
            backendUrl: backendUrlCheck.value,
            installPackages: input.target.installPackages,
          });
        } catch (error) {
          return {
            ok: false,
            reason: "install-failed",
            message: messageFromError(error),
            createdProjectId: projectId,
          };
        }
        if (!installResult.ok) {
          if (installResult.stage === "installing-packages") {
            // Wiring files are already written with the new project ID; keep the
            // project record and surface the package-install warning, matching
            // the starter-template path so cloud projects are never orphaned.
            const detectDev = deps.detectDevCommand ?? detectDevServerCommand;
            const detected = detectDev(validatedTarget.folderPath);
            const project: LocalProjectRecord = {
              projectId,
              name: trimmedName,
              storage: input.storage,
              organizationId,
              folderPath: validatedTarget.folderPath,
              reviewUrl: effectiveReviewUrl,
              templateId: null,
              critiqsInstalled: true,
              createdAt: timestamp,
              updatedAt: timestamp,
              devCommand: detected?.displayCommand ?? null,
            };
            await deps.saveLocalProject?.(project);
            return {
              ok: true,
              project,
              createdFiles: installResult.writtenFiles ?? [],
              installResult,
              packageInstall: installResult.packageInstall ?? {
                attempted: true,
                succeeded: false,
                exitCode: null,
                output: installResult.message,
              },
            };
          }
          return {
            ok: false,
            reason: "install-failed",
            message: installResult.message,
            createdProjectId: projectId,
          };
        }
        critiqsInstalled = true;
      }

      const detectDev = deps.detectDevCommand ?? detectDevServerCommand;
      const detected = detectDev(validatedTarget.folderPath);
      const project: LocalProjectRecord = {
        projectId,
        name: trimmedName,
        storage: input.storage,
        organizationId,
        folderPath: validatedTarget.folderPath,
        reviewUrl: effectiveReviewUrl,
        templateId: null,
        critiqsInstalled,
        createdAt: timestamp,
        updatedAt: timestamp,
        devCommand: detected?.displayCommand ?? null,
      };
      await deps.saveLocalProject?.(project);
      return {
        ok: true,
        project,
        createdFiles: installResult?.writtenFiles ?? [],
        installResult,
        packageInstall: installResult?.packageInstall ?? null,
      };
    }

    case "attach-url": {
      const project: LocalProjectRecord = {
        projectId,
        name: trimmedName,
        storage: input.storage,
        organizationId,
        folderPath: null,
        reviewUrl: effectiveReviewUrl,
        templateId: null,
        critiqsInstalled: false,
        createdAt: timestamp,
        updatedAt: timestamp,
        devCommand: null,
      };
      await deps.saveLocalProject?.(project);
      return {
        ok: true,
        project,
        createdFiles: [],
        installResult: null,
        packageInstall: null,
      };
    }

    case "starter-template": {
      if (input.target.kind !== "starter-template") {
        return { ok: false, reason: "scaffold-failed", message: "Target mismatch." };
      }
      let files: StarterTemplateFile[];
      try {
        files = renderStarterTemplateFiles({
          templateId: input.target.templateId,
          projectName: trimmedName,
          projectId,
          backendUrl: backendUrlCheck.value,
          critiqsVersion,
        });
      } catch (error) {
        return {
          ok: false,
          reason: "scaffold-failed",
          message: messageFromError(error),
          ...partialCloudId,
        };
      }

      const plannedWrites: Array<{ destPath: string; content: string }> = [];
      for (const file of files) {
        const destPath = resolveSafeChildPath(validatedTarget.targetDir, file.relativePath);
        if (destPath === null) {
          return {
            ok: false,
            reason: "path-traversal",
            message: `Refusing to write "${file.relativePath}" outside ${validatedTarget.targetDir}.`,
            ...partialCloudId,
          };
        }
        plannedWrites.push({ destPath, content: file.content });
      }

      const createdFiles: string[] = [];
      try {
        mkdirSync(validatedTarget.targetDir, { recursive: true });
        for (const write of plannedWrites) {
          mkdirSync(dirname(write.destPath), { recursive: true });
          writeFileSync(write.destPath, write.content, "utf8");
          createdFiles.push(write.destPath);
        }
      } catch (error) {
        return {
          ok: false,
          reason: "scaffold-failed",
          message: `Failed to write starter files: ${messageFromError(error)}`,
          ...partialCloudId,
        };
      }

      let packageInstall: PackageInstallOutcome | null = null;
      if (input.target.installPackages && validatedTarget.templateInfo.requiresInstall) {
        const runner = deps.runPackageInstall ?? defaultRunPackageInstall;
        const env = buildChildProcessEnv(deps.env ?? process.env);
        try {
          const outcome = await runner({
            folderPath: validatedTarget.targetDir,
            command: "npm",
            args: ["install"],
            env,
          });
          packageInstall = {
            attempted: true,
            succeeded: outcome.exitCode === 0,
            exitCode: outcome.exitCode,
            output: outcome.output,
          };
        } catch (error) {
          packageInstall = {
            attempted: true,
            succeeded: false,
            exitCode: null,
            output: messageFromError(error),
          };
        }
      }

      const detectDev = deps.detectDevCommand ?? detectDevServerCommand;
      const detected = detectDev(validatedTarget.targetDir);
      const project: LocalProjectRecord = {
        projectId,
        name: trimmedName,
        storage: input.storage,
        organizationId,
        folderPath: validatedTarget.targetDir,
        reviewUrl: effectiveReviewUrl,
        templateId: input.target.templateId,
        critiqsInstalled: true,
        createdAt: timestamp,
        updatedAt: timestamp,
        devCommand: detected?.displayCommand ?? validatedTarget.templateInfo.defaultDevCommand,
      };
      await deps.saveLocalProject?.(project);
      return {
        ok: true,
        project,
        createdFiles,
        installResult: null,
        packageInstall,
      };
    }
  }
}
