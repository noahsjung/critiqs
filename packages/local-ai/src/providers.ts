import type { LocalAiProviderId, LocalAiProviderStatus } from "@critiqs/core";

export const LOCAL_AI_PROVIDERS = {
  claude: { id: "claude", label: "Claude", subtitle: "Runs Claude Code", binary: "claude" },
  codex: { id: "codex", label: "Codex", subtitle: "Runs Codex CLI", binary: "codex" },
  agy: { id: "agy", label: "Antigravity (Google)", subtitle: "Runs Antigravity CLI", binary: "agy" },
  gemini: { id: "gemini", label: "Gemini CLI", subtitle: "Runs Gemini CLI", binary: "gemini" },
} as const satisfies Record<LocalAiProviderId, Pick<LocalAiProviderStatus, "id" | "label" | "subtitle" | "binary">>;

export function isLocalAiProvider(value: unknown): value is LocalAiProviderId {
  return typeof value === "string" && Object.hasOwn(LOCAL_AI_PROVIDERS, value);
}
