import {
  DEFAULT_STARTUP_VISIBILITY,
  DEFAULT_VISIBILITY_PREFERENCE,
  parseStartupVisibility,
  parseVisibilityPreference,
  resolveStartupVisibility,
  STARTUP_VISIBILITY_LABELS,
  type StartupVisibility,
  type VisibilityPreference,
} from "@critiqs/core";
import { useCallback, useEffect, useRef, useState } from "react";

export type CritiqsVisibility = "visible" | "panel-only" | "hidden";

/** Per-project last hidden/visible state stored when effective mode is `"remember"`. */
export function visibilityHiddenKey(scope: string): string {
  return `critiqs:visibility-hidden:${scope}`;
}

/** Per-project personal startup visibility override key in localStorage. */
export function visibilityPreferenceKey(scope: string): string {
  return `critiqs:visibility-pref:${scope}`;
}

/** Per-project cached project-wide startup visibility default in localStorage (zero flash on repeat loads). */
export function projectVisibilityDefaultKey(scope: string): string {
  return `critiqs:project-visibility-default:${scope}`;
}

function readJson(key: string): unknown {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage may be unavailable; in-memory state still applies to this page.
  }
}

export function readStoredHidden(scope: string): boolean {
  const parsed = readJson(visibilityHiddenKey(scope));
  return typeof parsed === "boolean" ? parsed : false;
}

export function writeStoredHidden(scope: string, hidden: boolean): void {
  writeJson(visibilityHiddenKey(scope), hidden);
}

export function readVisibilityPreference(scope: string): VisibilityPreference {
  return parseVisibilityPreference(readJson(visibilityPreferenceKey(scope)));
}

export function writeVisibilityPreference(scope: string, pref: VisibilityPreference): void {
  writeJson(visibilityPreferenceKey(scope), pref);
}

export function readCachedStartupVisibility(scope: string): StartupVisibility | undefined {
  return parseStartupVisibility(readJson(projectVisibilityDefaultKey(scope)));
}

export function writeCachedStartupVisibility(scope: string, value: StartupVisibility): void {
  writeJson(projectVisibilityDefaultKey(scope), value);
}

/** Short summary shown beside "Startup visibility…" in the account menu. */
export function visibilityPreferenceSummary(pref: VisibilityPreference): string {
  switch (pref) {
    case "follow":
      return "Project default";
    case "remember":
      return "Remember";
    case "visible":
      return "Always visible";
    case "hidden":
      return "Always hidden";
  }
}

/** Plain-English label for each personal override choice, with the active project default in parentheses. */
export function visibilityPreferenceLabel(pref: VisibilityPreference, projectDefault: StartupVisibility): string {
  switch (pref) {
    case "follow":
      return `Follow project default (${STARTUP_VISIBILITY_LABELS[projectDefault]})`;
    case "remember":
      return "Remember my last state";
    case "visible":
      return "Always start visible";
    case "hidden":
      return "Always start hidden";
  }
}

/** Confirmation toast shown after the user picks a personal startup visibility preference. */
export function visibilityPreferenceToast(pref: VisibilityPreference, projectDefault: StartupVisibility): string {
  switch (pref) {
    case "follow":
      return `Following project default (${STARTUP_VISIBILITY_LABELS[projectDefault]})`;
    case "remember":
      return "Critiqs will remember your last show/hide state";
    case "visible":
      return "Critiqs will always start visible for you";
    case "hidden":
      return "Critiqs will always start hidden for you (press ⌘\\ or Ctrl+\\ to show)";
  }
}

interface StartupVisibilityState {
  scope: string;
  visibility: CritiqsVisibility;
  preference: VisibilityPreference;
  cachedProjectDefault: StartupVisibility | undefined;
  lastHidden: boolean;
  /** True once the user explicitly interacted with Critiqs during this session. */
  interacted: boolean;
  /** True once a shared comment deep link revealed Critiqs during this session (prevents late project loads from hiding it). */
  deepLinkRevealed: boolean;
  /** True once an authoritative server project default has been applied for this scope. */
  receivedServerDefault: boolean;
}

function readHiddenWithFallback(scope: string, fallbackPrefScope?: string): boolean {
  const direct = readJson(visibilityHiddenKey(scope));
  if (typeof direct === "boolean") return direct;
  if (fallbackPrefScope !== undefined) return readStoredHidden(fallbackPrefScope);
  return false;
}

