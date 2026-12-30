import type { OrganizationProjectInvite } from "@critiqs/core";
import { useRef, useState } from "react";
import { errorMessage, type ProjectInviteResendAnswer, useTransport } from "../transport.ts";
import { shortDate } from "./format.ts";

/** One invite's resend: under way, or how the last one ended. */
type Resend = { status: "sending" } | { status: "sent" | "failed"; message: string };

/** Each project invite's resend, by invite ID, and how to start one. */
export interface ProjectInviteResends {
  byInvite: Readonly<Record<string, Resend>>;
  resend: (invite: OrganizationProjectInvite) => void;
}

function resendMessage(address: string, email: ProjectInviteResendAnswer["email"]): string {
  switch (email) {
    case "sent":
      return `Invite sent again to ${address}`;
    case "pending":
      return `The invite email to ${address} is on its way`;
    case "not-sent":
      return `No email went out. ${address} can still join by signing in to Critiqs with that address`;
  }
}

/**
 * Resends project invites, and keeps how each one ended until it is resent
 * again. Call it above whatever comes and goes as the organization reloads, so
 * the outcome stays beside the invite.
 */
export function useProjectInviteResends(): ProjectInviteResends {
  const transport = useTransport();
  const [byInvite, setByInvite] = useState<Record<string, Resend>>({});
  const sending = useRef(new Set<string>());
  const show = (inviteId: string, resend: Resend) => setByInvite((current) => ({ ...current, [inviteId]: resend }));
  const resend = ({ _id, email }: OrganizationProjectInvite) => {
    if (sending.current.has(_id)) return;
    sending.current.add(_id);
    show(_id, { status: "sending" });
    transport
      .resendProjectInvite(_id)
      .then(
        (answer) => show(_id, { status: "sent", message: resendMessage(email, answer.email) }),
        (failure: unknown) => show(_id, { status: "failed", message: errorMessage(failure) }),
      )
      .finally(() => sending.current.delete(_id));
  };
  return { byInvite, resend };
}

/** When a project invite stops working, such as "expires Jan 6"; null from backends whose project invites don't expire. */
export function inviteExpiry({ expiresAt }: OrganizationProjectInvite): string | null {
  if (expiresAt === undefined) return null;
  return `${expiresAt <= Date.now() ? "expired" : "expires"} ${shortDate(expiresAt)}`;
}

/** Resends a project invite. Only a backend that says when the invite expires can, so there is no button without that. */
export function ResendInvite({ invite, resends }: { invite: OrganizationProjectInvite; resends: ProjectInviteResends }) {
  if (invite.expiresAt === undefined) return null;
  const sending = resends.byInvite[invite._id]?.status === "sending";
  return (
    <button
      type="button"
      className="btn small ghost"
      // Not `disabled`, which would drop keyboard focus from the row while it sends.
      aria-disabled={sending}
      aria-label={`${sending ? "Sending" : "Resend"} the invite to ${invite.email} for ${invite.projectName}`}
      onClick={() => resends.resend(invite)}
    >
      {sending ? "Sending…" : "Resend"}
    </button>
  );
}

/** How a project invite's last resend ended, under its row. */
export function ResendOutcome({ invite, resends }: { invite: OrganizationProjectInvite; resends: ProjectInviteResends }) {
  const last = resends.byInvite[invite._id];
  if (last === undefined || last.status === "sending") return null;
  return last.status === "failed" ? (
    <p className="error wraps" role="alert">
      {last.message}
    </p>
  ) : (
    <p className="note wraps" role="status">
      {last.message}
    </p>
  );
}
