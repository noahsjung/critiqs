import type { LocalAiDetectionResult, LocalAiProviderStatus } from "@critiqs/core";
import { ANTHROPIC_API_KEY_WARNING, hasAnthropicApiKeyOverride } from "./errors.ts";
import { findBinary, resolveLoginShellPath, type PathOptions } from "./path.ts";
import { LOCAL_AI_PROVIDERS } from "./providers.ts";
import { nodeProcessRunner, type CommandResult } from "./runner.ts";

export interface DetectLocalAiOptions extends PathOptions {
  path?: string;
  find?: typeof findBinary;
}

function versionFrom(result: CommandResult): string | null {
  return /(?:^|[\s(v])v?(\d+\.\d+\.\d+)(?=$|[\s)+-])/m.exec(`${result.stdout}\n${result.stderr}`)?.[1] ?? null;
}

function authStatus(result: CommandResult | undefined): boolean | null {
  if (!result) return null;
  try {
    const value = JSON.parse(result.stdout) as { loggedIn?: unknown } | null;
    if (typeof value?.loggedIn === "boolean") return result.exitCode === 0 && value.loggedIn;
  } catch { /* Some supported CLI versions emit status in plain text. */ }
  const status = `${result.stdout}\n${result.stderr}`;
  if (/\b(?:not (?:logged|signed) in|logged out|signed out|no active login)\b/i.test(status)) return false;
  if (result.exitCode === 0 && /\b(?:logged in|signed in|authenticated)\b/i.test(status)) return true;
  return result.exitCode === 0 ? true : null;
}

export async function detectLocalAiProviders(options: DetectLocalAiOptions = {}): Promise<LocalAiDetectionResult> {
  const { env = process.env, runner = nodeProcessRunner, find = findBinary, signal } = options;
  const path = options.path ?? await resolveLoginShellPath(options);
  const childEnv = { ...env, PATH: path };
  const anthropicApiKeyOverride = hasAnthropicApiKeyOverride(env);
  const providers = await Promise.all(Object.values(LOCAL_AI_PROVIDERS).map(async (provider): Promise<LocalAiProviderStatus> => {
    const status: LocalAiProviderStatus = { ...provider, available: false, ready: false, version: null, statusText: "CLI not found." };
    if (provider.id === "claude" && anthropicApiKeyOverride) status.warning = ANTHROPIC_API_KEY_WARNING;
    const command = await find(provider.binary, path, options);
    if (!command) return status;
    const run = (args: string[]) => runner.runCommand(command, args, {
      env: childEnv, timeoutMs: 3_000, maxOutputBytes: 64 * 1024, signal,
    }).catch(() => undefined);
    const version = await run(["--version"]);
    if (version?.exitCode !== 0) return { ...status, statusText: "The CLI could not start." };
    status.available = true;
    status.version = versionFrom(version);
    if (provider.id === "claude" || provider.id === "codex") {
      const auth = authStatus(await run(provider.id === "claude" ? ["auth", "status"] : ["login", "status"]));
      status.ready = auth === true;
      status.statusText = auth === true ? "Signed in." : auth === false ? "Sign in to the CLI." : "Could not check CLI sign-in. Run the CLI to verify.";
    } else {
      status.ready = true;
      const usesApi = provider.id === "gemini" && Boolean(
        env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() || env.GOOGLE_GENAI_USE_VERTEXAI?.trim().toLowerCase() === "true",
      );
      status.statusText = usesApi ? "CLI installed. Gemini API or Vertex AI settings detected." : "CLI installed. Test to check sign-in.";
    }
    return status;
  }));
  return { providers, anthropicApiKeyOverride, detectedAt: Date.now() };
}
