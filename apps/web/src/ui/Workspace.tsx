import {
  type DeletedProject,
  type DeletedProjects,
  type OrganizationSummary,
  PROJECT_RESTORE_WINDOW_DAYS,
  type ProjectLookup,
  type SiteLookup,
  validReviewUrl,
  type WorkspaceProject,
} from "@critiqs/core";
import { Fragment, type ReactNode, type RefObject, useCallback, useEffect, useId, useRef, useState } from "react";
import { type Backend, failureCode, failureMessage, type NewProject, useAcceptInvites, useAuth, useBackend } from "../backend.ts";
import { copy } from "../copy.ts";
import { defaultProjectName, newCreateKey } from "../flow.ts";
import { ChevronDownIcon, Dialog, DialogHeader, fullTime, Menu, MenuItem, MoreIcon, type QueryState, relativeTime, Select, useMenu } from "../shared.ts";
import {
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
  rowSites,
} from "../workspace.ts";
import { consumeDeletedToast, DeleteProjectDialog, formatLocalDate, formatLocalTime, formatShortDate } from "./DeleteProjectDialog.tsx";
import { GlobeIcon, ImageIcon, RowsIcon, SettingsIcon, TilesIcon, TrashIcon } from "./icons.tsx";
import { useOpenSite } from "./OpenSite.tsx";
import { Heading, SignInButton } from "./parts.tsx";
import { ThumbnailDialog } from "./ThumbnailDialog.tsx";
import { projectSetupUrl } from "./Ways.tsx";

// The signed-in person's Projects page, at /projects (and /workspace): Add a
// prototype's link to make its project and install Critiqs on it, or open a
// project's site below, with its open and unread comments. The flow's rules
// live in workspace.ts; this draws them.

/**
 * Which navigation the page is on. Leaving for a project's setup page, and coming back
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
 * Starts a request that may send the tab to another page: call it when the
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

/** Runs `reset` when the browser shows this page again from its cache, as Back from the setup page does, so nothing stays "Opening…". */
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
 * reports one; with the page's own origin, the origins whose pages a pasted
 * link never saves as a project's address.
 */
export function Workspace({ website = null }: { website?: string | null }) {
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
  return <SignedIn website={website} />;
}

