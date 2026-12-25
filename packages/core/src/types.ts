// Shared Critiqs domain types. Names follow docs/glossary.md.

/** Thread statuses (F4). Resolved also serves as archive. */
export type ThreadStatus = "open" | "resolved" | "deleted";

/** Shared across compatible records, or specific to one record (F7). */
export type Scope = "shared" | "record";

/** Prototype build a message refers to. `null` means unknown. */
export type Revision = string | null;

/** Settings that affect visible content, recorded by the host app. */
export type ViewState = Record<string, string | number | boolean | null>;

export interface Target {
  /** Stable purpose ID from `data-critiqs-id`, such as `user-details.department`. */
  purposeId: string | null;
  /** Record key from the nearest `data-critiqs-record`, when the target belongs to one. */
  recordKey: string | null;
  /** Backup clues used to confirm a match; never used to guess a nearby element. */
  clues: TargetClues;
}

export interface TargetClues {
  tagName: string;
  role: string | null;
  label: string | null;
  /** Structural path of tag names and sibling positions from the anchor root. */
  path: string;
  /**
   * Number of path segments from the anchor root to the nearest enclosing
   * portal/overlay surface when picked inside one (e.g. `1` for
   * `body > div[role="dialog"]`). Undefined for normal page-flow targets.
   */
  portalDepth?: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The kind of ephemeral surface a trigger control opens. */
export type TriggerSurface = "popover" | "modal" | "drawer" | "tab";

/** Clues for the control that opened an ephemeral surface containing a target. */
export interface AnchorTrigger {
  target: Target;
  surface?: TriggerSurface;
  /** Whether the trigger matched the strict non-destructive allowlist at capture time. */
  safeAutoOpen: boolean;
}

/** The information stored to locate a target in the right context. */
export interface Anchor {
  /** Logical page, such as `user-details`. */
  screen: string;
  viewState: ViewState;
  target: Target;
  scope: Scope;
  evidence: Evidence;
  /** Optional trigger clues when the target lived inside a closed/ephemeral surface. */
  trigger?: AnchorTrigger;
}

/** Original evidence saved with the first message (F6). */
export interface Evidence {
  url: string;
  viewport: { width: number; height: number };
  /** Marked location in page coordinates at capture time. */
  marker: Rect | null;
  capturedAt: number;
  revision: Revision;
  /** Browser that left the feedback, shown with the context. */
  userAgent: string | null;
  /** Demo persona shown in the prototype. Context only, never the author. */
  persona: string | null;
}

/** Where a thread's target is now: the original anchor, or its reattachment (F8). */
export type TargetLocation = Pick<Anchor, "screen" | "viewState" | "target" | "scope">;

/** Where a thread sits relative to the reviewer's current view (sidebar groups). */
export type ThreadPlacement = "current-view" | "other-view" | "other-screen" | "other-site";

/** Result of trying to locate a target in the live page. */
export type LocateResult =
  | { status: "found"; elements: Element[] }
  | { status: "not-found" }
  | { status: "ambiguous"; candidates: number }
  | { status: "wrong-record" };

/** Reactions offered on messages. The server accepts only these. */
export const REACTIONS = ["👍", "❤️", "🎉", "👀", "✅", "😄"] as const;

// Local AI (BYO subscription via unmodified local CLIs / ACP / app-server).
// Defined here so packaged public declarations (`dist/core/types.d.ts`) stay
// self-contained without pulling in server or backend modules.

/** Official local CLI / ACP providers supported by Critiqs Local AI. */
export type LocalAiProviderId = "claude" | "codex" | "agy" | "gemini";

/** Error codes reported by a Local AI bridge, matching Critiqs's `AiErrorCode`. */
export type LocalAiErrorCode = "auth" | "model" | "capability" | "network" | "rate-limit" | "config" | "unknown";

/** Discovery and readiness status for one local CLI provider. */
export interface LocalAiProviderStatus {
  id: LocalAiProviderId;
  /** Display name following provider branding rules (e.g. "Claude", "Codex"). */
  label: string;
  /** Short subtitle naming the underlying unmodified CLI (e.g. "Runs Claude Code"). */
  subtitle: string;
  /** Executable name probed on the resolved login-shell PATH. */
  binary: string;
  /** True when the binary was found on PATH and can be invoked. */
  available: boolean;
  /** True when the binary appears ready to answer (installed and not known signed-out). */
  ready: boolean;
  /** Binary version string when reported, otherwise null. */
  version: string | null;
  /** Short plain-language readiness text safe to show in the UI. */
  statusText: string;
  /** Optional provider-specific warning (e.g. `ANTHROPIC_API_KEY` overriding subscription billing). */
  warning?: string;
  /** Optional model choices known for this CLI. */
  models?: string[];
  /** Optional default model id for this CLI. */
  defaultModel?: string | null;
}

/** Result of probing all local CLI providers on the user's machine. */
export interface LocalAiDetectionResult {
  providers: LocalAiProviderStatus[];
  /** True when `ANTHROPIC_API_KEY` is set in the local environment (overrides Claude subscription billing). */
  anthropicApiKeyOverride: boolean;
  detectedAt: number;
}

/** A single structured generation request sent from Critiqs to the Local AI bridge. */
export interface LocalAiStructuredRequest {
  task: "grouping" | "search" | "insights" | "mockup" | "ticket" | "test";
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  maxOutputTokens?: number;
  provider: LocalAiProviderId;
  model?: string | null;
}

/** Outcome of one structured generation call executed by the Local AI bridge. */
export type LocalAiStructuredResponse =
  | { ok: true; output: unknown }
  | { ok: false; code: LocalAiErrorCode; message: string };

/** Client-local selection stored on the user's device (never saved as a cloud API key). */
export interface LocalAiSelection {
  enabled: boolean;
  provider: LocalAiProviderId | null;
  model: string | null;
}

/** Parameters for launching an unmodified local agent CLI pointed at a thread or mockup. */
export interface LocalAiHandoffRequest {
  provider: LocalAiProviderId;
  projectId: string;
  cwd: string;
  target:
    | { kind: "thread"; threadId: string }
    | { kind: "mockup"; mockupId: string; threadId?: string };
  summary?: string;
  model?: string | null;
}

/** Outcome of launching or preparing a 1-click local agent handoff. */
export interface LocalAiHandoffResult {
  ok: boolean;
  pid?: number;
  command?: string;
  warning?: string;
  message?: string;
}

/**
 * Optional bridge injected into `<Critiqs localAi={...} />` by Critiqs Desktop
 * or a local localhost bridge so users can run AI tasks through their own
 * locally installed, signed-in CLI subscriptions without sharing OAuth tokens
 * with any server.
 */
export interface CritiqsLocalAiBridge {
  detectProviders(): Promise<LocalAiDetectionResult>;
  generateStructured(request: LocalAiStructuredRequest): Promise<LocalAiStructuredResponse>;
  testProvider?(provider: LocalAiProviderId, model?: string | null): Promise<{ ok: true; message: string } | { ok: false; code: LocalAiErrorCode; message: string }>;
  launchAgentHandoff?(request: LocalAiHandoffRequest): Promise<LocalAiHandoffResult>;
  getSelection?(): Promise<LocalAiSelection | null> | LocalAiSelection | null;
  setSelection?(selection: LocalAiSelection): Promise<void> | void;
}
