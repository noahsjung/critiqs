import { type OrganizationSummary, type ProjectLookup, validReviewUrl, type WorkspaceProject } from "@critiqs/core";
import { type ReactNode, type RefObject, useCallback, useEffect, useId, useRef, useState } from "react";
import { type Backend, failureMessage, type NewProject, useAcceptInvites, useAuth, useBackend } from "../backend.ts";
import { copyPending } from "../clipboard.ts";
import { copy } from "../copy.ts";
import { defaultProjectName, newCreateKey } from "../flow.ts";
import { ChevronDownIcon, Dialog, DialogHeader, fullTime, Menu, MenuItem, MoreIcon, relativeTime, Select, useMenu } from "../shared.ts";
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
  siteReviewUrl,
} from "../workspace.ts";
import { ExternalIcon, GlobeIcon, LinkIcon, RowsIcon, SettingsIcon, TilesIcon } from "./icons.tsx";
import { Heading, SignInButton } from "./parts.tsx";
import { projectSetupUrl } from "./Ways.tsx";

// The signed-in person's Projects page, at /projects (and /workspace): Add a
// prototype's link to land on its review page, or pick up a project below
// with its open and unread comments. The flow's rules live in workspace.ts;
// this draws them.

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
  const [adding, setAdding] = useState(false);
  // The page's, not Add's: closing Add while a create is on the way and adding the same link again resends it under the same key, making one project.
  const requestKey = useRequestKeys();
  const projects = workspace.status === "ready" ? workspace.data.projects : [];
  const choices = organizations.status === "ready" ? organizations.data : [];
  const add = () => setAdding(true);
  return (
    <>
      <div className="workspace-header">
        <Heading title={copy.workspace.title} />
        <button type="button" className="btn primary" onClick={add}>
          {copy.workspace.add}
        </button>
      </div>
      {adding && (
        <AddDialog
          projects={projects}
          organizations={choices}
          ready={workspace.status !== "loading" && organizations.status !== "loading"}
          extensionUrl={extensionUrl}
          website={website}
          requestKey={requestKey}
          onClose={() => setAdding(false)}
        />
      )}
      <section className="workspace-projects" aria-label={copy.workspace.projects}>
        {workspace.status === "loading" && <p className="note">{copy.loading}</p>}
        {workspace.status === "error" && (
          <p className="error" role="alert">
            {copy.workspace.failed(workspace.message)}
          </p>
        )}
        {workspace.status === "ready" && <ProjectList projects={workspace.data.projects} complete={workspace.data.complete} organizations={choices} extensionUrl={extensionUrl} onAdd={add} />}
      </section>
    </>
  );
}

interface AddProps {
  projects: readonly WorkspaceProject[];
  organizations: readonly OrganizationSummary[];
  ready: boolean;
  extensionUrl: string;
  website: string | null;
  requestKey: RequestKeys;
}

/** Add: a dialog asking for a prototype's link, which opens its review page (`PasteForm`). Closing it ends whatever it was doing. */
function AddDialog({ onClose, ...props }: AddProps & { onClose: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  // The dialog first focuses its first control, Close; this effect runs after the dialog's, so the link it asks for takes focus.
  useEffect(() => field.current?.focus(), []);
  useInertBehind(layer);
  return (
    <div ref={layer}>
      <Dialog label={copy.workspace.addTitle} onClose={onClose}>
        <DialogHeader title={copy.workspace.addTitle} onClose={onClose} />
        <PasteForm {...props} field={field} />
      </Dialog>
    </div>
  );
}

/**
 * While mounted, makes the whole page outside `layer` inert, so Tab, the
 * pointer and screen readers stay in the dialog it holds. The page comes
 * back before the dialog gives focus back to the control that opened it, as
 * a parent's cleanup runs before its children's.
 */
function useInertBehind(layer: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const behind: Element[] = [];
    for (let node = layer.current; node?.parentElement != null && node !== document.body; node = node.parentElement) {
      for (const sibling of node.parentElement.children) {
        if (sibling === node || sibling.hasAttribute("inert")) continue;
        sibling.setAttribute("inert", "");
        behind.push(sibling);
      }
    }
    return () => {
      for (const element of behind) element.removeAttribute("inert");
    };
  }, [layer]);
}