function SignedIn({ website }: { website: string | null }) {
  const backend = useBackend();
  const workspace = backend.useWorkspace(true);
  const organizations = backend.useOrganizations(true);
  const deleted = backend.useDeletedProjects(true);
  const [adding, setAdding] = useState(false);
  // The page's, not Add's: closing Add while a create is on the way and adding the same link again resends it under the same key, making one project.
  const requestKey = useRequestKeys();
  const projects = workspace.status === "ready" ? workspace.data.projects : [];
  const choices = organizations.status === "ready" ? organizations.data : [];
  const [organization, setOrganization] = useState(ALL);
  const addButton = useRef<HTMLButtonElement>(null);
  const projectsSection = useRef<HTMLElement>(null);
  const [deletedFocus, setDeletedFocus] = useState<{ deletedId: string; neighborId: string | null } | null>(null);
  const [toast, setToast] = useState<WorkspaceToast | null>(() => {
    const stashed = consumeDeletedToast();
    return stashed === null ? null : { kind: "deleted", ...stashed };
  });
  const [restoreLimit, setRestoreLimit] = useState<{ project: DeletedProject; fallbackMessage: string } | null>(null);
  const add = () => setAdding(true);
  // After deleting a row, move focus to the neighboring project link or the Add button once the row leaves the list (or immediately if already gone).
  useEffect(() => {
    if (deletedFocus === null) return;
    const stillListed = projects.some((project) => project._id === deletedFocus.deletedId);
    const neighbor =
      deletedFocus.neighborId === null
        ? null
        : projectsSection.current?.querySelector<HTMLElement>(`a.workspace-row-name[href="${projectPageUrl(deletedFocus.neighborId)}"]`) ?? null;
    if (stillListed && neighbor === null) return;
    (neighbor ?? addButton.current)?.focus();
    if (!stillListed) setDeletedFocus(null);
  }, [deletedFocus, projects]);
  const handleUndo = useCallback(
    (projectId: string, name: string) => {
      backend.restoreProject(projectId).then(
        () => setToast({ kind: "restored", name }),
        (failure: unknown) => {
          if (failureCode(failure) === "limit") {
            const matched = deleted.status === "ready" ? deleted.data.projects.find((p) => p._id === projectId) : undefined;
            const fallbackProject: DeletedProject = matched ?? {
              _id: projectId,
              name,
              reviewUrl: null,
              deletedAt: Date.now(),
              deletedBy: "",
              deletedByName: null,
              purgeAfter: Date.now() + DAY_MS,
            };
            setToast(null);
            setRestoreLimit({ project: fallbackProject, fallbackMessage: failureMessage(failure, copy.workspace.restoreLimitFallback(name)) });
          } else {
            setToast(null);
          }
        },
      );
    },
    [backend, deleted],
  );
  return (
    <>
      <div className="workspace-header">
        <Heading title={copy.workspace.title} />
        <button ref={addButton} type="button" className="btn primary" onClick={add}>
          {copy.workspace.add}
        </button>
      </div>
      {adding && (
        <AddDialog
          projects={projects}
          organizations={choices}
          ready={workspace.status !== "loading" && organizations.status !== "loading"}
          website={website}
          requestKey={requestKey}
          onClose={() => setAdding(false)}
        />
      )}
      <section ref={projectsSection} className="workspace-projects" aria-label={copy.workspace.projects}>
        {workspace.status === "loading" && <p className="note">{copy.loading}</p>}
        {workspace.status === "error" && (
          <p className="error" role="alert">
            {copy.workspace.failed(workspace.message)}
          </p>
        )}
        {workspace.status === "ready" && (
          <ProjectList
            projects={workspace.data.projects}
            complete={workspace.data.complete}
            organizations={choices}
            organization={organization}
            onOrganizationChange={setOrganization}
            onAdd={add}
            onDeleted={(deletedId, neighborId, name, purgeAfter) => {
              setDeletedFocus({ deletedId, neighborId });
              setToast({ kind: "deleted", projectId: deletedId, name, purgeAfter });
            }}
          />
        )}
      </section>
      {backend.projectDeletion && (
        <RecentlyDeleted
          state={deleted}
          organizationFilter={organization}
          showOrganization={organization === ALL && choices.length > 1}
          onRestored={(name) => setToast({ kind: "restored", name })}
          onLimitReached={(project, fallbackMessage) => setRestoreLimit({ project, fallbackMessage })}
        />
      )}
      {restoreLimit !== null && (
        <RestoreLimitDialog
          project={restoreLimit.project}
          fallbackMessage={restoreLimit.fallbackMessage}
          onClose={() => setRestoreLimit(null)}
        />
      )}
      {toast !== null && (
        <ActionToast
          toast={toast}
          onDismiss={() => setToast(null)}
          onUndo={toast.kind === "deleted" ? () => handleUndo(toast.projectId, toast.name) : undefined}
        />
      )}
    </>
  );
}

interface AddProps {
  projects: readonly WorkspaceProject[];
  organizations: readonly OrganizationSummary[];
  ready: boolean;
  website: string | null;
  requestKey: RequestKeys;
}

