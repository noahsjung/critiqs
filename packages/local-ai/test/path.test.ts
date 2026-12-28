import { expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findBinary, resolveLoginShellPath } from "../src/index.ts";
import { result, runner } from "./fixtures.ts";

test("extracts login PATH after shell startup output and merges inherited and fallback paths", async () => {
  const path = await resolveLoginShellPath({
    env: { SHELL: "/bin/zsh", PATH: "/bin:/usr/bin:/login:." }, home: "/test/home", platform: "darwin",
    runner: runner({ async runCommand(command, args, options) {
      expect(command).toBe("/bin/zsh");
      expect(args).toEqual(["-ilc", 'printf "__PATH__%s__PATH__" "$PATH"']);
      expect(options?.timeoutMs).toBe(2_000);
      return result("login banner\n__PATH__/login:/usr/bin__PATH__");
    } }),
  });
  expect(path.split(":")).toEqual([
    "/login", "/usr/bin", "/bin", "/opt/homebrew/bin", "/usr/local/bin", "/test/home/.local/bin",
    "/test/home/.bun/bin", "/test/home/.volta/bin", "/test/home/.asdf/shims", "/test/home/.cargo/bin",
  ]);
});

test("falls back to non-interactive login shell (-lc) when -ilc fails and rejects relative SHELL", async () => {
  const seen: Array<{ command: string; args: readonly string[] }> = [];
  const path = await resolveLoginShellPath({
    env: { SHELL: "relative/zsh", PATH: "/bin" }, home: "/test/home", platform: "linux",
    runner: runner({ async runCommand(command, args) {
      seen.push({ command, args });
      if (args[0] === "-ilc") throw new Error("timeout");
      return result("__PATH__/from-lc:/usr/bin__PATH__");
    } }),
  });
  expect(seen).toEqual([
    { command: "/bin/sh", args: ["-ilc", 'printf "__PATH__%s__PATH__" "$PATH"'] },
    { command: "/bin/sh", args: ["-lc", 'printf "__PATH__%s__PATH__" "$PATH"'] },
  ]);
  expect(path.split(":").slice(0, 3)).toEqual(["/from-lc", "/usr/bin", "/bin"]);
});

test("uses newest nvm directories first when login probe fails", async () => {
  const home = await mkdtemp(join(tmpdir(), "critiqs-path-test-"));
  try {
    const nvm = join(home, "custom-nvm", "versions", "node");
    await mkdir(join(nvm, "v9.1.0", "bin"), { recursive: true });
    await mkdir(join(nvm, "v22.10.0", "bin"), { recursive: true });
    await mkdir(join(nvm, "cache"), { recursive: true });
    const path = await resolveLoginShellPath({
      env: { PATH: "/bin", NVM_DIR: join(home, "custom-nvm") }, home, platform: "linux", runner: runner({}),
    });
    expect(path.split(":").slice(-2)).toEqual([join(nvm, "v22.10.0", "bin"), join(nvm, "v9.1.0", "bin")]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("finds only executable regular files on POSIX and rejects embedded paths", async () => {
  const home = await mkdtemp(join(tmpdir(), "critiqs-bin-test-"));
  try {
    const candidate = join(home, "claude");
    await writeFile(candidate, "", { mode: 0o600 });
    expect(await findBinary("claude", home, { platform: "linux" })).toBeNull();
    await chmod(candidate, 0o700);
    expect(await findBinary("claude", `/nowhere:${home}`, { platform: "linux" })).toBe(candidate);
    expect(await findBinary("../claude", home)).toBeNull();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("passes through Windows PATH and uses PATHEXT in directory order", async () => {
  const env = { Path: 'C:\\Windows;"D:\\CLI tools"', PathExt: ".EXE;.CMD" };
  expect(await resolveLoginShellPath({ platform: "win32", env, runner: runner({}) })).toBe(env.Path);
  const candidates: string[] = [];
  expect(await findBinary("codex", env.Path, {
    env, platform: "win32",
    async isExecutable(path) {
      candidates.push(path);
      return path === "D:\\CLI tools\\codex.CMD";
    },
  })).toBe("D:\\CLI tools\\codex.CMD");
  expect(candidates).toEqual([
    "C:\\Windows\\codex.EXE", "C:\\Windows\\codex.CMD", "D:\\CLI tools\\codex.EXE", "D:\\CLI tools\\codex.CMD",
  ]);
});