/**
 * Paste a link, press Add and review: the link's project, or a new one, opens
 * on the review page. Several matching projects ask which; a new project asks
 * which organization for someone in several, and the primary button then
 * creates it. A link that can't open here says why, with the ways that work.
 */
function PasteForm({ projects, organizations, ready, extensionUrl, website, requestKey, field }: AddProps & { field: RefObject<HTMLInputElement | null> }) {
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
  // One primary action: Add and review, or, once a new project's organization is asked, Create and review.
  const primary =
    state.step === "organization"
      ? { label: copy.workspace.createAndReview, run: () => step({ type: "create" }, attempt.current) }
      : {
          label: state.step === "finding" ? copy.workspace.finding : state.step === "creating" ? copy.workspace.creating : state.step === "opening" ? copy.workspace.opening : copy.workspace.addAndReview,
          run: () => void submit(),
        };
  return (
    <form
      className="workspace-paste"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        primary.run();
      }}
    >
      <label htmlFor={fieldId} className="note">
        {copy.workspace.link}
      </label>
      <input
        ref={field}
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
        </div>
      )}
      {state.step === "elsewhere" && (
        <div className="workspace-step" role="status">
          <Elsewhere reason={state.reason} projectId={state.project._id} prototype={state.target.url.href} extensionUrl={extensionUrl} />
        </div>
      )}
      <div className="ds-actions">
        <button type="submit" className="btn primary" disabled={busy || !ready}>
          {primary.label}
        </button>
      </div>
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

/** One item of a row's menus, with its icon: an action, or a link (`newTab` opens it in a new tab with no referrer). */
type RowAction = { label: string; icon: ReactNode; detail?: string } & ({ run: () => void } | { href: string; newTab?: boolean });

