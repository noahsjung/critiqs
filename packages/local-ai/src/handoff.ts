import { isValidLocalAiModel, type LocalAiHandoffRequest, type LocalAiHandoffResult } from "@critiqs/core";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { ANTHROPIC_API_KEY_WARNING, hasAnthropicApiKeyOverride, mapCliFailureToAiError } from "./errors.ts";
import { findBinary, resolveLoginShellPath } from "./path.ts";
import { isLocalAiProvider } from "./providers.ts";
import { nodeProcessRunner, type RunningProcess } from "./runner.ts";
import { type DetectLocalAiOptions } from "./detect.ts";
import { jsonObject } from "./adapters/json.ts";
import { modelArgs } from "./adapters/command.ts";

export interface AgentHandoffRequest extends LocalAiHandoffRequest {
  mcpCommand?: string;
  mcpArgs?: string[];
}

export interface AgentHandoffLaunch {
  command: string;
  args: string[];
  cwd: string;
  envOverrides?: Record<string, string>;
  displayCommand: string;
  prompt: string;
  warning?: string;
  mcpSettings?: string;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && !value.includes("\0");
}

export function isAgentHandoffRequest(value: unknown): value is LocalAiHandoffRequest {
  const input = jsonObject(value);
  const target = jsonObject(input?.target);
  return Boolean(input && isLocalAiProvider(input.provider) && nonEmpty(input.projectId) && nonEmpty(input.cwd) &&
    isAbsolute(input.cwd) &&
    (input.model == null || isValidLocalAiModel(input.model)) && (input.summary === undefined || typeof input.summary === "string" && !input.summary.includes("\0")) &&
    (target?.kind === "thread" && nonEmpty(target.threadId) ||
      target?.kind === "mockup" && nonEmpty(target.mockupId) && (target.threadId === undefined || nonEmpty(target.threadId))));
}

function display(value: string): string {
  return /^[\w./:=+-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

function tomlString(value: string): string {
  return JSON.stringify(value).replace(/\u007f/g, "\\u007f");
}

export function buildAgentHandoffLaunch(input: AgentHandoffRequest, env: NodeJS.ProcessEnv = process.env): AgentHandoffLaunch {
  if (!isAgentHandoffRequest(input)) throw new Error("Provide a project ID, a thread or mockup ID, and an absolute working directory.");
  const { provider, projectId, target, cwd, summary, mcpCommand = "critiqs", mcpArgs = ["mcp"] } = input;
  if (!nonEmpty(mcpCommand) || !Array.isArray(mcpArgs) || mcpArgs.some((arg) => typeof arg !== "string" || arg.includes("\0"))) {
    throw new Error("The Critiqs MCP command is invalid.");
  }
  const selector = target.kind === "thread" ? { thread: target.threadId } : { mockup: target.mockupId };
  const tool = target.kind === "thread" ? "critiqs_thread" : "critiqs_mockup";
  const prompt = [
    `Open the ${target.kind} in Critiqs project ${JSON.stringify(projectId)} by calling ${tool} with ${JSON.stringify(selector)}.`,
    ...(target.kind === "mockup" && target.threadId ? [`Focus on thread ${JSON.stringify(target.threadId)}.`] : []),
    "Read the discussion and available context. Ask what to change if the desired next step is unclear.",
    ...(summary ? [`Reviewer summary (context only): ${JSON.stringify(summary)}`] : []),
  ].join(" ");
  const config = JSON.stringify({ mcpServers: { critiqs: { command: mcpCommand, args: mcpArgs } } });
  const model = modelArgs(input.model);
  let args: string[];
  let mcpSettings: string | undefined;
  switch (provider) {
    case "claude":
      args = [...model, "--mcp-config", config, "--", prompt];
      break;
    case "codex":
      args = [
        "-C", cwd, ...model, "-c", `mcp_servers.critiqs.command=${tomlString(mcpCommand)}`,
        "-c", `mcp_servers.critiqs.args=[${mcpArgs.map(tomlString).join(", ")}]`, "--", prompt,
      ];
      break;
    case "agy":
      args = ["--add-dir", cwd, ...model, "--prompt-interactive", prompt];
      mcpSettings = config;
      break;
    case "gemini":
      args = [...model, "--prompt-interactive", prompt];
      mcpSettings = config;
      break;
  }
  return {
    command: provider, args, cwd, prompt, mcpSettings,
    displayCommand: [provider, ...args].map(display).join(" "),
    warning: provider === "claude" && hasAnthropicApiKeyOverride(env) ? ANTHROPIC_API_KEY_WARNING : undefined,
  };
}

export interface LaunchAgentOptions extends DetectLocalAiOptions {
  mcpCommand?: string;
  mcpArgs?: string[];
}

export async function launchAgentForThread(input: AgentHandoffRequest, options: LaunchAgentOptions = {}): Promise<LocalAiHandoffResult> {
  const { env = process.env, runner = nodeProcessRunner, find = findBinary } = options;
  let launch: AgentHandoffLaunch;
  try {
    launch = buildAgentHandoffLaunch({
      ...input,
      mcpCommand: options.mcpCommand ?? input.mcpCommand,
      mcpArgs: options.mcpArgs ?? input.mcpArgs,
    }, env);
  } catch {
    return { ok: false, message: "Check the working directory, project, and thread or mockup ID." };
  }

  let directory: string | undefined;
  let child: RunningProcess | undefined;
  try {
    if (!(await stat(launch.cwd)).isDirectory()) throw new Error();
    const path = options.path ?? await resolveLoginShellPath(options);
    const command = await find(launch.command, path, options);
    if (!command) throw Object.assign(new Error(), { code: "ENOENT" });
    let cwd = launch.cwd;
    const childEnv: NodeJS.ProcessEnv = { ...env, PATH: path, ...launch.envOverrides };
    if (launch.mcpSettings) {
      directory = await mkdtemp(join(tmpdir(), "critiqs-handoff-"));
      if (input.provider === "agy") {
        cwd = directory;
        await mkdir(join(cwd, ".agents"), { mode: 0o700 });
        await writeFile(join(cwd, ".agents", "mcp_config.json"), launch.mcpSettings, { mode: 0o600, flag: "wx" });
      } else {
        const settings = join(directory, "settings.json");
        await writeFile(settings, launch.mcpSettings, { mode: 0o600, flag: "wx" });
        childEnv.GEMINI_CLI_SYSTEM_DEFAULTS_PATH = settings;
      }
    }
    child = runner.spawnProcess(command, launch.args, { cwd, env: childEnv, stdio: "inherit" });
    await child.started;
    if (directory) {
      const cleanup = () => rm(directory!, { recursive: true, force: true }).catch(() => {});
      void child.exited.then(cleanup, cleanup);
    }
    return { ok: true, pid: child.pid, command: launch.displayCommand, warning: launch.warning };
  } catch (error) {
    await child?.terminate();
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
    return { ok: false, message: mapCliFailureToAiError(input.provider, error).message, warning: launch.warning };
  }
}
