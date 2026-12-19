import type { StructuredRequest } from "@critiqs/core";
import { runAcpPrompt } from "./acp.ts";
import { type GeminiAdapterOptions, modelArgs, promptWithSystem, runAdapterCommand } from "./command.ts";

export function runGemini(request: StructuredRequest<unknown>, options: GeminiAdapterOptions = {}): Promise<string> {
  if (options.mode === "acp") return runAcpPrompt("gemini", request, options);
  return runAdapterCommand("gemini", [
    "-p", "", "--output-format", "json", ...modelArgs(options.model),
  ], promptWithSystem(request, true), options);
}
