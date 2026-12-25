import { type MockupSummary, type ProjectInfo, type ProjectSite, type ThreadSummary } from "@critiqs/core";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type Backend, useAcceptInvites, useAuth, useBackend } from "../backend.ts";
import type { FirstItems } from "../pages.ts";
import { copy } from "../copy.ts";
import { ALL_SITES, type CommentFilter, commentPlace, commentSummary, isFiltered, mockupPlace, PAGE_SIZE, type SiteNames, shownComments, siteChoices, siteNames, STATUS_FILTERS } from "../insights.ts";
import { BackIcon, fullTime, MoreIcon, relativeTime, Select } from "../shared.ts";
import { siteName } from "../workspace.ts";
import { DeleteProjectDialog, stashDeletedToast } from "./DeleteProjectDialog.tsx";
import { CodeIcon, SettingsIcon, TrashIcon } from "./icons.tsx";
import { Heading, SignInButton } from "./parts.tsx";
import { projectSetupUrl } from "./Ways.tsx";
import { OpenSiteSplit, projectPageUrl, type RowAction, RowMenu } from "./Workspace.tsx";

// A project's insights page, at /projects/<project ID>: what people left on
// its sites, for the people who see it on the Projects page (its owners and
// its organization's members). Its comments, newest first, filtered
// by status, site and search, each opening its thread page; its mockups,
// each opening the mockup's own page. Opening the live site to browse and
// comment stays Open site's.

export function ProjectPage({ projectId }: { projectId: string }) {
  const auth = useAuth();
  if (auth.reviewer === null || !auth.ready) {
    return (
      <>
        <BackLink href="/projects" label={copy.project.back} />
        <Heading title={copy.workspace.title} lead={copy.project.signIn} />
        <SignInButton />
      </>
    );
  }
  // A new sign-in starts the page again.
  return <SignedIn key={auth.reviewer.id} projectId={projectId} />;
}

/** How many times a part of a page was asked to read again (Try again), and the call that asks once more. */
export function useRetry(): [number, () => void] {
  const [attempt, setAttempt] = useState(0);
  return [attempt, () => setAttempt((count) => count + 1)];
}

/** A list that couldn't load, said in place of its rows, with Try again. Never an empty list that looks complete. */
export function LoadFailed({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="load-failed" role="alert">
      <p className="error">{message}</p>
      <button type="button" className="btn small" onClick={retry}>
        {copy.project.tryAgain}
      </button>
    </div>
  );
}

export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <a className="quiet sites-back" href={href}>
      <BackIcon />
      {label}
    </a>
  );
}

/** The page every outsider gets, whether or not the project exists; with `retry`, a page that failed to load, with Try again. */
export function NotFound({ title, lead, retry }: { title: string; lead: string; retry?: () => void }) {
  return (
    <>
      <BackLink href="/projects" label={copy.project.back} />
      <Heading title={title} lead={lead} />
      {retry !== undefined && (
        <button type="button" className="btn" onClick={retry}>
          {copy.project.tryAgain}
        </button>
      )}
    </>
  );
}

/** What a project's own pages know about the person and the project: still loading, not for them, failed, or the project with its sites. */
export type ProjectAccess = { status: "loading" } | { status: "not-found" } | { status: "failed"; message: string } | { status: "ready"; project: ProjectInfo; sites: ProjectSite[] | null };

/**
 * The project, for those who see it on the Projects page: its owners and its
 * organization's members, the people `projects:sites` answers. Everyone else,
 * and an ID that is no project, gets `not-found`. A backend without sites
 * decides it from the project as `projects:get` gives it: its owners
 * (`isOwner`) and the members of its organization (`organization`, given
 * only to them). Reading the project alone is no answer: anyone signed in may
 * read a project anyone may review.
 */
