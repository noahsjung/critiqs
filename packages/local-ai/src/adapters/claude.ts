import type { StructuredRequest } from "@critiqs/core";
import { type AdapterOptions, modelArgs, runAdapterCommand } from "./command.ts";

export function runClaude(request: StructuredRequest<unknown>, options: AdapterOptions = {}): Promise<string> {
  const { CLAUDE_CODE_ENABLE_CFC: _cfc, ...cleanEnv } = options.env ?? process.env;
  return runAdapterCommand("claude", [
    "-p", "--output-format", "json", "--json-schema", JSON.stringify(request.schema),
    "--system-prompt", request.system, "--tools", "", "--no-session-persistence",
    "--strict-mcp-config", "--safe-mode", "--no-chrome", ...modelArgs(options.model),
  ], request.prompt, { ...options, env: cleanEnv });
}
