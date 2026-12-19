import { CheckIcon, CopyButton, CopyIcon, ExternalLinkIcon } from "@critiqs/workspace-ui";
import { useEffect, useState } from "react";
import type { DesktopAuthState } from "../../shared/types.ts";
import { formatCountdown } from "../format.ts";

export interface DeviceSignInViewProps {
  auth: DesktopAuthState;
  onStart(): void;
  onCancel(): void;
  onOpenApprovalUrl(url: string): void;
  onClose(): void;
}

/** Accessible device-flow sign-in dialog displaying the approval code, countdown, and fallback link. */
export function DeviceSignInView({
  auth,
  onStart,
  onCancel,
  onOpenApprovalUrl,
  onClose,
}: DeviceSignInViewProps) {
  const [now, setNow] = useState(() => Date.now());
  const expiresAt = auth.status === "awaiting-approval" ? auth.prompt.expiresAt : null;

  useEffect(() => {
    if (expiresAt === null) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="modal-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Sign in to Critiqs Cloud"
      >
        <div className="modal-header">
          <h2>Sign in to Critiqs Cloud</h2>
          <button type="button" className="icon-btn small" aria-label="Close" onClick={onClose}>
            <span aria-hidden="true">×</span>
          </button>
        </div>

        {auth.status === "signed-out" && (
          <div className="modal-body">
            <p className="modal-note">
              Sign in with your email in your browser. Critiqs Desktop requests a one-time code and stores your session
              using your operating system keychain.
            </p>
            {auth.error !== null && (
              <div className="modal-error" role="alert">
                {auth.error}
              </div>
            )}
            {!auth.encryptionAvailable && (
              <div className="modal-caution">
                OS keychain encryption is unavailable. Your sign-in session will be kept in memory only for this run.
              </div>
            )}
            <div className="modal-actions">
              <button type="button" className="btn small" onClick={onClose}>
                Close
              </button>
              <button type="button" className="btn primary small" onClick={onStart}>
                Start sign-in
              </button>
            </div>
          </div>
        )}

        {auth.status === "awaiting-approval" && (
          <div className="modal-body">
            <p className="modal-note">
              Enter this code on the approval page in your browser to connect Critiqs Desktop to your account.
            </p>
            <div className="device-code-card">
              <span className="device-code" data-testid="device-user-code">
                {auth.prompt.userCode}
              </span>
              <CopyButton
                text={auth.prompt.userCode}
                label="Copy code"
                copiedLabel="Copied"
                name="Copy sign-in code"
                className="btn small"
                shown
              >
                <CopyIcon />
                <CheckIcon />
              </CopyButton>
            </div>
            <div className="device-url">{auth.prompt.verificationUrl}</div>
            <div className="device-wait-row" aria-live="polite">
              <span className="spinner" aria-hidden="true" />
              <span>
                Waiting for browser approval · expires in {formatCountdown(auth.prompt.expiresAt - now)}
              </span>
            </div>
            {!auth.encryptionAvailable && (
              <div className="modal-caution">
                OS keychain encryption is unavailable. Your session will be kept in memory only for this run.
              </div>
            )}
            <div className="modal-actions split">
              <button type="button" className="btn small" onClick={onCancel}>
                Cancel
              </button>
              <button
                type="button"
                className="btn primary small"
                onClick={() => onOpenApprovalUrl(auth.prompt.verificationUrl)}
              >
                <ExternalLinkIcon />
                Open approval page
              </button>
            </div>
          </div>
        )}

        {auth.status === "signed-in" && (
          <div className="modal-body">
            <p className="modal-note">
              Signed in as <strong>{auth.reviewer.name || auth.reviewer.email}</strong>
              {auth.reviewer.name && auth.reviewer.email ? ` (${auth.reviewer.email})` : ""}.
            </p>
            {(!auth.encryptionAvailable || !auth.persisted) && (
              <div className="modal-caution">
                OS keychain encryption is unavailable. Your session is kept in memory only for this run.
              </div>
            )}
            <div className="modal-actions">
              <button type="button" className="btn primary small" onClick={onClose}>
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
