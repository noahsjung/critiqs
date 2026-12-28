import type { LocalAiProviderId, LocalAiProviderStatus, PersonalAiSettingsView } from "@critiqs/core";
import { useEffect, useId, useRef, useState } from "react";
import { useLocalAi } from "../local-ai.tsx";
import { type SecretScreen, useSecretScreen } from "../secrets.ts";
import { errorMessage, useTransport } from "../transport.ts";
import { type ConnectionDraft, connectionDraftOf, connectionInput, managedOptions, keyName, OwnKeySetup, PlanCredits } from "./AiConnectionForm.tsx";
import { Dialog } from "./common.tsx";
import { DialogHeader, NavRow, Select, SettingRow, Switch, usePageFocus } from "./ds.tsx";
import { SecretScreenLine } from "./SecretScreenLine.tsx";

/** Your AI's own-key steps, as a secret screen. */
const KEY_SCREEN: SecretScreen = { kind: "your-ai-key" };

/**
 * The signed-in person's own AI: Critiqs AI on their own plan, which everyone
 * has until they choose otherwise, or their own API key, set up in steps.
 * Projects whose AI usage rule allows it use it for AI the person starts.
 * Each change saves at once. `modelLists`: the backend lists providers'
 * models, so an own key's models are picked from its list.
 *
 * The own-key steps take a key, so where the surface draws key screens
 * elsewhere (`SecretScreens`, the browser extension's window), they open
 * there and this dialog says so; `only: "key"` is that screen, drawn alone,
 * ending with `onDone`.
 *
 * Where the host can run the person's own AI subscriptions on their computer
 * (`CritiqsProps.localAi`), a Local AI section follows, kept on this device
 * only; `personalAi: false`, a backend without Your AI, shows that alone.
 */
