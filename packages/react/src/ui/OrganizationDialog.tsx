import type { OrganizationDetails, OrganizationMember, OrganizationRole, OrganizationSsoState } from "@critiqs/core";
import { Fragment, type ReactNode, type RefObject, useContext, useEffect, useRef, useState } from "react";
import { errorMessage, type InviteAnswer, type SsoTransport, useTransport } from "../transport.ts";
import { OpenBillingContext, UpgradeButton } from "./BillingDialog.tsx";
import { Avatar, copyText, Dialog } from "./common.tsx";
import { Confirm, DialogHeader, NavRow, Select, SettingRow, Switch, usePageFocus } from "./ds.tsx";

type Page = { kind: "list" } | { kind: "organization" } | { kind: "name" } | { kind: "invite" } | { kind: "member"; userId: string } | { kind: "sso" };

const ROLES: { value: OrganizationRole; label: string }[] = [
  { value: "member", label: "Member" },
  { value: "admin", label: "Admin" },
];
const roleLabel = (role: OrganizationRole) => (role === "admin" ? "Admin" : "Member");

/** What an admin did on the Organization page, so each shows its own failure beside it. */
type Action = "name" | "invite" | "role" | "remove" | "leave" | "withdraw" | "sso" | "portal";

/**
 * What an invite did, as the toast here and the project panel's message say
 * it: sent only once the mail service accepted the
 * email; joining by signing in when none went out; and just invited while
 * delivery is still to come or unknown.
 */
export function inviteToast(address: string, result: InviteAnswer): string {
  if (result.status === "member") return `${address} is already a member`;
  if (result.status === "pending") return `${address} is already invited`;
  if (result.email === "sent") return `Invite sent to ${address}`;
  if (result.email === "not-sent") return `${address} is invited and joins by signing in to Critiqs with that address`;
  return `Invited ${address}`;
}

/**
 * The reviewer's organization: its name, members and their roles, and, for
 * its admins, inviting people by email, pending invites, and changing or
 * removing members. Members see it read-only. Someone in several
 * organizations picks one first. `projectId` links invite emails to the
 * prototype the admin is in. Where the backend offers enterprise SSO, admins
 * also manage it here.
 */
