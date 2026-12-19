import { addressToCheck, FolderIcon } from "@critiqs/workspace-ui";
import { type FormEvent, useState } from "react";
import type { CreateLocalProjectInput } from "../../shared/types.ts";

export interface LocalProjectDialogProps {
  onPickFolder(): Promise<string | null>;
  onCreate(input: CreateLocalProjectInput): Promise<void>;
  onClose(): void;
}

/** Modal dialog for creating an offline Local SQLite project. */
export function LocalProjectDialog({ onPickFolder, onCreate, onClose }: LocalProjectDialogProps) {
  const [name, setName] = useState("");
  const [previewUrl, setPreviewUrl] = useState("");
  const [localFolderPath, setLocalFolderPath] = useState("");
  const [devCommand, setDevCommand] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName === "") {
      setError("Enter a project name.");
      return;
    }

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
      await onCreate({
        name: trimmedName,
        previewUrl: normalizedUrl,
        localFolderPath: localFolderPath.trim() || null,
        devCommand: devCommand.trim() || null,
      });
      onClose();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create local project.");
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
      <div className="modal-sheet" role="dialog" aria-modal="true" aria-label="New local project">
        <div className="modal-header">
          <h2>New local project</h2>
          <button type="button" className="icon-btn small" aria-label="Close" disabled={saving} onClick={onClose}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <form className="modal-body" onSubmit={handleSubmit} noValidate>
          {error !== null && (
            <div className="modal-error" role="alert">
              {error}
            </div>
          )}
          <div className="modal-field">
            <label htmlFor="local-project-name">Project name</label>
            <input
              id="local-project-name"
              type="text"
              className="field"
              placeholder="Marketing site"
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              autoFocus
            />
          </div>
          <div className="modal-field">
            <label htmlFor="local-project-url">Preview URL (optional)</label>
            <input
              id="local-project-url"
              type="text"
              className="field"
              placeholder="http://localhost:5173"
              value={previewUrl}
              onChange={(event) => setPreviewUrl(event.currentTarget.value)}
            />
          </div>
          <div className="modal-field">
            <label htmlFor="local-project-folder">Local folder (optional)</label>
            <div className="modal-field-row">
              <input
                id="local-project-folder"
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
            <label htmlFor="local-project-cmd">Dev command (optional)</label>
            <input
              id="local-project-cmd"
              type="text"
              className="field"
              placeholder="bun run dev"
              value={devCommand}
              onChange={(event) => setDevCommand(event.currentTarget.value)}
            />
          </div>
          <div className="modal-actions">
            <button type="button" className="btn small" disabled={saving} onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn primary small" disabled={saving}>
              {saving ? "Creating…" : "Create project"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
