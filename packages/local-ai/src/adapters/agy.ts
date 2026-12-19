import type { StructuredRequest } from "@critiqs/core";
import { ProcessFailure } from "../runner.ts";
import { runAcpPrompt } from "./acp.ts";
import { type GeminiAdapterOptions, modelArgs, promptWithSystem, runAdapterCommand } from "./command.ts";
import { jsonObject } from "./json.ts";

export async function runAntigravity(request: StructuredRequest<unknown>, options: GeminiAdapterOptions = {}): Promise<string> {
  if (options.mode === "acp") return runAcpPrompt("agy", request, options);
  // In Antigravity, -p takes its prompt in argv. Stream one user event to keep it on stdin.
  const input = JSON.stringify({ event: "user", message: { content: promptWithSystem(request, false) } }) + "\n";
  const frames = await runAdapterCommand("agy", [
    "--input-format", "stream-json", "--output-format", "stream-json", "--json-schema", JSON.stringify(request.schema),
    "--disable-slash-commands", ...modelArgs(options.model),
  ], input, options);
  let result: Record<string, unknown> | undefined;
  for (const line of frames.split("\n")) {
    if (!line.trim()) continue;
    const event = jsonObject(JSON.parse(line));
    if (event?.event === "result") result = jsonObject(event.result);
  }
  if (!result) throw new ProcessFailure("parse");
  if (result.status !== "SUCCESS") throw new ProcessFailure("exit", { stdout: JSON.stringify(result) });
  return JSON.stringify(result);
}