export function OrganizationDialog({
  projectOrganizationId,
  projectId,
  onClose,
  notify,
}: {
  /** The open project's organization, shown first when the reviewer belongs to it. */
  projectOrganizationId: string | null;
  projectId: string | null;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const transport = useTransport();
  const mine = transport.useMyOrganizations(true);
  const [chosen, setChosen] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ organizationId: string; page: Page } | null>(null);
  const list = mine.status === "ready" ? mine.data : [];
  const several = list.length > 1;
  const organizationId = list.find((organization) => organization.id === chosen)?.id ?? (several ? null : (list[0]?.id ?? null));
  const details = transport.useOrganization(organizationId);
  const shown: Page = organizationId === null ? { kind: "list" } : opened?.organizationId === organizationId ? opened.page : { kind: "organization" };
  // Counts the pages the reviewer moved between, here and in OrganizationPages, and the dialog closing:
  // an action that ends after either reports nothing and moves nowhere.
  const visit = useRef(0);
  useEffect(
    () => () => {
      visit.current++;
    },
    [],
  );
  const backToList = () => {
    visit.current++;
    setChosen(null);
    setOpened(null);
  };
  const ref = useRef<HTMLDivElement>(null);
  usePageFocus(ref, shown.kind === "member" ? `member:${shown.userId}` : shown.kind);

  const body = (() => {
    if (mine.status === "error") return <p className="error">{mine.message}</p>;
    if (mine.status === "loading") return <p className="note">Loading…</p>;
    if (list.length === 0) return <p className="note">You aren't in an organization yet. Setting up a project creates one, and invites from others appear here once you accept them by signing in.</p>;
    if (shown.kind === "list") {
      const first = list.find((organization) => organization.id === projectOrganizationId);
      const ordered = first === undefined ? list : [first, ...list.filter((organization) => organization !== first)];
      return (
        <div className="ds-group">
          {ordered.map((organization) => (
            <NavRow
              key={organization.id}
              label={organization.name}
              value={roleLabel(organization.role)}
              onClick={() => {
                visit.current++;
                setChosen(organization.id);
              }}
            />
          ))}
        </div>
      );
    }
    if (details.status === "error") return <p className="error">{details.message}</p>;
    if (details.status === "loading") return <p className="note">Loading…</p>;
    return null;
  })();

  if (body !== null || details.status !== "ready") {
    return (
      <Dialog label="Organization" onClose={onClose}>
        <div ref={ref} className="ds-page">
          <DialogHeader
            title={shown.kind === "list" ? "Organizations" : "Organization"}
            onBack={shown.kind !== "list" && several ? backToList : undefined}
            onClose={onClose}
          />
          {body}
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog label="Organization" onClose={onClose}>
      <div ref={ref}>
        <OrganizationPages
          key={details.data.id}
          organization={details.data}
          page={shown}
          setPage={(page) => setOpened({ organizationId: details.data.id, page })}
          onBackToList={several ? backToList : undefined}
          visit={visit}
          onLeft={() => {
            notify(`You left ${details.data.name}`);
            if (several) backToList();
            else onClose();
          }}
          projectId={projectId}
          onClose={onClose}
          notify={notify}
        />
      </div>
    </Dialog>
  );
}

function OrganizationPages({
  organization,
  page,
  setPage,
  onBackToList,
  visit,
  onLeft,
  projectId,
  onClose,
  notify,
}: {
  organization: OrganizationDetails;
  page: Page;
  setPage: (page: Page) => void;
  onBackToList: (() => void) | undefined;
  /** The dialog's count of page changes, which moving between these pages adds to. */
  visit: RefObject<number>;
  onLeft: () => void;
  projectId: string | null;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const transport = useTransport();
  const admin = organization.role === "admin";
  const [busy, setBusy] = useState(false);
  // The last action's failure, shown beside that action and what it acted on; starting another clears it.
  const [error, setError] = useState<{ action: Action; target: string; message: string } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const openBilling = useContext(OpenBillingContext);
  const go = (next: Page) => {
    visit.current++;
    setError(null);
    setConfirming(false);
    setPage(next);
  };
  const confirm = () => {
    setError(null);
    setConfirming(true);
  };
  /**
   * Runs one action at a time on `target` (the page, member, or invite it
   * acts on). Only while the reviewer is still on the page that started it,
   * with the dialog open, does it report: `done` with the result once it
   * succeeded, or the failure beside the target.
   */
  const attempt = <T,>(action: Action, target: string, work: () => Promise<T>, done: (result: T) => void) => {
    if (busy) return;
    const started = visit.current;
    setBusy(true);
    setError(null);
    work().then(
      (result) => {
        setBusy(false);
        if (visit.current === started) done(result);
      },
      (failure: unknown) => {
        setBusy(false);
        if (visit.current === started) setError({ action, target, message: errorMessage(failure) });
      },
    );
  };
  const errorLine = (target: string, ...actions: Action[]) =>
    error !== null &&
    error.target === target &&
    actions.includes(error.action) && (
      <p className="error" role="alert">
        {error.message}
      </p>
    );
  const you = organization.members.find((member) => member.you);
  const leave = (target: string) => attempt("leave", target, () => transport.removeMember({ organizationId: organization.id, userId: you!.userId }), onLeft);

  if (page.kind === "name" && admin) {
    return (
      <NamePage
        current={organization.name}
        busy={busy}
        error={errorLine("name", "name")}
        onBack={() => go({ kind: "organization" })}
        onClose={onClose}
        onSave={(name) =>
          attempt(
            "name",
            "name",
            () => transport.renameOrganization(organization.id, name),
            () => {
              notify("Organization renamed");
              go({ kind: "organization" });
            },
          )
        }
      />
    );
  }

  if (page.kind === "invite" && admin) {
    return (
      <InvitePage
        busy={busy}
        error={errorLine("invite", "invite")}
        onBack={() => go({ kind: "organization" })}
        onClose={onClose}
        onSend={(email, role) =>
          attempt(
            "invite",
            "invite",
            () => transport.inviteMember({ organizationId: organization.id, email, role, ...(projectId === null ? {} : { projectId }) }),
            (result) => {
              notify(inviteToast(email.trim(), result));
              go({ kind: "organization" });
            },
          )
        }
      />
    );
  }

  if (page.kind === "sso" && admin && transport.sso !== undefined) {
    return (
      <SsoPage
        organizationId={organization.id}
        sso={transport.sso}
        busy={busy}
        error={errorLine("sso", "sso", "portal")}
        attempt={(action, work, done) => attempt(action, "sso", work, done)}
        visit={visit}
        onBack={() => go({ kind: "organization" })}
        onClose={onClose}
        notify={notify}
      />
    );
  }

  const member = page.kind === "member" ? organization.members.find((each) => each.userId === page.userId) : undefined;
  if (member !== undefined && admin) {
    const target = `member:${member.userId}`;
    return (
      <div className="ds-page">
        <DialogHeader title={member.you ? `${member.name} (you)` : member.name} onBack={() => go({ kind: "organization" })} onClose={onClose} />
        {member.email !== null && <p className="note">{member.email}</p>}
        {errorLine(target, "role")}
        <div className="ds-group">
          <SettingRow label="Role">
            {(labelId) => (
              <Select
                value={member.role}
                options={ROLES}
                labelledBy={labelId}
                disabled={busy}
                onChange={(role) =>
                  attempt(
                    "role",
                    target,
                    () => transport.setMemberRole({ organizationId: organization.id, userId: member.userId, role: role as OrganizationRole }),
                    () => notify(`${member.you ? "You are" : `${member.name} is`} now ${role === "admin" ? "an admin" : "a member"}`),
                  )
                }
              />
            )}
          </SettingRow>
        </div>
        <div className="ds-group">
          <hr className="ds-divider" />
          {confirming ? (
            <Confirm
              question={member.you ? `Leave ${organization.name}?` : `Remove ${member.name} from ${organization.name}?`}
              keep={member.you ? "Stay" : `Keep ${member.name}`}
              act={member.you ? "Leave" : "Remove"}
              busy={busy}
              onKeep={() => setConfirming(false)}
              onAct={() =>
                member.you
                  ? leave(target)
                  : attempt(
                      "remove",
                      target,
                      () => transport.removeMember({ organizationId: organization.id, userId: member.userId }),
                      () => {
                        notify(`${member.name} was removed`);
                        go({ kind: "organization" });
                      },
                    )
              }
            />
          ) : (
            <NavRow label={member.you ? "Leave organization" : "Remove from organization"} onClick={confirm} />
          )}
          {errorLine(target, "leave", "remove")}
        </div>
      </div>
    );
  }

  return (
    <div className="ds-page">
      <DialogHeader title={organization.name} onBack={onBackToList} onClose={onClose} />
      <div className="ds-group">
        {admin ? (
          <NavRow label="Name" value={organization.name} onClick={() => go({ kind: "name" })} />
        ) : (
          <SettingRow label="Name">{(labelId) => <span aria-labelledby={labelId}>{organization.name}</span>}</SettingRow>
        )}
        {organization.plan !== null &&
          (openBilling !== null ? (
            <NavRow label="Plan" value={organization.plan} onClick={() => openBilling.open(organization.id)} />
          ) : (
            <SettingRow label="Plan">
              {(labelId) => (
                <span className="row" aria-labelledby={labelId}>
                  {organization.plan}
                  <UpgradeButton upgradeUrl={organization.upgradeUrl} className="btn small" />
                </span>
              )}
            </SettingRow>
          ))}
        {admin && transport.sso !== undefined && <SsoRow organizationId={organization.id} sso={transport.sso} onClick={() => go({ kind: "sso" })} />}
      </div>
      <div className="ds-group" role="group" aria-label="Members">
        <h4 className="ds-group-label">Members</h4>
        {organization.members.map((each) =>
          admin ? (
            <NavRow key={each.userId} label={<Person member={each} />} value={roleLabel(each.role)} onClick={() => go({ kind: "member", userId: each.userId })} />
          ) : (
            <div key={each.userId} className="ds-row">
              <Person member={each} />
              <span className="note">{roleLabel(each.role)}</span>
            </div>
          ),
        )}
        {admin && <NavRow label="Invite by email" onClick={() => go({ kind: "invite" })} />}
      </div>
      {admin && organization.invites.length > 0 && (
        <div className="ds-group" role="group" aria-label="Invited">
          <h4 className="ds-group-label">Invited</h4>
          {organization.invites.map((invite) => (
            <Fragment key={invite._id}>
              <div className="ds-row">
                <span className="ds-row-label stacked">
                  <span className="ellipsis">{invite.email}</span>
                  <span className="note">
                    {roleLabel(invite.role)} · invited by {invite.invitedBy}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn small ghost"
                  disabled={busy}
                  aria-label={`Withdraw the invite to ${invite.email}`}
                  onClick={() =>
                    attempt(
                      "withdraw",
                      `invite:${invite._id}`,
                      () => transport.revokeInvite(invite._id),
                      () => notify(`Invite to ${invite.email} withdrawn`),
                    )
                  }
                >
                  Withdraw
                </button>
              </div>
              {errorLine(`invite:${invite._id}`, "withdraw")}
            </Fragment>
          ))}
        </div>
      )}
      {!admin && you !== undefined && (
        <div className="ds-group">
          <hr className="ds-divider" />
          {confirming ? (
            <Confirm question={`Leave ${organization.name}?`} keep="Stay" act="Leave" busy={busy} onKeep={() => setConfirming(false)} onAct={() => leave("organization")} />
          ) : (
            <NavRow label="Leave organization" onClick={confirm} />
          )}
          {errorLine("organization", "leave")}
        </div>
      )}
    </div>
  );
}

/** The organization's enterprise SSO as one word: not set up, off, on, or required. */
function ssoStatus(state: OrganizationSsoState): string {
  if (state.sso === null) return "Not set up";
  if (!state.sso.enabled) return "Off";
  return state.sso.enforced ? "Required" : "On";
}

function SsoRow({ organizationId, sso, onClick }: { organizationId: string; sso: SsoTransport; onClick: () => void }) {
  const state = sso.useSso(organizationId);
  return <NavRow label="Enterprise SSO" value={state.status === "ready" ? ssoStatus(state.data) : undefined} onClick={onClick} />;
}

/** A portal link the browser may not have used: after opening it, in case no tab opened; after a refused copy, to copy by hand. */
type ShownLink = { link: string; after: "open" | "copy"; setup: string };

/** How long WorkOS's Admin Portal links work, and so how long one stays on the page. */
const PORTAL_LINK_LIFETIME_MS = 5 * 60_000;

/** Thrown into a portal action whose page is gone, so nothing reaches the clipboard, a tab, or the page. */
class LeftPage extends Error {}

/**
 * The organization's enterprise SSO, for its admins: its domains, turning it
 * on and requiring it, and WorkOS's Admin Portal, where IT connects the
 * identity provider. Portal links are one-time and work for 5 minutes.
 */
function SsoPage({
  organizationId,
  sso,
  busy,
  error,
  attempt,
  visit,
  onBack,
  onClose,
  notify,
}: {
  organizationId: string;
  sso: SsoTransport;
  busy: boolean;
  error: ReactNode;
  /** Runs one action, reporting only while the admin is still on this page with the dialog open. */
  attempt: <T>(action: Action, work: () => Promise<T>, done: (result: T) => void) => void;
  /** The dialog's count of page changes, which this page adds to when it goes away. */
  visit: RefObject<number>;
  onBack: () => void;
  onClose: () => void;
  notify: (message: string) => void;
}) {
  const state = sso.useSso(organizationId);
  const [shown, setShown] = useState<ShownLink | null>(null);
  const page = useRef<HTMLDivElement>(null);
  // The WorkOS organization portal links are for; null while SSO isn't set up, loading, or failing.
  const setup = state.status === "ready" ? (state.data.sso?.workosOrganizationId ?? null) : null;
  // Counts this page's setups: it moves on when the admin leaves the page for any reason (Back,
  // closing, another organization, no longer an admin, a backend without SSO) or the setup changes,
  // which counts as a new page. A portal link asked for under an earlier one opens nothing, copies
  // nothing, and shows nothing, and a change saved under it reports nothing.
  const session = useRef(0);
  useEffect(
    () => () => {
      session.current++;
      visit.current++;
      setShown(null);
    },
    [organizationId, setup, sso, visit],
  );
  // A link shown here stops working after 5 minutes, so it goes then.
  useEffect(() => {
    if (shown === null) return;
    const expire = setTimeout(() => setShown(null), PORTAL_LINK_LIFETIME_MS);
    return () => clearTimeout(expire);
  }, [shown]);

  /**
   * A portal link for this setup, refused once the page or its setup is no
   * longer the one that asked; `current` says whether it still is.
   */
  const portalLink = async () => {
    const started = { session: session.current, visit: visit.current, setup: setup ?? "" };
    const current = () => session.current === started.session && visit.current === started.visit;
    const { link } = await sso.portalLink({ organizationId, intent: "sso" });
    if (!current()) throw new LeftPage();
    return { link, setup: started.setup, current };
  };
  const open = () => {
    setShown(null);
    attempt("portal", portalLink, ({ link, setup: asked, current }) => {
      if (!current()) return;
      // With noopener the browser never says whether a tab opened, so the link stays here too.
      window.open(link, "_blank", "noopener,noreferrer");
      setShown({ link, after: "open", setup: asked });
    });
  };
  const copy = () => {
    setShown(null);
    const root = page.current?.getRootNode();
    attempt(
      "portal",
      () => {
        const asked = portalLink();
        // The clipboard is handed the link while the click is still being handled, as Safari requires.
        // A link for a page that is gone never arrives, so the clipboard keeps what it has.
        const copied = copyText(
          asked.then((result) => result.link),
          root instanceof ShadowRoot ? root : null,
        );
        return Promise.all([asked, copied]).then(([result, done]) => ({ ...result, copied: done }));
      },
      ({ link, setup: asked, current, copied }) => {
        if (!current()) return;
        if (copied) notify("Setup link copied (valid for 5 minutes)");
        else setShown({ link, after: "copy", setup: asked });
      },
    );
  };

  const body = (() => {
    if (state.status === "error")
      return (
        <p className="error" role="alert">
          {state.message}
        </p>
      );
    if (state.status === "loading") return <p className="note">Loading…</p>;
    const settings = state.data.sso;
    if (settings === null) {
      return (
        <p className="note">
          Enterprise SSO signs your company in through Okta, Entra ID, or another SAML or OIDC provider. Critiqs Cloud sets it up for an organization once its domain is verified.
        </p>
      );
    }
    return (
      <>
        {error}
        <div className="ds-group" role="group" aria-label="Domains">
          <h4 className="ds-group-label">Domains</h4>
          {settings.domains.map((domain) => (
            <div key={domain} className="ds-row">
              <span className="ds-row-label ellipsis">{domain}</span>
            </div>
          ))}
        </div>
        <div className="ds-group">
          <SettingRow label="Enable SSO">
            {(labelId) => (
              <Switch
                checked={settings.enabled}
                labelledBy={labelId}
                disabled={busy}
                onChange={(next) =>
                  attempt(
                    "sso",
                    () => sso.setEnabled({ organizationId, enabled: next }),
                    () => notify(next ? "Enterprise SSO turned on" : "Enterprise SSO turned off"),
                  )
                }
              />
            )}
          </SettingRow>
          <SettingRow label="Require SSO">
            {(labelId) => (
              <Switch
                checked={settings.enforced}
                labelledBy={labelId}
                disabled={busy || !settings.enabled}
                onChange={(next) =>
                  attempt(
                    "sso",
                    // Only whether it is required: whether SSO is on stays as the backend has it.
                    () => sso.setEnabled({ organizationId, enforced: next }),
                    () => notify(next ? "SSO required for claimed domains" : "Email-code sign-in allowed again"),
                  )
                }
              />
            )}
          </SettingRow>
          <p className="note">Requiring SSO turns off email-code sign-in for addresses on these domains.</p>
        </div>
        <div className="ds-group">
          <hr className="ds-divider" />
          <NavRow label="Open IT setup portal" disabled={busy} onClick={open} />
          <NavRow label="Copy setup link for IT" disabled={busy} onClick={copy} />
          {shown !== null && shown.setup === setup && <PortalLink shown={shown} />}
        </div>
      </>
    );
  })();

  return (
    <div ref={page} className="ds-page">
      <DialogHeader title="Enterprise SSO" onBack={onBack} onClose={onClose} />
      {body}
    </div>
  );
}

function PortalLink({ shown }: { shown: ShownLink }) {
  if (shown.after === "open") {
    return (
      <p className="note">
        If no tab opened,{" "}
        <a href={shown.link} target="_blank" rel="noopener noreferrer">
          open the portal here
        </a>
        . The link works for 5 minutes.
      </p>
    );
  }
  return (
    <label className="stacked">
      <span className="field-label">Setup link for IT (valid for 5 minutes)</span>
      <input className="field" readOnly value={shown.link} autoFocus onFocus={(event) => event.currentTarget.select()} />
    </label>
  );
}

function Person({ member }: { member: OrganizationMember }) {
  return (
    <span className="ds-person">
      <Avatar name={member.name} imageUrl={member.imageUrl} />
      <span className="stacked">
        <span className="ellipsis">
          {member.name}
          {member.you && <span className="note"> (you)</span>}
        </span>
        {member.email !== null && <span className="note ellipsis">{member.email}</span>}
      </span>
    </span>
  );
}

function NamePage({
  current,
  busy,
  error,
  onBack,
  onClose,
  onSave,
}: {
  current: string;
  busy: boolean;
  error: ReactNode;
  onBack: () => void;
  onClose: () => void;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState(current);
  const unchanged = name.trim() === "" || name.trim() === current;
  return (
    <form
      className="ds-page"
      onSubmit={(event) => {
        event.preventDefault();
        if (!unchanged) onSave(name);
      }}
    >
      <DialogHeader title="Organization name" onBack={onBack} onClose={onClose} />
      <label className="stacked">
        <span className="field-label">Name</span>
        <input className="field" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
      </label>
      {error}
      <div className="ds-actions">
        <button type="submit" className="btn primary" disabled={busy || unchanged}>
          {busy ? "Saving…" : "Save name"}
        </button>
      </div>
    </form>
  );
}

function InvitePage({
  busy,
  error,
  onBack,
  onClose,
  onSend,
}: {
  busy: boolean;
  error: ReactNode;
  onBack: () => void;
  onClose: () => void;
  onSend: (email: string, role: OrganizationRole) => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<OrganizationRole>("member");
  return (
    <form
      className="ds-page"
      onSubmit={(event) => {
        event.preventDefault();
        if (email.trim() !== "") onSend(email, role);
      }}
    >
      <DialogHeader title="Invite by email" onBack={onBack} onClose={onClose} />
      <p className="note">They join when they sign in to Critiqs with this address.</p>
      <label className="stacked">
        <span className="field-label">Email</span>
        <input className="field" type="email" autoComplete="off" placeholder="name@company.com" value={email} onChange={(event) => setEmail(event.target.value)} />
      </label>
      <div className="ds-group">
        <SettingRow label="Role">{(labelId) => <Select value={role} options={ROLES} labelledBy={labelId} onChange={(value) => setRole(value as OrganizationRole)} />}</SettingRow>
      </div>
      {error}
      <div className="ds-actions">
        <button type="submit" className="btn primary" disabled={busy || email.trim() === ""}>
          {busy ? "Sending…" : "Send invite"}
        </button>
      </div>
    </form>
  );
}