function initVisibilityState(
  scope: string,
  serverProjectDefault: StartupVisibility | undefined,
  hasDeepLink: boolean,
  hiddenFromSurface: boolean | undefined,
  fallbackPrefScope?: string,
): StartupVisibilityState {
  const cachedProjectDefault = readCachedStartupVisibility(scope);
  const directPref = readJson(visibilityPreferenceKey(scope));
  const preference =
    directPref !== undefined
      ? parseVisibilityPreference(directPref)
      : fallbackPrefScope !== undefined
        ? readVisibilityPreference(fallbackPrefScope)
        : DEFAULT_VISIBILITY_PREFERENCE;
  const lastHidden = readHiddenWithFallback(scope, fallbackPrefScope);
  const effectiveProjectDefault = serverProjectDefault ?? cachedProjectDefault ?? DEFAULT_STARTUP_VISIBILITY;
  const visibility: CritiqsVisibility =
    hiddenFromSurface !== undefined
      ? hiddenFromSurface
        ? "hidden"
        : "visible"
      : resolveStartupVisibility({
            hasDeepLink,
            personalPreference: preference,
            projectDefault: effectiveProjectDefault,
            lastHidden,
          }).hidden
        ? "hidden"
        : "visible";
  return {
    scope,
    visibility,
    preference,
    cachedProjectDefault: serverProjectDefault ?? cachedProjectDefault,
    lastHidden,
    interacted: false,
    deepLinkRevealed: hasDeepLink,
    receivedServerDefault: serverProjectDefault !== undefined,
  };
}

/**
 * Single source of truth for Critiqs's visibility (`"visible" | "panel-only" | "hidden"`):
 * - Synchronously initializes from localStorage cache + personal override so starting hidden has zero flash.
 * - Caches resolved project defaults per project in localStorage and reconciles once on reload if stale.
 * - Preserves external `hiddenFromSurface` control (e.g. browser extension), deep-link reveal, review-link
 *   sign-in continuity, and session-only Cmd/Ctrl + `\` toggles under fixed `"visible"` / `"hidden"` rules.
 */
