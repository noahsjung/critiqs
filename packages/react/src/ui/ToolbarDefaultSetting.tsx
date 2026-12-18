import { TOOLBAR_DEFAULT_LABELS, type ProjectInfo, type ToolbarDefault } from "@critiqs/core";
import { useId, useState } from "react";
import { errorMessage, useTransport } from "../transport.ts";
import { Select, type SelectOption } from "./ds.tsx";

const TOOLBAR_DEFAULT_OPTIONS: readonly SelectOption[] = [
  { value: "remember", label: TOOLBAR_DEFAULT_LABELS.remember, detail: "Each person's last toggle" },
  { value: "open", label: TOOLBAR_DEFAULT_LABELS.open, detail: "Expanded on every page load" },
  { value: "collapsed", label: TOOLBAR_DEFAULT_LABELS.collapsed, detail: "Collapsed pill on every page load" },
];

/**
 * Project-wide default floating toolbar startup state, restricted to project
 * owners (organization admins and the project's creator). Saves immediately on
 * change. Hidden when the backend doesn't report `toolbarDefault`.
 */
export function ToolbarDefaultSetting({
  project,
  supported,
  className = "review-address",
  notify,
}: {
  project: ProjectInfo;
  /** The backend's `/critiqs/config` reports `toolbarDefault: true`. */
  supported: boolean;
  className?: string;
  notify: (message: string) => void;
}) {
  const transport = useTransport();
  const [saving, setSaving] = useState<ToolbarDefault | null>(null);
  const [error, setError] = useState<string | null>(null);
  const labelId = useId();

  if (!supported || !project.isOwner || project.toolbarDefault === undefined) return null;
  const value = saving ?? project.toolbarDefault;

  const choose = async (next: ToolbarDefault) => {
    setSaving(next);
    setError(null);
    try {
      await transport.setToolbarDefault({ projectId: project._id, toolbarDefault: next });
      notify(`Default toolbar startup set to ${TOOLBAR_DEFAULT_LABELS[next]}`);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(null);
    }
  };

  return (
    <section className={`${className} toolbar-default-setting`} aria-label="Toolbar startup">
      <strong id={labelId}>Toolbar startup</strong>
      {error !== null && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <Select
        value={value}
        options={TOOLBAR_DEFAULT_OPTIONS}
        labelledBy={labelId}
        disabled={saving !== null}
        onChange={(next) => void choose(next as ToolbarDefault)}
      />
      <span className="note">Default for everyone on this project. People can override it for themselves in the toolbar menu.</span>
    </section>
  );
}