/** A button that opens a menu of a row's actions: More (⋯), or Open review's list of sites. Nothing shows without actions. */
function RowMenu({ label, className, actions, disabled, children }: { label: string; className: string; actions: readonly RowAction[]; disabled: boolean; children: ReactNode }) {
  const menu = useMenu();
  if (actions.length === 0) return null;
  return (
    <>
      <button type="button" className={className} aria-label={label} aria-haspopup="menu" aria-expanded={menu.open} disabled={disabled} onClick={menu.toggle}>
        {children}
      </button>
      {menu.open && (
        <Menu anchor={menu.anchor!} onClose={menu.close}>
          {/* Two sites may share a name, so an item is known by its place. */}
          {actions.map((action, index) =>
            "href" in action ? (
              // An anchor, so the browser treats it as a link; it still navigates once the menu it was in has closed.
              <a
                key={index}
                role="menuitem"
                className="menu-item"
                href={action.href}
                {...(action.newTab ? { target: "_blank", rel: "noreferrer noopener" } : {})}
                onClick={menu.close}
              >
                {action.icon}
                {action.label}
              </a>
            ) : (
              <MenuItem
                key={index}
                detail={action.detail}
                onSelect={() => {
                  menu.close();
                  action.run();
                }}
              >
                {action.icon}
                {action.label}
              </MenuItem>
            ),
          )}
        </Menu>
      )}
    </>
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

/** How the list draws projects: rows, or tiles in a grid with a larger thumbnail. */
type Layout = "rows" | "tiles";
const LAYOUTS: readonly Layout[] = ["rows", "tiles"];
/** Where this browser remembers the layout last chosen. */
const LAYOUT_KEY = "critiqs:projects-layout";

/** The layout last chosen in this browser, remembered when it changes; rows when none is, or storage is refused. */
function useLayout(): [Layout, (layout: Layout) => void] {
  const [layout, setLayout] = useState<Layout>(() => {
    try {
      return localStorage.getItem(LAYOUT_KEY) === "tiles" ? "tiles" : "rows";
    } catch {
      return "rows";
    }
  });
  const choose = (next: Layout) => {
    setLayout(next);
    try {
      localStorage.setItem(LAYOUT_KEY, next);
    } catch {
      // Storage refused: the choice holds until the page closes.
    }
  };
  return [layout, choose];
}

/** Rows or Tiles, as one segmented control of icons, each named for screen readers and in its tooltip. */
function LayoutSwitch({ layout, onChange }: { layout: Layout; onChange: (layout: Layout) => void }) {
  return (
    <div className="segmented workspace-layout" role="group" aria-label={copy.workspace.layout}>
      {LAYOUTS.map((choice) => (
        <button key={choice} type="button" aria-label={copy.workspace.layouts[choice]} title={copy.workspace.layouts[choice]} aria-pressed={layout === choice} onClick={() => onChange(choice)}>
          {choice === "rows" ? <RowsIcon /> : <TilesIcon />}
        </button>
      ))}
    </div>
  );
}

/**
 * A project's picture: its saved screenshot (`image`) when there is one the
 * browser can show, else its name's first letter on a neutral box.
 * Decorative: the name is beside it.
 */
function ProjectThumbnail({ name, image = null }: { name: string; image?: string | null }) {
  // The image that failed to decode, if any: the letter shows in its place.
  const [broken, setBroken] = useState<string | null>(null);
  if (image !== null && image !== broken) return <img className="workspace-thumb" src={image} alt="" loading="lazy" onError={() => setBroken(image)} />;
  return (
    <span className="workspace-thumb" aria-hidden="true">
      {Array.from(name.trim())[0]?.toLocaleUpperCase() ?? ""}
    </span>
  );
}

/** Thumbnail images read on this page, by backend and address: a row that leaves the list and comes back, as a search changes, reads none again. */
const thumbnails = new WeakMap<Backend, Map<string, Promise<Blob | null>>>();

/**
 * A project's thumbnail as an address the page can show (an object URL of its
 * image, read with the person's sign-in), or null while it loads, when it has
 * none, and when it can't be read: the letter shows instead.
 */
function useThumbnailImage(url: string | null): string | null {
  const backend = useBackend();
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    setImage(null);
    if (url === null) return;
    const read = thumbnails.get(backend) ?? new Map<string, Promise<Blob | null>>();
    thumbnails.set(backend, read);
    let loading = read.get(url);
    if (loading === undefined) {
      loading = backend.loadThumbnail(url).catch(() => null);
      read.set(url, loading);
    }
    let shown: string | null = null;
    let cancelled = false;
    void loading.then((blob) => {
      // A failed read is tried again the next time the row shows.
      if (blob === null) read.delete(url);
      if (cancelled || blob === null) return;
      shown = URL.createObjectURL(blob);
      setImage(shown);
    });
    return () => {
      cancelled = true;
      if (shown !== null) URL.revokeObjectURL(shown);
    };
  }, [backend, url]);
  return image;
}

/**
 * The person's projects, newest activity first, as rows or tiles: searched
 * by name or address, and for someone in several organizations, one
 * organization or all of them under each one's name.
 */
