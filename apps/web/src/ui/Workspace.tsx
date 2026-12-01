import { type OrganizationSummary, type ProjectLookup, validReviewUrl, type WorkspaceProject } from "@critiqs/core";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { failureMessage, type NewProject, useAcceptInvites, useAuth, useBackend } from "../backend.ts";
import { copyPending } from "../clipboard.ts";
import { copy } from "../copy.ts";
import { defaultProjectName, newCreateKey } from "../flow.ts";
import { ChevronDownIcon, fullTime, Menu, MenuItem, relativeTime, Select, useMenu } from "../shared.ts";
import {
  type ElsewhereReason,
  elsewhereReason,
  matchingProjects,
  ownPage,
  PASTE_IDLE,
  type PasteAction,
  type PasteProject,
  type PasteState,
  parseReviewTarget,
  pasteReducer,
  type RequestKeys,
  requestKeys,
  type ReviewTarget,
  reviewUrlFor,
  rowReview,
  type SiteChoice,
  siteReviewUrl,
} from "../workspace.ts";
import { Heading, SignInButton } from "./parts.tsx";
import { projectSetupUrl } from "./Ways.tsx";

// The signed-in person's workspace, at /workspace: paste a prototype's link
// to land on its review page, or pick up a project below with its open and
// unread comments. The flow's rules live in workspace.ts; this draws them.

/**
 * Which navigation the page is on. Leaving for a review page, and coming back
 * to this page from the browser's cache, each start a new one, so an answer
 * asked for before either opens nothing: one click leaves the page once.
 */
let navigation = 0;
if (typeof window !== "undefined") {
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) navigation++;
  });
}

/**
 * Starts a request that may send the tab to a review page: call it when the
 * request starts, and call what it returns with the address. The address
 * opens unless, by then, the person who asked has signed out or another
 * person signed in, the page that asked is gone, the tab already left for
 * another review page, or the browser has shown this page again from its
 * cache: an answer that arrives late opens nothing.
 */
function useNavigate(): () => (address: string) => void {
  const auth = useAuth();
  const asker = useRef(auth.reviewer?.id ?? null);
  const current = useRef<string | null>(null);
  current.current = auth.ready ? (auth.reviewer?.id ?? null) : null;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  asker.current ??= current.current;
  return useCallback(() => {
    const started = navigation;
    return (address: string) => {
      if (started !== navigation || !mounted.current || current.current === null || current.current !== asker.current) return;
      navigation++;
      window.location.assign(address);
    };
  }, []);
}

/** Runs `reset` when the browser shows this page again from its cache, as Back from the review page does, so nothing stays "Opening…". */
function useRestored(reset: () => void) {
  const latest = useRef(reset);
  latest.current = reset;
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) latest.current();
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);
}

/** Request keys for this page's creates (`requestKeys` in workspace.ts), kept for the page's life. */
function useRequestKeys(): RequestKeys {
  const keys = useRef<RequestKeys | null>(null);
  keys.current ??= requestKeys(newCreateKey);
  return keys.current;
}

/**
 * `website`: the Critiqs website the backend issues review links on, when it
 * reports one; with the page's own origin, the origins whose review links a
 * pasted link opens directly, never saving one as a project's address.
 */
export function Workspace({ extensionUrl, website = null }: { extensionUrl: string; website?: string | null }) {
  const auth = useAuth();
  useAcceptInvites();
  useEffect(() => {
    document.title = copy.workspace.documentTitle;
  }, []);
  if (auth.reviewer === null || !auth.ready) {
    return (
      <>
        <Heading title={copy.workspace.title} lead={copy.workspace.signIn} />
        <SignInButton />
        <p className="note">
          {copy.workspace.newHere}{" "}
          <a className="quiet" href="/start">
            {copy.workspace.getStarted}
          </a>
        </p>
      </>
    );
  }
  return <SignedIn extensionUrl={extensionUrl} website={website} />;
}

