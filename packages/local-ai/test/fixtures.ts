import { PassThrough, Writable } from "node:stream";
import type { StructuredRequest } from "@critiqs/core";
import type { CommandResult, ProcessRunner, RunningProcess } from "../src/index.ts";

export const answer = { ok: true };
export const request: StructuredRequest<typeof answer> = {
  task: "test",
  system: "System instructions",
  prompt: "A question",
  schema: { type: "object", properties: { ok: { type: "boolean", enum: [true] } }, required: ["ok"], additionalProperties: false },
  maxOutputTokens: 32,
  parse: (value) => (value as { ok?: unknown } | null)?.ok === true ? answer : null,
};

export function result(stdout = "", stderr = "", exitCode: number | null = 0, signal: NodeJS.Signals | null = null): CommandResult {
  return { stdout, stderr, exitCode, signal };
}

export function runner(overrides: Partial<ProcessRunner>): ProcessRunner {
  return {
    async runCommand() { throw new Error("Unexpected command"); },
    spawnProcess() { throw new Error("Unexpected spawn"); },
    ...overrides,
  };
}

export type Frame = Record<string, unknown>;

export function rpcProcess(respond: (frame: Frame, emit: (...messages: Frame[]) => void) => void) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const sent: Frame[] = [];
  let terminated = false;
  let exit!: (value: { exitCode: number | null; signal: NodeJS.Signals | null }) => void;
  const exited = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => { exit = resolve; });
  const child: RunningProcess = {
    pid: 142,
    stdin: new Writable({
      write(chunk: Buffer, _encoding, callback) {
        for (const line of chunk.toString().trim().split("\n")) {
          const frame = JSON.parse(line) as Frame;
          sent.push(frame);
          respond(frame, (...messages) => {
            const data = Buffer.from(messages.map((message) => JSON.stringify(message) + "\n").join(""));
            stdout.write(data.subarray(0, 7));
            stdout.write(data.subarray(7));
          });
        }
        callback();
      },
    }),
    stdout, stderr, started: Promise.resolve(), exited,
    async terminate() {
      terminated = true;
      exit({ exitCode: null, signal: "SIGTERM" });
    },
  };
  return { child, sent, exit, terminated: () => terminated };
}
