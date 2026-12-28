import { constants } from "node:fs";
import { access, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { nodeProcessRunner, type ProcessRunner } from "./runner.ts";

export interface PathOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
  runner?: ProcessRunner;
  signal?: AbortSignal;
}

function envValue(env: NodeJS.ProcessEnv, name: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== "win32") return env[name];
  return Object.entries(env).find(([key]) => key.toUpperCase() === name)?.[1];
}

const LOGIN_PATH_SCRIPT = 'printf "__PATH__%s__PATH__" "$PATH"';

function extractMarkedPath(stdout: string): string | undefined {
  return [...stdout.matchAll(/__PATH__([^\r\n]*?)__PATH__/g)].at(-1)?.[1];
}

async function probeLoginShellPath(
  shell: string,
  env: NodeJS.ProcessEnv,
  runner: ProcessRunner,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  // Prefer interactive login shell (-ilc) for version managers loaded from ~/.zshrc or ~/.bashrc;
  // fall back to non-interactive login shell (-lc) if interactive startup fails or times out.
  for (const flag of ["-ilc", "-lc"] as const) {
    if (signal?.aborted) return undefined;
    const found = await runner.runCommand(shell, [flag, LOGIN_PATH_SCRIPT], {
      env, signal, timeoutMs: 2_000, maxOutputBytes: 64 * 1024,
    }).then(({ stdout, exitCode }) => exitCode === 0 ? extractMarkedPath(stdout) : undefined).catch(() => undefined);
    if (found !== undefined) return found;
  }
  return undefined;
}

export async function resolveLoginShellPath(options: PathOptions = {}): Promise<string> {
  const { env = process.env, platform = process.platform, runner = nodeProcessRunner, signal } = options;
  const inherited = envValue(env, "PATH", platform) ?? "";
  if (platform === "win32") return inherited;
  const home = options.home ?? (env.HOME || homedir());
  const shell = env.SHELL && posix.isAbsolute(env.SHELL) ? env.SHELL : "/bin/sh";
  const nvm = posix.join(env.NVM_DIR || posix.join(home, ".nvm"), "versions/node");
  const [loginPath, versions] = await Promise.all([
    probeLoginShellPath(shell, env, runner, signal),
    readdir(nvm, { withFileTypes: true }).catch(() => []),
  ]);
  const nvmBins = versions.filter((entry) => entry.isDirectory() && /^v\d+\.\d+\.\d+$/.test(entry.name))
    .map((entry) => entry.name).sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .map((version) => posix.join(nvm, version, "bin"));
  const fallbacks = ["/opt/homebrew/bin", "/usr/local/bin", ...[".local/bin", ".bun/bin", ".volta/bin", ".asdf/shims", ".cargo/bin"].map((dir) => posix.join(home, dir)), ...nvmBins];
  return [...new Set([...(loginPath ?? "").split(":"), ...inherited.split(":"), ...fallbacks].filter(posix.isAbsolute))].join(":");
}

export interface FindBinaryOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  isExecutable?: (path: string) => Promise<boolean>;
}

export async function findBinary(name: string, pathStr: string, options: FindBinaryOptions = {}): Promise<string | null> {
  const { env = process.env, platform = process.platform } = options;
  const windows = platform === "win32";
  const path = windows ? win32 : posix;
  if (!name || /[/\\\0]/.test(name) || name === "." || name === "..") return null;
  const suffixes = windows && !path.extname(name)
    ? (envValue(env, "PATHEXT", platform) || ".COM;.EXE;.BAT;.CMD").split(";").filter((ext) => /^\.[\da-z]+$/i.test(ext))
    : [""];
  const isExecutable = options.isExecutable ?? (async (candidate) => {
    try {
      await access(candidate, windows ? constants.F_OK : constants.X_OK);
      return (await stat(candidate)).isFile();
    } catch {
      return false;
    }
  });
  for (const segment of pathStr.split(path.delimiter)) {
    const directory = windows ? segment.replace(/^"(.*)"$/, "$1") : segment;
    if (!path.isAbsolute(directory)) continue;
    for (const suffix of suffixes) {
      const candidate = path.join(directory, name + suffix);
      if (await isExecutable(candidate)) return candidate;
    }
  }
  return null;
}