export function useProjectAccess(projectId: string): ProjectAccess {
  const backend = useBackend();
  const project = backend.useProject(projectId);
  const sites = backend.useSites(projectId);
  if (project.status === "error") return project.code === "not-found" || project.code === "forbidden" ? { status: "not-found" } : { status: "failed", message: project.message };
  if (sites.status === "error") return sites.code === "not-found" || sites.code === "forbidden" ? { status: "not-found" } : { status: "failed", message: sites.message };
  if (project.status === "loading" || sites.status === "loading") return { status: "loading" };
  const onTeam = backend.sites ? sites.data !== null : project.data.isOwner || project.data.organization !== undefined;
  if (!onTeam) return { status: "not-found" };
  return { status: "ready", project: project.data, sites: sites.data };
}

function SignedIn({ projectId }: { projectId: string }) {
  useAcceptInvites();
  useEffect(() => {
    // The tab names no project: browsers keep titles in history after the page closes.
    document.title = copy.project.documentTitle;
    return () => void (document.title = copy.appName);
  }, []);
  const [attempt, retry] = useRetry();
  return <Loaded key={attempt} projectId={projectId} retry={retry} />;
}

/** The page once the project's reads are asked for; Try again after a failure reads them again from the start. */
function Loaded({ projectId, retry }: { projectId: string; retry: () => void }) {
  const access = useProjectAccess(projectId);
  if (access.status === "not-found") return <NotFound title={copy.project.notFoundTitle} lead={copy.project.notFoundLead} />;
  if (access.status === "failed") return <NotFound title={copy.project.notFoundTitle} lead={copy.project.failed(access.message)} retry={retry} />;
  if (access.status === "loading") {
    return (
      <>
        <BackLink href="/projects" label={copy.project.back} />
        <p className="note">{copy.loading}</p>
      </>
    );
  }
  return <Insights project={access.project} sites={access.sites} />;
}

function Insights({ project, sites }: { project: ProjectInfo; sites: ProjectSite[] | null }) {
  const backend = useBackend();
  const more = useRef<HTMLButtonElement>(null);
  const [deleting, setDeleting] = useState(false);
  const actions: RowAction[] = project.isOwner
    ? [
        ...(backend.reviewLinks !== null ? [{ label: copy.project.manageSites, icon: <SettingsIcon />, href: `/sites/${encodeURIComponent(project._id)}` }] : []),
        { label: copy.project.setup, icon: <CodeIcon />, href: projectSetupUrl(project._id) },
        ...(backend.projectDeletion ? [{ label: copy.project.deleteProject, icon: <TrashIcon />, danger: true, dividerBefore: true, run: () => setDeleting(true) }] : []),
      ]
    : [];
  return (
    <>
      <BackLink href="/projects" label={copy.project.back} />
      <div className="project-header">
        <Heading title={project.name} lead={sites !== null && sites.length > 0 ? <SiteLine sites={sites} /> : undefined} />
        <div className="project-actions">
          <OpenSiteSplit project={project} primary />
          <RowMenu label={copy.project.more(project.name)} className="icon-btn workspace-row-more" actions={actions} disabled={false} buttonRef={more}>
            <MoreIcon />
          </RowMenu>
        </div>
      </div>
      {deleting && (
        <DeleteProjectDialog
          project={project}
          returnFocus={more.current}
          onClose={() => setDeleting(false)}
          onDeleted={({ purgeAfter }) => {
            stashDeletedToast({ projectId: project._id, name: project.name, purgeAfter });
            window.location.assign("/projects");
          }}
        />
      )}
      <Comments projectId={project._id} names={siteNames(sites)} />
      {backend.mockups && <Mockups projectId={project._id} names={siteNames(sites)} />}
    </>
  );
}

/** The project's sites on one line: each by name, the default and those with Critiqs installed marked. */
function SiteLine({ sites }: { sites: readonly ProjectSite[] }) {
  return (
    <span className="project-sites" aria-label={copy.project.sites}>
      {sites.map((site) => (
        <span key={site.origin} className="project-site">
          {siteName(site)}
          {site.primary && <span className="site-default">{copy.project.default}</span>}
          {site.installed === true && <span className="site-default site-installed">{copy.project.installed}</span>}
        </span>
      ))}
    </span>
  );
}

