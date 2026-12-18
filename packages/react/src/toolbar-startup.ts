import {
  DEFAULT_TOOLBAR_DEFAULT,
  DEFAULT_TOOLBAR_PREFERENCE,
  parseToolbarDefault,
  parseToolbarPreference,
  resolveToolbarStartup,
  TOOLBAR_DEFAULT_LABELS,
  type ToolbarDefault,
  type ToolbarPreference,
} from "@critiqs/core";
import { useCallback, useEffect, useRef, useState } from "react";

/** Existing localStorage key for the user's last collapsed/open toggle (kept for backwards compatibility). */
export const TOOLBAR_COLLAPSED_KEY = "critiqs:toolbar-collapsed";

/** Per-project personal override key in localStorage. */
export function toolbarPreferenceKey(scope: string): string {
  return `critiqs:toolbar-startup-pref:${scope}`;
}

/** Per-project cached project-wide default key in localStorage (prevents startup flicker on repeat loads). */
export function toolbarProjectDefaultKey(scope: string): string {
  return `critiqs:toolbar-project-default:${scope}`;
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

export function readStoredCollapsed(): boolean {
  const parsed = readJson(TOOLBAR_COLLAPSED_KEY);
  return typeof parsed === "boolean" ? parsed : false;
}

export function writeStoredCollapsed(collapsed: boolean): void {
  writeJson(TOOLBAR_COLLAPSED_KEY, collapsed);
}

export function readToolbarPreference(scope: string): ToolbarPreference {
  return parseToolbarPreference(readJson(toolbarPreferenceKey(scope)));
}

export function writeToolbarPreference(scope: string, pref: ToolbarPreference): void {
  writeJson(toolbarPreferenceKey(scope), pref);
}

export function readCachedToolbarDefault(scope: string): ToolbarDefault | undefined {
  return parseToolbarDefault(readJson(toolbarProjectDefaultKey(scope)));
}

export function writeCachedToolbarDefault(scope: string, value: ToolbarDefault): void {
  writeJson(toolbarProjectDefaultKey(scope), value);
}

/** Short summary shown beside "Toolbar startup" in the account menu. */
export function toolbarPreferenceSummary(pref: ToolbarPreference): string {
  switch (pref) {
    case "follow":
      return "Project default";
    case "remember":
      return "Remember";
    case "open":
      return "Always open";
    case "collapsed":
      return "Always closed";
  }
}

/** Plain-English label for each personal override choice, with the active project default in parentheses. */
export function toolbarPreferenceLabel(pref: ToolbarPreference, projectDefault: ToolbarDefault): string {
  switch (pref) {
    case "follow":
      return `Follow project default (${TOOLBAR_DEFAULT_LABELS[projectDefault]})`;
    case "remember":
      return "Remember my last state";
    case "open":
      return "Always start open";
    case "collapsed":
      return "Always start closed";
  }
}

/** Confirmation toast shown after the user picks a personal toolbar-startup preference. */
export function toolbarPreferenceToast(pref: ToolbarPreference, projectDefault: ToolbarDefault): string {
  switch (pref) {
    case "follow":
      return `Following project default (${TOOLBAR_DEFAULT_LABELS[projectDefault]})`;
    case "remember":
      return "Toolbar will remember your last state";
    case "open":
      return "Toolbar will always start open for you";
    case "collapsed":
      return "Toolbar will always start closed for you";
  }
}

interface StartupState {
  scope: string;
  collapsed: boolean;
  preference: ToolbarPreference;
  cachedProjectDefault: ToolbarDefault | undefined;
  /** True once the user explicitly collapsed/expanded or pressed C/M during this session. */
  interacted: boolean;
  /** True when the initial paint already had a known project default (from server prop or localStorage cache). */
  hadInitialProjectDefault: boolean;
}

function initStartupState(
  scope: string,
  serverProjectDefault: ToolbarDefault | undefined,
  hasDeepLink: boolean,
  fallbackPrefScope?: string,
): StartupState {
  const cachedProjectDefault = readCachedToolbarDefault(scope);
  const directPref = readJson(toolbarPreferenceKey(scope));
  const preference =
    directPref !== undefined
      ? parseToolbarPreference(directPref)
      : fallbackPrefScope !== undefined
        ? readToolbarPreference(fallbackPrefScope)
        : DEFAULT_TOOLBAR_PREFERENCE;
  const effectiveProjectDefault = serverProjectDefault ?? cachedProjectDefault ?? DEFAULT_TOOLBAR_DEFAULT;
  const resolved = resolveToolbarStartup({
    hasDeepLink,
    personalPreference: preference,
    projectDefault: effectiveProjectDefault,
    lastCollapsed: readStoredCollapsed(),
  });
  return {
    scope,
    collapsed: resolved.collapsed,
    preference,
    cachedProjectDefault: serverProjectDefault ?? cachedProjectDefault,
    interacted: false,
    hadInitialProjectDefault: serverProjectDefault !== undefined || cachedProjectDefault !== undefined,
  };
}

/**
 * Manages the two-layer floating toolbar startup state for a project:
 * - Synchronously initializes from localStorage cache + personal override so repeat loads have zero flicker.
 * - Caches resolved project defaults per project in localStorage.
 * - Enforces deep-link precedence, personal override precedence, and session-only toggles under fixed defaults.
 */
export function useToolbarStartup({
  scope,
  fallbackPrefScope,
  serverProjectDefault,
  hasDeepLink,
  sidebarOpen,
}: {
  scope: string;
  /** Optional anonymous scope (e.g. a review link before sign-in) whose personal choice carries over once projectId is known. */
  fallbackPrefScope?: string;
  /** Authoritative project default from backend (`project.toolbarDefault`, public `/critiqs/health`, or `reviewLinks:open`). */
  serverProjectDefault: ToolbarDefault | undefined;
  hasDeepLink: boolean;
  sidebarOpen: boolean;
}) {
  const [state, setState] = useState<StartupState>(() =>
    initStartupState(scope, serverProjectDefault, hasDeepLink, fallbackPrefScope),
  );

  // Switch scope cleanly (e.g. changing projects in Setup or signing in on a review link).
  if (state.scope !== scope) {
    setState(initStartupState(scope, serverProjectDefault, hasDeepLink, fallbackPrefScope));
  }

  const projectDefault: ToolbarDefault =
    serverProjectDefault ?? state.cachedProjectDefault ?? DEFAULT_TOOLBAR_DEFAULT;

  const resolved = resolveToolbarStartup({
    hasDeepLink,
    personalPreference: state.preference,
    projectDefault,
    lastCollapsed: readStoredCollapsed(),
  });

  const latestRef = useRef({ scope, persistCollapseToggle: resolved.persistCollapseToggle, sidebarOpen, hasDeepLink });
  latestRef.current = { scope, persistCollapseToggle: resolved.persistCollapseToggle, sidebarOpen, hasDeepLink };

  // Persist the resolved project default to localStorage whenever the server supplies one,
  // and on a brand-new cold visit (no cached value at mount, no user interaction, sidebar closed,
  // no deep link), reconcile startup state once so first-time visitors see the project default too.
  useEffect(() => {
    if (serverProjectDefault === undefined) return;
    writeCachedToolbarDefault(scope, serverProjectDefault);
    setState((current) => {
      if (current.scope !== scope) return current;
      const shouldReconcileColdLoad =
        !current.hadInitialProjectDefault &&
        !current.interacted &&
        !latestRef.current.hasDeepLink &&
        !latestRef.current.sidebarOpen;
      const nextCollapsed = shouldReconcileColdLoad
        ? resolveToolbarStartup({
            hasDeepLink: false,
            personalPreference: current.preference,
            projectDefault: serverProjectDefault,
            lastCollapsed: readStoredCollapsed(),
          }).collapsed
        : current.collapsed;
      if (
        current.cachedProjectDefault === serverProjectDefault &&
        current.hadInitialProjectDefault &&
        current.collapsed === nextCollapsed
      ) {
        return current;
      }
      return {
        ...current,
        cachedProjectDefault: serverProjectDefault,
        hadInitialProjectDefault: true,
        collapsed: nextCollapsed,
      };
    });
  }, [scope, serverProjectDefault]);

  const setCollapsed = useCallback((next: boolean) => {
    setState((current) => ({ ...current, collapsed: next, interacted: true }));
    if (latestRef.current.persistCollapseToggle) {
      writeStoredCollapsed(next);
    }
  }, []);

  /** Auto-expands the toolbar for deep links (`persist: false`) or `C`/`M` shortcuts (`persist: true`). */
  const expand = useCallback(({ persist = false }: { persist?: boolean } = {}) => {
    setState((current) => (current.collapsed ? { ...current, collapsed: false, interacted: persist ? true : current.interacted } : current));
    if (persist && latestRef.current.persistCollapseToggle) {
      writeStoredCollapsed(false);
    }
  }, []);

  const setPreference = useCallback((next: ToolbarPreference) => {
    writeToolbarPreference(latestRef.current.scope, next);
    setState((current) => ({ ...current, preference: next, interacted: true }));
  }, []);

  return {
    collapsed: state.collapsed,
    preference: state.preference,
    projectDefault,
    effectiveMode: resolved.effectiveMode,
    setCollapsed,
    expand,
    setPreference,
  };
}
