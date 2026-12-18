import { STARTUP_VISIBILITY_LABELS, type ProjectInfo, type StartupVisibility } from "@critiqs/core";
import { useEffect, useId, useRef, useState } from "react";
import { errorMessage, useTransport } from "../transport.ts";
import { Select, type SelectOption } from "./ds.tsx";

const STARTUP_VISIBILITY_OPTIONS: readonly SelectOption[] = [
  { value: "remember", label: STARTUP_VISIBILITY_LABELS.remember, detail: "Each person's last show/hide state" },
  { value: "visible", label: STARTUP_VISIBILITY_LABELS.visible, detail: "Shown on every page load" },
  { value: "hidden", label: STARTUP_VISIBILITY_LABELS.hidden, detail: "Nothing shown until ⌘\\ or Ctrl+\\" },
];

/**
 * Project-wide default visibility setting (`"remember"`, `"visible"`, or `"hidden"`).
 * Shown only to project owners when the backend advertises `startupVisibility: true`.
 */
export function StartupVisibilitySetting({
  project,
  supported,
  notify,
}: {
  project: ProjectInfo;
  supported: boolean;
  notify: (message: string) => void;
}) {
  const transport = useTransport();
  const labelId = useId();
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);
  const [saving, setSaving] = useState<StartupVisibility | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!supported || !project.isOwner || project.startupVisibility === undefined) return null;

  const value = saving ?? project.startupVisibility;
  const choose = async (next: StartupVisibility) => {
    setSaving(next);
    setError(null);
    try {
      await transport.setStartupVisibility({ projectId: project._id, startupVisibility: next });
      notify(`Startup visibility set to ${STARTUP_VISIBILITY_LABELS[next]}`);
    } catch (failure) {
      if (mounted.current) setError(errorMessage(failure));
    } finally {
      if (mounted.current) setSaving(null);
    }
  };

  return (
    <section className="setup-section startup-visibility-setting" aria-label="Startup visibility">
      <h3 className="setup-heading" id={labelId}>
        Startup visibility
      </h3>
      {error !== null && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <Select
        value={value}
        options={STARTUP_VISIBILITY_OPTIONS}
        labelledBy={labelId}
        disabled={saving !== null}
        onChange={(next) => void choose(next as StartupVisibility)}
      />
      <p className="note">
        Whether Critiqs starts visible or completely hidden on this project. Press ⌘\ (Ctrl+\) anytime to show or hide
        it. People can override this for themselves in the toolbar menu.
      </p>
    </section>
  );
}