/** A time as lists show it: how long ago, with the full time on hover. */
export function When({ at }: { at: number }) {
  return (
    <time dateTime={new Date(at).toISOString()} title={fullTime(at)}>
      {relativeTime(at)}
    </time>
  );
}

/**
 * What goes under a list read a page at a time: when its next page failed, the
 * failure with Try again in place of Show more; else Show more while more
 * remain, said as loading until the next page arrives.
 */
function ListEnd({ list, failed, retry, onMore }: { list: FirstItems<unknown>; failed: (message: string) => string; retry: () => void; onMore: () => void }) {
  if (list.failed !== null) return <LoadFailed message={failed(list.failed)} retry={retry} />;
  if (list.complete) return null;
  return <ShowMore loading={list.loadingMore} onClick={onMore} />;
}

/** Show more under a list read a page at a time: the next page, said as loading until it arrives. */
function ShowMore({ loading, onClick }: { loading: boolean; onClick: () => void }) {
  return (
    <button type="button" className="btn insight-more" aria-disabled={loading} onClick={loading ? undefined : onClick}>
      {loading ? copy.loading : copy.project.showMore}
    </button>
  );
}

/**
 * The project's comments, newest created first, a page at a time: the
 * filters look through the comments read so far, and Show more reads the next
 * page. A chosen site stays chosen and offered while comments remain unread
 * (a failed page included), and stops filtering once every comment is read and
 * none is on it, so no filter is ever in effect without showing. Try again after a failure reads
 * the failed page again and keeps everything else: the filters, the search
 * and the comments already shown.
 */
function Comments({ projectId, names }: { projectId: string; names: SiteNames }) {
  const backend = useBackend();
  const headingId = useId();
  const siteLabelId = useId();
  const [count, setCount] = useState(PAGE_SIZE);
  const [attempt, retry] = useRetry();
  const threads = backend.useThreads(projectId, count, attempt);
  const [filter, setFilter] = useState<CommentFilter>({ status: "open", site: ALL_SITES, search: "" });
  // Mockup threads belong to their mockups, as in the panel; current backends already leave them out.
  const all = threads.status === "ready" ? threads.data.items.filter((thread) => thread.mockup === undefined) : [];
  const complete = threads.status === "ready" && threads.data.complete;
  const read = siteChoices(all, names);
  // A chosen site stays chosen, and offered, while comments are still unread or a page failed: its comments may be there.
  const sites = filter.site !== ALL_SITES && !complete && !read.some((site) => site.key === filter.site) ? [...read, { key: filter.site, label: names.label(filter.site) }] : read;
  const offered = sites.length > 1 || filter.site !== ALL_SITES ? sites : [];
  // Once every comment is read, a site none of them is on is gone: show them all again.
  if (filter.site !== ALL_SITES && complete && !read.some((site) => site.key === filter.site)) setFilter({ ...filter, site: ALL_SITES });
  const shown = shownComments(all, filter, names);
  const opener = useOpenThread();
  const summary = commentSummary(all);
  return (
    <section className="project-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{copy.project.comments}</h2>
      {threads.status === "loading" && <p className="note">{copy.loading}</p>}
      {threads.status === "error" && <LoadFailed message={copy.project.commentsFailed(threads.message)} retry={retry} />}
      {threads.status === "ready" &&
        (all.length === 0 && complete ? (
          <p className="note">{copy.project.noComments}</p>
        ) : (
          <>
            <p className="note">
              {isFiltered(filter)
                ? copy.project.summaryFiltered(shown.length, all.length, complete)
                : complete
                  ? copy.project.summary(summary.open, summary.resolved)
                  : copy.project.summaryPartial(all.length)}
              {summary.lastActivityAt !== null && (
                <>
                  {" · "}
                  {copy.project.lastActivity} <When at={summary.lastActivityAt} />
                </>
              )}
              {" · "}
              {copy.project.order}
            </p>
            <div className="workspace-tools">
              <div className="segmented" role="group" aria-label={copy.project.status}>
                {STATUS_FILTERS.map((status) => (
                  <button key={status} type="button" aria-pressed={filter.status === status} onClick={() => setFilter({ ...filter, status })}>
                    {copy.project.statuses[status]}
                  </button>
                ))}
              </div>
              {offered.length > 0 && (
                <>
                  <span className="visually-hidden" id={siteLabelId}>
                    {copy.project.site}
                  </span>
                  <Select
                    value={filter.site}
                    options={[{ value: ALL_SITES, label: copy.project.allSites }, ...offered.map((site) => ({ value: site.key, label: site.label }))]}
                    labelledBy={siteLabelId}
                    onChange={(site) => setFilter({ ...filter, site: site as CommentFilter["site"] })}
                  />
                </>
              )}
              <input className="field" type="search" placeholder={copy.project.search} aria-label={copy.project.search} value={filter.search} onChange={(event) => setFilter({ ...filter, search: event.target.value })} />
            </div>
            {opener.error !== null && (
              <p className="error" role="alert">
                {opener.error}
              </p>
            )}
            {shown.length === 0 ? (
              <p className="note">
                {filter.search.trim() === "" ? copy.project.noneWith[filter.status] : copy.project.noMatch(filter.search.trim())}
                {!complete && threads.data.failed === null && ` ${copy.project.lookFurther}`}
              </p>
            ) : (
              <ul className="workspace-list insight-list">
                {shown.map((thread) => (
                  <CommentRow key={thread._id} thread={thread} names={names} opener={opener} />
                ))}
              </ul>
            )}
            <ListEnd list={threads.data} failed={copy.project.moreCommentsFailed} retry={retry} onMore={() => setCount(count + PAGE_SIZE)} />
          </>
        ))}
    </section>
  );
}

