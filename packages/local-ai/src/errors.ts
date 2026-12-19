import type { LocalAiProviderId } from "@critiqs/core";
import { AiError, type AiErrorCode } from "../../server/src/ai/model.ts";
import { LOCAL_AI_PROVIDERS } from "./providers.ts";
import { ProcessFailure, type CommandResult } from "./runner.ts";

export const ANTHROPIC_API_KEY_WARNING =
  "ANTHROPIC_API_KEY is set. It silently overrides Claude subscription billing and uses pay-as-you-go API credits.";

export function hasAnthropicApiKeyOverride(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.ANTHROPIC_API_KEY?.trim());
}

const MESSAGES: Record<AiErrorCode, string> = {
  auth: "Sign in to the CLI and try again.",
  model: "Check that the model is available to your account.",
  capability: "The CLI did not return the structured answer Critiqs requested.",
  network: "The CLI could not reach the provider or finish the request.",
  "rate-limit": "The provider is limiting requests. Try again later.",
  config: "Check that the CLI is installed and configured.",
  unknown: "The CLI could not answer.",
};

export function mapCliFailureToAiError(provider: LocalAiProviderId, failure: unknown): AiError {
  const value = failure as (Partial<CommandResult> & { code?: unknown; name?: unknown; message?: unknown; statusCode?: unknown }) | null;
  const result = failure instanceof ProcessFailure ? failure.result : value;
  const hints = [result?.stderr, result?.stdout, typeof value?.message === "string" ? value.message : ""].join("\n");
  let code: AiErrorCode = "unknown";
  if (failure instanceof AiError) code = failure.code;
  else if (value?.code === "ENOENT" || value?.code === "EACCES" || value?.code === "EPERM" || value?.code === "EINVAL" || value?.code === "E2BIG" ||
    /unknown (?:option|flag|argument)|flag provided but not defined|command not found|unrecognized arguments/i.test(hints)) code = "config";
  else if ((failure instanceof ProcessFailure && ["parse", "output-limit"].includes(failure.kind)) || failure instanceof SyntaxError) code = "capability";
  else if ((failure instanceof ProcessFailure && ["timeout", "abort"].includes(failure.kind)) || result?.signal ||
    /AbortError|TimeoutError/.test(String(value?.name)) || /^(?:EAI_AGAIN|ENOTFOUND|ECONN\w+|ETIMEDOUT)$/.test(String(value?.code))) code = "network";
  else if (value?.statusCode === 429 || /rate[ _-]?limit|too many requests|resource.exhausted|quota exceeded|\b429\b/i.test(hints)) code = "rate-limit";
  else if (/model.{0,45}(?:not found|not supported|unavailable|does not exist|invalid)|(?:unknown|invalid|unsupported) model/i.test(hints)) code = "model";
  else if (value?.statusCode === 401 || value?.statusCode === 403 ||
    /\b40[13]\b|unauthori[sz]ed|unauthenticated|authentication (?:failed|required)|not logged in|not signed in|(?:please|required to) (?:log|sign) in|invalid (?:api key|credentials)/i.test(hints)) code = "auth";
  else if (/connection (?:refused|reset)|network error|timed? ?out|\b(?:50[0234]|ECONNRESET|ENOTFOUND)\b/i.test(hints)) code = "network";
  else if (/json (?:parse|schema|validation)|structured output|invalid json/i.test(hints)) code = "capability";
  return new AiError(code, `${LOCAL_AI_PROVIDERS[provider].label}. ${MESSAGES[code]}`);
}
