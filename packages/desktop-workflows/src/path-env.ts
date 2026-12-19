// Login-shell PATH resolution so GUI apps (Electron, desktop launchers) find
// bun, pnpm, yarn, node, ruby, bundle, python, uv, and pip reliably.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

export interface ResolvePathOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  timeoutMs?: number;
  bypassCache?: boolean;
}

const cachedPaths = new Map<string, string>();

function isExecutableFile(filePath: string): boolean {
  if (!isAbsolute(filePath)) return false;
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function dedupePathEntries(entries: readonly string[], sep: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of entries) {
    const entry = raw.trim();
    if (entry === "" || seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out.join(sep);
}

function commonToolDirs(home: string): string[] {
  return [
    join(home, ".bun", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".local", "bin"),
    join(home, ".cargo", "bin"),
  ].filter((dir) => existsSync(dir));
}

function probeLoginShellPath(shell: string, env: NodeJS.ProcessEnv, timeoutMs: number): string | null {
  try {
    const result = spawnSync(shell, ["-lc", "printf '%s' \"$PATH\""], {
      env,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (result.status !== 0 || typeof result.stdout !== "string") return null;
    const output = result.stdout.trim();
    return output === "" ? null : output;
  } catch {
    return null;
  }
}

/**
 * Resolves a child-process PATH enriched with the user's POSIX login shell and
 * common toolchain directories. Results are cached per process unless
 * `bypassCache` is true or `resetLoginShellPathCache()` is called.
 */
export function resolveLoginShellPath(options: ResolvePathOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;

  if (platform === "win32") {
    return env.PATH ?? env.Path ?? "";
  }

  const basePath = env.PATH ?? "";
  const home = options.home ?? env.HOME ?? homedir();
  const shellCandidate = env.SHELL ?? "";
  const shell = isExecutableFile(shellCandidate) ? shellCandidate : "/bin/sh";
  const cacheKey = `${platform}:${shell}:${home}:${basePath}`;

  if (!options.bypassCache) {
    const cached = cachedPaths.get(cacheKey);
    if (cached !== undefined) return cached;
  }

  const timeoutMs = options.timeoutMs ?? 2000;
  const probed = isExecutableFile(shell) ? probeLoginShellPath(shell, env, timeoutMs) : null;
  const parts: string[] = [];
  if (probed !== null) parts.push(...probed.split(delimiter));
  if (basePath !== "") parts.push(...basePath.split(delimiter));
  parts.push(...commonToolDirs(home));

  const resolved = dedupePathEntries(parts, delimiter);
  if (!options.bypassCache) {
    cachedPaths.set(cacheKey, resolved);
  }
  return resolved;
}

/** Clears the in-process login-shell PATH cache (primarily for tests). */
export function resetLoginShellPathCache(): void {
  cachedPaths.clear();
}

/** Builds a child-process environment with resolved login-shell PATH merged cleanly. */
export function buildChildProcessEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraEnv: Record<string, string | undefined> = {},
  options: ResolvePathOptions = {},
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform;
  const merged: NodeJS.ProcessEnv = { ...baseEnv, ...extraEnv };
  const resolvedPath = resolveLoginShellPath({ ...options, platform, env: baseEnv });
  if (platform === "win32") {
    if (extraEnv.PATH === undefined && extraEnv.Path === undefined && resolvedPath !== "") {
      merged.PATH = resolvedPath;
    }
  } else if (extraEnv.PATH === undefined && resolvedPath !== "") {
    merged.PATH = resolvedPath;
  }
  return merged;
}