function SignedIn({ extensionUrl, website }: { extensionUrl: string; website: string | null }) {
  const backend = useBackend();
  const workspace = backend.useWorkspace(true);
  const organizations = backend.useOrganizations(true);
  const projects = workspace.status === "ready" ? workspace.data.projects : [];
  const choices = organizations.status === "ready" ? organizations.data : [];
  return (
    <>
      <Heading title={copy.workspace.title} />
      <PasteBar projects={projects} organizations={choices} ready={workspace.status !== "loading" && organizations.status !== "loading"} extensionUrl={extensionUrl} website={website} />
      <section className="workspace-projects" aria-label={copy.workspace.projects}>
        {workspace.status === "loading" && <p className="note">{copy.loading}</p>}
        {workspace.status === "error" && (
          <p className="error" role="alert">
            {copy.workspace.failed(workspace.message)}
          </p>
        )}
        {workspace.status === "ready" && <ProjectList projects={workspace.data.projects} complete={workspace.data.complete} organizations={choices} extensionUrl={extensionUrl} />}
      </section>
    </>
  );
}

/**
 * Paste a link, press Review: the link's project, or a new one, opens on the
 * review page. Several matching projects ask which; a new project asks
 * which organization for someone in several. A link that can't open here
 * says why, with the ways that work.
 */