export function YourAiDialog({
  onClose,
  notify,
  modelLists = false,
  personalAi = true,
  only,
  onDone,
}: {
  onClose: () => void;
  notify: (message: string) => void;
  modelLists?: boolean;
  /** The backend keeps each person's own AI settings; false shows only Local AI. */
  personalAi?: boolean;
  only?: "key";
  onDone?: (outcome: "saved" | "closed") => void;
}) {
  const transport = useTransport();
  const secret = useSecretScreen(() => notify("Your AI saved"));
  const state = transport.usePersonalAiSettings(personalAi);
  const usage = transport.usePersonalAiUsage(personalAi);
  const localAi = useLocalAi();
  const local = localAi.bridge !== null && only !== "key" ? <LocalAiSection notify={notify} /> : null;
  // What a save or Remove returned, shown until the settings are read again.
  const [returned, setReturned] = useState<{ view: PersonalAiSettingsView; over: PersonalAiSettingsView } | null>(null);
  const [page, setPage] = useState<"main" | "key">(only === "key" ? "key" : "main");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const keepButton = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  // The confirmation takes focus; Keep key gives it back to the row that asked.
  const asked = useRef(false);
  useEffect(() => {
    if (confirmRemove) keepButton.current?.focus();
    else if (asked.current) card.current?.querySelector<HTMLElement>(".ds-nav-row")?.focus();
    asked.current = confirmRemove;
  }, [confirmRemove]);
  // Back from setting up a key, the first setting takes focus.
  const mainRef = useRef<HTMLDivElement>(null);
  usePageFocus(mainRef, page);

  const body = (() => {
    if (state.status === "error") return <p className="error">{state.message}</p>;
    if (state.status === "loading") return <p className="note">Loading…</p>;
    const view = returned !== null && returned.over === state.data ? returned.view : state.data;
    const draft = personalDraftOf(view);
    const managed = view.deployment.managed;
    const models = view.deployment.managedModels ?? [];
    const own = view.mode === "own" && view.provider !== null;
    const plans = usage.status === "ready" ? usage.data : null;
    const show = (next: PersonalAiSettingsView) => setReturned({ view: next, over: state.data });
    /** Saves a change at once; false when the server refused it, with its reason shown. */
    const commit = async (next: ConnectionDraft): Promise<boolean> => {
      // One save at a time; controls stay enabled, so focus stays on them while it saves.
      if (busy) return false;
      setBusy(true);
      setError(null);
      try {
        const saved = await transport.savePersonalAiSettings(connectionInput(next, view, { withModels: modelLists }));
        show(saved);
        notify(saved.status.ready ? "Your AI saved" : `Your AI saved. ${saved.status.reason}`);
        return true;
      } catch (failure) {
        // Such as a plan without personal Critiqs AI: the server says why.
        setError(errorMessage(failure));
        return false;
      } finally {
        setBusy(false);
      }
    };
    /** Another page starts without the last page's error. The key's page opens where the surface draws key screens, if it does. */
    const go = (next: "main" | "key") => {
      setError(null);
      setConfirmRemove(false);
      if (next === "key" && secret !== null) return secret.open(KEY_SCREEN);
      if (next === "main" && only === "key") return onDone?.("closed");
      setPage(next);
    };
    const remove = async () => {
      setBusy(true);
      setError(null);
      try {
        show(await transport.removePersonalAiSettings());
        // Removed, the row that asked is gone; the dialog keeps focus instead.
        asked.current = false;
        setConfirmRemove(false);
        notify(managed ? "Your key was removed. Critiqs AI is back on." : "Your key was removed.");
        // The rows that held focus are gone; the dialog keeps it.
        card.current?.closest<HTMLElement>('[role="dialog"]')?.focus();
      } catch (failure) {
        setError(errorMessage(failure));
      } finally {
        setBusy(false);
      }
    };

    if (page === "key") {
      return (
        <OwnKeySetup
          view={view}
          draft={draft}
          busy={busy}
          error={error}
          clearError={() => setError(null)}
          loadModels={modelLists ? (request) => transport.listPersonalAiModels(request) : undefined}
          onExit={() => go("main")}
          onSave={(next) => void commit(next).then((ok) => ok && (only === "key" ? onDone?.("saved") : setPage("main")))}
        />
      );
    }

    const chosen = models.find((entry) => entry.id === draft.managedModel);
    // Saved settings that don't work, which saving the shown choice fixes.
    const fixable = view.saved && view.enabled && !view.status.ready && view.mode === "managed" && managed && chosen !== undefined;
    return (
      <div ref={mainRef} className="ds-page">
        <DialogHeader title="Your AI" onClose={onClose} />
        {view.saved && !view.enabled && (
          <div className="warning row between" role="status">
            <span>Your AI is off.</span>
            <button type="button" className="btn small" disabled={busy} onClick={() => void commit(draft)}>
              Turn on
            </button>
          </div>
        )}
        {view.saved && view.enabled && !view.status.ready && (
          <div className="warning row between" role="status">
            <span>{view.status.reason}</span>
            {fixable && (
              <button type="button" className="btn small" disabled={busy} onClick={() => void commit(draft)}>
                Use {chosen.label}
              </button>
            )}
          </div>
        )}
        {error !== null && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <SecretScreenLine secret={secret} onShow={() => secret?.open(KEY_SCREEN)} />
        {own ? (
          <div className="ds-group">
            <SettingRow label="Model">
              {(labelId) => (
                <Select
                  value={draft.model}
                  options={draft.models.map((model) => ({ value: model, label: model }))}
                  labelledBy={labelId}
                  onChange={(model) => void commit({ ...draft, model })}
                />
              )}
            </SettingRow>
            <NavRow label={keyName(view.provider!)} value={view.keyHint === null ? undefined : `····${view.keyHint}`} onClick={() => go("key")} />
          </div>
        ) : (
          managed && (
            <div className="ds-group">
              <SettingRow label="Model">
                {(labelId) =>
                  models.length > 1 ? (
                    <Select
                      value={draft.managedModel}
                      options={managedOptions(models)}
                      labelledBy={labelId}
                      onChange={(managedModel) => void commit({ ...draft, mode: "managed", managedModel })}
                    />
                  ) : (
                    <span aria-labelledby={labelId}>{models[0]?.label ?? "Critiqs AI"}</span>
                  )
                }
              </SettingRow>
              {plans !== null && <PlanCredits plan={plans.plan} rows={plans.rows} upgradeUrl={plans.upgradeUrl} organizationId={plans.organizationId} whose="person" />}
            </div>
          )
        )}
        <div ref={card} className="ds-group">
          {/* A divider only where two groups meet. */}
          {(own || managed) && <hr className="ds-divider" />}
          {!own ? (
            <NavRow label="Use your own API key" onClick={() => go("key")} />
          ) : confirmRemove ? (
            <div className="warning stacked" role="alert">
              <span>{managed ? "Remove your key and use Critiqs AI?" : "Remove your key?"}</span>
              <div className="row end">
                <button ref={keepButton} type="button" className="btn small" disabled={busy} onClick={() => setConfirmRemove(false)}>
                  Keep key
                </button>
                <button type="button" className="btn small danger solid" disabled={busy} onClick={() => void remove()}>
                  {busy ? "Removing…" : "Remove key"}
                </button>
              </div>
            </div>
          ) : (
            <NavRow label={managed ? "Use Critiqs AI instead" : "Remove key"} onClick={() => setConfirmRemove(true)} />
          )}
        </div>
        {local}
      </div>
    );
  })();

  return (
    <Dialog label="Your AI" onClose={onClose}>
      {!personalAi ? (
        <div className="ds-page">
          <DialogHeader title="Your AI" onClose={onClose} />
          {local}
        </div>
      ) : state.status === "ready" ? body : (
        <div className="ds-page">
          <DialogHeader title="Your AI" onClose={onClose} />
          {body}
          {local}
        </div>
      )}
    </Dialog>
  );
}

/** How a provider's readiness reads on its badge. */
function providerState(provider: LocalAiProviderStatus): { label: string; tone: "ready" | "sign-in" | "missing"; testable: boolean } {
  if (!provider.available) return { label: "Not installed", tone: "missing", testable: false };
  if (provider.ready) return { label: "Ready", tone: "ready", testable: true };
  if (/handoff only/i.test(provider.statusText)) return { label: "Handoff only", tone: "missing", testable: false };
  return { label: "Sign in needed", tone: "sign-in", testable: true };
}

/**
 * The person's own AI subscriptions on this computer: whether AI they start
 * runs there, which CLI and model, and what each CLI's state is, checked when
 * the dialog opens. Kept on this device only, never with Your AI's settings.
 */
function LocalAiSection({ notify }: { notify: (message: string) => void }) {
  const { bridge, detection, detecting, detectError, refresh, selection, updateSelection } = useLocalAi();
  const titleId = useId();
  const [tests, setTests] = useState<Partial<Record<LocalAiProviderId, { testing: true } | { ok: boolean; message: string }>>>({});
  // Checked each time the dialog opens: CLIs may have been installed or signed in since.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const providers = detection?.providers ?? [];
  const ready = providers.filter((provider) => provider.available && provider.ready);
  const chosen = providers.find((provider) => provider.id === selection.provider) ?? null;
  // The chosen CLI stays offered while it isn't ready, so the choice shows as it is.
  const offered = chosen !== null && !ready.includes(chosen) ? [...ready, chosen] : ready;
  const models = chosen?.models ?? [];
  const model = selection.model !== null && models.includes(selection.model) ? selection.model : (chosen?.defaultModel ?? models[0] ?? null);

  const turn = (enabled: boolean) => {
    const provider = enabled ? (chosen !== null && ready.includes(chosen) ? chosen : ready[0]) : chosen;
    updateSelection({ enabled, provider: provider?.id ?? null, model: provider?.id === selection.provider ? selection.model : null });
    notify(enabled ? `AI you start runs on ${provider?.label ?? "your computer"}` : "Local AI off");
  };
  const test = async (provider: LocalAiProviderStatus) => {
    if (bridge?.testProvider === undefined) return;
    setTests((current) => ({ ...current, [provider.id]: { testing: true } }));
    try {
      const result = await bridge.testProvider(provider.id, provider.id === selection.provider ? model : null);
      setTests((current) => ({ ...current, [provider.id]: { ok: result.ok, message: result.message } }));
    } catch (error) {
      setTests((current) => ({ ...current, [provider.id]: { ok: false, message: error instanceof Error && error.message !== "" ? error.message : "The test didn't finish." } }));
    }
  };

  return (
    <section className="ds-section local-ai" aria-labelledby={titleId}>
      <h4 className="ds-section-title" id={titleId}>
        Local AI (your subscription)
      </h4>
      {detection?.anthropicApiKeyOverride === true && (
        <div className="warning" role="status">
          ANTHROPIC_API_KEY is set in your environment. Claude Code will bill API credits instead of your Claude subscription until you unset it.
        </div>
      )}
      {detectError !== null && (
        <p className="error" role="alert">
          {detectError}
        </p>
      )}
      <div className="ds-group">
        <SettingRow label="Use for AI you start">
          {(labelId) => <Switch checked={selection.enabled} labelledBy={labelId} disabled={!selection.enabled && ready.length === 0} onChange={turn} />}
        </SettingRow>
        {selection.enabled && offered.length > 0 && (
          <SettingRow label="Runs on">
            {(labelId) => (
              <Select
                value={chosen?.id ?? ""}
                labelledBy={labelId}
                options={offered.map((provider) => ({ value: provider.id, label: provider.label, detail: provider.subtitle }))}
                onChange={(id) => {
                  const provider = offered.find((entry) => entry.id === id);
                  updateSelection({ enabled: true, provider: provider?.id ?? null, model: null });
                  notify(`AI you start runs on ${provider?.label ?? "your computer"}`);
                }}
              />
            )}
          </SettingRow>
        )}
        {selection.enabled && chosen !== null && models.length > 1 && model !== null && (
          <SettingRow label="Model">
            {(labelId) => (
              <Select
                value={model}
                labelledBy={labelId}
                options={models.map((entry) => ({ value: entry, label: entry }))}
                onChange={(next) => {
                  updateSelection({ ...selection, model: next });
                  notify("Local AI saved");
                }}
              />
            )}
          </SettingRow>
        )}
      </div>
      <div className="ds-group" aria-busy={detecting || undefined}>
        <div className="row between">
          <p className="ds-group-label">On this computer</p>
          <button type="button" className="btn small ghost" disabled={detecting} onClick={() => void refresh()}>
            {detecting ? "Checking…" : "Check again"}
          </button>
        </div>
        {detection === null && detecting && <p className="note">Checking this computer…</p>}
        {providers.map((provider) => {
          const state = providerState(provider);
          const result = tests[provider.id];
          return (
            <div key={provider.id} className="local-ai-provider">
              <div className="ds-row">
                <span className="ds-row-label stacked">
                  <span>{provider.label}</span>
                  <span className="note">{provider.subtitle}</span>
                </span>
                <span className="ds-row-control">
                  {provider.version !== null && <span className="note">{provider.version.startsWith("v") ? provider.version : `v${provider.version}`}</span>}
                  <span className={`badge ${state.tone}`} title={provider.statusText}>
                    {state.label}
                  </span>
                  {bridge?.testProvider !== undefined && state.testable && (
                    <button type="button" className="btn small" disabled={result !== undefined && "testing" in result} onClick={() => void test(provider)}>
                      {result !== undefined && "testing" in result ? "Testing…" : "Test"}
                    </button>
                  )}
                </span>
              </div>
              {provider.warning !== undefined && !(provider.id === "claude" && detection?.anthropicApiKeyOverride === true) && <p className="caution">{provider.warning}</p>}
              {result !== undefined && !("testing" in result) && (
                <p className={result.ok ? "success" : "error"} role="status">
                  {result.message}
                </p>
              )}
            </div>
          );
        })}
      </div>
      <p className="note">
        Runs the official apps you signed in to on this computer; your sign-ins never leave it. Projects that allow it use it for search, mockups, and ticket drafts you start, at no credit cost. Tag grouping still uses the project's AI, and servers without Local AI use Critiqs AI or your key.
      </p>
    </section>
  );
}

/**
 * The person's settings as a draft: always on, since turning their own AI off
 * is done by removing it. A connection saved off is turned on by saving this.
 */
function personalDraftOf(view: PersonalAiSettingsView): ConnectionDraft {
  return { ...connectionDraftOf(view), enabled: true };
}
