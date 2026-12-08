import type { ProjectInfo } from "@critiqs/core";
import { useEffect, useId, useRef, useState } from "react";
import { failureMessage, useBackend } from "../backend.ts";
import { copy } from "../copy.ts";
import { Dialog, DialogHeader } from "../shared.ts";
import { useInertBehind } from "./Workspace.tsx";

/**
 * Confirmation dialog for soft-deleting a project: requires typing the exact
 * project name before enabling Delete project. Preserves typed text on error,
 * traps focus behind an inert background, and restores focus on close.
 */
export function DeleteProjectDialog({
  project,
  returnFocus,
  onClose,
  onDeleted,
}: {
  project: Pick<ProjectInfo, "_id" | "name">;
  returnFocus: HTMLElement | null;
  onClose: () => void;
  onDeleted?: () => void;
}) {
  const backend = useBackend();
  const layer = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const errorId = useId();
  const open = useRef(true);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    open.current = true;
    field.current?.focus();
    return () => {
      open.current = false;
    };
  }, []);

  useInertBehind(layer);

  const matches = typed === project.name;

  const submit = () => {
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    backend.deleteProject(project._id).then(
      () => {
        if (!open.current) return;
        onClose();
        onDeleted?.();
      },
      (failure: unknown) => {
        if (!open.current) return;
        setError(failureMessage(failure, copy.deleteProject.failed));
        setBusy(false);
        field.current?.focus();
      },
    );
  };

  return (
    <div ref={layer}>
      <Dialog label={copy.deleteProject.title} onClose={busy ? () => {} : onClose} returnFocus={returnFocus}>
        <DialogHeader title={copy.deleteProject.title} onClose={busy ? () => {} : onClose} />
        <form
          className="delete-dialog"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <p className="delete-dialog-copy">{copy.deleteProject.lead(project.name)}</p>
          <p className="note">{copy.deleteProject.effects}</p>
          <div className="delete-dialog-field">
            <label htmlFor={inputId}>
              {copy.deleteProject.confirmPrefix}
              <strong>{project.name}</strong>
              {copy.deleteProject.confirmSuffix}
            </label>
            <input
              ref={field}
              id={inputId}
              className="field"
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              readOnly={busy}
              aria-invalid={error !== null}
              aria-describedby={error !== null ? errorId : undefined}
              onChange={(event) => {
                setTyped(event.target.value);
                if (error !== null) setError(null);
              }}
            />
          </div>
          {error !== null && (
            <p className="error" id={errorId} role="alert">
              {error}
            </p>
          )}
          <div className="ds-actions">
            <button type="button" className="btn" disabled={busy} onClick={onClose}>
              {copy.deleteProject.cancel}
            </button>
            <button type="submit" className="btn danger solid" disabled={!matches || busy} aria-busy={busy || undefined}>
              {busy ? copy.deleteProject.deleting : copy.deleteProject.confirm}
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
