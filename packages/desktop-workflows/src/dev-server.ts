import { type ChildProcess, spawn } from "node:child_process";
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type {
  DetectedDevCommand,
  DevServerEvent,
  DevServerLogLine,
  DevServerState,
  DevServerStatus,
  PackageManager,
  StartDevServerInput,
} from "./client.ts";
import { buildChildProcessEnv, findPythonVenvExecutable } from "./path-env.ts";

const OSC_ANSI_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const CSI_ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const LOCAL_SERVER_URL_RE =
  /(?:^|[^a-zA-Z0-9+.-])(https?):\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):(\d+)(?![0-9a-zA-Z])(\/[^\s"'<>)\]]*)?/gi;
const TRAILING_PUNCT_RE = /[.,;:]+$/;
const FLASK_IMPORT_RE = /\bflask\b/i;
const UV_TOOL_SECTION_RE = /^\s*\[tool\.uv(?:\]|\.)/m;

const DEFAULT_MAX_LOG_LINES = 1000;
const DEFAULT_STOP_TIMEOUT_MS = 3000;
const SIGKILL_WAIT_TIMEOUT_MS = 2000;
const POLL_INTERVAL_MS = 20;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

/** Strips ANSI CSI and OSC escape sequences from terminal output. */
export function stripAnsi(text: string): string {
  return text.replace(OSC_ANSI_RE, "").replace(CSI_ANSI_RE, "");
}

/**
 * Extracts the first valid local HTTP(S) server URL from a log line.
 * Strips ANSI escapes, validates port range 1..65535, and normalizes
 * `0.0.0.0` and `[::1]` to `localhost`.
 */
export function extractLocalServerUrl(line: string): string | null {
  const clean = stripAnsi(line);
  LOCAL_SERVER_URL_RE.lastIndex = 0;

  for (let match = LOCAL_SERVER_URL_RE.exec(clean); match !== null; match = LOCAL_SERVER_URL_RE.exec(clean)) {
    const protocol = match[1];
    const rawHost = match[2];
    const portText = match[3];
    if (protocol === undefined || rawHost === undefined || portText === undefined) continue;

    const port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;

    const lowerHost = rawHost.toLowerCase();
    const host = lowerHost === "0.0.0.0" || lowerHost === "[::1]" ? "localhost" : lowerHost;
    const rawPath = match[4] ?? "";
    const path = rawPath.replace(TRAILING_PUNCT_RE, "");

    return `${protocol.toLowerCase()}://${host}:${port}${path}`;
  }

  return null;
}

/**
 * Tokenizes a command line string into executable + argument vector without
 * invoking a shell. Respects single quotes, double quotes, and backslash escapes.
 * Returns `null` for blank input or unterminated quotes/escapes.
 */
export function parseCommandString(commandLine: string): { command: string; args: string[] } | null {
  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine[i];
    if (ch === undefined) break;

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\") {
        const next = commandLine[i + 1];
        if (next === undefined) return null;
        if (next === '"' || next === "\\" || next === "$" || next === "`") {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (ch === "\\") {
      const next = commandLine[i + 1];
      if (next === undefined) return null;
      current += next;
      inToken = true;
      i += 1;
      continue;
    }

    current += ch;
    inToken = true;
  }

  if (quote !== null) return null;
  if (inToken) tokens.push(current);

  const [command, ...args] = tokens;
  if (command === undefined || command === "") return null;
  return { command, args };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function readTextIfFile(filePath: string): string | null {
  try {
    if (!isFile(filePath)) return null;
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function readJsonRecord(filePath: string): Record<string, unknown> | null {
  const raw = readTextIfFile(filePath);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parsePackageManagerField(value: unknown): PackageManager | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "pnpm" || trimmed.startsWith("pnpm@")) return "pnpm";
  if (trimmed === "yarn" || trimmed.startsWith("yarn@")) return "yarn";
  if (trimmed === "bun" || trimmed.startsWith("bun@")) return "bun";
  if (trimmed === "npm" || trimmed.startsWith("npm@")) return "npm";
  return null;
}

function directoriesUpToGit(startDir: string): string[] {
  const dirs: string[] = [];
  let current = startDir;
  while (true) {
    dirs.push(current);
    if (existsSync(join(current, ".git"))) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function detectJsPackageManager(root: string): "bun" | "pnpm" | "yarn" | "npm" {
  const searchDirs = directoriesUpToGit(root);

  for (const dir of searchDirs) {
    if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
    if (existsSync(join(dir, "yarn.lock"))) return "yarn";
    if (existsSync(join(dir, "bun.lock")) || existsSync(join(dir, "bun.lockb"))) return "bun";
    if (existsSync(join(dir, "package-lock.json"))) return "npm";
  }

  for (const dir of searchDirs) {
    const pkg = readJsonRecord(join(dir, "package.json"));
    const fromField = parsePackageManagerField(pkg?.packageManager);
    if (
      fromField === "bun" ||
      fromField === "pnpm" ||
      fromField === "yarn" ||
      fromField === "npm"
    ) {
      return fromField;
    }
  }

  for (const dir of searchDirs) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return "pnpm";
  }

  return "npm";
}

function packageManagerScriptArgs(pm: "bun" | "pnpm" | "yarn" | "npm", script: "dev" | "start"): string[] {
  if (pm === "bun") return ["run", script];
  if (pm === "npm") return script === "start" ? ["start"] : ["run", script];
  return [script];
}

function projectUsesUv(root: string): boolean {
  if (isFile(join(root, "uv.lock"))) return true;
  const pyproject = readTextIfFile(join(root, "pyproject.toml"));
  return pyproject !== null && UV_TOOL_SECTION_RE.test(pyproject);
}

function isFlaskProject(root: string): boolean {
  for (const filename of ["app.py", "wsgi.py", "pyproject.toml", "requirements.txt"]) {
    const content = readTextIfFile(join(root, filename));
    if (content !== null && FLASK_IMPORT_RE.test(content)) return true;
  }
  return false;
}

/** Detects the best dev-server command for a project folder, or applies a custom command override. */
export function detectDevServerCommand(
  folderPath: string,
  customCommand?: string | null,
): DetectedDevCommand | null {
  if (folderPath.trim() === "") return null;
  const root = resolve(folderPath);

  if (typeof customCommand === "string") {
    const trimmed = customCommand.trim();
    if (trimmed !== "") {
      const parsed = parseCommandString(trimmed);
      if (parsed === null) return null;
      return {
        kind: "custom",
        command: parsed.command,
        args: parsed.args,
        displayCommand: trimmed,
        cwd: root,
        packageManager: null,
      };
    }
  }

  const pkg = readJsonRecord(join(root, "package.json"));
  if (pkg !== null && isRecord(pkg.scripts)) {
    const devScript = pkg.scripts.dev;
    const startScript = pkg.scripts.start;
    const script: "dev" | "start" | null =
      typeof devScript === "string" && devScript.trim() !== ""
        ? "dev"
        : typeof startScript === "string" && startScript.trim() !== ""
          ? "start"
          : null;
    if (script !== null) {
      const pm = detectJsPackageManager(root);
      const args = packageManagerScriptArgs(pm, script);
      return {
        kind: "npm-script",
        command: pm,
        args,
        displayCommand: `${pm} ${args.join(" ")}`,
        cwd: root,
        packageManager: pm,
      };
    }
  }

  if (isFile(join(root, "bin", "rails")) && isFile(join(root, "Gemfile"))) {
    return {
      kind: "rails",
      command: join(root, "bin", "rails"),
      args: ["server"],
      displayCommand: "bin/rails server",
      cwd: root,
      packageManager: "bundle",
    };
  }

  if (isFile(join(root, "manage.py"))) {
    if (projectUsesUv(root)) {
      return {
        kind: "django",
        command: "uv",
        args: ["run", "python", "manage.py", "runserver"],
        displayCommand: "uv run python manage.py runserver",
        cwd: root,
        packageManager: "uv",
      };
    }
    const venvPython = findPythonVenvExecutable(root);
    if (venvPython !== null) {
      const shownPython = relative(root, venvPython).startsWith("..")
        ? venvPython
        : relative(root, venvPython);
      return {
        kind: "django",
        command: venvPython,
        args: ["manage.py", "runserver"],
        displayCommand: `${shownPython} manage.py runserver`,
        cwd: root,
        packageManager: "pip",
      };
    }
    return {
      kind: "django",
      command: "python3",
      args: ["manage.py", "runserver"],
      displayCommand: "python3 manage.py runserver",
      cwd: root,
      packageManager: "pip",
    };
  }

  if (isFlaskProject(root)) {
    if (projectUsesUv(root)) {
      return {
        kind: "flask",
        command: "uv",
        args: ["run", "flask", "run"],
        displayCommand: "uv run flask run",
        cwd: root,
        packageManager: "uv",
      };
    }
    const venvPython = findPythonVenvExecutable(root);
    if (venvPython !== null) {
      const shownPython = relative(root, venvPython).startsWith("..")
        ? venvPython
        : relative(root, venvPython);
      return {
        kind: "flask",
        command: venvPython,
        args: ["-m", "flask", "run"],
        displayCommand: `${shownPython} -m flask run`,
        cwd: root,
        packageManager: "pip",
      };
    }
    return {
      kind: "flask",
      command: "flask",
      args: ["run"],
      displayCommand: "flask run",
      cwd: root,
      packageManager: "pip",
    };
  }

  if (isFile(join(root, "index.html"))) {
    return {
      kind: "static-html",
      command: "builtin:static-http",
      args: [root],
      displayCommand: "Built-in static server",
      cwd: root,
      packageManager: null,
      staticRoot: root,
    };
  }

  const publicRoot = join(root, "public");
  if (isFile(join(publicRoot, "index.html"))) {
    return {
      kind: "static-html",
      command: "builtin:static-http",
      args: [publicRoot],
      displayCommand: "Built-in static server",
      cwd: root,
      packageManager: null,
      staticRoot: publicRoot,
    };
  }

  return null;
}

class LineSplitter {
  private readonly decoder = new TextDecoder("utf-8");
  private pending = "";
  private sawTrailingCR = false;

  constructor(private readonly onLine: (line: string) => void) {}

  push(chunk: Buffer | Uint8Array | string): void {
    const text = typeof chunk === "string" ? chunk : this.decoder.decode(chunk, { stream: true });
    this.consume(text);
  }

  flush(): void {
    const tail = this.decoder.decode();
    if (tail !== "") this.consume(tail);
    if (this.pending !== "") {
      const line = this.pending;
      this.pending = "";
      this.onLine(line);
    }
    this.sawTrailingCR = false;
  }

  private consume(text: string): void {
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === "\n") {
        if (this.sawTrailingCR) {
          this.sawTrailingCR = false;
          continue;
        }
        const line = this.pending;
        this.pending = "";
        if (line !== "") this.onLine(line);
        continue;
      }

      this.sawTrailingCR = false;

      if (ch === "\r") {
        const line = this.pending;
        this.pending = "";
        this.sawTrailingCR = true;
        if (line !== "") this.onLine(line);
        continue;
      }

      this.pending += ch;
    }
  }
}

function isPathInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function extractRawPathname(rawUrl: string): string {
  const queryIdx = rawUrl.indexOf("?");
  const hashIdx = rawUrl.indexOf("#");
  let end = rawUrl.length;
  if (queryIdx !== -1 && queryIdx < end) end = queryIdx;
  if (hashIdx !== -1 && hashIdx < end) end = hashIdx;
  return rawUrl.slice(0, end);
}

function sendPlainResponse(res: ServerResponse, statusCode: number, body: string, headers?: Record<string, string>): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(body);
}

const LOCAL_HOST_HEADER_RE = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

function isAllowedLocalHostHeader(hostHeader: string | undefined): boolean {
  if (hostHeader === undefined) return true;
  return LOCAL_HOST_HEADER_RE.test(hostHeader.trim());
}

function hasHiddenPathSegment(decodedPath: string): boolean {
  return decodedPath.split(/[\\/]/).some((segment) => segment.startsWith("."));
}

function handleStaticRequest(canonicalRoot: string, req: IncomingMessage, res: ServerResponse): void {
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    sendPlainResponse(res, 405, "Method Not Allowed", { Allow: "GET, HEAD" });
    return;
  }

  if (!isAllowedLocalHostHeader(req.headers.host)) {
    sendPlainResponse(res, 403, "Forbidden");
    return;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(extractRawPathname(req.url ?? "/"));
  } catch {
    sendPlainResponse(res, 400, "Bad Request");
    return;
  }

  if (!decodedPath.startsWith("/") || decodedPath.includes("\0")) {
    sendPlainResponse(res, 400, "Bad Request");
    return;
  }

  if (hasHiddenPathSegment(decodedPath)) {
    sendPlainResponse(res, 403, "Forbidden");
    return;
  }

  const normalizedRequestPath = decodedPath === "/" ? "/index.html" : decodedPath;
  const candidatePath = resolve(canonicalRoot, `.${normalizedRequestPath}`);
  if (!isPathInside(canonicalRoot, candidatePath)) {
    sendPlainResponse(res, 403, "Forbidden");
    return;
  }

  let realTarget: string;
  try {
    realTarget = realpathSync(candidatePath);
  } catch (err) {
    if (isErrnoException(err) && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
      sendPlainResponse(res, 404, "Not Found");
      return;
    }
    sendPlainResponse(res, 403, "Forbidden");
    return;
  }

  if (!isPathInside(canonicalRoot, realTarget)) {
    sendPlainResponse(res, 403, "Forbidden");
    return;
  }

  let stats;
  try {
    stats = statSync(realTarget);
    if (stats.isDirectory()) {
      const indexCandidate = join(realTarget, "index.html");
      realTarget = realpathSync(indexCandidate);
      if (!isPathInside(canonicalRoot, realTarget)) {
        sendPlainResponse(res, 403, "Forbidden");
        return;
      }
      stats = statSync(realTarget);
    }
  } catch (err) {
    if (isErrnoException(err) && (err.code === "ENOENT" || err.code === "ENOTDIR")) {
      sendPlainResponse(res, 404, "Not Found");
      return;
    }
    sendPlainResponse(res, 403, "Forbidden");
    return;
  }

  if (!stats.isFile()) {
    sendPlainResponse(res, 404, "Not Found");
    return;
  }

  const contentType = MIME_TYPES[extname(realTarget).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(stats.size),
    "Cache-Control": "no-store",
  });

  if (method === "HEAD") {
    res.end();
    return;
  }

  const stream = createReadStream(realTarget);
  stream.on("error", () => {
    if (!res.headersSent) {
      sendPlainResponse(res, 500, "Internal Server Error");
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

function sendGroupSignal(pid: number, detached: boolean, child: ChildProcess, signal: NodeJS.Signals): void {
  if (detached && process.platform !== "win32") {
    try {
      process.kill(-pid, signal);
      return;
    } catch (err) {
      if (!isErrnoException(err) || err.code !== "ESRCH") {
        return;
      }
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Process already exited.
  }
}

function isProcessGroupAlive(pid: number, detached: boolean): boolean {
  const target = detached && process.platform !== "win32" ? -pid : pid;
  try {
    process.kill(target, 0);
    return true;
  } catch (err) {
    if (isErrnoException(err) && err.code === "EPERM") return true;
    return false;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    const timer = setTimeout(resolveDelay, ms);
    timer.unref?.();
  });
}

async function waitForProcessGroupExit(
  pid: number,
  detached: boolean,
  childClosed: () => boolean,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    if (childClosed() && !isProcessGroupAlive(pid, detached)) return true;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await delay(Math.min(POLL_INTERVAL_MS, remaining));
  }
}

function cloneCommand(command: DetectedDevCommand | null): DetectedDevCommand | null {
  if (command === null) return null;
  return { ...command, args: [...command.args] };
}

function cloneState(state: DevServerState): DevServerState {
  return { ...state, command: cloneCommand(state.command) };
}

function cloneInput(input: StartDevServerInput): StartDevServerInput {
  return {
    ...input,
    env: input.env === undefined ? undefined : { ...input.env },
  };
}

function createStoppedState(sessionId: string, folderPath: string): DevServerState {
  return {
    sessionId,
    folderPath,
    status: "stopped",
    url: null,
    pid: null,
    command: null,
    exitCode: null,
    signal: null,
    error: null,
    startedAt: null,
    stoppedAt: null,
  };
}

export interface DevServerManagerOptions {
  maxLogLines?: number;
  stopTimeoutMs?: number;
  registerProcessExitHooks?: boolean;
  baseEnv?: NodeJS.ProcessEnv;
}

interface ProcessHandle {
  kind: "process";
  child: ChildProcess;
  pid: number | null;
  detached: boolean;
  intentionallyStopping: boolean;
  spawnError: boolean;
  isClosed: boolean;
  closed: Promise<void>;
  stdoutBuffer: LineSplitter;
  stderrBuffer: LineSplitter;
}

interface StaticHandle {
  kind: "static";
  server: Server;
  sockets: Set<Socket>;
  intentionallyStopping: boolean;
  closed: Promise<void>;
}

type ActiveHandle = ProcessHandle | StaticHandle;

interface SessionRecord {
  sessionId: string;
  state: DevServerState;
  logs: DevServerLogLine[];
  nextLogId: number;
  lastInput: StartDevServerInput | null;
  listeners: Set<(event: DevServerEvent) => void>;
  activeHandle: ActiveHandle | null;
  opChain: Promise<void>;
}

/** Manages local dev-server processes and built-in static HTML fallback servers per session. */
export class DevServerManager {
  private readonly maxLogLines: number;
  private readonly stopTimeoutMs: number;
  private readonly baseEnv: NodeJS.ProcessEnv | undefined;
  private readonly sessions = new Map<string, SessionRecord>();
  private exitHookRegistered = false;
  private disposed = false;
  private readonly onProcessExit = (): void => {
    this.killAllSync();
  };

  constructor(options: DevServerManagerOptions = {}) {
    this.maxLogLines = Math.max(1, Math.floor(options.maxLogLines ?? DEFAULT_MAX_LOG_LINES));
    this.stopTimeoutMs = Math.max(0, Math.floor(options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS));
    this.baseEnv = options.baseEnv;

    if (options.registerProcessExitHooks ?? true) {
      process.on("exit", this.onProcessExit);
      this.exitHookRegistered = true;
    }
  }

  /** Starts (or replaces) the managed dev server for `input.sessionId`. */
  start(input: StartDevServerInput): Promise<DevServerState> {
    const snapshot = cloneInput(input);
    const session = this.getOrCreateSession(snapshot.sessionId);
    return this.enqueue(session, () => this.startInternal(session, snapshot));
  }

  /** Stops the managed dev server for `sessionId` and waits for its process group to exit. */
  stop(sessionId: string): Promise<DevServerState> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      return Promise.resolve(createStoppedState(sessionId, ""));
    }
    return this.enqueue(session, () => this.stopInternal(session));
  }

  /** Stops and cleanly restarts the session using its most recent `StartDevServerInput`. */
  restart(sessionId: string): Promise<DevServerState> {
    const session = this.getOrCreateSession(sessionId);
    return this.enqueue(session, async () => {
      const lastInput = session.lastInput;
      if (lastInput === null) {
        throw new Error(`No previous dev server configuration for session "${sessionId}".`);
      }
      await this.stopInternal(session);
      return this.startInternal(session, cloneInput(lastInput));
    });
  }

  /** Returns a cloned snapshot of the session's current state, or `null` if unknown. */
  getState(sessionId: string): DevServerState | null {
    const session = this.sessions.get(sessionId);
    return session === undefined ? null : cloneState(session.state);
  }

  /** Returns a cloned chronological snapshot of the session's buffered log lines. */
  getLogs(sessionId: string): DevServerLogLine[] {
    const session = this.sessions.get(sessionId);
    return session === undefined ? [] : session.logs.map((entry) => ({ ...entry }));
  }

  /** Subscribes to lifecycle, URL-detection, log, and exit events for `sessionId`. */
  subscribe(sessionId: string, listener: (event: DevServerEvent) => void): () => void {
    const session = this.getOrCreateSession(sessionId);
    session.listeners.add(listener);
    return () => {
      session.listeners.delete(listener);
    };
  }

  /** Stops all active sessions concurrently. */
  async stopAll(): Promise<void> {
    const sessionIds = Array.from(this.sessions.keys());
    await Promise.all(sessionIds.map((sessionId) => this.stop(sessionId)));
  }

  /** Stops all active sessions, unregisters process exit hooks, and clears subscribers. */
  async dispose(): Promise<void> {
    this.disposed = true;
    try {
      await this.stopAll();
    } finally {
      if (this.exitHookRegistered) {
        process.off("exit", this.onProcessExit);
        this.exitHookRegistered = false;
      }
      for (const session of this.sessions.values()) {
        session.listeners.clear();
      }
    }
  }

  private getOrCreateSession(sessionId: string): SessionRecord {
    const existing = this.sessions.get(sessionId);
    if (existing !== undefined) return existing;

    const created: SessionRecord = {
      sessionId,
      state: createStoppedState(sessionId, ""),
      logs: [],
      nextLogId: 1,
      lastInput: null,
      listeners: new Set(),
      activeHandle: null,
      opChain: Promise.resolve(),
    };
    this.sessions.set(sessionId, created);
    return created;
  }

  private enqueue<T>(session: SessionRecord, task: () => Promise<T>): Promise<T> {
    const run = session.opChain.then(task, task);
    session.opChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private emit(session: SessionRecord, event: DevServerEvent): void {
    const listeners = Array.from(session.listeners);
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber exceptions so child lifecycle handlers always stay attached.
      }
    }
  }

  private emitStatus(session: SessionRecord, status: DevServerStatus): void {
    session.state.status = status;
    this.emit(session, {
      kind: "status",
      sessionId: session.sessionId,
      status,
      state: cloneState(session.state),
      timestamp: Date.now(),
    });
  }

  private appendLog(session: SessionRecord, stream: "stdout" | "stderr" | "system", text: string): void {
    const entry: DevServerLogLine = {
      id: session.nextLogId,
      stream,
      text,
      timestamp: Date.now(),
    };
    session.nextLogId += 1;
    session.logs.push(entry);
    if (session.logs.length > this.maxLogLines) {
      session.logs.splice(0, session.logs.length - this.maxLogLines);
    }
    this.emit(session, {
      kind: "log",
      sessionId: session.sessionId,
      entry: { ...entry },
      timestamp: entry.timestamp,
    });
  }

  private handleOutputLine(
    session: SessionRecord,
    handle: ActiveHandle,
    stream: "stdout" | "stderr",
    line: string,
  ): void {
    this.appendLog(session, stream, line);
    if (session.activeHandle !== handle || session.state.url !== null) return;

    const detectedUrl = extractLocalServerUrl(line);
    if (detectedUrl === null) return;

    const timestamp = Date.now();
    session.state.url = detectedUrl;
    this.emit(session, {
      kind: "url-detected",
      sessionId: session.sessionId,
      url: detectedUrl,
      timestamp,
    });
    if (session.state.status === "starting") {
      this.emitStatus(session, "running");
    }
  }

  private failStart(
    session: SessionRecord,
    folderPath: string,
    command: DetectedDevCommand | null,
    message: string,
  ): DevServerState {
    session.state = {
      sessionId: session.sessionId,
      folderPath,
      status: "error",
      url: null,
      pid: null,
      command: cloneCommand(command),
      exitCode: null,
      signal: null,
      error: message,
      startedAt: null,
      stoppedAt: Date.now(),
    };
    this.appendLog(session, "system", message);
    this.emitStatus(session, "error");
    return cloneState(session.state);
  }

  private async startInternal(session: SessionRecord, input: StartDevServerInput): Promise<DevServerState> {
    if (this.disposed) {
      return this.failStart(session, resolve(input.folderPath), null, "DevServerManager has been disposed.");
    }
    if (session.activeHandle !== null) {
      await this.stopInternal(session);
    }

    session.lastInput = cloneInput(input);
    const folderPath = resolve(input.folderPath);

    let folderIsDirectory = false;
    try {
      folderIsDirectory = statSync(folderPath).isDirectory();
    } catch {
      folderIsDirectory = false;
    }
    if (!folderIsDirectory) {
      return this.failStart(session, folderPath, null, `Project folder does not exist or is not a directory: ${folderPath}`);
    }

    const command = detectDevServerCommand(folderPath, input.customCommand);
    if (command === null) {
      const hasCustom = typeof input.customCommand === "string" && input.customCommand.trim() !== "";
      const message = hasCustom
        ? `Could not parse custom dev server command: ${input.customCommand?.trim()}`
        : `Could not detect a dev server command in ${folderPath}`;
      return this.failStart(session, folderPath, null, message);
    }

    if (command.kind === "static-html") {
      return this.startStaticServer(session, folderPath, command, input.port ?? 0);
    }

    return this.startProcessServer(session, folderPath, command, input.env);
  }

  private async startStaticServer(
    session: SessionRecord,
    folderPath: string,
    command: DetectedDevCommand,
    port: number,
  ): Promise<DevServerState> {
    const staticRoot = command.staticRoot ?? command.args[0] ?? folderPath;
    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(staticRoot);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return this.failStart(session, folderPath, command, `Failed to resolve static root: ${detail}`);
    }

    const sockets = new Set<Socket>();
    const server = createServer((req, res) => {
      handleStaticRequest(canonicalRoot, req, res);
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => {
        sockets.delete(socket);
      });
    });

    let resolveClosed: () => void = () => undefined;
    const closed = new Promise<void>((resolvePromise) => {
      resolveClosed = resolvePromise;
    });

    const handle: StaticHandle = {
      kind: "static",
      server,
      sockets,
      intentionallyStopping: false,
      closed,
    };

    session.activeHandle = handle;
    session.state = {
      sessionId: session.sessionId,
      folderPath,
      status: "starting",
      url: null,
      pid: null,
      command: cloneCommand(command),
      exitCode: null,
      signal: null,
      error: null,
      startedAt: Date.now(),
      stoppedAt: null,
    };
    this.emitStatus(session, "starting");

    const listenResult = await new Promise<{ ok: true; port: number } | { ok: false; message: string }>((resolveListen) => {
      const onError = (err: Error): void => {
        server.off("listening", onListening);
        resolveListen({ ok: false, message: err.message });
      };
      const onListening = (): void => {
        server.off("error", onError);
        const addr = server.address();
        if (typeof addr === "object" && addr !== null) {
          resolveListen({ ok: true, port: addr.port });
        } else {
          resolveListen({ ok: false, message: "Static server failed to report its listening port." });
        }
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, "127.0.0.1");
    });

    if (!listenResult.ok) {
      session.activeHandle = null;
      resolveClosed();
      try {
        server.close();
      } catch {
        // Server never bound.
      }
      return this.failStart(session, folderPath, command, `Failed to start static server: ${listenResult.message}`);
    }

    server.once("close", () => {
      resolveClosed();
      if (session.activeHandle !== handle) return;
      const timestamp = Date.now();
      session.activeHandle = null;
      session.state.pid = null;
      session.state.exitCode = 0;
      session.state.signal = null;
      session.state.stoppedAt = timestamp;
      this.emit(session, {
        kind: "exit",
        sessionId: session.sessionId,
        code: 0,
        signal: null,
        intentional: handle.intentionallyStopping,
        timestamp,
      });
      this.emitStatus(session, handle.intentionallyStopping ? "stopped" : "error");
    });

    const url = `http://127.0.0.1:${listenResult.port}/`;
    const timestamp = Date.now();
    this.appendLog(session, "system", `Static server listening at ${url}`);
    session.state.url = url;
    this.emit(session, {
      kind: "url-detected",
      sessionId: session.sessionId,
      url,
      timestamp,
    });
    this.emitStatus(session, "running");

    return cloneState(session.state);
  }

  private startProcessServer(
    session: SessionRecord,
    folderPath: string,
    command: DetectedDevCommand,
    extraEnv: Record<string, string> | undefined,
  ): DevServerState {
    const detached = process.platform !== "win32";
    const env = buildChildProcessEnv(this.baseEnv ?? process.env, extraEnv);

    let child: ChildProcess;
    try {
      child = spawn(command.command, command.args, {
        cwd: command.cwd,
        env,
        detached,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return this.failStart(session, folderPath, command, `Failed to start dev server: ${detail}`);
    }

    let resolveClosed: () => void = () => undefined;
    const closed = new Promise<void>((resolvePromise) => {
      resolveClosed = resolvePromise;
    });

    const handle: ProcessHandle = {
      kind: "process",
      child,
      pid: child.pid ?? null,
      detached,
      intentionallyStopping: false,
      spawnError: false,
      isClosed: false,
      closed,
      stdoutBuffer: new LineSplitter((line) => this.handleOutputLine(session, handle, "stdout", line)),
      stderrBuffer: new LineSplitter((line) => this.handleOutputLine(session, handle, "stderr", line)),
    };

    session.activeHandle = handle;
    session.state = {
      sessionId: session.sessionId,
      folderPath,
      status: "starting",
      url: null,
      pid: handle.pid,
      command: cloneCommand(command),
      exitCode: null,
      signal: null,
      error: null,
      startedAt: Date.now(),
      stoppedAt: null,
    };
    this.appendLog(session, "system", `Starting ${command.displayCommand}`);
    this.emitStatus(session, "starting");

    child.stdout?.on("data", (chunk: Buffer) => {
      handle.stdoutBuffer.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      handle.stderrBuffer.push(chunk);
    });

    const markClosed = (): void => {
      if (handle.isClosed) return;
      handle.isClosed = true;
      resolveClosed();
    };

    child.once("error", (err: Error) => {
      handle.spawnError = true;
      handle.stdoutBuffer.flush();
      handle.stderrBuffer.flush();
      const message = `Failed to start dev server: ${err.message}`;
      this.appendLog(session, "system", message);

      if (session.activeHandle === handle) {
        session.activeHandle = null;
        session.state.pid = null;
        session.state.error = message;
        session.state.stoppedAt = Date.now();
        this.emitStatus(session, "error");
      }

      if (handle.pid === null) {
        markClosed();
      }
    });

    child.once("close", (code, signal) => {
      handle.stdoutBuffer.flush();
      handle.stderrBuffer.flush();
      markClosed();

      if (session.activeHandle !== handle || handle.spawnError) return;

      const timestamp = Date.now();
      session.activeHandle = null;
      session.state.pid = null;
      session.state.exitCode = code;
      session.state.signal = signal;
      session.state.stoppedAt = timestamp;

      const intentional = handle.intentionallyStopping;
      let nextStatus: DevServerStatus = "stopped";
      if (intentional || (code === 0 && signal === null)) {
        session.state.error = null;
      } else {
        nextStatus = "error";
        session.state.error =
          signal !== null
            ? `Dev server exited with signal ${signal}`
            : `Dev server exited with code ${code ?? "unknown"}`;
      }

      this.emit(session, {
        kind: "exit",
        sessionId: session.sessionId,
        code,
        signal,
        intentional,
        timestamp,
      });
      this.emitStatus(session, nextStatus);
    });

    return cloneState(session.state);
  }

  private async stopInternal(session: SessionRecord): Promise<DevServerState> {
    const handle = session.activeHandle;
    if (handle === null) {
      return cloneState(session.state);
    }

    handle.intentionallyStopping = true;

    if (handle.kind === "static") {
      await new Promise<void>((resolveClose) => {
        let finished = false;
        const done = (): void => {
          if (finished) return;
          finished = true;
          resolveClose();
        };
        handle.closed.then(done, done);
        for (const socket of handle.sockets) {
          socket.destroy();
        }
        handle.server.closeAllConnections?.();
        try {
          handle.server.close(() => done());
        } catch {
          done();
        }
      });

      if (session.activeHandle === handle) {
        const timestamp = Date.now();
        session.activeHandle = null;
        session.state.pid = null;
        session.state.exitCode = 0;
        session.state.signal = null;
        session.state.error = null;
        session.state.stoppedAt = timestamp;
        this.emit(session, {
          kind: "exit",
          sessionId: session.sessionId,
          code: 0,
          signal: null,
          intentional: true,
          timestamp,
        });
        this.emitStatus(session, "stopped");
      }

      return cloneState(session.state);
    }

    if (handle.pid !== null) {
      sendGroupSignal(handle.pid, handle.detached, handle.child, "SIGTERM");
      const exitedCleanly = await waitForProcessGroupExit(
        handle.pid,
        handle.detached,
        () => handle.isClosed,
        this.stopTimeoutMs,
      );
      if (!exitedCleanly) {
        sendGroupSignal(handle.pid, handle.detached, handle.child, "SIGKILL");
        await waitForProcessGroupExit(
          handle.pid,
          handle.detached,
          () => handle.isClosed,
          SIGKILL_WAIT_TIMEOUT_MS,
        );
      }
      if (!handle.isClosed) {
        handle.child.stdout?.destroy();
        handle.child.stderr?.destroy();
      }
    } else if (!handle.isClosed) {
      await handle.closed;
    }

    if (session.activeHandle === handle) {
      const timestamp = Date.now();
      session.activeHandle = null;
      session.state.pid = null;
      session.state.error = null;
      session.state.stoppedAt = timestamp;
      this.emit(session, {
        kind: "exit",
        sessionId: session.sessionId,
        code: session.state.exitCode,
        signal: session.state.signal,
        intentional: true,
        timestamp,
      });
      this.emitStatus(session, "stopped");
    }

    return cloneState(session.state);
  }

  private killAllSync(): void {
    for (const session of this.sessions.values()) {
      const handle = session.activeHandle;
      if (handle === null) continue;
      handle.intentionallyStopping = true;
      if (handle.kind === "process" && handle.pid !== null) {
        sendGroupSignal(handle.pid, handle.detached, handle.child, "SIGKILL");
      } else if (handle.kind === "static") {
        for (const socket of handle.sockets) {
          socket.destroy();
        }
        handle.server.closeAllConnections?.();
        try {
          handle.server.close();
        } catch {
          // Ignore errors during synchronous process exit cleanup.
        }
      }
    }
  }
}