/** Add: a dialog asking for a prototype's link, which makes or finds its project and opens its setup page (`PasteForm`). Closing it ends whatever it was doing. */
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
export function useInertBehind(layer: RefObject<HTMLElement | null>) {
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
 * Paste a link, press Add project: the link's project, or a new one, and its
 * setup page, where Critiqs is installed on the site. Several matching
 * projects ask which; a new project asks which organization for someone in
 * several, and the primary button then creates it. No review link is made.
 */
function PasteForm({ projects, organizations, ready, website, requestKey, field }: AddProps & { field: RefObject<HTMLInputElement | null> }) {
  const backend = useBackend();
  const fieldId = useId();
  const errorId = useId();
  const chooseLabel = useId();
  const organizationLabel = useId();
  const [text, setText] = useState("");
  const [state, setState] = useState<PasteState>(PASTE_IDLE);
  const current = useRef(state);
  // Each Add project is one attempt; answers to an earlier one, cancelled or replaced, change nothing.
  const attempt = useRef(0);
  // The navigation an attempt may make, taken when Add project is pressed: another tab leaving first ends it.
  const going = useRef<(address: string) => void>(() => {});
  const context = { organizations };
  const busy = state.step === "finding" || state.step === "creating" || state.step === "opening";
  const navigate = useNavigate();
  const websites = website === null ? [window.location.origin] : [window.location.origin, website];
  const organizationChoice = useRef<HTMLDivElement>(null);

  // Coming back to this page from the setup page restores it as it was left, opening: it starts over.
  useRestored(() => cancel());
  // The answer the flow now asks for takes focus, as the control that asked is still on Add project.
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
    else if (next.step === "opening") going.current(projectSetupUrl(next.project._id));
  };

  const submit = async () => {
    if (busy || !ready) return;
    const mine = ++attempt.current;
    going.current = navigate();
    const parsed = parseReviewTarget(text);
    // A page of Critiqs's own website, a review link's included, is no prototype.
    const target = parsed !== null && ownPage(parsed.url, websites) === null ? parsed : null;
    step({ type: "submit", target, error: text.trim() === "" ? copy.workspace.empty : parsed !== null ? copy.workspace.ownSite : copy.workspace.invalid }, mine);
    if (target === null) return;
    let lookup: ProjectLookup | SiteLookup;
    try {
      lookup = await backend.findProjectsForOrigin(target.url.origin);
    } catch (failure) {
      // The workspace's own projects on the link's origin still match. With none, the link may still be another
      // project's, or this site's in its other form, so only a lookup that answers "none" leads to a new project.
      const listed = matchingProjects(target.url, projects, { status: "none" });
      if (listed.length > 0) step({ type: "matched", matches: listed, ask: false, unchecked: true }, mine);
      else step({ type: "failed", error: failureMessage(failure, copy.workspace.findFailed) }, mine);
      return;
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

  const cancel = () => {
    attempt.current++;
    current.current = PASTE_IDLE;
    setState(PASTE_IDLE);
  };

  const error = state.step === "idle" ? state.error : null;
  // One primary action: Add project, or, once a new project's organization is asked, Create project.
  const primary =
    state.step === "organization"
      ? { label: copy.workspace.createProject, run: () => step({ type: "create" }, attempt.current) }
      : {
          label: state.step === "finding" ? copy.workspace.finding : state.step === "creating" ? copy.workspace.creating : state.step === "opening" ? copy.workspace.opening : copy.workspace.addProject,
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
            {state.unchecked !== true && (
              <button type="button" onClick={() => step({ type: "new" }, attempt.current)}>
                <span className="project-name">{copy.workspace.newProject}</span>
                <span className="note">{copy.workspace.newProjectDetail(state.target.url.host)}</span>
              </button>
            )}
          </div>
          {state.unchecked === true && <p className="note">{copy.workspace.newProjectUnchecked}</p>}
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
      {(state.step === "idle" || state.step === "organization" || state.step === "creating") && <p className="note">{copy.workspace.reviewAccessNote}</p>}
      <div className="ds-actions">
        <button type="submit" className="btn primary" disabled={busy || !ready}>
          {primary.label}
        </button>
      </div>
    </form>
  );
}

/** One item of a row's menus, with its icon: an action, or a link (`newTab` opens it in a new tab with no referrer). */
export type RowAction = { label: string; icon: ReactNode; detail?: string; danger?: boolean; dividerBefore?: boolean } & ({ run: () => void } | { href: string; newTab?: boolean });

/** A button that opens a menu of a row's actions: More (⋯), or Open review's list of sites. Nothing shows without actions. */
export function RowMenu({
  label,
  className,
  actions,
  disabled,
  buttonRef,
  children,
}: {
  label: string;
  className: string;
  actions: readonly RowAction[];
  disabled: boolean;
  /** The menu's button, where a dialog one of its items opened gives focus back. */
  buttonRef?: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  const menu = useMenu();
  if (actions.length === 0) return null;
  return (
    <>
      <button ref={buttonRef} type="button" className={className} aria-label={label} aria-haspopup="menu" aria-expanded={menu.open} disabled={disabled} onClick={menu.toggle}>
        {children}
      </button>
      {menu.open && (
        <Menu anchor={menu.anchor!} onClose={menu.close}>
          {/* Two sites may share a name, so an item is known by its place. */}
          {actions.map((action, index) => (
            <Fragment key={index}>
              {action.dividerBefore && index > 0 && <div className="menu-divider" role="separator" />}
              {"href" in action ? (
                // An anchor, so the browser treats it as a link; it still navigates once the menu it was in has closed.
                <a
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
                  detail={action.detail}
                  danger={action.danger}
                  onSelect={() => {
                    menu.close();
                    action.run();
                  }}
                >
                  {action.icon}
                  {action.label}
                </MenuItem>
              )}
            </Fragment>
          ))}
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
 * Decorative beside the name; with `label`, a picture by that name.
 */
export function ProjectThumbnail({ name, image = null, label }: { name: string; image?: string | null; label?: string }) {
  // The image that failed to decode, if any: the letter shows in its place.
  const [broken, setBroken] = useState<string | null>(null);
  if (image !== null && image !== broken) return <img className="workspace-thumb" src={image} alt={label ?? ""} loading="lazy" onError={() => setBroken(image)} />;
  return (
    <span className="workspace-thumb" {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })}>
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
  organization,
  onOrganizationChange,
  onAdd,
  onDeleted,
}: {
  projects: readonly WorkspaceProject[];
  complete: boolean;
  organizations: readonly OrganizationSummary[];
  organization: string;
  onOrganizationChange: (next: string) => void;
  onAdd: () => void;
  onDeleted: (deletedId: string, neighborId: string | null, name: string, purgeAfter: number) => void;
}) {
  const organizationLabel = useId();
  const [search, setSearch] = useState("");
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
              onChange={onOrganizationChange}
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
              {group.projects.map((project, index) => {
                const neighbor = group.projects[index + 1] ?? group.projects[index - 1] ?? null;
                return (
                  <ProjectRow
                    key={project._id}
                    project={project}
                    onDeleted={({ purgeAfter }) => onDeleted(project._id, neighbor?._id ?? null, project.name, purgeAfter)}
                  />
                );
              })}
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

const NO_SITES: ReturnType<typeof rowSites> = { button: null, menu: [] };

/**
 * One project: its name, address, open and unread comments, and last
 * activity, which show once they load. Its name links to the project's
 * insights page (`/projects/<id>`), and that link's hit area covers the whole
 * row or tile. Open site opens its primary site live in a new tab; where the
 * project has more than one site, the chevron beside it lists them all
 * (`OpenSiteSplit`). More holds Manage sites and Change thumbnail, for its
 * owners.
 */
function ProjectRow({ project, onDeleted }: { project: WorkspaceProject; onDeleted: (result: { deletedAt: number; purgeAfter: number }) => void }) {
  const backend = useBackend();
  const activity = backend.useProjectActivity(project._id);
  const host = hostOf(project.reviewUrl);
  const more = useRef<HTMLButtonElement>(null);
  const [changingThumbnail, setChangingThumbnail] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const actions: RowAction[] = [
    ...(project.isOwner && backend.reviewLinks !== null ? [{ label: copy.workspace.manage, icon: <SettingsIcon />, href: `/sites/${encodeURIComponent(project._id)}` }] : []),
    ...(project.isOwner && backend.customThumbnails ? [{ label: copy.workspace.changeThumbnail, icon: <ImageIcon />, run: () => setChangingThumbnail(true) }] : []),
    ...(project.isOwner && backend.projectDeletion ? [{ label: copy.workspace.deleteProject, icon: <TrashIcon />, danger: true, dividerBefore: true, run: () => setDeleting(true) }] : []),
  ];

  const image = useThumbnailImage(project.thumbnail?.url ?? null);
  const details = [host ?? copy.workspace.noAddress];
  // A project with no comments yet says only that.
  if (backend.workspace && activity.status === "ready" && project.lastActivityAt !== null) details.push(copy.workspace.activity(activity.data.open, activity.data.unread, activity.data.partial));
  return (
    <li className="workspace-row">
      <ProjectThumbnail name={project.name} image={image} />
      <div className="workspace-row-text">
        <a className="workspace-row-name row-link" href={projectPageUrl(project._id)}>
          {project.name}
        </a>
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
        <OpenSiteSplit project={project} />
        <RowMenu label={copy.workspace.more(project.name)} className="icon-btn workspace-row-more" actions={actions} disabled={false} buttonRef={more}>
          <MoreIcon />
        </RowMenu>
      </div>
      {changingThumbnail && <ThumbnailDialog project={project} image={image} returnFocus={more.current} onClose={() => setChangingThumbnail(false)} />}
      {deleting && <DeleteProjectDialog project={project} returnFocus={more.current} onClose={() => setDeleting(false)} onDeleted={onDeleted} />}
    </li>
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;
const TOAST_DURATION_MS = 8_000;

type WorkspaceToast =
  | { kind: "deleted"; projectId: string; name: string; purgeAfter: number }
  | { kind: "restored"; name: string };

/**
 * Collapsible Recently deleted section below active projects on `/projects` (§3).
 * Starts open, follows the active organization filter, hides expired rows, and
 * stays hidden when there are no restorable projects.
 */
function RecentlyDeleted({
  state,
  organizationFilter,
  showOrganization,
  onRestored,
  onLimitReached,
}: {
  state: QueryState<DeletedProjects>;
  organizationFilter: string;
  showOrganization: boolean;
  onRestored: (name: string) => void;
  onLimitReached: (project: DeletedProject, fallbackMessage: string) => void;
}) {
  const headingId = useId();
  const listId = useId();
  const [open, setOpen] = useState(true);
  if (state.status === "loading") return null;
  const now = Date.now();
  const visible =
    state.status === "ready"
      ? state.data.projects.filter(
          (project) =>
            project.purgeAfter > now &&
            (organizationFilter === ALL || project.organization?.id === organizationFilter),
        )
      : [];
  if (state.status === "ready" && visible.length === 0) return null;
  return (
    <section className="workspace-deleted" aria-labelledby={headingId}>
      <div className="workspace-deleted-head">
        <button
          id={headingId}
          type="button"
          className="workspace-deleted-toggle"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((was) => !was)}
        >
          <ChevronDownIcon />
          <span>{copy.workspace.recentlyDeleted}</span>
          {state.status === "ready" && <span className="workspace-deleted-count">{visible.length}</span>}
        </button>
        {open && <p className="note">{copy.workspace.recentlyDeletedNote}</p>}
      </div>
      {open && (
        <div id={listId}>
          {state.status === "error" ? (
            <p className="error" role="alert">
              {copy.workspace.recentlyDeletedFailed(state.message)}
            </p>
          ) : (
            <ul className="workspace-list">
              {visible.map((project) => (
                <DeletedProjectRow
                  key={project._id}
                  project={project}
                  showOrganization={showOrganization}
                  onRestored={onRestored}
                  onLimitReached={onLimitReached}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

function DeletedProjectRow({
  project,
  showOrganization,
  onRestored,
  onLimitReached,
}: {
  project: DeletedProject;
  showOrganization: boolean;
  onRestored: (name: string) => void;
  onLimitReached: (project: DeletedProject, fallbackMessage: string) => void;
}) {
  const backend = useBackend();
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const now = Date.now();
  const remainingMs = Math.max(1, project.purgeAfter - now);
  const isLastDay = remainingMs < DAY_MS;
  const remainingDays = Math.max(1, Math.min(PROJECT_RESTORE_WINDOW_DAYS, Math.ceil(remainingMs / DAY_MS)));
  const urgent = isLastDay || remainingDays <= 3;
  const deletedDate = formatShortDate(project.deletedAt, now);
  const deletedDetail =
    project.deletedByName !== null
      ? copy.workspace.deletedByOn(project.deletedByName, deletedDate)
      : copy.workspace.deletedOn(deletedDate);
  const exactPurgeText = copy.workspace.deletedForGoodAt(formatLocalDate(project.purgeAfter), formatLocalTime(project.purgeAfter));
  const countdownText = isLastDay ? copy.workspace.lastDay(formatLocalTime(project.purgeAfter)) : copy.workspace.daysLeft(remainingDays);
  const monogram = (project.name.trim()[0] ?? "P").toUpperCase();

  const restore = () => {
    if (restoring) return;
    setRestoring(true);
    setError(null);
    backend.restoreProject(project._id).then(
      () => {
        if (!mounted.current) return;
        setRestoring(false);
        onRestored(project.name);
      },
      (failure: unknown) => {
        if (!mounted.current) return;
        setRestoring(false);
        if (failureCode(failure) === "limit") {
          onLimitReached(project, failureMessage(failure, copy.workspace.restoreLimitFallback(project.name)));
        } else {
          setError(failureMessage(failure, copy.workspace.restoreFailed(project.name)));
        }
      },
    );
  };

  return (
    <li className="workspace-row">
      <div className="workspace-thumb deleted" aria-hidden="true">
        {monogram}
      </div>
      <div className="workspace-row-text">
        <span className="workspace-row-name deleted">{project.name}</span>
        <span className="note">
          {showOrganization && project.organization ? `${project.organization.name} · ` : null}
          {deletedDetail}
          {" · "}
          <time
            dateTime={new Date(project.purgeAfter).toISOString()}
            title={exactPurgeText}
            className={`deleted-countdown${urgent ? " urgent" : ""}`}
          >
            {countdownText}
          </time>
          <span className="visually-hidden"> {exactPurgeText}</span>
        </span>
      </div>
      <div className="workspace-row-actions">
        <button
          type="button"
          className="btn small"
          aria-label={copy.workspace.restoreOf(project.name)}
          disabled={restoring}
          aria-busy={restoring || undefined}
          onClick={restore}
        >
          {restoring ? copy.workspace.restoring : copy.workspace.restore}
        </button>
      </div>
      {error !== null && (
        <p className="error workspace-row-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/**
 * Shown when restoring a project hits the organization's active-project limit (D5).
 * Offers `See plans` when an upgrade link is available for the org's billing admin.
 */
function RestoreLimitDialog({
  project,
  fallbackMessage,
  onClose,
}: {
  project: DeletedProject;
  fallbackMessage: string;
  onClose: () => void;
}) {
  const backend = useBackend();
  const layer = useRef<HTMLDivElement>(null);
  useInertBehind(layer);
  const organization = project.organization ?? null;
  const billing = backend.useBillingStatus(organization?.id ?? null);
  const status = billing.status === "ready" ? billing.data : null;
  const upgrade = backend.useUpgradeUrl(status !== null && status.canManage);

  const plan = status === null ? null : status.plans[status.plan];
  const projectLimit = plan?.limits.find((limit) => limit.metric === "projects")?.max ?? null;
  const body =
    organization !== null && plan !== null && projectLimit !== null
      ? copy.workspace.restoreLimitBody(project.name, organization.name, plan.label, projectLimit)
      : fallbackMessage;
  const upgradeUrl = upgrade.status === "ready" ? upgrade.data : null;
  const title = copy.workspace.restoreLimitTitle(project.name);

  return (
    <div ref={layer}>
      <Dialog label={title} onClose={onClose}>
        <DialogHeader title={title} onClose={onClose} />
        <div className="restore-limit-dialog">
          <p>{body}</p>
          {status !== null && !status.canManage && organization !== null && <p className="note">{copy.about.plan.askAdmin(organization.name)}</p>}
          <div className="ds-actions">
            <button type="button" className="btn" onClick={onClose}>
              {copy.workspace.restoreLimitCancel}
            </button>
            {upgradeUrl !== null && (
              <a className="btn primary" href={upgradeUrl} target="_blank" rel="noreferrer noopener">
                {copy.workspace.restoreLimitSeePlans}
              </a>
            )}
          </div>
        </div>
      </Dialog>
    </div>
  );
}

/**
 * Ephemeral confirmation toast for soft delete (with Undo) and restore (§3.3).
 * Stays up for 8 seconds; hover or keyboard focus pauses auto-dismissal.
 */
function ActionToast({ toast, onDismiss, onUndo }: { toast: WorkspaceToast; onDismiss: () => void; onUndo?: () => void }) {
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(onDismiss, TOAST_DURATION_MS);
    return () => clearTimeout(timer);
  }, [toast, paused, onDismiss]);

  const text =
    toast.kind === "deleted"
      ? copy.workspace.toastDeleted(toast.name, formatShortDate(toast.purgeAfter))
      : copy.workspace.toastRestored(toast.name);

  return (
    <div
      className="workspace-toast"
      role="status"
      aria-live="polite"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPaused(false);
      }}
    >
      <span className="workspace-toast-text">{text}</span>
      {onUndo !== undefined && (
        <button type="button" className="workspace-toast-undo" onClick={onUndo}>
          {copy.workspace.toastUndo}
        </button>
      )}
      <button type="button" className="workspace-toast-close" aria-label={copy.workspace.toastDismiss} onClick={onDismiss}>
        ×
      </button>
    </div>
  );
}

/** A project's insights page: its comments and mockups. */
export function projectPageUrl(projectId: string): string {
  return `/projects/${encodeURIComponent(projectId)}`;
}

/**
 * A project's **Open site**: opens its primary site live in a new tab
 * (`rowSites`), and where the project has more than one site, the chevron
 * beside it lists them all. A site without Critiqs installed, in a browser
 * without the extension, asks first (`useOpenSite`). Nothing shows for a
 * project with no site to open. `primary`: the page's one primary action, at
 * full size, as on the project's insights page; else a row's small button.
 */
export function OpenSiteSplit({ project, primary = false }: { project: Pick<WorkspaceProject, "_id" | "name" | "reviewUrl" | "isOwner">; primary?: boolean }) {
  const backend = useBackend();
  const sites = backend.useSites(project._id);
  // Until the sites load, nothing opens: the review address may be a site its owners hid.
  const live = sites.status === "ready" ? rowSites(project, sites.data) : NO_SITES;
  const opener = useOpenSite(project._id, project.isOwner);
  if (live.button === null) return null;
  const sitesToOpen: RowAction[] = live.menu.map((site) => ({
    label: copy.workspace.openOn(site.name),
    icon: <GlobeIcon />,
    detail: site.primary ? copy.workspace.defaultSite : undefined,
    run: () => opener.open(site),
  }));
  const size = primary ? "btn primary" : "btn small";
  return (
    <>
      <span className={`workspace-open${sitesToOpen.length > 0 ? " split" : ""}`}>
        <a className={`${size} workspace-row-open`} aria-label={copy.workspace.openSiteOf(project.name)} {...opener.link(live.button)}>
          {copy.workspace.openSite}
        </a>
        <RowMenu label={copy.workspace.chooseSite(project.name)} className={`${size} workspace-open-sites`} actions={sitesToOpen} disabled={false}>
          <ChevronDownIcon />
        </RowMenu>
      </span>
      {opener.dialog}
    </>
  );
}