export function useStartupVisibility({
  scope,
  fallbackPrefScope,
  serverProjectDefault,
  hasDeepLink,
  hiddenFromSurface,
}: {
  scope: string;
  /** Optional anonymous scope (e.g. a review link before sign-in) whose state carries over once projectId is known. */
  fallbackPrefScope?: string;
  /** Authoritative project default from backend (`project.startupVisibility`, public `/critiqs/health`, or `reviewLinks:open`). */
  serverProjectDefault: StartupVisibility | undefined;
  hasDeepLink: boolean;
  hiddenFromSurface?: boolean;
}) {
  const [state, setState] = useState<StartupVisibilityState>(() =>
    initVisibilityState(scope, serverProjectDefault, hasDeepLink, hiddenFromSurface, fallbackPrefScope),
  );

  // Switch scope cleanly (e.g. changing projects in Setup or signing in on a review link).
  // When signing in on the same review link (`fallbackPrefScope === state.scope`) after the visitor
  // already revealed/hid or interacted, preserve their in-session visibility instead of hiding mid-comment.
  if (state.scope !== scope) {
    const next = initVisibilityState(scope, serverProjectDefault, hasDeepLink, hiddenFromSurface, fallbackPrefScope);
    if ((state.interacted || state.deepLinkRevealed) && fallbackPrefScope !== undefined && state.scope === fallbackPrefScope) {
      setState({
        ...next,
        visibility: state.visibility,
        interacted: state.interacted,
        deepLinkRevealed: state.deepLinkRevealed || next.deepLinkRevealed,
      });
    } else {
      setState(next);
    }
  }

  // External surface visibility control (browser extension icon) still governs when provided.
  useEffect(() => {
    if (hiddenFromSurface === undefined) return;
    setState((current) => {
      const nextVisibility: CritiqsVisibility = hiddenFromSurface
        ? "hidden"
        : current.visibility === "hidden"
          ? "visible"
          : current.visibility;
      return nextVisibility === current.visibility ? current : { ...current, visibility: nextVisibility };
    });
  }, [hiddenFromSurface]);

  const projectDefault: StartupVisibility =
    serverProjectDefault ?? state.cachedProjectDefault ?? DEFAULT_STARTUP_VISIBILITY;

  const resolved = resolveStartupVisibility({
    hasDeepLink,
    personalPreference: state.preference,
    projectDefault,
    lastHidden: state.lastHidden,
  });

  const latestRef = useRef({
    scope,
    persistVisibilityToggle: resolved.persistVisibilityToggle,
    hasDeepLink,
    hiddenFromSurface,
  });
  latestRef.current = {
    scope,
    persistVisibilityToggle: resolved.persistVisibilityToggle,
    hasDeepLink,
    hiddenFromSurface,
  };

  // Cache the resolved project default whenever the server supplies one.
  // On the first authoritative server answer for this scope (cold visit or reload with stale cache after a
  // remote admin change), reconcile startup visibility once while the user hasn't interacted and no deep link
  // has revealed Critiqs during this session. When steady-state cache matches the server, `nextVisibility === current.visibility` (zero flash).
  useEffect(() => {
    if (serverProjectDefault === undefined) return;
    writeCachedStartupVisibility(scope, serverProjectDefault);
    setState((current) => {
      if (current.scope !== scope) return current;
      const shouldReconcileStartup =
        latestRef.current.hiddenFromSurface === undefined &&
        !current.receivedServerDefault &&
        !current.interacted &&
        !current.deepLinkRevealed &&
        !latestRef.current.hasDeepLink;
      const nextVisibility: CritiqsVisibility = shouldReconcileStartup
        ? resolveStartupVisibility({
            hasDeepLink: false,
            personalPreference: current.preference,
            projectDefault: serverProjectDefault,
            lastHidden: current.lastHidden,
          }).hidden
          ? "hidden"
          : "visible"
        : current.visibility;
      if (
        current.cachedProjectDefault === serverProjectDefault &&
        current.receivedServerDefault &&
        current.visibility === nextVisibility
      ) {
        return current;
      }
      return {
        ...current,
        cachedProjectDefault: serverProjectDefault,
        receivedServerDefault: true,
        visibility: nextVisibility,
      };
    });
  }, [scope, serverProjectDefault]);

  /** Toggles between visible and completely hidden (Cmd/Ctrl + `\`). Persists only under `"remember"`. */
  const toggleHidden = useCallback((nextHidden: boolean) => {
    const shouldPersist = latestRef.current.persistVisibilityToggle;
    setState((current) => ({
      ...current,
      visibility: nextHidden ? "hidden" : "visible",
      lastHidden: shouldPersist ? nextHidden : current.lastHidden,
      interacted: true,
    }));
    if (shouldPersist) {
      writeStoredHidden(latestRef.current.scope, nextHidden);
    }
  }, []);

  /** Updates visibility directly (e.g. `panel-only` transitions via Cmd/Ctrl + Shift + `\` or closing the panel). */
  const setVisibility = useCallback(
    (
      next: CritiqsVisibility | ((current: CritiqsVisibility) => CritiqsVisibility),
      options?: { interacted?: boolean },
    ) => {
      setState((current) => {
        const nextVisibility = typeof next === "function" ? next(current.visibility) : next;
        const nextInteracted = options?.interacted ? true : current.interacted;
        if (nextVisibility === current.visibility && nextInteracted === current.interacted) return current;
        return { ...current, visibility: nextVisibility, interacted: nextInteracted };
      });
    },
    [],
  );

  /** Reveals Critiqs for a shared comment deep link without overwriting persisted show/hide state. */
  const revealForDeepLink = useCallback(() => {
    setState((current) =>
      current.visibility === "hidden" || !current.deepLinkRevealed
        ? { ...current, visibility: current.visibility === "hidden" ? "visible" : current.visibility, deepLinkRevealed: true }
        : current,
    );
  }, []);

  /** Marks user interaction so a late server answer won't hide Critiqs mid-action. */
  const markInteracted = useCallback(() => {
    setState((current) => (current.interacted ? current : { ...current, interacted: true }));
  }, []);

  const setPreference = useCallback((next: VisibilityPreference) => {
    writeVisibilityPreference(latestRef.current.scope, next);
    setState((current) => ({ ...current, preference: next, interacted: true }));
  }, []);

  return {
    visibility: state.visibility,
    preference: state.preference,
    projectDefault,
    effectiveMode: resolved.effectiveMode,
    toggleHidden,
    setVisibility,
    revealForDeepLink,
    markInteracted,
    setPreference,
  };
}