function PasteBar({
  projects,
  organizations,
  ready,
  extensionUrl,
  website,
}: {
  projects: readonly WorkspaceProject[];
  organizations: readonly OrganizationSummary[];
  ready: boolean;
  extensionUrl: string;
  website: string | null;
}) {
  const backend = useBackend();
  const fieldId = useId();
  const errorId = useId();
  const chooseLabel = useId();
  const organizationLabel = useId();
  const [text, setText] = useState("");
  const [state, setState] = useState<PasteState>(PASTE_IDLE);
  const current = useRef(state);
  // Each Review is one attempt; answers to an earlier one, cancelled or replaced, change nothing.
  const attempt = useRef(0);
  // The navigation an attempt may make, taken when Review is pressed: a row or another tab leaving first ends it.
  const going = useRef<(address: string) => void>(() => {});
  const context = { organizations, liveLinks: backend.reviewLinks?.live === true };
  const busy = state.step === "finding" || state.step === "creating" || state.step === "opening";
  const navigate = useNavigate();
  const requestKey = useRequestKeys();
  const websites = website === null ? [window.location.origin] : [window.location.origin, website];
  const organizationChoice = useRef<HTMLDivElement>(null);

  // Coming back to this page from the review page restores it as it was left, opening: it starts over.
  useRestored(() => cancel());
  // The answer the flow now asks for takes focus, as the control that asked is still on Review.
  useEffect(() => {
    if (state.step === "organization") organizationChoice.current?.querySelector<HTMLElement>(".ds-select")?.focus();
  }, [state.step]);
  // Answers to an attempt that outlived the page change nothing.
  useEffect(
    () => () => {
      attempt.current++;
    },
    [],
  );

  /** Moves the flow on, unless `mine` is an attempt that has since ended; then does what the new step needs. */
  const step = (action: PasteAction, mine: number) => {
    if (mine !== attempt.current) return;
    const next = pasteReducer(current.current, action, context);
    current.current = next;
    setState(next);
    if (next.step === "creating") void create(next.target, next.organizationId, mine);
    else if (next.step === "opening") void open(next.target, next.project, mine);
  };

  const submit = async () => {
    if (busy || !ready) return;
    const mine = ++attempt.current;
    going.current = navigate();
    const parsed = parseReviewTarget(text);
    // A review link pasted here opens as it is; any other page of Critiqs's website is no prototype.
    const own = parsed === null ? null : ownPage(parsed.url, websites);
    if (own?.kind === "review") return going.current(own.href);
    const target = own === null ? parsed : null;
    step({ type: "submit", target, error: text.trim() === "" ? copy.workspace.empty : own !== null ? copy.workspace.ownSite : copy.workspace.invalid }, mine);
    if (target === null) return;
    let lookup: ProjectLookup = { status: "none" };
    try {
      lookup = await backend.findProjectsForOrigin(target.url.origin);
    } catch {
      // The workspace's own addresses still match.
    }
    step({ type: "matched", matches: matchingProjects(target.url, projects, lookup), ask: lookup.status === "choose" }, mine);
  };

  const create = async (target: ReviewTarget, organizationId: string | null, mine: number) => {
    const name = defaultProjectName({ text: "", error: null, url: target.url.href });
    const reviewUrl = validReviewUrl(target.url.href);
    const project: NewProject = { name, reviewUrl, organizationId, answers: {}, stack: null };
    try {
      const id = await requestKey(`project ${organizationId ?? ""} ${target.url.href}`, (idempotencyKey) => backend.createProject(backend.createKeys ? { ...project, idempotencyKey } : project));
      // Its creator manages it.
      step({ type: "created", project: { _id: id, name, reviewUrl, isOwner: true } }, mine);
    } catch (failure) {
      step({ type: "failed", error: failureMessage(failure, copy.workspace.createFailed) }, mine);
    }
  };

  const open = async (target: ReviewTarget, project: PasteProject, mine: number) => {
    const go = going.current;
    try {
      const address = await requestKey(`link ${project._id} ${target.url.href}`, (key) => reviewUrlFor(backend, project._id, target.url, key));
      if (mine === attempt.current) go(address);
    } catch (failure) {
      step({ type: "failed", error: failureMessage(failure, copy.workspace.openFailed) }, mine);
    }
  };

  const cancel = () => {
    attempt.current++;
    current.current = PASTE_IDLE;
    setState(PASTE_IDLE);
  };

  const error = state.step === "idle" ? state.error : null;
  return (
    <form
      className="workspace-paste"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={fieldId} className="note">
        {copy.workspace.link}
      </label>
      <div className="field-row">
        <input
          id={fieldId}
          className="field"
          type="url"
          inputMode="url"
          autoComplete="url"
          spellCheck={false}
          placeholder={copy.workspace.placeholder}
          value={text}
          readOnly={busy}
          aria-invalid={error !== null}
          aria-describedby={error !== null ? errorId : undefined}
          onChange={(event) => {
            setText(event.target.value);
            // A changed link starts over: a question about the old one no longer applies.
            if (!busy && state !== PASTE_IDLE) cancel();
          }}
        />
        <button type="submit" className="btn primary" disabled={busy || !ready}>
          {state.step === "finding" ? copy.workspace.finding : state.step === "creating" ? copy.workspace.creating : state.step === "opening" ? copy.workspace.opening : copy.workspace.review}
        </button>
      </div>
      {error !== null && (
        <p className="error" id={errorId} role="alert">
          {error}
        </p>
      )}
      {state.step === "choose" && (
        <div className="workspace-step">
          <p className="note" id={chooseLabel}>
            {copy.workspace.whichProject}
          </p>
          <div className="project-list" role="group" aria-labelledby={chooseLabel}>
            {state.matches.map((project) => (
              <button key={project._id} type="button" onClick={() => step({ type: "pick", project }, attempt.current)}>
                <span className="project-name">{project.name}</span>
                <span className="note">{hostOf(project.reviewUrl) ?? copy.workspace.noAddress}</span>
              </button>
            ))}
            <button type="button" onClick={() => step({ type: "new" }, attempt.current)}>
              <span className="project-name">{copy.workspace.newProject}</span>
              <span className="note">{copy.workspace.newProjectDetail(state.target.url.host)}</span>
            </button>
          </div>
          <div className="actions">
            <button type="button" className="quiet" onClick={cancel}>
              {copy.workspace.cancel}
            </button>
          </div>
        </div>
      )}
      {state.step === "organization" && (
        <div className="workspace-step" ref={organizationChoice}>
          <div className="organization">
            <span className="note" id={organizationLabel}>
              {copy.workspace.organization}
            </span>
            <Select
              value={state.organizationId}
              options={organizations.map((organization) => ({ value: organization.id, label: organization.name }))}
              labelledBy={organizationLabel}
              onChange={(organizationId) => step({ type: "organization", organizationId }, attempt.current)}
            />
          </div>
          <div className="actions">
            <button type="button" className="btn" onClick={() => step({ type: "create" }, attempt.current)}>
              {copy.workspace.createAndReview}
            </button>
            <button type="button" className="quiet" onClick={cancel}>
              {copy.workspace.cancel}
            </button>
          </div>
        </div>
      )}
      {state.step === "elsewhere" && (
        <div className="workspace-step" role="status">
          <Elsewhere reason={state.reason} projectId={state.project._id} prototype={state.target.url.href} extensionUrl={extensionUrl} />
        </div>
      )}
    </form>
  );
}

