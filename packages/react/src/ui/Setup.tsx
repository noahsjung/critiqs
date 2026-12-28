import {
  isPrivateReviewAddress,
  MAX_PROJECT_ADDRESSES,
  MAX_PROJECT_NAME_LENGTH,
  type OrganizationSummary,
  parseProjectAddress,
  type ProjectAddressEntry,
  type ProjectInfo,
  type ProjectSite,
  type ReviewAccess,
  type TicketsConfig,
  TRACKERS,
  validReviewUrl,
} from "@critiqs/core";
import { type ReactNode, useContext, useEffect, useId, useRef, useState } from "react";
import type { Reviewer } from "../session.ts";
import { errorMessage, useTransport } from "../transport.ts";
import { copyText } from "./common.tsx";
import { OpenBillingContext } from "./BillingDialog.tsx";
import { Meter, NavRow, NEAR_LIMIT, Select, type SelectOption } from "./ds.tsx";
import { StartupVisibilitySetting } from "./StartupVisibilitySetting.tsx";
import { amount, ceilingOf, type UsageRow, usageName, usageText } from "./usage.ts";
import { useCritiqsRoot } from "../root.ts";

/**
 * Project setup in the sidebar (F1). A developer signs in, names the project,
 * and copies the command that writes its ID into the code. The browser remembers the new
 * project so they can comment before changing any code.
 */
export function Setup({
  reviewer,
  signedIn,
  organizations = false,
  addressEdits = false,
  addressNotes = false,
  sites = false,
  startupVisibilitySupported = false,
  onSignIn,
  configuredProjectId,
  browserProjectId,
  onUseProject,
  onDone,
  backLabel,
  notify,
  reviewLinksAt = null,
  trackers,
}: {
  reviewer: Reviewer | null;
  /** Signed in and accepted by the backend. */
  signedIn: boolean;
  /** The backend keeps organizations' members, so a new project can go in any of the reviewer's organizations. */
  organizations?: boolean;
  /** The backend adds and removes single addresses in a project's address list, so its owners can change the list here. */
  addressEdits?: boolean;
  /** The backend says which listed addresses match no site now. */
  addressNotes?: boolean;
  /** The backend lists a project's sites, so its owners can name each one and hide it from Open review. */
  sites?: boolean;
  /** The backend supports project-wide default Critiqs startup visibility. */
  startupVisibilitySupported?: boolean;
  onSignIn: () => void;
  /** Project ID from the prototype's code, if any. */
  configuredProjectId: string | null;
  /** Project remembered in this browser until the ID is in the code. */
  browserProjectId: string | null;
  onUseProject: (projectId: string | null) => void;
  onDone: () => void;
  /** The finished button's label once the project is in the code, naming the panel it returns to. */
  backLabel: string;
  notify: (message: string) => void;
  /** Where the project's owners manage its review links on the website, when the deployment serves them. */
  reviewLinksAt?: ((projectId: string) => string) | null;
  /** Where the backend offers tickets: the trackers, and opening Your trackers to connect one. */
  trackers?: { offered: TicketsConfig; onOpen: () => void };
}) {
  const projectId = configuredProjectId ?? browserProjectId;

  if (reviewer === null || !signedIn) {
    return (
      <div className="setup">
        <h3>Set up Critiqs for this prototype</h3>
        <p>Setup creates a shared feedback project. Reviewers then comment directly on the prototype's elements.</p>
        <Step number={1} title="Sign in">
          <p>Sign in with a verified email address to create the project.</p>
          <div>
            <button type="button" className="btn primary" onClick={onSignIn} disabled={reviewer !== null}>
              {reviewer === null ? "Sign in" : "Signing in…"}
            </button>
          </div>
        </Step>
        <Step number={2} title="Name the project" />
        <Step number={3} title="Add the project ID to the prototype" />
      </div>
    );
  }
  if (projectId === null) return <CreateProject organizations={organizations} onCreated={onUseProject} />;
  return (
    <ProjectReady
      projectId={projectId}
      configured={configuredProjectId !== null}
      addressEdits={addressEdits}
      addressNotes={addressNotes}
      sites={sites}
      startupVisibilitySupported={startupVisibilitySupported}
      onChange={() => onUseProject(null)}
      onDone={onDone}
      backLabel={backLabel}
      notify={notify}
      reviewLinksAt={reviewLinksAt}
      {...(trackers === undefined ? {} : { trackers })}
    />
  );
}

