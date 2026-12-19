import type { StructuredRequest } from "@critiqs/core";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mapCliFailureToAiError } from "../errors.ts";
import { MAX_OUTPUT_BYTES, ProcessFailure, withProcessDeadline } from "../runner.ts";
import { runCodexAppServerTurn } from "./acp.ts";
import { type CodexAdapterOptions, modelArgs, promptWithSystem, runAdapterCommand } from "./command.ts";

export async function runCodex(request: StructuredRequest<unknown>, options: CodexAdapterOptions = {}): Promise<string> {
  try {
    const started = performance.now();
    const handoffEnv = options.siwcEnv ? await withProcessDeadline(options, async () => options.siwcEnv?.()) : undefined;
    const runOptions = {
      ...options,
      timeoutMs: options.timeoutMs === undefined ? undefined : options.timeoutMs - (performance.now() - started),
      env: handoffEnv ? { ...(options.env ?? process.env), ...handoffEnv } : options.env,
    };
    if (runOptions.signal?.aborted) throw new ProcessFailure("abort");
    if (options.mode === "app-server") return await runCodexAppServerTurn(request, runOptions);
    const dir = await mkdtemp(join(tmpdir(), "critiqs-codex-"));
    try {
      const schema = join(dir, "schema.json");
      const output = join(dir, "last-message.json");
      await writeFile(schema, JSON.stringify(request.schema), { mode: 0o600, flag: "wx" });
      await runAdapterCommand("codex", [
        "exec", "--output-schema", schema, "--output-last-message", output, "--ephemeral",
        "--skip-git-repo-check", "--sandbox", "read-only", "--color", "never",
        "-c", "features.shell_tool=false", "-c", "features.unified_exec=false", "-c", "mcp_servers={}",
        ...modelArgs(options.model), "-",
      ], promptWithSystem(request, false), runOptions);
      const file = await open(output, "r").catch(() => { throw new ProcessFailure("parse"); });
      try {
        const buffer = Buffer.alloc(MAX_OUTPUT_BYTES + 1);
        const { bytesRead } = await file.read(buffer, { length: buffer.length });
        if (bytesRead > MAX_OUTPUT_BYTES) throw new ProcessFailure("output-limit");
        return buffer.toString("utf8", 0, bytesRead);
      } finally {
        await file.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } catch (error) {
    throw mapCliFailureToAiError("codex", error);
  }
}