/** Why a prototype can't open in a review link here, and the ways that work: the extension and installing Critiqs, or the prototype itself. */
function Elsewhere({ reason, projectId, prototype, extensionUrl }: { reason: ElsewhereReason; projectId: string; prototype: string | null; extensionUrl: string }) {
  return (
    <>
      <p>{copy.workspace.elsewhere[reason]}</p>
      <div className="actions">
        {reason !== "not-owner" && (
          <>
            <a className="btn small" href={extensionUrl} target="_blank" rel="noreferrer noopener">
              {copy.workspace.getExtension}
            </a>
            <a className="btn small" href={projectSetupUrl(projectId)}>
              {copy.workspace.install}
            </a>
          </>
        )}
        {prototype !== null && (
          <a className="btn small" href={prototype} target="_blank" rel="noreferrer noopener">
            {copy.workspace.openPrototype}
          </a>
        )}
      </div>
    </>
  );
}

/**
 * A row's Open review, with Choose a site beside it when the person can open
 * the project on more than one site: a menu of each site by name, the
 * primary one first and marked as the default.
 */
function OpenReview({ label, sites, disabled, onOpen, onSite }: { label: string; sites: readonly SiteChoice[]; disabled: boolean; onOpen: () => void; onSite: (choice: SiteChoice) => void }) {
  const menu = useMenu();
  const open = (
    <button type="button" className="btn small" disabled={disabled} onClick={onOpen}>
      {label}
    </button>
  );
  if (sites.length === 0) return open;
  return (
    <span className="split-btn">
      {open}
      <button type="button" className="btn small split-btn-menu" aria-label={copy.workspace.chooseSite} aria-haspopup="menu" aria-expanded={menu.open} disabled={disabled} onClick={menu.toggle}>
        <ChevronDownIcon />
      </button>
      {menu.open && (
        <Menu anchor={menu.anchor!} onClose={menu.close}>
          {sites.map((choice) => (
            <MenuItem
              key={choice.origin}
              detail={choice.primary ? copy.workspace.defaultSite : undefined}
              onSelect={() => {
                menu.close();
                onSite(choice);
              }}
            >
              {choice.name}
            </MenuItem>
          ))}
        </Menu>
      )}
    </span>
  );
}

/** The host of a saved review address, for a row; null for none or one that doesn't parse. */
function hostOf(address: string | null): string | null {
  if (address === null) return null;
  try {
    return new URL(address).host;
  } catch {
    return null;
  }
}

const ALL = "all";

/**
 * The person's projects, newest activity first, as rows: searched by name or
 * address, and for someone in several organizations, one organization or
 * all of them under each one's name.
 */
