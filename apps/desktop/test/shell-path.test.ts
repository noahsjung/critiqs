import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyLoginShellPath,
  buildEnvironmentInfo,
  DEFAULT_CLI_TOOLS,
  detectCliTools,
  resolveLoginShellPath,
} from "../src/main/shell-path.ts";

const tempDirs: string[] = [];
const originalPath = process.env.PATH;

afterEach(() => {
  process.env.PATH = originalPath;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "critiqs-shell-path-"));
  tempDirs.push(dir);
  return dir;
}

describe("resolveLoginShellPath", () => {
  test("returns existing PATH unchanged on non-darwin platforms", () => {
    const called = { value: false };
    const result = resolveLoginShellPath({
      platform: "linux",
      env: { PATH: "/usr/bin:/bin" },
      execFileFn: () => {
        called.value = true;
        return "";
      },
    });
    expect(result).toBe("/usr/bin:/bin");
    expect(called.value).toBe(false);
  });

  test("extracts strictly between markers, deduplicates, and appends standard macOS tool dirs", () => {
    const home = "/Users/tester";
    let capturedArgs: readonly string[] = [];
    let capturedTimeout = 0;
    let capturedShell = "";
    const result = resolveLoginShellPath({
      platform: "darwin",
      home,
      env: { SHELL: "/bin/zsh", PATH: "/usr/bin" },
      execFileFn: (shell, args, opts) => {
        capturedShell = shell;
        capturedArgs = args;
        capturedTimeout = opts.timeout;
        return "Welcome banner\nMOTD line\n__CRITIQS_PATH_START__/opt/homebrew/bin:/custom/bin:/usr/bin:/custom/bin__CRITIQS_PATH_END__\ntrailing noise";
      },
    });

    expect(capturedShell).toBe("/bin/zsh");
    expect(capturedArgs[0]).toBe("-ilc");
    expect(capturedTimeout).toBe(3000);
    expect(result).toBe(
      `/opt/homebrew/bin:/custom/bin:/usr/bin:/usr/local/bin:${home}/.bun/bin:${home}/.local/bin`,
    );
  });

  test("handles banner text containing an earlier start marker safely", () => {
    const result = resolveLoginShellPath({
      platform: "darwin",
      home: "/Users/tester",
      env: { PATH: "/usr/bin" },
      execFileFn: () =>
        "echo __CRITIQS_PATH_START__ noise\n__CRITIQS_PATH_START__/real/bin:/usr/bin__CRITIQS_PATH_END__",
    });
    expect(result.startsWith("/real/bin:/usr/bin:")).toBe(true);
    expect(result).not.toContain("noise");
  });

  test("falls back to existing PATH plus standard macOS dirs when shell invocation fails or times out", () => {
    const home = "/Users/tester";
    const result = resolveLoginShellPath({
      platform: "darwin",
      home,
      env: { PATH: "/usr/bin:/bin:/usr/bin" },
      execFileFn: () => {
        throw new Error("ETIMEDOUT");
      },
    });
    expect(result).toBe(
      `/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:${home}/.bun/bin:${home}/.local/bin`,
    );
  });

  test("falls back cleanly when output lacks markers", () => {
    const home = "/Users/tester";
    const result = resolveLoginShellPath({
      platform: "darwin",
      home,
      env: { PATH: "/existing/bin" },
      execFileFn: () => "banner with no markers",
    });
    expect(result).toBe(
      `/existing/bin:/opt/homebrew/bin:/usr/local/bin:${home}/.bun/bin:${home}/.local/bin`,
    );
  });
});

describe("applyLoginShellPath", () => {
  test("updates process.env.PATH", () => {
    const resolved = applyLoginShellPath({
      platform: "darwin",
      home: "/Users/tester",
      env: { PATH: "/usr/bin" },
      execFileFn: () => "__CRITIQS_PATH_START__/applied/bin:/usr/bin__CRITIQS_PATH_END__",
    });
    expect(process.env.PATH).toBe(resolved);
    expect(process.env.PATH?.startsWith("/applied/bin:/usr/bin:")).toBe(true);
  });
});

describe("detectCliTools", () => {
  test("detects executable files and ignores non-executable files and directories", () => {
    const binA = makeTempDir();
    const binB = makeTempDir();
    const exePath = join(binA, "claude");
    writeFileSync(exePath, "#!/bin/sh\n");
    chmodSync(exePath, 0o755);

    const nonExePath = join(binA, "codex");
    writeFileSync(nonExePath, "not executable");
    chmodSync(nonExePath, 0o644);

    // A directory with the tool name must not count as an executable.
    mkdirSync(join(binA, "gemini"));
    const realGemini = join(binB, "gemini");
    writeFileSync(realGemini, "#!/bin/sh\n");
    chmodSync(realGemini, 0o755);

    const tools = detectCliTools(`${binA}:${binB}`, ["claude", "codex", "gemini", "agy"], { platform: "linux" });
    expect(tools).toEqual([
      { name: "claude", found: true, path: exePath },
      { name: "codex", found: false, path: null },
      { name: "gemini", found: true, path: realGemini },
      { name: "agy", found: false, path: null },
    ]);
  });
});

describe("buildEnvironmentInfo", () => {
  test("returns platform, path, default tool statuses, and backendUrl", () => {
    const bin = makeTempDir();
    const gitPath = join(bin, "git");
    writeFileSync(gitPath, "#!/bin/sh\n");
    chmodSync(gitPath, 0o755);

    const info = buildEnvironmentInfo("https://example.convex.cloud", {
      platform: "linux",
      env: { PATH: bin },
    });
    expect(info.platform).toBe("linux");
    expect(info.path).toBe(bin);
    expect(info.backendUrl).toBe("https://example.convex.cloud");
    expect(info.tools.map((tool) => tool.name)).toEqual([...DEFAULT_CLI_TOOLS]);
    expect(info.tools.find((tool) => tool.name === "git")).toEqual({ name: "git", found: true, path: gitPath });
  });
});
