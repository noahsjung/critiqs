import { PROJECT_RESTORE_WINDOW_MS, type ProjectInfo } from "@critiqs/core";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { failureMessage, useBackend } from "../backend.ts";
import { copy } from "../copy.ts";
import { Dialog, DialogHeader } from "../shared.ts";
import { useInertBehind } from "./Workspace.tsx";

const PENDING_TOAST_KEY = "critiqs:deleted-project-toast";

export interface PendingDeletedToast {
  projectId: string;
  name: string;
  purgeAfter: number;
}

/** Formats a local date with year, e.g. `Jan 6, 2027`. */
export function formatLocalDate(timestamp: number): string {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(timestamp);
}

/** Formats a local date without year for short row/toast lines, e.g. `Jan 6` (adds year when different from current year). */
export function formatShortDate(timestamp: number, now = Date.now()): string {
  const sameYear = new Date(timestamp).getFullYear() === new Date(now).getFullYear();
  return new Intl.DateTimeFormat("en-US", sameYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" }).format(timestamp);
}

/** Formats a local clock time, e.g. `4:00 PM`. */
export function formatLocalTime(timestamp: number): string {
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(timestamp);
}

/** Saves a delete toast across navigation back to `/projects` (silently ignored if storage is unavailable). */
export function stashDeletedToast(toast: PendingDeletedToast): void {
  try {
    sessionStorage.setItem(PENDING_TOAST_KEY, JSON.stringify(toast));
  } catch {
    // Storage unavailable in private browsing or locked-down contexts.
  }
}

/** Reads and removes any stashed delete toast when `/projects` loads. */
export function consumeDeletedToast(): PendingDeletedToast | null {
  try {
    const raw = sessionStorage.getItem(PENDING_TOAST_KEY);
    if (raw === null) return null;
    sessionStorage.removeItem(PENDING_TOAST_KEY);
    const parsed = JSON.parse(raw) as Partial<PendingDeletedToast>;
    if (typeof parsed.projectId === "string" && typeof parsed.name === "string" && typeof parsed.purgeAfter === "number") {
      return { projectId: parsed.projectId, name: parsed.name, purgeAfter: parsed.purgeAfter };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Confirmation dialog for soft-deleting a project (approved design spec D1–D4):
 * leads with the 30-day restore window, separates immediate vs. retained effects,
 * requires typing the project's name (ignoring leading/trailing spaces), preserves
 * typed text on error, and blocks dismissal while deleting.
 */
export function DeleteProjectDialog({
  project,
  returnFocus,
  onClose,
  onDeleted,
}: {
  project: Pick<ProjectInfo, "_id" | "name" | "organization">;
  returnFocus: HTMLElement | null;
  onClose: () => void;
  onDeleted?: (result: { deletedAt: number; purgeAfter: number }) => void;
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
  const restoreUntil = useMemo(() => formatLocalDate(Date.now() + PROJECT_RESTORE_WINDOW_MS), []);

  useEffect(() => {
    open.current = true;
    field.current?.focus();
    return () => {
      open.current = false;
    };
  }, []);

  useInertBehind(layer);

  const matches = typed.trim() === project.name.trim();
  const orgName = project.organization?.name ?? null;
  const title = copy.deleteProject.title(project.name);

  const submit = () => {
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    backend.deleteProject(project._id).then(
      (result) => {
        if (!open.current) return;
        onClose();
        onDeleted?.(result);
      },
      (failure: unknown) => {
        if (!open.current) return;
        setError(failureMessage(failure, copy.deleteProject.failed(project.name)));
        setBusy(false);
        field.current?.focus();
      },
    );
  };

  return (
    <div ref={layer}>
      <Dialog label={title} onClose={busy ? () => {} : onClose} returnFocus={returnFocus}>
        <DialogHeader title={title} onClose={busy ? () => {} : onClose} />
        <form
          className="delete-dialog"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <p className="delete-dialog-copy">
            {copy.deleteProject.summaryBeforeRecent}
            <strong>{copy.deleteProject.summaryRecent}</strong>
            {orgName === null ? copy.deleteProject.summaryNoOrg : copy.deleteProject.summaryWithOrg(orgName)}
            <strong>{restoreUntil}</strong>
            {copy.deleteProject.summaryAfterDate}
          </p>
          <div className="delete-dialog-group">
            <p className="delete-dialog-label">{copy.deleteProject.rightAwayHeading}</p>
            <ul className="delete-dialog-list">
              <li>{copy.deleteProject.rightAwayOpen}</li>
              <li>{copy.deleteProject.rightAwayLinks}</li>
              <li>{copy.deleteProject.rightAwayWidget}</li>
              {backend.selfHosted !== true && (
                <li>{orgName === null ? copy.deleteProject.rightAwaySlotNoOrg : copy.deleteProject.rightAwaySlot(orgName)}</li>
              )}
            </ul>
          </div>
          <div className="delete-dialog-group">
            <p className="delete-dialog-label">{copy.deleteProject.keptHeading}</p>
            <ul className="delete-dialog-list">
              <li>{copy.deleteProject.keptItems}</li>
              {backend.selfHosted !== true && <li>{copy.deleteProject.keptStorage}</li>}
            </ul>
          </div>
          <p className="note">{orgName === null ? copy.deleteProject.emailNoteNoOrg : copy.deleteProject.emailNote(orgName)}</p>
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