function ProjectList({ projects, complete, organizations, extensionUrl }: { projects: readonly WorkspaceProject[]; complete: boolean; organizations: readonly OrganizationSummary[]; extensionUrl: string }) {
  const organizationLabel = useId();
  const [search, setSearch] = useState("");
  const [organization, setOrganization] = useState(ALL);
  const several = organizations.length > 1;
  const query = search.trim().toLowerCase();
  const shown = projects.filter(
    (project) =>
      (organization === ALL || project.organization?.id === organization) &&
      (query === "" || project.name.toLowerCase().includes(query) || (project.reviewUrl ?? "").toLowerCase().includes(query)),
  );
  const groups = several && organization === ALL ? groupByOrganization(shown, organizations) : [{ id: ALL, name: null, projects: shown }];
  if (projects.length === 0) return <p className="note">{copy.workspace.none}</p>;
  return (
    <>
      <div className="workspace-tools">
        <input className="field" type="search" placeholder={copy.workspace.search} aria-label={copy.workspace.search} value={search} onChange={(event) => setSearch(event.target.value)} />
        {several && (
          <>
            <span className="visually-hidden" id={organizationLabel}>
              {copy.workspace.organization}
            </span>
            <Select
              value={organization}
              options={[{ value: ALL, label: copy.workspace.allOrganizations }, ...organizations.map((choice) => ({ value: choice.id, label: choice.name }))]}
              labelledBy={organizationLabel}
              onChange={setOrganization}
            />
          </>
        )}
      </div>
      {shown.length === 0 ? (
        <p className="note">{query === "" ? copy.workspace.none : copy.workspace.noMatch(search.trim())}</p>
      ) : (
        groups.map((group) => (
          <div key={group.id}>
            {group.name !== null && <h2 className="workspace-group-label">{group.name}</h2>}
            <ul className="workspace-list">
              {group.projects.map((project) => (
                <ProjectRow key={project._id} project={project} extensionUrl={extensionUrl} />
              ))}
            </ul>
          </div>
        ))
      )}
      {!complete && <p className="note">{copy.workspace.incomplete}</p>}
    </>
  );
}

/** Projects under their organization's name, in the order the person's organizations come; those in none last. */
function groupByOrganization(projects: readonly WorkspaceProject[], organizations: readonly OrganizationSummary[]): { id: string; name: string; projects: WorkspaceProject[] }[] {
  const groups = new Map<string, { id: string; name: string; projects: WorkspaceProject[] }>();
  for (const organization of organizations) groups.set(organization.id, { id: organization.id, name: organization.name, projects: [] });
  const none = { id: "", name: copy.workspace.noOrganization, projects: [] as WorkspaceProject[] };
  for (const project of projects) {
    const id = project.organization?.id;
    if (id === undefined) {
      none.projects.push(project);
      continue;
    }
    if (!groups.has(id)) groups.set(id, { id, name: project.organization!.name, projects: [] });
    groups.get(id)!.projects.push(project);
  }
  return [...groups.values(), none].filter((group) => group.projects.length > 0);
}

/** What a row is doing: a row action in flight, a copy's result, why its review can't open here, or a failure. */
type RowState =
  | { status: "idle" }
  | { status: "busy"; action: "open" | "copy" }
  | { status: "copied" }
  /** The browser refused the clipboard: the link, selected in a field, to copy by hand. It stays only on this row, for the person who asked. */
  | { status: "copy-refused"; url: string }
  | { status: "elsewhere"; reason: ElsewhereReason }
  | { status: "failed"; message: string };

/**
 * One project: its name, address, open and unread comments, and last
 * activity, which show once they load. Its owners open its review, copy the
 * link, or manage its links; its organization's members open its review on
 * sites a link is served to them on; everyone can open the prototype. Where
 * the person can open more than one site, Choose a site lists them.
 */
