/**
 * Project-wide default startup behavior for the floating Critiqs toolbar:
 * - `"remember"`: remember each person's last collapsed/open toggle (starts open on first visit).
 * - `"open"`: always start the floating toolbar expanded on page load.
 * - `"collapsed"`: always start the floating toolbar collapsed into the Critiqs pill on page load.
 */
export type ToolbarDefault = "remember" | "open" | "collapsed";

export const TOOLBAR_DEFAULTS: readonly ToolbarDefault[] = ["remember", "open", "collapsed"];

export const DEFAULT_TOOLBAR_DEFAULT: ToolbarDefault = "remember";

/**
 * Per-user personal override for toolbar startup behavior on a project.
 * `"follow"` defers to the project's `ToolbarDefault`.
 */
export type ToolbarPreference = "follow" | ToolbarDefault;

export const TOOLBAR_PREFERENCES: readonly ToolbarPreference[] = ["follow", "remember", "open", "collapsed"];

export const DEFAULT_TOOLBAR_PREFERENCE: ToolbarPreference = "follow";

/** Plain-English labels for each project-wide toolbar default, reused in admin settings and user hints. */
export const TOOLBAR_DEFAULT_LABELS: Record<ToolbarDefault, string> = {
  remember: "Remember last state",
  open: "Always open",
  collapsed: "Always closed",
};

/** Parses an untrusted value into a valid `ToolbarDefault`, or undefined when unrecognized. */
export function parseToolbarDefault(value: unknown): ToolbarDefault | undefined {
  return typeof value === "string" && (TOOLBAR_DEFAULTS as readonly string[]).includes(value)
    ? (value as ToolbarDefault)
    : undefined;
}

/** Parses an untrusted value into a valid `ToolbarPreference`, falling back to `"follow"`. */
export function parseToolbarPreference(value: unknown): ToolbarPreference {
  return typeof value === "string" && (TOOLBAR_PREFERENCES as readonly string[]).includes(value)
    ? (value as ToolbarPreference)
    : DEFAULT_TOOLBAR_PREFERENCE;
}

export interface ToolbarStartupInput {
  /** Shared comment deep link (`?critiqs=<threadId>` or `openThread`): always starts expanded. */
  hasDeepLink: boolean;
  /** User's personal override for this project (`"follow"` defers to `projectDefault`). */
  personalPreference: ToolbarPreference;
  /** Resolved project-wide default (from backend or localStorage cache); defaults to `"remember"`. */
  projectDefault: ToolbarDefault;
  /** User's last remembered collapsed state from localStorage. */
  lastCollapsed: boolean;
}

export interface ResolvedToolbarStartup {
  /** Effective startup mode after applying personal override -> project default -> built-in fallback. */
  effectiveMode: ToolbarDefault;
  /** Whether the toolbar should start collapsed on page load. */
  collapsed: boolean;
  /** Whether clicking Collapse/Expand during the session persists to the remembered toggle key. */
  persistCollapseToggle: boolean;
}

/**
 * Resolves the floating toolbar's startup state from the two-layer precedence rules:
 * 1. Shared comment deep link (`?critiqs=<threadId>` / `openThread`): always starts expanded.
 * 2. Personal user override (when not `"follow"`): controls startup for this user only.
 * 3. Project-wide default: applies to everyone on `"follow"`.
 * 4. Built-in fallback: `"remember"`, starting open when no prior toggle was saved.
 */
export function resolveToolbarStartup(input: ToolbarStartupInput): ResolvedToolbarStartup {
  const effectiveMode: ToolbarDefault =
    input.personalPreference !== "follow" ? input.personalPreference : input.projectDefault;
  const persistCollapseToggle = effectiveMode === "remember";
  if (input.hasDeepLink) {
    return { effectiveMode, collapsed: false, persistCollapseToggle };
  }
  switch (effectiveMode) {
    case "open":
      return { effectiveMode, collapsed: false, persistCollapseToggle: false };
    case "collapsed":
      return { effectiveMode, collapsed: true, persistCollapseToggle: false };
    case "remember":
      return { effectiveMode, collapsed: input.lastCollapsed, persistCollapseToggle: true };
  }
}