function Step({ number, title, done, children }: { number: number; title: string; done?: boolean; children?: ReactNode }) {
  return (
    <div className={`step${done ? " done" : ""}`}>
      <span className="num">{done ? "✓" : number}</span>
      <div className="grow" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <strong>{title}</strong>
        {children}
      </div>
    </div>
  );
}

function defaultOrganization(choices: OrganizationSummary[]): OrganizationSummary | undefined {
  return choices.find((organization) => organization.home) ?? choices[0];
}

function CreateProject({ organizations, onCreated }: { organizations: boolean; onCreated: (projectId: string) => void }) {
  const transport = useTransport();
  const mine = transport.useMyProjects(true);
  const memberOf = transport.useMyOrganizations(organizations);
  const choices = memberOf.status === "ready" ? memberOf.data : [];
  const [picked, setPicked] = useState<string | null>(null);
  const organizationId = choices.find((organization) => organization.id === picked)?.id ?? defaultOrganization(choices)?.id;
  const organizationLabel = useId();
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reviewUrl = savedAddress(address);

  const submit = async () => {
    if (name.trim() === "" || reviewUrl === undefined) return;
    setSaving(true);
    setError(null);
    try {
      onCreated(await transport.createProject(name, reviewUrl, organizationId));
    } catch (failure) {
      setError(errorMessage(failure));
      setSaving(false);
    }
  };

  return (
    <div className="setup">
      <h3>Set up Critiqs for this prototype</h3>
      <p>Setup creates a shared feedback project. Reviewers then comment directly on the prototype's elements.</p>
      <Step number={1} title="Sign in" done />
      <Step number={2} title="Name the project">
        <form
          className="setup-form"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className="stacked">
            <span className="note">Project name</span>
            <input
              className="field"
              placeholder="For example, Admin console prototype"
              value={name}
              maxLength={MAX_PROJECT_NAME_LENGTH}
              autoFocus
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <ReviewAddressField label="Review address (optional)" value={address} onChange={setAddress} />
          {choices.length > 1 && organizationId !== undefined && (
            <div className="stacked">
              <span className="note" id={organizationLabel}>
                Organization
              </span>
              <Select
                value={organizationId}
                options={choices.map((organization) => ({ value: organization.id, label: organization.name }))}
                labelledBy={organizationLabel}
                onChange={setPicked}
              />
            </div>
          )}
          <div>
            <button type="submit" className="btn primary" disabled={saving || name.trim() === "" || reviewUrl === undefined}>
              {saving ? "Creating…" : "Create project"}
            </button>
          </div>
        </form>
        {error !== null && <div className="error">{error}</div>}
        {mine.status === "ready" && mine.data.length > 0 && (
          <>
            <span className="note">Or reconnect a project you created:</span>
            <div className="project-list">
              {mine.data.map((project) => (
                <button key={project._id} type="button" onClick={() => onCreated(project._id)}>
                  {project.name}
                  <span className="note"> · created {new Date(project.createdAt).toLocaleDateString()}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </Step>
      <Step number={3} title="Add the project ID to the prototype" />
    </div>
  );
}

function ProjectReady({
  projectId,
  configured,
  addressEdits,
  addressNotes,
  sites,
  startupVisibilitySupported,
  onChange,
  onDone,
  backLabel,
  notify,
  reviewLinksAt = null,
  trackers,
}: {
  projectId: string;
  configured: boolean;
  addressEdits: boolean;
  addressNotes: boolean;
  sites: boolean;
  startupVisibilitySupported: boolean;
  onChange: () => void;
  onDone: () => void;
  backLabel: string;
  notify: (message: string) => void;
  reviewLinksAt?: ((projectId: string) => string) | null;
  trackers?: { offered: TicketsConfig; onOpen: () => void };
}) {
  const project = useTransport().useProject(projectId);
  const command = `npx critiqs init ${projectId}`;
  const { shadow } = useCritiqsRoot();
  const copy = async (text: string, what: string) => {
    await copyText(text, shadow);
    notify(`${what} copied`);
  };

  if (project.status === "error" && project.code === "forbidden") {
    return (
      <div className="setup">
        <h3>No access to this project</h3>
        <p>{project.message}</p>
      </div>
    );
  }
  if (project.status === "error") {
    return (
      <div className="setup">
        <h3>Project not found</h3>
        <p>
          {configured
            ? "The project ID in this prototype's code is not known to this Critiqs backend. Check the ID, or the backend it points to."
            : "The project remembered in this browser no longer exists."}
        </p>
        {!configured && (
          <div>
            <button type="button" className="btn" onClick={onChange}>
              Set up a new project
            </button>
          </div>
        )}
      </div>
    );
  }
  const name = project.status === "ready" ? project.data.name : "…";

  return (
    <div className="setup">
      <h3>{configured ? `Connected to ${name}` : `${name} is ready`}</h3>
      {configured ? (
        <SetupDone projectId={projectId} copy={copy} />
      ) : (
        <>
          <div className="step done">
            <span className="num">✓</span>
            <div className="grow row between wrap">
              <strong>Project created</strong>
              <button type="button" className="link-btn" onClick={onChange}>
                Use a different project
              </button>
            </div>
          </div>
          <Step number={2} title="Add the project ID to the prototype">
            <span className="note">Run this in the prototype's folder:</span>
            <div className="code">
              <code>{command}</code>
              <button type="button" className="btn small" onClick={() => copy(command, "Command")}>
                Copy
              </button>
            </div>
            <span className="note">Or give the prototype's Critiqs component or tag this project ID, keeping its other settings:</span>
            <div className="code">
              <code>{projectId}</code>
              <button type="button" className="btn small" onClick={() => copy(projectId, "Project ID")}>
                Copy
              </button>
            </div>
            <span className="note">Until then, only this browser uses the project.</span>
          </Step>
        </>
      )}
      {project.status === "ready" &&
        (project.data.isOwner && (reviewLinksAt === null || !sites) ? (
          // No Sites page to manage them on (no website, such as a self-hosted server, or a backend without sites): its owners edit them here.
          <>
            <ReviewAddress project={project.data} notify={notify} />
            {addressEdits && <AddressList projectId={projectId} notes={addressNotes} sites={sites} notify={notify} />}
          </>
        ) : (
          <SitesSummary
            project={project.data}
            manageAt={project.data.isOwner && reviewLinksAt !== null ? reviewLinksAt(projectId) : null}
            moreAddresses={project.data.isOwner && addressEdits}
            notes={addressNotes}
            notify={notify}
          />
        ))}
      {project.status === "ready" && <WhoCanReview project={project.data} notify={notify} />}
      {project.status === "ready" && <StartupVisibilitySetting project={project.data} supported={startupVisibilitySupported} notify={notify} />}
      {project.status === "ready" && <PlanUsage project={project.data} className="setup-section" />}
      {project.status === "ready" && trackers !== undefined && <YourTrackersRow offered={trackers.offered} onOpen={trackers.onOpen} />}
      <div>
        <button type="button" className="btn primary" onClick={onDone}>
          {configured ? backLabel : "Start commenting"}
        </button>
      </div>
    </div>
  );
}

function SetupDone({ projectId, copy }: { projectId: string; copy: (text: string, what: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  return (
    <div className="step done">
      <span className="num">✓</span>
      <div className="grow setup-details">
        <div className="row between wrap">
          <strong>Project is set up</strong>
          <button type="button" className="link-btn" aria-expanded={open} aria-controls={open ? detailsId : undefined} onClick={() => setOpen(!open)}>
            {open ? "Hide details" : "Details"}
          </button>
        </div>
        {open && (
          <div id={detailsId} className="setup-details">
            <span className="note">The prototype's code names this project, so every copy (local, preview, and deployed) shows its comments.</span>
            <div className="code light">
              <code>{projectId}</code>
              <button type="button" className="btn small" onClick={() => copy(projectId, "Project ID")}>
                Copy
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * This page's address, which the owner can choose as the review address. Only
 * HTTPS, or plain HTTP on this computer, can be linked.
 */
export function currentReviewUrl(): string | null {
  return validReviewUrl(window.location.href);
}

/** The address to save: null when left empty, undefined when emails can't link to it. */
function savedAddress(value: string): string | null | undefined {
  const trimmed = value.trim();
  return trimmed === "" ? null : (validReviewUrl(trimmed) ?? undefined);
}

/** Tells the owner who can open a private review address; informs without blocking it. */
function PrivateAddressWarning() {
  return (
    <div className="warning" role="note">
      Only people on this computer or its private network (such as a Tailscale network) can open this address, so
      reviewers elsewhere can't follow mention emails to it. If reviewers use a deployed copy, enter that address instead.
    </div>
  );
}

/** The review address the owner types, with this page offered and private addresses explained. */
function ReviewAddressField({
  label,
  value,
  onChange,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  const saved = savedAddress(value);
  const page = currentReviewUrl();
  return (
    <div className="stacked">
      <label className="stacked">
        <span className="note">{label}</span>
        <input
          className="field"
          inputMode="url"
          spellCheck={false}
          autoCapitalize="none"
          placeholder="https://your-team.github.io/prototype/"
          value={value}
          autoFocus={autoFocus}
          onChange={(event) => onChange(event.target.value)}
        />
      </label>
      <span className="note">
        The page reviewers open, such as the deployed prototype. Mention emails open it, and Critiqs then shows the
        comment.
      </span>
      {page !== null && value.trim() !== page && (
        <span className="note review-address-page">
          <button type="button" className="link-btn" onClick={() => onChange(page)}>
            Use this page
          </button>{" "}
          ({page})
        </span>
      )}
      {saved === undefined && <div className="error">Enter the full address, starting with https:// (or http://localhost while testing).</div>}
      {typeof saved === "string" && isPrivateReviewAddress(saved) && <PrivateAddressWarning />}
    </div>
  );
}

/**
 * The project's review address, for its owners to change: its own section where no website manages the project's
 * sites, else (`inSites`) one line under Sites, since a review address can be what no site is, such as a path or a
 * local address.
 */
function ReviewAddress({ project, notify, inSites = false }: { project: ProjectInfo; notify: (message: string) => void; inSites?: boolean }) {
  const transport = useTransport();
  const [editing, setEditing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const isEditing = editing !== null;
  const reviewUrl = editing === null ? null : savedAddress(editing);
  useEffect(() => {
    if (!isEditing && wasEditing.current) opener.current?.focus();
    wasEditing.current = isEditing;
  }, [isEditing]);
  const save = async () => {
    if (typeof reviewUrl !== "string") return;
    setSaving(true);
    setError(null);
    try {
      await transport.setReviewUrl({ projectId: project._id, reviewUrl });
      setEditing(null);
      notify("Review address saved");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(false);
    }
  };
  const change = (
    <button ref={opener} type="button" className="link-btn" onClick={() => setEditing(project.reviewUrl ?? "")}>
      {project.reviewUrl === null ? "Add the address" : "Change"}
    </button>
  );
  const Wrapper = inSites ? "div" : "section";
  return (
    <Wrapper className={inSites ? "review-address-line" : "setup-section review-address-section"} role={inSites ? "group" : undefined} aria-label="Review address">
      {!inSites && (
        <div className="row between">
          <strong>Review address</strong>
          {editing === null && change}
        </div>
      )}
      {editing === null ? (
        <>
          <div className="row between">
            <span className="note">
              {project.reviewUrl !== null
                ? `Mention emails open ${project.reviewUrl}`
                : inSites
                  ? "No review address yet, so mention emails can't link to comments."
                  : "None yet, so mention emails can't link to comments."}
            </span>
            {inSites && change}
          </div>
          {project.reviewUrl !== null && isPrivateReviewAddress(project.reviewUrl) && <PrivateAddressWarning />}
        </>
      ) : (
        <form
          className="setup-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <ReviewAddressField label="Address" value={editing} onChange={setEditing} autoFocus />
          <span className="note">Emails sent from now on use it; links in emails already sent don't change.</span>
          <div className="row">
            <button type="submit" className="btn small primary" disabled={saving || typeof reviewUrl !== "string"}>
              {saving ? "Saving…" : "Save"}
            </button>
            <button type="button" className="btn small" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error !== null && <div className="error">{error}</div>}
    </Wrapper>
  );
}

/** A place in the Sites list: its owners' name for it, else its host; the host beside a name; and whether reviews open there first. */
interface SiteRow {
  origin: string;
  label: string;
  host: string | null;
  primary: boolean;
}

/**
 * The project's sites as those who get them see them (`projects:sites`). For anyone else, and on backends without
 * sites, the review address's origin alone, since reviews and mention emails open it.
 */
function siteRows(sites: readonly ProjectSite[] | null, reviewUrl: string | null): SiteRow[] {
  if (sites === null) {
    if (reviewUrl === null) return [];
    const { origin, host } = new URL(reviewUrl);
    return [{ origin, label: host, host: null, primary: true }];
  }
  return sites.map(({ origin, name, primary }) => {
    const { host } = new URL(origin);
    return name === null ? { origin, label: host, host: null, primary } : { origin, label: name, host, primary };
  });
}

/**
 * The project's sites, short: each by name, else host, with the default marked. Its owners manage them on the
 * website's Sites page (`manageAt`), change the review address in one line under them, and with `moreAddresses`
 * see the address list's addresses that can't be sites too.
 */
function SitesSummary({
  project,
  manageAt,
  moreAddresses,
  notes,
  notify,
}: {
  project: ProjectInfo;
  manageAt: string | null;
  moreAddresses: boolean;
  notes: boolean;
  notify: (message: string) => void;
}) {
  const sites = useTransport().useSites(project._id);
  // A failed read shows what every reviewer may know: the review address.
  const rows = sites.status === "loading" ? null : siteRows(sites.status === "ready" ? sites.data : null, project.reviewUrl);
  return (
    <section className="setup-section" aria-label="Sites">
      <div className="row between">
        <strong>Sites</strong>
        {manageAt !== null && (
          <a className="link-btn" href={manageAt} target="_blank" rel="noreferrer noopener">
            Manage sites
          </a>
        )}
      </div>
      {rows !== null && rows.length === 0 && <span className="note">None yet.</span>}
      {rows !== null && rows.length > 0 && (
        <ul className="site-rows">
          {rows.map((row) => (
            <li key={row.origin} className="row between">
              <span className="site-name">
                {row.label}
                {row.host !== null && <span className="note"> {row.host}</span>}
              </span>
              {row.primary && <span className="badge basic">Default</span>}
            </li>
          ))}
        </ul>
      )}
      {project.isOwner && <ReviewAddress project={project} notify={notify} inSites />}
      {moreAddresses && <MoreAddresses projectId={project._id} notes={notes} notify={notify} />}
    </section>
  );
}

/**
 * The address list's addresses that can't be sites (`ProjectAddressEntry.site`), such as patterns, local and
 * private addresses, plain http, and other ports, behind one button, for its owners to remove. Nothing when there
 * are none. Every site, hidden ones included, is managed on the Sites page, whose Remove also revokes its review
 * links.
 */
function MoreAddresses({ projectId, notes, notify }: { projectId: string; notes: boolean; notify: (message: string) => void }) {
  const transport = useTransport();
  const entries = transport.useProjectAddressEntries(projectId);
  const noteState = transport.useProjectAddressNotes(notes ? projectId : null);
  const noteOf = (address: string) => (noteState.status === "ready" ? noteState.data.find((note) => note.address === address)?.note : undefined);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (entries.status !== "ready") return null;
  const more = entries.data.filter((entry) => !entry.site).map((entry) => entry.address);
  if (more.length === 0) return null;
  const remove = async (address: string) => {
    setBusy(address);
    setError(null);
    try {
      await transport.removeProjectAddress({ projectId, address });
      notify(`${address} removed`);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <div>
        <button type="button" className="link-btn" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={() => setOpen(!open)}>
          More addresses ({more.length})
        </button>
      </div>
      {open && (
        <ul id={listId} className="address-rows">
          {more.map((address) => {
            const note = noteOf(address);
            return (
              <li key={address} className={note === undefined ? "row between" : "row between inert"}>
                <code>{address}</code>
                <button type="button" className="link-btn" disabled={busy !== null} aria-label={`Remove ${address}`} onClick={() => void remove(address)}>
                  {busy === address ? "Removing…" : "Remove"}
                </button>
                {note !== undefined && <span className="note address-note">{note}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {error !== null && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
    </>
  );
}

/**
 * The project's sites where no website manages them, for its owners: the
 * address list the browser extension finds this project by, each with
 * Remove, and a field to add an origin or a pattern such as
 * `https://*-acme.vercel.app`. Each change saves at once, one address at a
 * time, so two owners changing it at once keep
 * both. With `notes`, an address listed before a rule refused it says that it
 * matches no site now, and what to do. With `sites`, each public https
 * address can be named and hidden from Open review.
 */
function AddressList({ projectId, notes, sites, notify }: { projectId: string; notes: boolean; sites: boolean; notify: (message: string) => void }) {
  const transport = useTransport();
  const addresses = transport.useProjectAddresses(projectId);
  const noteState = transport.useProjectAddressNotes(notes ? projectId : null);
  const noteOf = (address: string) => (noteState.status === "ready" ? noteState.data.find((note) => note.address === address)?.note : undefined);
  const entryState = transport.useProjectAddressEntries(sites ? projectId : null);
  const siteOf = (address: string) => (entryState.status === "ready" ? entryState.data.find((entry) => entry.address === address && entry.site) : undefined);
  const fieldId = useId();
  const [adding, setAdding] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  if (addresses.status === "loading") return null;
  if (addresses.status === "error") {
    return (
      <section className="setup-section" aria-label="Sites">
        <strong>Sites</strong>
        <div className="error">{addresses.message}</div>
      </section>
    );
  }
  const list = addresses.data;
  const full = list.length >= MAX_PROJECT_ADDRESSES;
  const add = async () => {
    const parsed = parseProjectAddress(adding);
    if ("error" in parsed) return setError(parsed.error);
    setBusy("add");
    setError(null);
    try {
      await transport.addProjectAddress({ projectId, address: parsed.address });
      setAdding("");
      notify("Address added");
      field.current?.focus();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(null);
    }
  };
  const remove = async (address: string) => {
    setBusy(address);
    setError(null);
    try {
      await transport.removeProjectAddress({ projectId, address });
      notify(`${address} removed`);
      field.current?.focus();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="setup-section address-list" aria-label="Sites">
      <strong>Sites</strong>
      <span className="note">{list.length === 0 ? "None yet. The Critiqs extension finds this project at the addresses listed here." : "The Critiqs extension finds this project at these addresses."}</span>
      {list.length > 0 && (
        <ul className="address-rows">
          {list.map((address) => {
            const note = noteOf(address);
            const site = siteOf(address);
            return (
              <li key={address} className={note === undefined ? "row between" : "row between inert"}>
                <code>{address}</code>
                <button type="button" className="link-btn" disabled={busy !== null} aria-label={`Remove ${address}`} onClick={() => void remove(address)}>
                  {busy === address ? "Removing…" : "Remove"}
                </button>
                {note !== undefined && <span className="note address-note">{note}</span>}
                {site !== undefined && <SiteFields projectId={projectId} entry={site} notify={notify} />}
              </li>
            );
          })}
        </ul>
      )}
      {full ? (
        <span className="note">A project can list up to {MAX_PROJECT_ADDRESSES} addresses. Remove one to add another.</span>
      ) : (
        <form
          className="row"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <input
            ref={field}
            id={fieldId}
            aria-label="Address or pattern to add"
            className="grow"
            type="text"
            inputMode="url"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="https://*-acme.vercel.app"
            value={adding}
            aria-invalid={error !== null}
            aria-describedby={error === null ? `${fieldId}-hint` : `${fieldId}-error`}
            onChange={(event) => {
              setAdding(event.target.value);
              setError(null);
            }}
          />
          <button type="submit" className="btn small" disabled={busy !== null || adding.trim() === ""}>
            {busy === "add" ? "Adding…" : "Add"}
          </button>
        </form>
      )}
      {error === null ? (
        !full && (
          <span className="note" id={`${fieldId}-hint`}>
            An origin, such as https://acme-proto.vercel.app, or one * for many, such as https://*-acme.vercel.app.
          </span>
        )
      ) : (
        <div className="error" id={`${fieldId}-error`} role="alert">
          {error}
        </div>
      )}
    </section>
  );
}

/**
 * A site's name and whether Open review leaves it out, under its address in
 * the list. The name saves when the field is left or Enter is pressed; the
 * box saves when ticked. A refused save says why and puts the saved value back.
 */
/** A site's saved name and whether it is hidden from Open review. */
interface SiteSettings {
  name: string | null;
  hidden: boolean;
}

function SiteFields({ projectId, entry, notify }: { projectId: string; entry: ProjectAddressEntry; notify: (message: string) => void }) {
  const transport = useTransport();
  const id = useId();
  // What the backend last said, from the list (which another owner's change reloads) or from this row's own save.
  const [saved, setSaved] = useState<SiteSettings>({ name: entry.name, hidden: entry.hidden });
  const savedRef = useRef(saved);
  savedRef.current = saved;
  useEffect(() => setSaved({ name: entry.name, hidden: entry.hidden }), [entry.name, entry.hidden]);
  // What this owner changed and hasn't seen saved yet; null shows the saved value. A reload never replaces them.
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  // Counts the owner's edits to the name, so a save's reply clears only the draft it sent, never a newer one with the same text.
  const nameEdits = useRef(0);
  const [hiddenDraft, setHiddenDraft] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Saves run one after another, each from the settings the one before it saved, so a name saved as the box is
  // ticked (leaving the field saves it) and the tick both arrive.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const save = (change: (current: SiteSettings) => SiteSettings, message: string, settled: (ok: boolean) => void) => {
    queue.current = queue.current.then(async () => {
      const current = savedRef.current;
      const next = change(current);
      if (next.name === current.name && next.hidden === current.hidden) return settled(true);
      setError(null);
      try {
        const result = await transport.updateProjectAddress({ projectId, address: entry.address, ...next });
        savedRef.current = { name: result.name, hidden: result.hidden };
        setSaved(savedRef.current);
        notify(message);
        settled(true);
      } catch (failure) {
        setError(errorMessage(failure));
        settled(false);
      }
    });
  };
  const saveName = () => {
    if (nameDraft === null) return;
    const edit = nameEdits.current;
    const trimmed = nameDraft.trim();
    // Saved or refused, the field shows the saved name again, unless the owner kept typing meanwhile.
    const done = () => {
      if (nameEdits.current === edit) setNameDraft(null);
    };
    save(
      (current) => ({ name: trimmed === "" ? null : trimmed, hidden: current.hidden }),
      trimmed === "" ? `${entry.address} name removed` : `${entry.address} named ${trimmed}`,
      done,
    );
  };
  return (
    <div className="site-fields">
      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault();
          saveName();
        }}
      >
        <label htmlFor={`${id}-name`}>Name</label>
        <input
          id={`${id}-name`}
          className="grow"
          type="text"
          placeholder="Production"
          value={nameDraft ?? saved.name ?? ""}
          aria-invalid={error !== null}
          aria-describedby={error === null ? undefined : `${id}-error`}
          onChange={(event) => {
            nameEdits.current += 1;
            setNameDraft(event.target.value);
            setError(null);
          }}
          onBlur={saveName}
        />
      </form>
      <label className="row">
        <input
          type="checkbox"
          checked={hiddenDraft ?? saved.hidden}
          onChange={(event) => {
            const hidden = event.target.checked;
            setHiddenDraft(hidden);
            save(
              (current) => ({ name: current.name, hidden }),
              hidden ? `${entry.address} hidden from Open review` : `${entry.address} shown in Open review`,
              () => setHiddenDraft((draft) => (draft === hidden ? null : draft)),
            );
          }}
        />
        Hide from Open review
      </label>
      {error !== null && (
        <div className="error" id={`${id}-error`} role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

const REVIEW_ACCESS_LABELS: Record<Exclude<ReviewAccess, "invited">, string> & Partial<Record<ReviewAccess, string>> = {
  organization: "Your organization only",
  anyone: "Anyone signed in with the link",
};

/**
 * Who can review the project. Its owners choose, and the choice saves at
 * once; everyone else sees it. Backends before the setting report none, so
 * the section isn't shown. The organization's members can review either way.
 */
function WhoCanReview({ project, notify }: { project: ProjectInfo; notify: (message: string) => void }) {
  const transport = useTransport();
  const [saving, setSaving] = useState<ReviewAccess | null>(null);
  const [error, setError] = useState<string | null>(null);
  const labelId = useId();
  if (project.reviewAccess === undefined) return null;
  const value = saving ?? project.reviewAccess;
  const organization = project.organization?.name;
  const options: SelectOption[] = [
    { value: "organization", label: REVIEW_ACCESS_LABELS.organization, detail: organization === undefined ? "Members of its organization" : `Members of ${organization}` },
    { value: "anyone", label: REVIEW_ACCESS_LABELS.anyone },
  ];
  const choose = async (next: ReviewAccess) => {
    setSaving(next);
    setError(null);
    try {
      await transport.setReviewAccess({ projectId: project._id, reviewAccess: next });
      notify(next === "organization" ? `Only members of ${organization ?? "the organization"} can review now` : "Anyone signed in with the link can review now");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setSaving(null);
    }
  };
  return (
    // The choices' names are long for a row beside the label, so the menu sits under it, as wide as the panel.
    <section className="setup-section who-can-review" aria-label="Who can review">
      <strong id={labelId}>Who can review</strong>
      {error !== null && <div className="error">{error}</div>}
      {project.isOwner ? (
        <Select value={value} options={options} labelledBy={labelId} disabled={saving !== null} onChange={(next) => void choose(next as ReviewAccess)} />
      ) : (
        <span className="review-access" aria-labelledby={labelId}>
          {REVIEW_ACCESS_LABELS[value]}
        </span>
      )}
      {organization !== undefined && <span className="note">Members of {organization} can always review its projects.</span>}
    </section>
  );
}

const AI_CREDITS: readonly UsageRow["metric"][] = ["aiCredits", "aiRequests"];
const NEVER_SUMMARIZED: UsageRow["metric"] = "projects";

function shownInSummary(row: UsageRow): boolean {
  return AI_CREDITS.includes(row.metric) || (row.metric !== NEVER_SUMMARIZED && row.used >= row.max * NEAR_LIMIT);
}

function UsageMeter({ row }: { row: UsageRow }) {
  const name = usageName(row);
  const { text, tone } = usageText(row);
  return (
    <div className="usage-meter">
      <div className="row between">
        <span>{name}</span>
        <span className={tone}>{text}</span>
      </div>
      <Meter value={row.used} max={row.max} ceiling={ceilingOf(row)} label={name} valueText={text} />
    </div>
  );
}

export function PlanUsage({ project, className }: { project: ProjectInfo; className: string }) {
  const usage = useTransport().useUsage(project.isOwner ? project._id : null);
  const openBilling = useContext(OpenBillingContext);
  const [all, setAll] = useState(false);
  const listId = useId();
  if (usage.status !== "ready" || usage.data === null) return null;
  const { plan, rows, unlimited, upgradeUrl } = usage.data;
  return (
    <section className={`${className} plan-usage`} aria-label="Plan">
      <div className="row between">
        <strong>{plan} plan</strong>
        {openBilling !== null ? (
          <button type="button" className="link-btn" onClick={() => openBilling.open()}>
            Plan and billing
          </button>
        ) : (
          upgradeUrl !== undefined && (
            <a className="link-btn" href={upgradeUrl} target="_blank" rel="noreferrer noopener">
              Upgrade
            </a>
          )
        )}
      </div>
      <div id={listId} className="plan-usage-rows">
        {(all ? rows : rows.filter(shownInSummary)).map((row) => (
          <UsageMeter key={`${row.metric}-${row.period}`} row={row} />
        ))}
        {(all ? unlimited : unlimited?.filter((row) => AI_CREDITS.includes(row.metric)))?.map((row) => (
          <div key={`${row.metric}-${row.period}`} className="row between usage-unlimited">
            <span>{usageName(row)}</span>
            <span className="note">{amount(row.metric, row.used)} · Unlimited</span>
          </div>
        ))}
        {all && <p className="note">Projects, images, and Critiqs AI credits count for the whole organization.</p>}
      </div>
      <div>
        <button type="button" className="link-btn" aria-expanded={all} aria-controls={listId} onClick={() => setAll(!all)}>
          {all ? "Less" : "All usage"}
        </button>
      </div>
    </section>
  );
}

/**
 * Your trackers in project setup, after the project is created: which of the
 * trackers the backend offers the person has connected, opening Your trackers
 * to connect one, so tickets can be made from comments.
 */
function YourTrackersRow({ offered, onOpen }: { offered: TicketsConfig; onOpen: () => void }) {
  const accounts = useTransport().tickets?.useTrackerAccounts(true);
  const names = offered.trackers.map(({ id }) => TRACKERS.find((entry) => entry.id === id)?.label ?? id);
  const connected =
    accounts?.status === "ready"
      ? offered.trackers.filter(({ id }) => accounts.data.some((account) => account.tracker === id)).map(({ id }) => TRACKERS.find((entry) => entry.id === id)?.label ?? id)
      : null;
  return (
    <section className="setup-section" aria-label="Your trackers">
      <div className="ds-group">
        <NavRow label="Your trackers" value={connected === null ? "" : connected.length === 0 ? "None connected" : connected.join(", ")} onClick={onOpen} />
      </div>
      <p className="note">
        Connect {names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")}, or ${names.at(-1)}`} to turn comments into tickets, as you.
      </p>
    </section>
  );
}