function ProjectRow({ project, extensionUrl }: { project: WorkspaceProject; extensionUrl: string }) {
  const backend = useBackend();
  const activity = backend.useProjectActivity(project._id);
  const sites = backend.useSites(project._id);
  const review = rowReview(project, sites.status === "ready" ? sites.data : null);
  const [state, setState] = useState<RowState>({ status: "idle" });
  const host = hostOf(project.reviewUrl);
  const liveLinks = backend.reviewLinks?.live === true;
  // Copy link copies what Open review opens, for owners, who make links.
  const copyTarget = project.isOwner && review.button !== null ? parseReviewTarget(review.button.href) : null;
  const linkable = copyTarget !== null && elsewhereReason(copyTarget, liveLinks, project) === null;
  const busy = state.status === "busy";
  const navigate = useNavigate();
  const requestKey = useRequestKeys();
  const refusedField = useRef<HTMLInputElement>(null);
  useRestored(() => setState((now) => (now.status === "busy" ? { status: "idle" } : now)));
  useEffect(() => {
    if (state.status === "copy-refused") refusedField.current?.select();
  }, [state.status]);

  useEffect(() => {
    if (state.status !== "copied") return;
    const timer = setTimeout(() => setState({ status: "idle" }), 2000);
    return () => clearTimeout(timer);
  }, [state.status]);

  /** Opens the review at `url`: the review address, or one of the project's sites. */
  const openReview = async (url: URL) => {
    // Owners make links, so the address and the deployment decide first, as for a paste.
    const parsed = parseReviewTarget(url.href);
    const reason = project.isOwner && parsed !== null ? elsewhereReason(parsed, liveLinks, project) : null;
    if (reason !== null) return setState({ status: "elsewhere", reason });
    setState({ status: "busy", action: "open" });
    const go = navigate();
    try {
      const address = await requestKey(`link ${url.href}`, (key) => siteReviewUrl(backend, project, url, key));
      if (address === null) return setState({ status: "failed", message: copy.workspace.noSiteLink });
      go(address);
    } catch (failure) {
      setState({ status: "failed", message: failureMessage(failure, copy.workspace.openFailed) });
    }
  };

  const copyLink = async () => {
    if (copyTarget === null) return;
    setState({ status: "busy", action: "copy" });
    try {
      const result = await copyPending(requestKey(`link ${copyTarget.url.href}`, (key) => reviewUrlFor(backend, project._id, copyTarget.url, key)));
      setState(result.copied ? { status: "copied" } : { status: "copy-refused", url: result.text });
    } catch (failure) {
      setState({ status: "failed", message: failureMessage(failure, copy.workspace.openFailed) });
    }
  };

  const details = [host ?? copy.workspace.noAddress];
  // A project with no comments yet says only that.
  if (backend.workspace && activity.status === "ready" && project.lastActivityAt !== null) details.push(copy.workspace.activity(activity.data.open, activity.data.unread, activity.data.partial));
  return (
    <li className="workspace-row">
      <div className="workspace-row-text">
        <strong>{project.name}</strong>
        <span className="note">
          {details.join(" · ")}
          {backend.workspace && (
            <>
              {" · "}
              {project.lastActivityAt === null ? copy.workspace.noComments : <time dateTime={new Date(project.lastActivityAt).toISOString()} title={fullTime(project.lastActivityAt)}>{relativeTime(project.lastActivityAt)}</time>}
            </>
          )}
        </span>
      </div>
      <div className="workspace-row-actions">
        {review.button !== null && (
          <OpenReview label={state.status === "busy" && state.action === "open" ? copy.workspace.opening : copy.workspace.openReview} sites={review.menu} disabled={busy} onOpen={() => void openReview(review.button!)} onSite={(choice) => void openReview(choice.url)} />
        )}
        {project.isOwner && linkable && (
          <button type="button" className={state.status === "copied" ? "btn small copied" : "btn small"} disabled={busy} onClick={() => void copyLink()}>
            <span aria-live="polite">{state.status === "copied" ? copy.workspace.copied : copy.workspace.copyLink}</span>
          </button>
        )}
        {project.isOwner && backend.reviewLinks !== null && (
          <a className="btn small" href={`/review-links/${encodeURIComponent(project._id)}`}>
            {copy.workspace.manage}
          </a>
        )}
        {project.reviewUrl !== null && (
          <a className="btn small" href={project.reviewUrl} target="_blank" rel="noreferrer noopener">
            {copy.workspace.openPrototype}
          </a>
        )}
      </div>
      {state.status === "elsewhere" && (
        <div className="workspace-row-notice" role="status">
          <Elsewhere reason={state.reason} projectId={project._id} prototype={null} extensionUrl={extensionUrl} />
        </div>
      )}
      {state.status === "copy-refused" && (
        <div className="copy-fallback workspace-row-notice" role="alert">
          <span className="note">{copy.selectBelowToCopy}</span>
          <input ref={refusedField} className="field" readOnly value={state.url} aria-label={copy.workspace.copyLink} onFocus={(event) => event.currentTarget.select()} />
        </div>
      )}
      {state.status === "failed" && (
        <p className="error workspace-row-notice" role="alert">
          {state.message}
        </p>
      )}
    </li>
  );
}
