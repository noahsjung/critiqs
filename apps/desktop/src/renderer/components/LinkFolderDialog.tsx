import { addressToCheck, FolderIcon } from "@critiqs/workspace-ui";
import { type FormEvent, useState } from "react";
import type { ProjectFramework, UnifiedProject, UpsertProjectLinkInput } from "../../shared/types.ts";
import { FRAMEWORK_OPTIONS } from "../format.ts";

export interface LinkFolderDialogProps {
  project: UnifiedProject;
  onPickFolder(): Promise<string | null>;
  onSave(input: UpsertProjectLinkInput): Promise<void>;
  onRemove(projectId: string): Promise<void>;
  onClose(): void;
}

/** Modal dialog for associating a local checkout, preview URL, dev command, and framework with a project. */
export function LinkFolderDialog({
  project,
  onPickFolder,
  onSave,
  onRemove,
  onClose,
}: LinkFolderDialogProps) {
  const [localFolderPath, setLocalFolderPath] = useState(project.localFolderPath ?? "");
  const [previewUrl, setPreviewUrl] = useState(project.previewUrl ?? "");
  const [devCommand, setDevCommand] = useState(project.devCommand ?? "");
  const [framework, setFramework] = useState<ProjectFramework>(project.framework);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const hasExistingLink =
    project.localFolderPath !== null || project.previewUrl !== null || project.devCommand !== null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedUrl = previewUrl.trim();
    let normalizedUrl: string | null = null;
    if (trimmedUrl !== "") {
      const parsed = addressToCheck(trimmedUrl);
      if (parsed === null) {
        setError("Enter a valid http:// or https:// preview URL.");
        return;
      }
      normalizedUrl = parsed.href;
    }

    setError(null);
    setSaving(true);
    try {
      await onSave({
        projectId: project.id,
        localFolderPath: localFolderPath.trim() || null,
        previewUrl: normalizedUrl,
        devCommand: devCommand.trim() || null,
        framework,
      });
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save folder link.");
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    setError(null);
    setSaving(true);
    try {
      await onRemove(project.id);
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not remove folder link.");
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div className="modal-sheet" role="dialog" aria-modal="true" aria-label={`Link folder for ${project.name}`}>
        <div className="modal-header">
          <h2>Link folder</h2>
          <button type="button" className="icon-btn small" aria-label="Close" disabled={saving} onClick={onClose}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <form className="modal-body" onSubmit={handleSubmit} noValidate>
          <p className="modal-note">
            Connect <strong>{project.name}</strong> to a local repository so Critiqs can remember its preview URL and
            dev command.
          </p>
          {error !== null && (
            <div className="modal-error" role="alert">
              {error}
            </div>
          )}
          <div className="modal-field">
            <label htmlFor="link-folder-path">Local folder</label>
            <div className="modal-field-row">
              <input
                id="link-folder-path"
                type="text"
                className="field"
                placeholder="/path/to/app"
                value={localFolderPath}
                onChange={(event) => setLocalFolderPath(event.currentTarget.value)}
              />
              <button
                type="button"
                className="btn small"
                onClick={() => {
                  void onPickFolder().then((picked) => {
                    if (picked !== null) setLocalFolderPath(picked);
                  });
                }}
              >
                <FolderIcon />
                Choose folder…
              </button>
            </div>
          </div>
          <div className="modal-field">
            <label htmlFor="link-preview-url">Preview URL</label>
            <input
              id="link-preview-url"
              type="text"
              className="field"
              placeholder="http://localhost:5173"
              value={previewUrl}
              onChange={(event) => setPreviewUrl(event.currentTarget.value)}
            />
          </div>
          <div className="modal-field">
            <label htmlFor="link-dev-command">Dev command</label>
            <input
              id="link-dev-command"
              type="text"
              className="field"
              placeholder="bun run dev"
              value={devCommand}
              onChange={(event) => setDevCommand(event.currentTarget.value)}
            />
          </div>
          <div className="modal-field">
            <label htmlFor="link-framework">Framework</label>
            <select
              id="link-framework"
              className="modal-select"
              value={framework}
              onChange={(event) => setFramework(event.currentTarget.value as ProjectFramework)}
            >
              {FRAMEWORK_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div className={`modal-actions${hasExistingLink ? " split" : ""}`}>
            {hasExistingLink && (
              <button type="button" className="btn danger small" disabled={saving} onClick={() => void handleRemove()}>
                Remove link
              </button>
            )}
            <div style={{ display: "inline-flex", gap: 8 }}>
              <button type="button" className="btn small" disabled={saving} onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn primary small" disabled={saving}>
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
