import {
  isValidLocalAiModel, MOCKUP_AI, TICKET_AI, testRequest,
  type CritiqsLocalAiBridge, type LocalAiProviderId, type LocalAiStructuredRequest, type StructuredRequest,
} from "@critiqs/core";
import { AiError, type StructuredModel } from "../../server/src/ai/model.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runClaude } from "./adapters/claude.ts";
import { runCodex } from "./adapters/codex.ts";
import { extractJsonPayload, validateAgainstSchema } from "./adapters/json.ts";
import { detectLocalAiProviders } from "./detect.ts";
import { mapCliFailureToAiError } from "./errors.ts";
import { launchAgentForThread, type LaunchAgentOptions } from "./handoff.ts";
import { findBinary, resolveLoginShellPath } from "./path.ts";
import { isLocalAiProvider, LOCAL_AI_PROVIDERS, supportsStructuredLocalAi } from "./providers.ts";
import { ProcessFailure, withProcessDeadline } from "./runner.ts";

export interface LocalAiBridgeOptions extends LaunchAgentOptions {
  cwd?: string;
  timeoutMs?: number;
  siwcEnv?: () => Promise<Record<string, string>> | Record<string, string>;
}

export interface LocalStructuredModelOptions extends LocalAiBridgeOptions {
  provider: LocalAiProviderId;
  model?: string | null;
}

function parseAnswer<T>(request: StructuredRequest<T>, value: unknown): T | null {
  try {
    return request.parse(value);
  } catch {
    return null;
  }
}

function defaultTimeoutMs(task: StructuredRequest<unknown>["task"]): number {
  if (task === "mockup") return MOCKUP_AI.timeoutMs;
  if (task === "ticket") return TICKET_AI.timeoutMs;
  return 30_000;
}

function unsupportedStructuredMessage(provider: LocalAiProviderId): string {
  return `${LOCAL_AI_PROVIDERS[provider].label} is available for agent handoff only until it supports running with all tools disabled.`;
}

export function createLocalStructuredModel(options: LocalStructuredModelOptions): StructuredModel {
  const { provider, model, env = process.env, find = findBinary } = options;
  if (!isLocalAiProvider(provider)) throw new Error("Choose a supported Local AI provider.");
  if (model != null && !isValidLocalAiModel(model)) throw new AiError("model", "That model name isn't valid.");
  if (!supportsStructuredLocalAi(provider)) throw new AiError("capability", unsupportedStructuredMessage(provider));
  return {
    description: LOCAL_AI_PROVIDERS[provider].label,
    async generate<T>(request: StructuredRequest<T>) {
      const deadline = performance.now() + (options.timeoutMs ?? defaultTimeoutMs(request.task));
      const remaining = () => Math.max(0, deadline - performance.now());
      const { signal } = options;
      let temporaryCwd: string | undefined;
      try {
        const { path, command } = await withProcessDeadline({ timeoutMs: remaining(), signal }, async () => {
          const path = options.path ?? await resolveLoginShellPath(options);
          const command = await find(LOCAL_AI_PROVIDERS[provider].binary, path, options);
          if (!command) throw Object.assign(new Error(), { code: "ENOENT" });
          return { path, command };
        });
        if (options.cwd === undefined) temporaryCwd = await mkdtemp(join(tmpdir(), "critiqs-local-ai-"));
        const runOptions = {
          command, model, runner: options.runner, cwd: options.cwd ?? temporaryCwd,
          env: { ...env, PATH: path }, signal, timeoutMs: remaining(),
          beforeSend: request.beforeSend,
        };
        const raw = await (provider === "claude"
          ? runClaude(request, runOptions)
          : runCodex(request, { ...runOptions, siwcEnv: options.siwcEnv }));
        const value = extractJsonPayload(raw, request.schema);
        const parsed = validateAgainstSchema(value, request.schema) ? parseAnswer(request, value) : null;
        if (parsed === null) throw new ProcessFailure("parse");
        return { output: parsed, usage: { inputTokens: 0, outputTokens: 0 } };
      } catch (error) {
        throw mapCliFailureToAiError(provider, error);
      } finally {
        if (temporaryCwd) await rm(temporaryCwd, { recursive: true, force: true });
      }
    },
  };
}

export function createLocalAiBridge(options: LocalAiBridgeOptions = {}): CritiqsLocalAiBridge {
  function model(provider: LocalAiProviderId, name?: string | null): StructuredModel {
    return createLocalStructuredModel({ ...options, provider, model: name });
  }

  return {
    detectProviders: () => detectLocalAiProviders(options),
    async generateStructured(request: LocalAiStructuredRequest) {
      if (!isLocalAiProvider(request.provider)) return { ok: false, code: "config", message: "Choose a supported Local AI provider." };
      if (request.model != null && !isValidLocalAiModel(request.model)) return { ok: false, code: "model", message: "That model name isn't valid." };
      if (!supportsStructuredLocalAi(request.provider)) return { ok: false, code: "capability", message: unsupportedStructuredMessage(request.provider) };
      try {
        const { output } = await model(request.provider, request.model).generate({
          ...request, maxOutputTokens: request.maxOutputTokens ?? 4096, parse: (value) => ({ value }),
        });
        return { ok: true, output: output.value };
      } catch (error) {
        const { code, message } = mapCliFailureToAiError(request.provider, error);
        return { ok: false, code, message };
      }
    },
    async testProvider(provider, name) {
      if (!isLocalAiProvider(provider)) return { ok: false, code: "config", message: "Choose a supported Local AI provider." };
      if (name != null && !isValidLocalAiModel(name)) return { ok: false, code: "model", message: "That model name isn't valid." };
      if (!supportsStructuredLocalAi(provider)) return { ok: false, code: "capability", message: unsupportedStructuredMessage(provider) };
      try {
        await model(provider, name).generate(testRequest());
        return { ok: true, message: `${LOCAL_AI_PROVIDERS[provider].label} answered the test.` };
      } catch (error) {
        const { code, message } = mapCliFailureToAiError(provider, error);
        return { ok: false, code, message };
      }
    },
    launchAgentHandoff: (request) => launchAgentForThread(request, options),
  };
}