/** Opening a comment's thread page: its key, asked for once, then the page. A late answer opens nothing once the page that asked is gone. */
export interface ThreadOpener {
  opening: string | null;
  error: string | null;
  open(threadId: string): void;
}

export function useOpenThread(): ThreadOpener {
  const backend = useBackend();
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  return {
    opening,
    error,
    open: (threadId) => {
      if (opening !== null) return;
      setOpening(threadId);
      setError(null);
      backend.threadPageKey(threadId).then(
        (key) => {
          if (mounted.current) window.location.assign(`/t#${key}`);
        },
        () => {
          if (!mounted.current) return;
          setOpening(null);
          setError(copy.project.openFailed);
        },
      );
    },
  };
}

/**
 * One comment: its screenshot, first message, author, page, site, replies,
 * last activity and status. Its text is the button that opens its thread
 * page, whose hit area covers the row.
 */
export function CommentRow({ thread, names, opener }: { thread: ThreadSummary; names: SiteNames; opener: ThreadOpener }) {
  const { site, path } = commentPlace(thread, names);
  const replies = Math.max(thread.messageCount - 1, 0);
  const opening = opener.opening === thread._id;
  const excerpt = thread.preview?.body.replace(/\s+/g, " ").trim() || copy.project.noText;
  return (
    <li className="workspace-row insight-row">
      <CommentThumb threadId={thread._id} />
      <div className="workspace-row-text">
        <button type="button" className="insight-row-title row-link" aria-busy={opening} onClick={() => opener.open(thread._id)}>
          {opening ? copy.project.opening : excerpt}
        </button>
        <span className="note">
          {[thread.preview?.authorName, path, site === null ? null : names.label(site), replies > 0 ? copy.project.replies(replies) : null].filter((part) => part != null && part !== "").join(" · ")}
          {" · "}
          <When at={thread.lastMessageAt} />
        </span>
      </div>
      <span className={`insight-status ${thread.status}`}>{thread.status === "open" ? copy.project.open : copy.project.resolved}</span>
    </li>
  );
}

/** Comment images read on this page, by backend and thread: a row that leaves the list and comes back, as a filter changes, reads none again. */
const captures = new WeakMap<Backend, Map<string, Promise<Blob | null>>>();

