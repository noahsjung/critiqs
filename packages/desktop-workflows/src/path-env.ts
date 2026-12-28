// Login-shell PATH resolution and Python virtualenv lookup so GUI apps
// (Electron, desktop launchers) find bun, pnpm, yarn, node, ruby, bundle,
// python, uv, pip, and project virtualenvs reliably.
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

export interface ResolvePathOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  timeoutMs?: number;
  bypassCache?: boolean;
}

const cachedPaths = new Map<string, string>();
const PATH_START_MARKER = "__CDW_PATH_START__";
const PATH_END_MARKER = "__CDW_PATH_END__";
const PATH_PROBE_SCRIPT = `printf "${PATH_START_MARKER}%s${PATH_END_MARKER}" "$PATH"`;

function isExecutableFile(filePath: string): boolean {
  if (!isAbsolute(filePath)) return false;
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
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

function extractMarkedPath(stdout: string): string | null {
  const start = stdout.lastIndexOf(PATH_START_MARKER);
  if (start === -1) return null;
  const valueStart = start + PATH_START_MARKER.length;
  const end = stdout.indexOf(PATH_END_MARKER, valueStart);
  if (end === -1) return null;
  const extracted = stdout.slice(valueStart, end).trim();
  return extracted === "" ? null : extracted;
}

function runShellPathProbe(
  shell: string,
  flag: "-ilc" | "-lc",
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): { path: string | null; timedOut: boolean } {
  try {
    const result = spawnSync(shell, [flag, PATH_PROBE_SCRIPT], {
      env,
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const timedOut =
      result.signal === "SIGKILL" ||
      (result.error !== undefined &&
        "code" in result.error &&
        result.error.code === "ETIMEDOUT");
    // Check for the complete marked PATH before discarding stdout on timeout:
    // a background job in a profile can hold stdout open after printf finishes.
    if (typeof result.stdout === "string") {
      const marked = extractMarkedPath(result.stdout);
      if (marked !== null && (result.status === 0 || timedOut)) {
        return { path: marked, timedOut: false };
      }
    }
    return { path: null, timedOut };
  } catch {
    return { path: null, timedOut: false };
  }
}

function probeLoginShellPath(
  shell: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): { path: string | null; timedOut: boolean } {
  // Interactive login shell (-ilc) picks up ~/.zshrc / ~/.bashrc toolchain
  // managers such as nvm and fnm; fall back to non-interactive -lc when -ilc
  // fails or times out (for example, a slow interactive ~/.bashrc). SIGKILL
  // bounds each probe to `timeoutMs`.
  const interactive = runShellPathProbe(shell, "-ilc", env, timeoutMs);
  if (interactive.path !== null) return interactive;
  const login = runShellPathProbe(shell, "-lc", env, timeoutMs);
  if (login.path !== null) return login;
  return { path: null, timedOut: interactive.timedOut || login.timedOut };
}

/**
 * Resolves a child-process PATH enriched with the user's POSIX interactive
 * login shell and common toolchain directories. Results are cached per process
 * unless `bypassCache` is true or `resetLoginShellPathCache()` is called.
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
  const probe = isExecutableFile(shell)
    ? probeLoginShellPath(shell, env, timeoutMs)
    : { path: null, timedOut: false };
  const parts: string[] = [];
  if (probe.path !== null) parts.push(...probe.path.split(delimiter));
  if (basePath !== "") parts.push(...basePath.split(delimiter));
  parts.push(...commonToolDirs(home));

  const resolved = dedupePathEntries(parts, delimiter);
  // Avoid caching fallback results when the shell probe timed out so a one-off
  // slow startup does not poison PATH for the lifetime of the app.
  if (!options.bypassCache && !probe.timedOut) {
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

/**
 * Finds the project's local Python virtualenv interpreter (`.venv` or `venv`),
 * walking up to the repository root (`.git`) so pip installs and Django/Flask
 * dev servers avoid PEP 668 / global interpreter failures.
 */
export function findPythonVenvExecutable(
  folderPath: string,
  options: { platform?: NodeJS.Platform } = {},
): string | null {
  const platform = options.platform ?? process.platform;
  const venvDirs = [".venv", "venv"];
  const relCandidates =
    platform === "win32"
      ? [join("Scripts", "python.exe")]
      : [join("bin", "python3"), join("bin", "python")];

  for (let dir = resolve(folderPath); ; dir = dirname(dir)) {
    for (const venvDir of venvDirs) {
      for (const rel of relCandidates) {
        const candidate = join(dir, venvDir, rel);
        if (isRegularFile(candidate)) return candidate;
      }
    }
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) break;
  }
  return null;
}
