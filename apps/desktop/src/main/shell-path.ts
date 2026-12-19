import { execFileSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CliToolStatus, EnvironmentInfo } from "../shared/types.ts";

export const DEFAULT_CLI_TOOLS = ["bun", "node", "claude", "codex", "agy", "gemini", "git"] as const;

const PATH_START_MARKER = "__CRITIQS_PATH_START__";
const PATH_END_MARKER = "__CRITIQS_PATH_END__";
const DEFAULT_SHELL_TIMEOUT_MS = 3000;
const SHELL_PATH_COMMAND = `printf "${PATH_START_MARKER}%s${PATH_END_MARKER}" "$PATH"`;

export type ExecFileSyncLike = (
  file: string,
  args: readonly string[],
  options: { encoding: "utf8"; timeout: number; env: NodeJS.ProcessEnv; stdio: ["ignore", "pipe", "ignore"] },
) => string;

export interface ResolveShellPathOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  timeoutMs?: number;
  execFileFn?: ExecFileSyncLike;
}

export interface DetectCliToolsOptions {
  platform?: NodeJS.Platform;
  pathext?: string;
}

function delimiterFor(platform: NodeJS.Platform): string {
  return platform === "win32" ? ";" : ":";
}

function macStandardDirs(home: string): string[] {
  return ["/opt/homebrew/bin", "/usr/local/bin", join(home, ".bun", "bin"), join(home, ".local", "bin")];
}

function mergeAndDedupePath(rawPath: string, extraDirs: readonly string[], delimiter: string): string {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of [...rawPath.split(delimiter), ...extraDirs]) {
    const trimmed = entry.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result.join(delimiter);
}

function extractMarkedPath(output: string): string | null {
  const endIndex = output.lastIndexOf(PATH_END_MARKER);
  if (endIndex === -1) return null;
  const startIndex = output.lastIndexOf(PATH_START_MARKER, endIndex);
  if (startIndex === -1) return null;
  return output.slice(startIndex + PATH_START_MARKER.length, endIndex);
}

/** Resolves the macOS login shell PATH without banner/MOTD noise, falling back cleanly on failure or non-darwin platforms. */
export function resolveLoginShellPath(options: ResolveShellPathOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const existingPath = env.PATH ?? "";
  if (platform !== "darwin") return existingPath;

  const home = options.home ?? env.HOME ?? homedir();
  const shell = env.SHELL || "/bin/zsh";
  const timeoutMs = options.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS;
  const execFileFn: ExecFileSyncLike = options.execFileFn ?? ((file, args, opts) => execFileSync(file, args, opts));

  let resolved = existingPath;
  try {
    const output = execFileFn(shell, ["-ilc", SHELL_PATH_COMMAND], {
      encoding: "utf8",
      timeout: timeoutMs,
      env,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const extracted = extractMarkedPath(output);
    if (extracted !== null) resolved = extracted;
  } catch {
    resolved = existingPath;
  }

  return mergeAndDedupePath(resolved, macStandardDirs(home), ":");
}

/** Applies the resolved login shell PATH to `process.env.PATH` on startup. */
export function applyLoginShellPath(options: ResolveShellPathOptions = {}): string {
  const resolved = resolveLoginShellPath(options);
  process.env.PATH = resolved;
  return resolved;
}

function isExecutableFile(filePath: string): boolean {
  try {
    if (!statSync(filePath).isFile()) return false;
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function candidateNames(toolName: string, platform: NodeJS.Platform, pathext: string): string[] {
  if (platform !== "win32") return [toolName];
  if (/\.[A-Za-z0-9]+$/.test(toolName)) return [toolName];
  const exts = pathext
    .split(";")
    .map((ext) => ext.trim())
    .filter((ext) => ext !== "");
  return [toolName, ...exts.map((ext) => `${toolName}${ext}`)];
}

/** Detects executable CLI tools across the supplied PATH entries. */
export function detectCliTools(
  pathEnv: string = process.env.PATH ?? "",
  toolNames: readonly string[] = DEFAULT_CLI_TOOLS,
  options: DetectCliToolsOptions = {},
): CliToolStatus[] {
  const platform = options.platform ?? process.platform;
  const delimiter = delimiterFor(platform);
  const dirs = pathEnv
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  const pathext = options.pathext ?? process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM";

  return toolNames.map((name) => {
    const names = candidateNames(name, platform, pathext);
    for (const dir of dirs) {
      for (const candidateName of names) {
        const candidatePath = join(dir, candidateName);
        if (isExecutableFile(candidatePath)) {
          return { name, found: true, path: candidatePath };
        }
      }
    }
    return { name, found: false, path: null };
  });
}

/** Builds the environment snapshot exposed to the desktop renderer. */
export function buildEnvironmentInfo(
  backendUrl: string,
  options: ResolveShellPathOptions & { toolNames?: readonly string[]; pathext?: string } = {},
): EnvironmentInfo {
  const platform = options.platform ?? process.platform;
  const path = options.env?.PATH ?? process.env.PATH ?? "";
  return {
    platform,
    path,
    tools: detectCliTools(path, options.toolNames ?? DEFAULT_CLI_TOOLS, { platform, pathext: options.pathext }),
    backendUrl,
  };
}