function ProjectList({
  projects,
  complete,
  organizations,
  extensionUrl,
  onAdd,
}: {
  projects: readonly WorkspaceProject[];
  complete: boolean;
  organizations: readonly OrganizationSummary[];
  extensionUrl: string;
  onAdd: () => void;
}) {
  const organizationLabel = useId();
  const [search, setSearch] = useState("");
  const [organization, setOrganization] = useState(ALL);
  const [layout, setLayout] = useLayout();
  const several = organizations.length > 1;
  const query = search.trim().toLowerCase();
  const shown = projects.filter(
    (project) =>
      (organization === ALL || project.organization?.id === organization) &&
      (query === "" || project.name.toLowerCase().includes(query) || (project.reviewUrl ?? "").toLowerCase().includes(query)),
  );
  const groups = several && organization === ALL ? groupByOrganization(shown, organizations) : [{ id: ALL, name: null, projects: shown }];
  if (projects.length === 0) {
    return (
      <div className="workspace-empty">
        <p className="note">{copy.workspace.none}</p>
        <button type="button" className="btn" onClick={onAdd}>
          {copy.workspace.add}
        </button>
      </div>
    );
  }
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
        <LayoutSwitch layout={layout} onChange={setLayout} />
      </div>
      {shown.length === 0 ? (
        <p className="note">{query === "" ? copy.workspace.none : copy.workspace.noMatch(search.trim())}</p>
      ) : (
        groups.map((group) => (
          <div key={group.id}>
            {group.name !== null && <h2 className="workspace-group-label">{group.name}</h2>}
            <ul className={`workspace-list ${layout}`}>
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
 * activity, which show once they load. Open review opens its review on the
 * primary site (`rowReview`), and its hit area covers the whole row; where
 * the person can open more than one site, the chevron beside it lists them
 * all. Its organization's members open it only on a site a link is served
 * to them on. More holds the rest: Copy review link and Manage review links
 * for its owners, and Open site outside Critiqs for everyone.
 */
function ProjectRow({ project, extensionUrl }: { project: WorkspaceProject; extensionUrl: string }) {
  const backend = useBackend();
  const activity = backend.useProjectActivity(project._id);
  const sites = backend.useSites(project._id);
  const review = rowReview(project, sites.status === "ready" ? sites.data : null);
  const [state, setState] = useState<RowState>({ status: "idle" });
  const host = hostOf(project.reviewUrl);
  const liveLinks = backend.reviewLinks?.live === true;
  // Copy review link copies what the row opens, for owners, who make links.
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

  const sitesToOpen: RowAction[] = review.menu.map((choice) => ({
    label: copy.workspace.openOn(choice.name),
    icon: <GlobeIcon />,
    detail: choice.primary ? copy.workspace.defaultSite : undefined,
    run: () => void openReview(choice.url),
  }));
  const actions: RowAction[] = [
    ...(project.isOwner && linkable ? [{ label: copy.workspace.copyLink, icon: <LinkIcon />, run: () => void copyLink() }] : []),
    ...(project.isOwner && backend.reviewLinks !== null ? [{ label: copy.workspace.manage, icon: <SettingsIcon />, href: `/review-links/${encodeURIComponent(project._id)}` }] : []),
    // The default site's own address, outside any review link.
    ...(project.reviewUrl !== null ? [{ label: copy.workspace.openOutside, icon: <ExternalIcon />, href: project.reviewUrl, newTab: true }] : []),
  ];

  const image = useThumbnailImage(project.thumbnail?.url ?? null);
  const details = [host ?? copy.workspace.noAddress];
  // A project with no comments yet says only that.
  if (backend.workspace && activity.status === "ready" && project.lastActivityAt !== null) details.push(copy.workspace.activity(activity.data.open, activity.data.unread, activity.data.partial));
  const status = state.status === "busy" ? (state.action === "open" ? copy.workspace.opening : copy.workspace.copying) : state.status === "copied" ? copy.workspace.copied : null;
  return (
    <li className="workspace-row">
      <ProjectThumbnail name={project.name} image={image} />
      <div className="workspace-row-text">
        <strong className="workspace-row-name">{project.name}</strong>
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
          <span className={`workspace-open${sitesToOpen.length > 0 ? " split" : ""}`}>
            <button type="button" className="btn small workspace-row-open" aria-label={copy.workspace.openReviewOf(project.name)} disabled={busy} onClick={() => void openReview(review.button!)}>
              {copy.workspace.openReview}
            </button>
            <RowMenu label={copy.workspace.chooseSite(project.name)} className="btn small workspace-open-sites" actions={sitesToOpen} disabled={busy}>
              <ChevronDownIcon />
            </RowMenu>
          </span>
        )}
        <RowMenu label={copy.workspace.more(project.name)} className="icon-btn workspace-row-more" actions={actions} disabled={busy}>
          <MoreIcon />
        </RowMenu>
      </div>
      <span className="workspace-row-status note" role="status">
        {status}
      </span>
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
