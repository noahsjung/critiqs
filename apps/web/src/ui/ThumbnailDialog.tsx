import { THUMBNAIL_RULES, type WorkspaceProject } from "@critiqs/core";
import { useEffect, useRef, useState } from "react";
import { failureMessage, useBackend } from "../backend.ts";
import { copy } from "../copy.ts";
import { Dialog, DialogHeader } from "../shared.ts";
import { ProjectThumbnail, useInertBehind } from "./Workspace.tsx";

// Change thumbnail, from a project's More menu, for its owners: the current
// picture, Upload image to use one of their own instead, and, while one is,
// Use automatic to go back to the panel's picture of the landing page.

/** The largest file the browser is asked to draw; it is scaled to a thumbnail of at most 500 KB before upload. */
const MAX_PICK_BYTES = 20 * 1024 * 1024;

/**
 * The project's thumbnail (`image`, the row's object URL, or null for its
 * letter), with Upload image (a PNG, JPEG, or WebP, scaled in the browser and
 * saved as custom) and, when the thumbnail is custom, Use automatic. Either
 * closes the dialog once saved; a failure says why, keeps it open, and keeps
 * focus in it. While one runs, both stay focusable but do nothing
 * (`aria-disabled`), so focus never drops out of the dialog. Closed meanwhile,
 * the dialog is gone: what the action does when it ends touches nothing, not
 * even a Change thumbnail opened since.
 */
export function ThumbnailDialog({ project, image, returnFocus, onClose }: { project: WorkspaceProject; image: string | null; returnFocus: HTMLElement | null; onClose: () => void }) {
  const backend = useBackend();
  const layer = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const uploadButton = useRef<HTMLButtonElement>(null);
  const resetButton = useRef<HTMLButtonElement>(null);
  // False once this dialog is closed, so an action it started can't close or change another.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const [busy, setBusy] = useState<"upload" | "reset" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useInertBehind(layer);
  const custom = project.thumbnail?.source === "custom";
  /**
   * Focus back on `control` unless it already rests on one of the dialog's
   * controls: after the browser's file picker it is outside the dialog, and a
   * click beside a busy button leaves it on the dialog itself.
   */
  const keepFocus = (control: HTMLElement | null) => {
    const root = layer.current?.getRootNode();
    const active = root instanceof ShadowRoot || root instanceof Document ? root.activeElement : null;
    const onControl = active !== null && layer.current?.contains(active) === true && active.matches("button, input, a[href]");
    if (!onControl) control?.focus();
  };
  const run = (kind: "upload" | "reset", work: () => Promise<void>, failed: string) => {
    setBusy(kind);
    setError(null);
    work().then(
      () => {
        if (open.current) onClose();
      },
      (failure: unknown) => {
        if (!open.current) return;
        setError(failureMessage(failure, failed));
        setBusy(null);
        keepFocus(kind === "upload" ? uploadButton.current : resetButton.current);
      },
    );
  };
  const pick = (file: File | undefined) => {
    // The same file chosen again after a failure is a new choice.
    if (picker.current !== null) picker.current.value = "";
    if (file === undefined) return;
    const refused = !THUMBNAIL_RULES.pickTypes.includes(file.type) ? copy.thumbnail.wrongType : file.size > MAX_PICK_BYTES ? copy.thumbnail.tooLarge : null;
    if (refused !== null) {
      setError(refused);
      return keepFocus(uploadButton.current);
    }
    run("upload", () => backend.chooseThumbnail(project._id, file), copy.thumbnail.uploadFailed);
  };
  return (
    <div ref={layer}>
      <Dialog label={copy.thumbnail.title} onClose={onClose} returnFocus={returnFocus}>
        <DialogHeader title={copy.thumbnail.title} onClose={onClose} />
        <div className="thumbnail-dialog">
          <span className="thumbnail-preview">
            <ProjectThumbnail name={project.name} image={image} label={copy.thumbnail.current(project.name)} />
          </span>
          <p className="thumbnail-lead">{custom ? copy.thumbnail.customLead : copy.thumbnail.autoLead}</p>
          <input ref={picker} type="file" accept={THUMBNAIL_RULES.pickTypes.join(",")} hidden onChange={(event) => pick(event.target.files?.[0])} />
          {error !== null && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="ds-actions">
            {custom && (
              <button
                ref={resetButton}
                type="button"
                className="btn"
                aria-disabled={busy !== null || undefined}
                aria-busy={busy === "reset" || undefined}
                onClick={() => busy === null && run("reset", () => backend.resetThumbnail(project._id), copy.thumbnail.resetFailed)}
              >
                {busy === "reset" ? copy.thumbnail.switching : copy.thumbnail.useAutomatic}
              </button>
            )}
            <button
              ref={uploadButton}
              type="button"
              className="btn primary"
              aria-disabled={busy !== null || undefined}
              aria-busy={busy === "upload" || undefined}
              onClick={() => busy === null && picker.current?.click()}
            >
              {busy === "upload" ? copy.thumbnail.uploading : copy.thumbnail.upload}
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
