import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";

export interface SpawnOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  stdio?: "pipe" | "inherit";
}

export interface CommandOptions extends SpawnOptions {
  input?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  maxOutputBytes?: number;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
}

export interface RunningProcess {
  pid?: number;
  stdin: Writable | null;
  stdout: Readable | null;
  stderr: Readable | null;
  started: Promise<void>;
  exited: Promise<Pick<CommandResult, "exitCode" | "signal">>;
  terminate(): Promise<void>;
}

export interface ProcessRunner {
  runCommand(command: string, args: readonly string[], options?: CommandOptions): Promise<CommandResult>;
  spawnProcess(command: string, args: readonly string[], options?: SpawnOptions): RunningProcess;
}

export class ProcessFailure extends Error {
  constructor(readonly kind: "timeout" | "abort" | "output-limit" | "exit" | "parse", readonly result?: Partial<CommandResult>) {
    super(kind);
  }
}

export const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const KILL_GRACE_MS = 250;

function spawnProcess(command: string, args: readonly string[], options: SpawnOptions = {}): RunningProcess {
  const group = process.platform !== "win32" && options.stdio !== "inherit";
  const child = spawn(command, args, { ...options, shell: false, detached: group, windowsHide: true, stdio: options.stdio ?? "pipe" });
  const started = new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  const exited = new Promise<Pick<CommandResult, "exitCode" | "signal">>((resolve, reject) => {
    child.once("close", (exitCode, signal) => resolve({ exitCode, signal }));
    child.once("error", reject);
  });
  void started.catch(() => {});
  void exited.catch(() => {});
  child.stdin?.on("error", () => {});
  child.stdout?.on("error", () => {});
  child.stderr?.on("error", () => {});

  function send(signal: NodeJS.Signals): boolean {
    if (!child.pid) return false;
    try {
      if (!group) return child.kill(signal);
      process.kill(-child.pid, signal);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
      return child.kill(signal);
    }
  }

  let termination: Promise<void> | undefined;
  return {
    pid: child.pid,
    stdin: child.stdin,
    stdout: child.stdout,
    stderr: child.stderr,
    started,
    exited,
    terminate() {
      termination ??= (async () => {
        if (send("SIGTERM")) {
          if (group) {
            await new Promise<void>((resolve) => setTimeout(resolve, KILL_GRACE_MS));
            send("SIGKILL");
          } else {
            let timer: ReturnType<typeof setTimeout> | undefined;
            await Promise.race([
              exited.catch(() => {}),
              new Promise<void>((resolve) => {
                timer = setTimeout(() => { send("SIGKILL"); resolve(); }, KILL_GRACE_MS);
              }),
            ]);
            clearTimeout(timer);
          }
        }
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
      })();
      return termination;
    },
  };
}

export function withProcessDeadline<T>(
  options: Pick<CommandOptions, "signal" | "timeoutMs">,
  work: (fail: (error: unknown) => void) => Promise<T>,
): Promise<T> {
  const { signal, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  if (signal?.aborted) return Promise.reject(new ProcessFailure("abort"));
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
    return Promise.reject(new ProcessFailure("timeout"));
  }
  let fail!: (error: unknown) => void;
  const interrupted = new Promise<never>((_, reject) => { fail = reject; });
  const abort = () => fail(new ProcessFailure("abort"));
  const timer = setTimeout(() => fail(new ProcessFailure("timeout")), timeoutMs);
  signal?.addEventListener("abort", abort, { once: true });
  return Promise.race([interrupted, Promise.resolve().then(() => {
    if (signal?.aborted) throw new ProcessFailure("abort");
    return work(fail);
  })]).finally(() => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  });
}

async function runCommand(command: string, args: readonly string[], options: CommandOptions = {}): Promise<CommandResult> {
  let child: RunningProcess | undefined;
  let completed = false;
  try {
    return await withProcessDeadline(options, async (fail) => {
      child = spawnProcess(command, args, { cwd: options.cwd, env: options.env });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let bytes = 0;
      function collect(target: Buffer[]) {
        return (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > (options.maxOutputBytes ?? MAX_OUTPUT_BYTES)) {
            fail(new ProcessFailure("output-limit"));
            return;
          }
          target.push(chunk);
        };
      }
      child.stdout?.on("data", collect(stdout));
      child.stderr?.on("data", collect(stderr));
      await child.started;
      child.stdin?.end(options.input);
      const exit = await child.exited;
      completed = exit.exitCode === 0;
      return { ...exit, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
    });
  } finally {
    if (!completed) await child?.terminate();
  }
}

export const nodeProcessRunner: ProcessRunner = { runCommand, spawnProcess };
