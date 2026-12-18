/**
 * Project-wide default visibility for Critiqs on page load (`visibility`: visible vs completely hidden,
 * matching Cmd/Ctrl + `\` where nothing is shown on screen at all):
 * - `"remember"` (default when unset): remember each user's last show/hide toggle per project (starts visible on first visit).
 * - `"visible"`: always start visible on fresh page load.
 * - `"hidden"`: always start completely hidden (`visibility: "hidden"`, nothing rendered on screen) on fresh page load.
 */
export const STARTUP_VISIBILITIES = ["remember", "visible", "hidden"] as const;
export type StartupVisibility = (typeof STARTUP_VISIBILITIES)[number];

export const DEFAULT_STARTUP_VISIBILITY: StartupVisibility = "remember";

/** Per-user, per-project startup visibility override stored in localStorage. */
export const VISIBILITY_PREFERENCES = ["follow", "remember", "visible", "hidden"] as const;
export type VisibilityPreference = (typeof VISIBILITY_PREFERENCES)[number];

export const DEFAULT_VISIBILITY_PREFERENCE: VisibilityPreference = "follow";

export const STARTUP_VISIBILITY_LABELS: Record<StartupVisibility, string> = {
  remember: "Remember last state",
  visible: "Always visible",
  hidden: "Always hidden",
};

/** Parses a persisted or wire project startup visibility value; returns `undefined` if unrecognized. */
export function parseStartupVisibility(value: unknown): StartupVisibility | undefined {
  return value === "remember" || value === "visible" || value === "hidden" ? value : undefined;
}

/** Parses a persisted personal visibility override; falls back to `"follow"` if missing or unrecognized. */
export function parseVisibilityPreference(value: unknown): VisibilityPreference {
  return value === "follow" || value === "remember" || value === "visible" || value === "hidden"
    ? value
    : DEFAULT_VISIBILITY_PREFERENCE;
}

export interface StartupVisibilityResolution {
  /** Whether Critiqs should start completely hidden (`visibility: "hidden"`, nothing shown on screen). */
  hidden: boolean;
  /** The active effective startup mode after applying personal override over project default. */
  effectiveMode: StartupVisibility;
  /**
   * Whether pressing Cmd/Ctrl + `\` in-session should persist to localStorage for next reload.
   * True only under `"remember"`; false under fixed `"visible"` or `"hidden"` rules so toggling
   * in-session never silently overrides a fixed startup rule on reload.
   */
  persistVisibilityToggle: boolean;
}

/**
 * Pure two-layer startup visibility precedence resolver:
 * 1. Shared comment deep link (`?critiqs=<threadId>` / `openThread`): always starts visible.
 * 2. Personal user override (`personalPreference !== "follow"`): controls startup for this user only.
 * 3. Project Admin's project-wide setting (`projectDefault`): applies to everyone on `"follow"`.
 * 4. Built-in fallback: `"remember"` starting visible.
 */
export function resolveStartupVisibility({
  hasDeepLink,
  personalPreference,
  projectDefault,
  lastHidden,
}: {
  hasDeepLink: boolean;
  personalPreference: VisibilityPreference;
  projectDefault: StartupVisibility;
  lastHidden: boolean;
}): StartupVisibilityResolution {
  const effectiveMode: StartupVisibility =
    personalPreference === "follow" ? projectDefault : personalPreference;
  const persistVisibilityToggle = effectiveMode === "remember";

  if (hasDeepLink) {
    return { hidden: false, effectiveMode, persistVisibilityToggle };
  }
  if (effectiveMode === "visible") {
    return { hidden: false, effectiveMode, persistVisibilityToggle: false };
  }
  if (effectiveMode === "hidden") {
    return { hidden: true, effectiveMode, persistVisibilityToggle: false };
  }
  return { hidden: lastHidden, effectiveMode, persistVisibilityToggle: true };
}
