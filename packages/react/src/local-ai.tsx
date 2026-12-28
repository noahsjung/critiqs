import { isValidLocalAiModel, type CritiqsLocalAiBridge, type LocalAiDetectionResult, type LocalAiProviderId, type LocalAiProviderStatus, type LocalAiSelection } from "@critiqs/core";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

// A person's own AI subscriptions, run by the unmodified CLIs on their
// computer through a bridge the host gives Critiqs (`CritiqsProps.localAi`),
// such as Critiqs Desktop. Which one to use is kept on this device only: in
// this browser and, where the bridge keeps it, by the bridge. It is never
// sent to a Critiqs server, so no sign-in or token of the CLI ever leaves
// the computer.

/** Where the choice is kept in this browser. */
const STORAGE_KEY = "critiqs:local-ai";

const OFF: LocalAiSelection = { enabled: false, provider: null, model: null };

const PROVIDERS: readonly LocalAiProviderId[] = ["claude", "codex", "agy", "gemini"];

/** A stored or bridged choice, checked: anything unexpected reads as off. */
function parseSelection(value: unknown): LocalAiSelection | null {
  if (typeof value !== "object" || value === null) return null;
  const { enabled, provider, model } = value as Record<string, unknown>;
  if (typeof enabled !== "boolean") return null;
  const id = PROVIDERS.find((known) => known === provider) ?? null;
  return { enabled, provider: id, model: id !== null && isValidLocalAiModel(model) ? model : null };
}

function readStored(): LocalAiSelection {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw === null ? OFF : (parseSelection(JSON.parse(raw)) ?? OFF);
  } catch {
    return OFF;
  }
}

function writeStored(selection: LocalAiSelection) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(selection));
  } catch {
    // Storage may be unavailable; the choice still applies to this page.
  }
}

interface LocalAiState {
  /** The host's bridge, or null where there is none, as in a plain browser. */
  bridge: CritiqsLocalAiBridge | null;
  /** What the last check found on this computer; null before one finished. */
  detection: LocalAiDetectionResult | null;
  detecting: boolean;
  /** Why the last check failed, or null. */
  detectError: string | null;
  /** Checks again which CLIs are installed and signed in. */
  refresh(): Promise<void>;
  selection: LocalAiSelection;
  /** The chosen CLI when Local AI is on and it is installed and ready; null otherwise. */
  activeProvider: LocalAiProviderStatus | null;
  /** Keeps a new choice on this device only. */
  updateSelection(next: LocalAiSelection): void;
  /** Whether requests should run on this computer, where the backend serves Local AI steps. */
  canUseLocalAi(backendHasLocalAi: boolean): boolean;
}

const NO_BRIDGE: LocalAiState = {
  bridge: null,
  detection: null,
  detecting: false,
  detectError: null,
  refresh: async () => undefined,
  selection: OFF,
  activeProvider: null,
  updateSelection: () => undefined,
  canUseLocalAi: () => false,
};

const LocalAiContext = createContext<LocalAiState>(NO_BRIDGE);

export function useLocalAi(): LocalAiState {
  return useContext(LocalAiContext);
}

/** What a request needs to run on this computer: the bridge, the CLI, and its model. */
export interface LocalRunner {
  bridge: CritiqsLocalAiBridge;
  provider: LocalAiProviderStatus;
  /** The chosen model, or null for the CLI's default. */
  model: string | null;
}

/** The runner for requests the person starts, or null when they go to Critiqs's servers as before. `available`: the backend serves the Local AI steps they need. */
export function useLocalRunner(available: boolean): LocalRunner | null {
  const state = useLocalAi();
  if (!state.canUseLocalAi(available) || state.bridge === null || state.activeProvider === null) return null;
  const provider = state.activeProvider;
  const model = state.selection.model !== null && (provider.models === undefined || provider.models.includes(state.selection.model)) ? state.selection.model : (provider.defaultModel ?? null);
  return { bridge: state.bridge, provider, model };
}

/** A provider's name as requests it ran show it, such as "Claude (local)". */
export function localLabel(provider: Pick<LocalAiProviderStatus, "label">): string {
  return `${provider.label} (local)`;
}

export function LocalAiProvider({ bridge, children }: { bridge: CritiqsLocalAiBridge | undefined; children: ReactNode }) {
  if (bridge === undefined) return children;
  return <BridgedLocalAi bridge={bridge}>{children}</BridgedLocalAi>;
}

function BridgedLocalAi({ bridge, children }: { bridge: CritiqsLocalAiBridge; children: ReactNode }) {
  const [selection, setSelection] = useState<LocalAiSelection>(readStored);
  const [detection, setDetection] = useState<LocalAiDetectionResult | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const mounted = useRef(true);
  const latest = useRef(0);
  /** The person changed the choice here, so the bridge's stored one, still loading, must not replace it. */
  const chosen = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    setDetecting(true);
    setDetectError(null);
    try {
      const found = await bridge.detectProviders();
      if (mounted.current && request === latest.current) setDetection(found);
    } catch (error) {
      if (mounted.current && request === latest.current) setDetectError(error instanceof Error && error.message !== "" ? error.message : "Couldn't check this computer's AI apps.");
    } finally {
      if (mounted.current && request === latest.current) setDetecting(false);
    }
  }, [bridge]);

  // The bridge's own stored choice, where it keeps one, wins over this browser's.
  useEffect(() => {
    if (bridge.getSelection === undefined) return;
    let cancelled = false;
    Promise.resolve()
      .then(() => bridge.getSelection!())
      .then((stored) => {
        const parsed = parseSelection(stored);
        if (cancelled || parsed === null || chosen.current) return;
        setSelection(parsed);
        writeStored(parsed);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  // With Local AI on, what's installed is checked at once, so requests can use it.
  const enabled = selection.enabled;
  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  const updateSelection = useCallback(
    (next: LocalAiSelection) => {
      chosen.current = true;
      setSelection(next);
      writeStored(next);
      Promise.resolve()
        .then(() => bridge.setSelection?.(next))
        .catch(() => undefined);
    },
    [bridge],
  );

  const value = useMemo<LocalAiState>(() => {
    const status = selection.enabled && selection.provider !== null ? detection?.providers.find((provider) => provider.id === selection.provider) : undefined;
    const activeProvider = status !== undefined && status.available && status.ready ? status : null;
    return {
      bridge,
      detection,
      detecting,
      detectError,
      refresh,
      selection,
      activeProvider,
      updateSelection,
      canUseLocalAi: (backendHasLocalAi) => backendHasLocalAi && activeProvider !== null,
    };
  }, [bridge, detection, detecting, detectError, refresh, selection, updateSelection]);

  return <LocalAiContext.Provider value={value}>{children}</LocalAiContext.Provider>;
}
