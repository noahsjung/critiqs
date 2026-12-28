import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DevServerEvent } from "../src/client.ts";
import {
  DevServerManager,
  detectDevServerCommand,
  extractLocalServerUrl,
  parseCommandString,
  stripAnsi,
} from "../src/dev-server.ts";

const tempDirs: string[] = [];
const managers: DevServerManager[] = [];
const trackedPids: number[] = [];

function createTempDir(prefix = "critiqs-dev-server-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createManager(options: ConstructorParameters<typeof DevServerManager>[0] = {}): DevServerManager {
  const manager = new DevServerManager({
    registerProcessExitHooks: false,
    ...options,
  });
  managers.push(manager);
  return manager;
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(join(filePath, ".."), { recursive: true });
  writeFileSync(filePath, content, "utf8");
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ESRCH") return false;
    throw err;
  }
}

function assertPidDead(pid: number): void {
  let code: string | undefined;
  try {
    process.kill(pid, 0);
  } catch (err) {
    if (err instanceof Error && "code" in err && typeof err.code === "string") {
      code = err.code;
    }
  }
  expect(code).toBe("ESRCH");
}

async function waitFor<T>(
  check: () => T | null | false | undefined,
  timeoutMs = 5000,
  label = "condition",
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${label} after ${timeoutMs}ms`);
}

function rawHttpGet(url: string): Promise<{ status: number; contentType: string; body: string }> {
  const parsed = new URL(url);
  const pathStart = url.indexOf("/", url.indexOf("://") + 3);
  const rawPath = pathStart === -1 ? "/" : url.slice(pathStart);

  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: rawPath,
        method: "GET",
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            contentType: res.headers["content-type"] ?? "",
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

afterEach(async () => {
  while (managers.length > 0) {
    const manager = managers.pop();
    if (manager !== undefined) {
      await manager.dispose();
    }
  }
  while (trackedPids.length > 0) {
    const pid = trackedPids.pop();
    if (pid !== undefined) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already exited.
      }
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("stripAnsi and extractLocalServerUrl", () => {
  test("strips CSI and OSC ANSI sequences", () => {
    const raw = "\x1b]0;Vite Dev Server\x07\x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m: \x1b]8;;https://vite.dev\x1b\\docs\x1b]8;;\x1b\\";
    expect(stripAnsi(raw)).toBe("➜  Local: docs");
  });

  test("extracts ANSI-colored Vite URL and normalizes local loopback hosts", () => {
    const viteLine =
      "  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m";
    expect(extractLocalServerUrl(viteLine)).toBe("http://localhost:5173/");
    expect(extractLocalServerUrl("Ready at http://127.0.0.1:4321")).toBe("http://127.0.0.1:4321");
    expect(extractLocalServerUrl("Listening on http://0.0.0.0:8000")).toBe("http://localhost:8000");
    expect(extractLocalServerUrl("Serving https://[::1]:3000/app/preview")).toBe(
      "https://localhost:3000/app/preview",
    );
    expect(extractLocalServerUrl("Open http://localhost:3000/dashboard, then sign in")).toBe(
      "http://localhost:3000/dashboard",
    );
  });

  test("ignores non-local URLs and invalid ports, finding a valid later URL", () => {
    expect(extractLocalServerUrl("Docs: https://vite.dev https://npmjs.com https://github.com/org/repo")).toBeNull();
    expect(extractLocalServerUrl("Invalid http://localhost:99999/")).toBeNull();
    expect(extractLocalServerUrl("Invalid http://localhost:0/")).toBeNull();
    expect(extractLocalServerUrl("Bad http://localhost:99999 ok http://127.0.0.1:4100/ok")).toBe(
      "http://127.0.0.1:4100/ok",
    );
  });
});

describe("parseCommandString", () => {
  test("parses whitespace, single/double quotes, escapes, and adjacent segments without shell evaluation", () => {
    expect(parseCommandString("")).toBeNull();
    expect(parseCommandString("   \t  ")).toBeNull();
    expect(parseCommandString('echo "unterminated')).toBeNull();
    expect(parseCommandString("echo trailing\\")).toBeNull();

    expect(parseCommandString("npm run dev -- --port 4000")).toEqual({
      command: "npm",
      args: ["run", "dev", "--", "--port", "4000"],
    });
    expect(parseCommandString('node -e "console.log(\\"hi\\")"')).toEqual({
      command: "node",
      args: ["-e", 'console.log("hi")'],
    });
    expect(parseCommandString("sh -c 'echo hello $(whoami)'")).toEqual({
      command: "sh",
      args: ["-c", "echo hello $(whoami)"],
    });
    expect(parseCommandString('app --label="two words" path\\ with\\ spaces')).toEqual({
      command: "app",
      args: ["--label=two words", "path with spaces"],
    });
  });
});

describe("detectDevServerCommand", () => {
  test("detects custom command overrides and rejects unparseable overrides without falling through", () => {
    const dir = createTempDir();
    writeFile(join(dir, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));

    expect(detectDevServerCommand(dir, '  node server.js --name="Critiqs Dev"  ')).toEqual({
      kind: "custom",
      command: "node",
      args: ["server.js", "--name=Critiqs Dev"],
      displayCommand: 'node server.js --name="Critiqs Dev"',
      cwd: dir,
      packageManager: null,
    });
    expect(detectDevServerCommand(dir, 'echo "unterminated')).toBeNull();
    expect(detectDevServerCommand(dir, "   ")?.kind).toBe("npm-script");
  });

  test("detects bun, pnpm, yarn, and npm dev/start scripts and walks up to .git", () => {
    const cases: Array<{
      lockfile: string;
      pm: "bun" | "pnpm" | "yarn" | "npm";
      script: "dev" | "start";
      expectedArgs: string[];
      expectedDisplay: string;
    }> = [
      {
        lockfile: "bun.lock",
        pm: "bun",
        script: "dev",
        expectedArgs: ["run", "dev"],
        expectedDisplay: "bun run dev",
      },
      {
        lockfile: "bun.lockb",
        pm: "bun",
        script: "start",
        expectedArgs: ["run", "start"],
        expectedDisplay: "bun run start",
      },
      {
        lockfile: "pnpm-lock.yaml",
        pm: "pnpm",
        script: "dev",
        expectedArgs: ["dev"],
        expectedDisplay: "pnpm dev",
      },
      {
        lockfile: "yarn.lock",
        pm: "yarn",
        script: "start",
        expectedArgs: ["start"],
        expectedDisplay: "yarn start",
      },
      {
        lockfile: "package-lock.json",
        pm: "npm",
        script: "dev",
        expectedArgs: ["run", "dev"],
        expectedDisplay: "npm run dev",
      },
      {
        lockfile: "package-lock.json",
        pm: "npm",
        script: "start",
        expectedArgs: ["start"],
        expectedDisplay: "npm start",
      },
    ];

    for (const c of cases) {
      const repoRoot = createTempDir();
      mkdirSync(join(repoRoot, ".git"), { recursive: true });
      writeFile(join(repoRoot, c.lockfile), "");
      const appDir = join(repoRoot, "apps", "web");
      const scripts = c.script === "dev" ? { dev: "vite", start: "vite preview" } : { start: "node server.js" };
      writeFile(join(appDir, "package.json"), JSON.stringify({ scripts }));

      expect(detectDevServerCommand(appDir)).toEqual({
        kind: "npm-script",
        command: c.pm,
        args: c.expectedArgs,
        displayCommand: c.expectedDisplay,
        cwd: appDir,
        packageManager: c.pm,
      });
    }

    // Stops walking at .git and falls back to packageManager field, then pnpm-workspace.yaml, then npm.
    const outer = createTempDir();
    writeFile(join(outer, "yarn.lock"), "");
    const repo = join(outer, "repo");
    mkdirSync(join(repo, ".git"), { recursive: true });
    const pkgDir = join(repo, "web");
    writeFile(
      join(pkgDir, "package.json"),
      JSON.stringify({ packageManager: "pnpm@9.12.0", scripts: { dev: "vite" } }),
    );
    expect(detectDevServerCommand(pkgDir)?.packageManager).toBe("pnpm");

    const wsRoot = createTempDir();
    mkdirSync(join(wsRoot, ".git"), { recursive: true });
    writeFile(join(wsRoot, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n");
    const wsApp = join(wsRoot, "apps", "site");
    writeFile(join(wsApp, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
    expect(detectDevServerCommand(wsApp)?.packageManager).toBe("pnpm");

    const plainNpm = createTempDir();
    mkdirSync(join(plainNpm, ".git"), { recursive: true });
    writeFile(join(plainNpm, "package.json"), JSON.stringify({ scripts: { dev: "vite" } }));
    expect(detectDevServerCommand(plainNpm)?.packageManager).toBe("npm");
  });

  test("detects Rails, Django (pip & uv), Flask (pip & uv), static HTML, and empty folder", () => {
    const railsDir = createTempDir();
    writeFile(join(railsDir, "Gemfile"), 'source "https://rubygems.org"\n');
    writeFile(join(railsDir, "bin", "rails"), "#!/usr/bin/env ruby\n");
    expect(detectDevServerCommand(railsDir)).toEqual({
      kind: "rails",
      command: join(railsDir, "bin", "rails"),
      args: ["server"],
      displayCommand: "bin/rails server",
      cwd: railsDir,
      packageManager: "bundle",
    });

    const djangoPip = createTempDir();
    writeFile(join(djangoPip, "manage.py"), "# django\n");
    expect(detectDevServerCommand(djangoPip)).toEqual({
      kind: "django",
      command: "python3",
      args: ["manage.py", "runserver"],
      displayCommand: "python3 manage.py runserver",
      cwd: djangoPip,
      packageManager: "pip",
    });

    const djangoUv = createTempDir();
    writeFile(join(djangoUv, "manage.py"), "# django\n");
    writeFile(join(djangoUv, "uv.lock"), "");
    expect(detectDevServerCommand(djangoUv)).toEqual({
      kind: "django",
      command: "uv",
      args: ["run", "python", "manage.py", "runserver"],
      displayCommand: "uv run python manage.py runserver",
      cwd: djangoUv,
      packageManager: "uv",
    });

    const flaskPip = createTempDir();
    writeFile(join(flaskPip, "app.py"), "from flask import Flask\napp = Flask(__name__)\n");
    expect(detectDevServerCommand(flaskPip)).toEqual({
      kind: "flask",
      command: "flask",
      args: ["run"],
      displayCommand: "flask run",
      cwd: flaskPip,
      packageManager: "pip",
    });

    const flaskUv = createTempDir();
    writeFile(join(flaskUv, "requirements.txt"), "flask==3.0.0\n");
    writeFile(join(flaskUv, "pyproject.toml"), "[tool.uv]\ndev-dependencies = []\n");
    expect(detectDevServerCommand(flaskUv)).toEqual({
      kind: "flask",
      command: "uv",
      args: ["run", "flask", "run"],
      displayCommand: "uv run flask run",
      cwd: flaskUv,
      packageManager: "uv",
    });

    const staticRoot = createTempDir();
    writeFile(join(staticRoot, "index.html"), "<h1>Hello</h1>");
    expect(detectDevServerCommand(staticRoot)).toEqual({
      kind: "static-html",
      command: "builtin:static-http",
      args: [staticRoot],
      displayCommand: "Built-in static server",
      cwd: staticRoot,
      packageManager: null,
      staticRoot,
    });

    const staticPublic = createTempDir();
    writeFile(join(staticPublic, "public", "index.html"), "<h1>Public</h1>");
    expect(detectDevServerCommand(staticPublic)).toEqual({
      kind: "static-html",
      command: "builtin:static-http",
      args: [join(staticPublic, "public")],
      displayCommand: "Built-in static server",
      cwd: staticPublic,
      packageManager: null,
      staticRoot: join(staticPublic, "public"),
    });

    expect(detectDevServerCommand(createTempDir())).toBeNull();
  });
});

describe("DevServerManager lifecycle and process-group management", () => {
  test("evicts oldest log entries beyond maxLogLines and handles split chunks, CRLF, and CR progress", async () => {
    const dir = createTempDir();
    const scriptPath = join(dir, "emit-logs.js");
    writeFile(
      scriptPath,
      [
        'process.stdout.write("line-01\\r\\nline-02\\r");',
        'setTimeout(() => {',
        '  process.stdout.write("\\nline-03\\rline-04\\n");',
        '  process.stdout.write("li");',
        '  setTimeout(() => {',
        '    process.stdout.write("ne-05\\nline-06\\nline-07\\nline-08\\nline-09\\nline-10\\nline-11\\nline-12\\n");',
        "  }, 20);",
        "}, 20);",
      ].join("\n"),
    );

    const manager = createManager({ maxLogLines: 5 });
    const events: DevServerEvent[] = [];
    manager.subscribe("logs", (event) => events.push(event));

    await manager.start({
      sessionId: "logs",
      folderPath: dir,
      customCommand: `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`,
    });

    await waitFor(() => {
      const state = manager.getState("logs");
      return state?.status === "stopped" && state.stoppedAt !== null ? state : null;
    });

    const logs = manager.getLogs("logs");
    expect(logs.map((entry) => entry.text)).toEqual([
      "line-08",
      "line-09",
      "line-10",
      "line-11",
      "line-12",
    ]);
    expect(logs.map((entry) => entry.id)).toEqual([9, 10, 11, 12, 13]);

    // Mutating returned snapshot must not mutate internal state.
    logs[0]!.text = "mutated";
    expect(manager.getLogs("logs")[0]?.text).toBe("line-08");
    expect(events.some((event) => event.kind === "log" && event.entry.text === "line-05")).toBe(true);
  });

  test("stops parent and grandchild cleanly on SIGTERM and transitions to stopped", async () => {
    const dir = createTempDir();
    const grandchildPidFile = join(dir, "grandchild.pid");
    const grandchildPath = join(dir, "grandchild.js");
    const parentPath = join(dir, "parent.js");

    writeFile(
      grandchildPath,
      [
        'import { writeFileSync } from "node:fs";',
        `writeFileSync(${JSON.stringify(grandchildPidFile)}, String(process.pid));`,
        'process.on("SIGTERM", () => process.exit(0));',
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );

    writeFile(
      parentPath,
      [
        'import { spawn } from "node:child_process";',
        `spawn(${JSON.stringify(process.execPath)}, [${JSON.stringify(grandchildPath)}], { stdio: "inherit" });`,
        'console.log("Local server ready at \\x1b[36mhttp://127.0.0.1:4321\\x1b[0m");',
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );

    const manager = createManager({ stopTimeoutMs: 1500 });
    const detectedUrls: string[] = [];
    manager.subscribe("sigterm-tree", (event) => {
      if (event.kind === "url-detected") detectedUrls.push(event.url);
    });

    const initial = await manager.start({
      sessionId: "sigterm-tree",
      folderPath: dir,
      customCommand: `${JSON.stringify(process.execPath)} ${JSON.stringify(parentPath)}`,
    });
    expect(initial.pid).not.toBeNull();
    const parentPid = initial.pid!;
    trackedPids.push(parentPid);

    const runningState = await waitFor(() => {
      const state = manager.getState("sigterm-tree");
      return state?.status === "running" ? state : null;
    });
    expect(runningState.url).toBe("http://127.0.0.1:4321");
    expect(detectedUrls).toEqual(["http://127.0.0.1:4321"]);

    const grandchildPid = await waitFor(() => {
      if (!existsSync(grandchildPidFile)) return null;
      const parsed = Number(readFileSync(grandchildPidFile, "utf8").trim());
      return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
    });
    trackedPids.push(grandchildPid);
    expect(isPidAlive(parentPid)).toBe(true);
    expect(isPidAlive(grandchildPid)).toBe(true);

    const stopped = await manager.stop("sigterm-tree");
    expect(stopped.status).toBe("stopped");
    expect(stopped.pid).toBeNull();
    assertPidDead(parentPid);
    assertPidDead(grandchildPid);
  });

  test("escalates to SIGKILL when a grandchild ignores SIGTERM", async () => {
    const dir = createTempDir();
    const grandchildPidFile = join(dir, "grandchild-stubborn.pid");
    const grandchildPath = join(dir, "grandchild-stubborn.js");
    const parentPath = join(dir, "parent-stubborn.js");

    writeFile(
      grandchildPath,
      [
        'import { writeFileSync } from "node:fs";',
        `writeFileSync(${JSON.stringify(grandchildPidFile)}, String(process.pid));`,
        'process.on("SIGTERM", () => { /* intentionally ignore SIGTERM */ });',
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );

    writeFile(
      parentPath,
      [
        'import { spawn } from "node:child_process";',
        `spawn(${JSON.stringify(process.execPath)}, [${JSON.stringify(grandchildPath)}], { stdio: "inherit" });`,
        'process.on("SIGTERM", () => process.exit(0));',
        'console.log("Listening on http://127.0.0.1:4322");',
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );

    const manager = createManager({ stopTimeoutMs: 250 });
    const started = await manager.start({
      sessionId: "sigkill-tree",
      folderPath: dir,
      customCommand: `${JSON.stringify(process.execPath)} ${JSON.stringify(parentPath)}`,
    });
    const parentPid = started.pid!;
    trackedPids.push(parentPid);

    await waitFor(() => {
      const state = manager.getState("sigkill-tree");
      return state?.status === "running" ? state : null;
    });

    const grandchildPid = await waitFor(() => {
      if (!existsSync(grandchildPidFile)) return null;
      const parsed = Number(readFileSync(grandchildPidFile, "utf8").trim());
      return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
    });
    trackedPids.push(grandchildPid);

    const stopStart = Date.now();
    const stopped = await manager.stop("sigkill-tree");
    const elapsedMs = Date.now() - stopStart;

    expect(stopped.status).toBe("stopped");
    expect(elapsedMs).toBeGreaterThanOrEqual(200);
    assertPidDead(parentPid);
    assertPidDead(grandchildPid);
  });

  test("restarts cleanly, killing the old PID and starting a new running PID", async () => {
    const dir = createTempDir();
    const scriptPath = join(dir, "restartable.js");
    writeFile(
      scriptPath,
      [
        'console.log("Ready on http://127.0.0.1:4323");',
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );

    const manager = createManager({ stopTimeoutMs: 1000 });
    const firstStart = await manager.start({
      sessionId: "restart-session",
      folderPath: dir,
      customCommand: `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`,
    });
    const oldPid = firstStart.pid!;
    trackedPids.push(oldPid);

    await waitFor(() => {
      const state = manager.getState("restart-session");
      return state?.status === "running" ? state : null;
    });

    const restarted = await manager.restart("restart-session");
    const newPid = restarted.pid!;
    trackedPids.push(newPid);

    expect(newPid).not.toBe(oldPid);
    assertPidDead(oldPid);
    expect(isPidAlive(newPid)).toBe(true);

    const runningAfterRestart = await waitFor(() => {
      const state = manager.getState("restart-session");
      return state?.status === "running" ? state : null;
    });
    expect(runningAfterRestart.url).toBe("http://127.0.0.1:4323");
    expect(runningAfterRestart.pid).toBe(newPid);
  });

  test("registers and unregisters the process exit hook on dispose", async () => {
    const before = process.listenerCount("exit");
    const manager = new DevServerManager({ registerProcessExitHooks: true });
    expect(process.listenerCount("exit")).toBe(before + 1);
    await manager.dispose();
    expect(process.listenerCount("exit")).toBe(before);
  });

  test("serves static HTML fallback with MIME types, blocks traversal and escaping symlinks, and stops cleanly", async () => {
    const outer = createTempDir();
    const appDir = join(outer, "plain-html");
    const secretPath = join(outer, "secret.txt");
    writeFile(secretPath, "TOP_SECRET");
    writeFile(join(appDir, "index.html"), "<!doctype html><h1>Critiqs</h1>");
    writeFile(join(appDir, "styles.css"), "body { color: black; }");
    symlinkSync(secretPath, join(appDir, "escape.txt"));

    const manager = createManager();
    const events: DevServerEvent[] = [];
    manager.subscribe("static-session", (event) => events.push(event));

    const started = await manager.start({
      sessionId: "static-session",
      folderPath: appDir,
      port: 0,
    });

    expect(started.status).toBe("running");
    expect(started.url).not.toBeNull();
    const baseUrl = started.url!;
    expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(events.some((event) => event.kind === "url-detected" && event.url === baseUrl)).toBe(true);
    expect(manager.getLogs("static-session").some((entry) => entry.text === `Static server listening at ${baseUrl}`)).toBe(true);

    const indexRes = await rawHttpGet(baseUrl);
    expect(indexRes.status).toBe(200);
    expect(indexRes.contentType).toContain("text/html");
    expect(indexRes.body).toContain("<h1>Critiqs</h1>");

    const cssRes = await rawHttpGet(`${baseUrl}styles.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.contentType).toContain("text/css");
    expect(cssRes.body).toBe("body { color: black; }");

    const traversalRes = await rawHttpGet(`${baseUrl}../secret.txt`);
    expect([403, 404]).toContain(traversalRes.status);
    expect(traversalRes.body).not.toContain("TOP_SECRET");

    const encodedTraversalRes = await rawHttpGet(`${baseUrl}%2e%2e/secret.txt`);
    expect([403, 404]).toContain(encodedTraversalRes.status);
    expect(encodedTraversalRes.body).not.toContain("TOP_SECRET");

    const symlinkRes = await rawHttpGet(`${baseUrl}escape.txt`);
    expect(symlinkRes.status).toBe(403);
    expect(symlinkRes.body).not.toContain("TOP_SECRET");

    const stopped = await manager.stop("static-session");
    expect(stopped.status).toBe("stopped");

    let fetchFailed = false;
    try {
      await rawHttpGet(baseUrl);
    } catch {
      fetchFailed = true;
    }
    expect(fetchFailed).toBe(true);
  });

  test("prefers .venv and venv Python interpreters for Django and Flask dev servers", () => {
    const djangoDir = createTempDir("critiqs-django-venv-");
    writeFile(join(djangoDir, "manage.py"), "import os\n");
    writeFile(join(djangoDir, ".venv/bin/python3"), "#!/bin/sh\n");
    const djangoCmd = detectDevServerCommand(djangoDir);
    expect(djangoCmd).toEqual({
      kind: "django",
      command: join(djangoDir, ".venv/bin/python3"),
      args: ["manage.py", "runserver"],
      displayCommand: ".venv/bin/python3 manage.py runserver",
      cwd: djangoDir,
      packageManager: "pip",
    });

    const flaskDir = createTempDir("critiqs-flask-venv-");
    writeFile(join(flaskDir, "app.py"), "from flask import Flask\napp = Flask(__name__)\n");
    writeFile(join(flaskDir, "venv/bin/python"), "#!/bin/sh\n");
    const flaskCmd = detectDevServerCommand(flaskDir);
    expect(flaskCmd).toEqual({
      kind: "flask",
      command: join(flaskDir, "venv/bin/python"),
      args: ["-m", "flask", "run"],
      displayCommand: "venv/bin/python -m flask run",
      cwd: flaskDir,
      packageManager: "pip",
    });
  });

  test("static server denies dotfiles and non-local Host headers, and disposed manager refuses start", async () => {
    const dir = createTempDir("critiqs-static-hardening-");
    writeFile(join(dir, "index.html"), "<!doctype html><h1>Safe</h1>");
    writeFile(join(dir, ".env"), "SECRET_TOKEN=nope\n");

    const manager = createManager();
    const started = await manager.start({
      sessionId: "hardened-static",
      folderPath: dir,
      port: 0,
    });
    expect(started.status).toBe("running");
    const baseUrl = started.url!;

    const envRes = await rawHttpGet(`${baseUrl}.env`);
    expect(envRes.status).toBe(403);
    expect(envRes.body).not.toContain("SECRET_TOKEN");

    const parsed = new URL(baseUrl);
    const rebindStatus = await new Promise<number>((resolveStatus, rejectStatus) => {
      const req = httpRequest(
        {
          hostname: parsed.hostname,
          port: Number(parsed.port),
          path: "/",
          method: "GET",
          headers: { Host: "evil.example.com" },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolveStatus(res.statusCode ?? 0));
        },
      );
      req.on("error", rejectStatus);
      req.end();
    });
    expect(rebindStatus).toBe(403);

    await manager.dispose();
    const afterDispose = await manager.start({
      sessionId: "post-dispose",
      folderPath: dir,
      port: 0,
    });
    expect(afterDispose.status).toBe("error");
    expect(afterDispose.error).toContain("disposed");
  });

  test("isolates throwing subscriber listeners during start without breaking child lifecycle", async () => {
    const dir = createTempDir("critiqs-throwing-listener-");
    const manager = createManager({ stopTimeoutMs: 500 });
    manager.subscribe("throw-session", () => {
      throw new Error("subscriber boom");
    });

    const started = await manager.start({
      sessionId: "throw-session",
      folderPath: dir,
      customCommand: `${JSON.stringify(process.execPath)} -e "setInterval(() => {}, 1000)"`,
    });
    expect(started.status).toBe("starting");
    expect(started.pid).not.toBeNull();
    trackedPids.push(started.pid!);

    const stopped = await manager.stop("throw-session");
    expect(stopped.status).toBe("stopped");
    assertPidDead(started.pid!);
  });
});