/** A comment's screenshot, small, read with the person's sign-in once its row is near the screen; a plain box until it loads and when it has none or can't be read. Decorative: the text beside it says what the comment is. */
function CommentThumb({ threadId }: { threadId: string }) {
  const backend = useBackend();
  const box = useRef<HTMLSpanElement>(null);
  // Without IntersectionObserver, or with the image already read, there is nothing to wait for.
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined" || captures.get(backend)?.has(threadId) === true);
  useEffect(() => {
    if (near || box.current === null) return;
    const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && setNear(true), { rootMargin: "200px" });
    observer.observe(box.current);
    return () => observer.disconnect();
  }, [near]);
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    if (!near) return;
    setImage(null);
    const read = captures.get(backend) ?? new Map<string, Promise<Blob | null>>();
    captures.set(backend, read);
    let loading = read.get(threadId);
    if (loading === undefined) {
      loading = backend.loadThreadCapture(threadId).catch(() => null);
      read.set(threadId, loading);
    }
    let shown: string | null = null;
    let cancelled = false;
    void loading.then((blob) => {
      // A failed read is tried again the next time the row shows.
      if (blob === null) read.delete(threadId);
      if (cancelled || blob === null) return;
      shown = URL.createObjectURL(blob);
      setImage(shown);
    });
    return () => {
      cancelled = true;
      if (shown !== null) URL.revokeObjectURL(shown);
    };
  }, [backend, threadId, near]);
  const [broken, setBroken] = useState<string | null>(null);
  if (image !== null && image !== broken) return <img className="workspace-thumb insight-thumb" src={image} alt="" loading="lazy" onError={() => setBroken(image)} />;
  return <span ref={box} className="workspace-thumb insight-thumb" aria-hidden="true" />;
}

/** A project's mockup page. */
export function mockupPageUrl(projectId: string, mockupId: string): string {
  return `${projectPageUrl(projectId)}/mockups/${encodeURIComponent(mockupId)}`;
}

/** How many comments a mockup's page lists: its own threads and, where the backend says, the comments added to it. */
export function mockupCommentCount(mockup: Pick<MockupSummary, "threadCount" | "linkedThreadCount">): string {
  return mockup.linkedThreadCount === undefined ? copy.project.ownThreads(mockup.threadCount) : copy.project.threads(mockup.threadCount + mockup.linkedThreadCount);
}

/** The project's mockups, a page at a time; Try again after a failure reads the failed page again and keeps those shown. */
function Mockups({ projectId, names }: { projectId: string; names: SiteNames }) {
  const backend = useBackend();
  const headingId = useId();
  const [count, setCount] = useState(PAGE_SIZE);
  const [attempt, retry] = useRetry();
  const mockups = backend.useMockups(projectId, count, attempt);
  let body: ReactNode;
  if (mockups.status === "loading") body = <p className="note">{copy.loading}</p>;
  else if (mockups.status === "error") body = <LoadFailed message={copy.project.mockupsFailed(mockups.message)} retry={retry} />;
  else if (mockups.data.items.length === 0 && mockups.data.complete) body = <p className="note">{copy.project.noMockups}</p>;
  else
    body = (
      <>
        <p className="note">{backend.insights ? copy.project.order : copy.project.orderActive}</p>
        <ul className="workspace-list insight-list">
          {mockups.data.items.map((mockup) => {
            const { site, path } = mockupPlace(mockup, names);
            return (
              <li key={mockup._id} className="workspace-row insight-row">
                <div className="workspace-row-text">
                  {/* A full page load, never a client-side change of page: the mockup's page has its own headers. */}
                  <a className="insight-row-title row-link" href={mockupPageUrl(projectId, mockup._id)}>
                    {mockup.title}
                  </a>
                  <span className="note">
                    {[mockup.createdByName, path, site === null ? null : names.label(site), mockupCommentCount(mockup)].filter((part) => part != null && part !== "").join(" · ")}
                    {" · "}
                    <When at={mockup.updatedAt} />
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
        <ListEnd list={mockups.data} failed={copy.project.moreMockupsFailed} retry={retry} onMore={() => setCount(count + PAGE_SIZE)} />
      </>
    );
  return (
    <section className="project-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{copy.project.mockups}</h2>
      {body}
    </section>
  );
}
