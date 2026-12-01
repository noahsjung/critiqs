import { buildLink, isBuildOrigin, type MockupDetail, type MockupSnapshotInfo, type ProjectInfo, type ProjectSite, siteKeyIn, siteKeyOf, type ThreadSummary } from "@critiqs/core";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { type Backend, useAcceptInvites, useAuth, useBackend } from "../backend.ts";
import { copy } from "../copy.ts";
import { mockupComments, mockupPlace, type SiteNames, siteNames } from "../insights.ts";
import { closestCopy, describeError, editsAt, headVersion, type QueryState, renderSnapshot, Select } from "../shared.ts";
import { type LiveTarget, useOpenSite } from "./OpenSite.tsx";
import { BackLink, CommentRow, LoadFailed, NotFound, useOpenThread, useProjectAccess, useRetry, When } from "./ProjectPage.tsx";
import { Heading, SignInButton } from "./parts.tsx";
import { projectPageUrl } from "./Workspace.tsx";

// A mockup's page, at /projects/<project ID>/mockups/<mockup ID>: the page
// copy it was made on, shown with its latest changes or as it was taken, at
// each width it was taken at, with its comments and Open on <host>.
//
// The copy is other people's HTML shown on the website's own origin, so it
// shows only in a frame sandboxed without scripts, forms, popups or top
// navigation (`sandbox="allow-same-origin"`, which lets this page scroll it
// and nothing more), after `renderSnapshot` cleans it of scripts, frames and
// anything that navigates. This path alone gets the mockup viewer's
// Content-Security-Policy (apps/web/vite.config.ts and site/vercel.json),
// which the frame's copy inherits: scripts only from the website itself,
// images, fonts and styles from the web. Links here to this page are full
// page loads, never client-side changes of page, so it always has that
// policy.

export function MockupPage({ projectId, mockupId }: { projectId: string; mockupId: string }) {
  const auth = useAuth();
  if (auth.reviewer === null || !auth.ready) {
    return (
      <>
        <BackLink href={projectPageUrl(projectId)} label={copy.project.back} />
        <Heading title={copy.project.mockups} lead={copy.mockupPage.signIn} />
        <SignInButton />
      </>
    );
  }
  return <SignedIn key={auth.reviewer.id} projectId={projectId} mockupId={mockupId} />;
}

function SignedIn({ projectId, mockupId }: { projectId: string; mockupId: string }) {
  useAcceptInvites();
  useEffect(() => {
    document.title = copy.mockupPage.documentTitle;
    return () => void (document.title = copy.appName);
  }, []);
  const [attempt, retry] = useRetry();
  return <Loaded key={attempt} projectId={projectId} mockupId={mockupId} retry={retry} />;
}

/** The page once the project's and the mockup's reads are asked for; Try again after a failure reads them again from the start. */
function Loaded({ projectId, mockupId, retry }: { projectId: string; mockupId: string; retry: () => void }) {
  const backend = useBackend();
  const access = useProjectAccess(projectId);
  const mockup = backend.useMockup(access.status === "ready" ? mockupId : null);
  const notFound = <NotFound title={copy.mockupPage.notFoundTitle} lead={copy.mockupPage.notFoundLead} />;
  if (access.status === "not-found" || !backend.mockups) return notFound;
  if (access.status === "failed") return <NotFound title={copy.mockupPage.notFoundTitle} lead={copy.mockupPage.failed(access.message)} retry={retry} />;
  if (mockup.status === "error") return mockup.code === "not-found" || mockup.code === "forbidden" ? notFound : <NotFound title={copy.mockupPage.notFoundTitle} lead={copy.mockupPage.failed(mockup.message)} retry={retry} />;
  // A mockup of another project is none of this one's.
  if (mockup.status === "ready" && mockup.data.projectId !== projectId) return notFound;
  if (access.status === "loading" || mockup.status === "loading") {
    return (
      <>
        <BackLink href={projectPageUrl(projectId)} label={copy.project.back} />
        <p className="note">{copy.loading}</p>
      </>
    );
  }
  return <Mockup project={access.project} sites={access.sites} mockup={mockup.data} />;
}

/** A shared build's origin (`https://<id>.build.invalid`) when the page was on one, which only the build's review link opens; else null. */
function buildOriginOf(pageUrl: string): string | null {
  try {
    const { origin } = new URL(pageUrl);
    return isBuildOrigin(origin) ? origin : null;
  } catch {
    return null;
  }
}

/**
 * The review link that opens a shared build at a page's path, for those who may be given it (`reviewLinks:forSite`):
 * `ready` with the link, or null when the backend answers that none serves them (no link, or the project isn't
 * theirs); `failed` when it couldn't be read, such as offline, with `retry` to read it again. Loading until then;
 * null `origin` skips it.
 */
type BuildLink = { status: "loading" } | { status: "ready"; url: string | null } | { status: "failed"; message: string; retry: () => void };

function useBuildLink(projectId: string, origin: string | null, pageUrl: string): BuildLink {
  const backend = useBackend();
  const [attempt, retry] = useRetry();
  const [link, setLink] = useState<{ origin: string; attempt: number; answer: { url: string | null } | { failed: string } } | null>(null);
  useEffect(() => {
    if (origin === null) return;
    let cancelled = false;
    let path = "/";
    try {
      path = new URL(pageUrl).pathname;
    } catch {
      // The build's start.
    }
    backend.siteReviewLink(projectId, origin, path).then(
      (url) => !cancelled && setLink({ origin, attempt, answer: { url } }),
      (error: unknown) => {
        if (cancelled) return;
        const { code, message } = describeError(error);
        setLink({ origin, attempt, answer: code === "not-found" || code === "forbidden" ? { url: null } : { failed: message } });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [backend, projectId, origin, pageUrl, attempt]);
  if (link === null || link.origin !== origin || link.attempt !== attempt) return { status: "loading" };
  return "failed" in link.answer ? { status: "failed", message: link.answer.failed, retry } : { status: "ready", url: link.answer.url };
}

/**
 * Where Open on <host> goes for a page: the project's site the page was on
 * (its forms as the server groups them, `siteKeyIn`), else its review address's origin, at the
 * page's path, with the link that opens `threadId` there. Null when neither
 * is a web address.
 */
function liveTarget(pageUrl: string, threadId: string | null, project: Pick<ProjectInfo, "reviewUrl">, sites: readonly ProjectSite[] | null): LiveTarget | null {
  const key = siteKeyIn(pageUrl, sites);
  let origin = (sites ?? []).find((site) => key !== null && siteKeyOf(site.origin) === key)?.origin ?? null;
  if (origin === null && project.reviewUrl !== null) {
    try {
      const review = new URL(project.reviewUrl);
      if (review.protocol === "https:" || review.protocol === "http:") origin = review.origin;
    } catch {
      // No review address to open.
    }
  }
  if (origin === null) return null;
  let url = new URL(origin);
  try {
    if (threadId !== null) url = new URL(buildLink(origin, pageUrl, { threadId, messageId: null }));
    else {
      const page = new URL(pageUrl);
      url.pathname = page.pathname;
      url.search = page.search;
    }
  } catch {
    // A saved page address that can't be read opens the site's start.
  }
  const at = siteKeyIn(url.href, sites);
  return { url, installed: sites?.some((site) => site.installed === true && siteKeyOf(site.origin) === at) ?? false };
}

type View = "original" | "mockup";

function Mockup({ project, sites, mockup }: { project: ProjectInfo; sites: ProjectSite[] | null; mockup: MockupDetail }) {
  const backend = useBackend();
  const widthLabel = useId();
  const names = siteNames(sites);
  const [view, setView] = useState<View>("mockup");
  const [snapshotId, setSnapshotId] = useState(() => closestCopy(mockup.snapshots, window.innerWidth)?._id ?? null);
  const snapshot = mockup.snapshots.find((copyInfo) => copyInfo._id === snapshotId) ?? mockup.snapshots[0] ?? null;
  const site = useOpenSite(project._id, project.isOwner);
  // A mockup made on a shared build opens that build, through its review link, never the project's live site at the build's path.
  const build = buildOriginOf(mockup.source.url);
  const buildLink = useBuildLink(project._id, build, mockup.source.url);
  const live = build === null ? liveTarget(mockup.source.url, mockup.threads[0]?._id ?? null, project, sites) : null;
  const { site: siteKey, path } = mockupPlace(mockup, names);
  return (
    <>
      <BackLink href={projectPageUrl(project._id)} label={project.name} />
      <div className="project-header">
        <Heading
          title={mockup.title}
          lead={
            <span className="note">
              {[copy.mockupPage.by(mockup.createdByName), path, siteKey === null ? null : names.label(siteKey)].filter((part) => part !== null && part !== "").join(" · ")}
              {" · "}
              <When at={mockup.updatedAt} />
            </span>
          }
        />
        {live !== null && (
          <div className="project-actions">
            <a className="btn primary" {...site.link(live)}>
              {copy.threadPage.openOn(live.url.host)}
            </a>
          </div>
        )}
        {build !== null && buildLink.status === "ready" && buildLink.url !== null && (
          <div className="project-actions">
            <a className="btn primary" href={buildLink.url} target="_blank" rel="noopener noreferrer">
              {copy.mockupPage.openBuild}
            </a>
          </div>
        )}
      </div>
      {build !== null && buildLink.status === "ready" && buildLink.url === null && <p className="note">{copy.mockupPage.buildEnded}</p>}
      {build !== null && buildLink.status === "failed" && <LoadFailed message={copy.mockupPage.buildLinkFailed(buildLink.message)} retry={buildLink.retry} />}
      {site.dialog}
      <div className="workspace-tools">
        <div className="segmented" role="group" aria-label={copy.mockupPage.view}>
          {(["original", "mockup"] as const).map((choice) => (
            <button key={choice} type="button" aria-pressed={view === choice} onClick={() => setView(choice)}>
              {copy.mockupPage.views[choice]}
            </button>
          ))}
        </div>
        {mockup.snapshots.length > 1 && snapshot !== null && (
          <>
            <span className="visually-hidden" id={widthLabel}>
              {copy.mockupPage.width}
            </span>
            <Select
              value={snapshot._id}
              options={mockup.snapshots.map((option) => ({ value: option._id, label: copy.mockupPage.widthOption(option.width) }))}
              labelledBy={widthLabel}
              onChange={setSnapshotId}
            />
          </>
        )}
      </div>
      {snapshot !== null && <PageCopy backend={backend} title={mockup.title} snapshot={snapshot} edits={editsAt(mockup, snapshot._id, view === "mockup" ? headVersion(mockup) : 0)} />}
      <MockupComments projectId={project._id} mockup={mockup} names={names} />
    </>
  );
}

/**
 * The comments a backend without `linkedThreads` gives for a mockup: its own
 * threads and, from every comment of the project read whole, those added to
 * it. Loading or failed until that read is done; never the mockup's own
 * alone as if that were all. Raising `attempt` reads a failed page again.
 */
function useLinkedFallback(projectId: string, mockup: MockupDetail, attempt: number): QueryState<ThreadSummary[]> {
  const backend = useBackend();
  const needed = mockup.linkedThreads === undefined && mockup.linkedThreadIds.length > 0;
  const all = backend.useThreads(needed ? projectId : null, Number.POSITIVE_INFINITY, attempt);
  if (mockup.linkedThreads !== undefined) return { status: "ready", data: [...mockup.threads, ...mockup.linkedThreads] };
  if (!needed) return { status: "ready", data: mockup.threads };
  if (all.status !== "ready") return all;
  if (all.data.failed !== null) return { status: "error", code: "error", message: all.data.failed };
  return { status: "ready", data: mockupComments(mockup.threads, mockup.linkedThreadIds, all.data.items) };
}

/** A mockup's comments: its own threads, then those added to it; a failure says so with Try again, which reads again only what failed. */
function MockupComments({ projectId, mockup, names }: { projectId: string; mockup: MockupDetail; names: SiteNames }) {
  const headingId = useId();
  const [attempt, retry] = useRetry();
  const comments = useLinkedFallback(projectId, mockup, attempt);
  const opener = useOpenThread();
  return (
    <section className="project-section" aria-labelledby={headingId}>
      <h2 id={headingId}>{copy.mockupPage.comments}</h2>
      {opener.error !== null && (
        <p className="error" role="alert">
          {opener.error}
        </p>
      )}
      {comments.status === "loading" ? (
        <p className="note">{copy.loading}</p>
      ) : comments.status === "error" ? (
        <LoadFailed message={copy.mockupPage.linkedFailed(comments.message)} retry={retry} />
      ) : comments.data.length === 0 ? (
        <p className="note">{copy.mockupPage.noComments}</p>
      ) : (
        <ul className="workspace-list insight-list">
          {comments.data.map((thread) => (
            <CommentRow key={thread._id} thread={thread} names={names} opener={opener} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** Page copies read on this page, by backend and copy: copies never change, so switching views or widths reads none again. */
const copies = new WeakMap<Backend, Map<string, Promise<string>>>();

function readCopy(backend: Backend, snapshotId: string): Promise<string> {
  const read = copies.get(backend) ?? new Map<string, Promise<string>>();
  copies.set(backend, read);
  let loading = read.get(snapshotId);
  if (loading === undefined) {
    loading = backend.loadMockupCopy(snapshotId);
    read.set(snapshotId, loading);
    // A failed read is tried again next time.
    loading.catch(() => read.delete(snapshotId));
  }
  return loading;
}

/** How tall the frame is, in the copy's own pixels: a window's share of its width, or the whole copy when it is shorter. The copy scrolls inside it. */
function frameHeight(snapshot: Pick<MockupSnapshotInfo, "width" | "height">): number {
  return Math.max(320, Math.min(snapshot.height, Math.round(snapshot.width * 0.625)));
}

/**
 * The page copy at its own width, scaled down to fit the page's column, in a
 * frame where nothing in it can run (see the top of this file). Shown again
 * whenever the copy or its changes change, keeping its scroll for the same
 * copy.
 */
function PageCopy({ backend, title, snapshot, edits }: { backend: Backend; title: string; snapshot: MockupSnapshotInfo; edits: ReturnType<typeof editsAt> }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ status: "loading" } | { status: "shown"; skipped: boolean } | { status: "failed" }>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const shownCopy = useRef<string | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const editsKey = JSON.stringify(edits);
  useEffect(() => {
    let cancelled = false;
    setState((current) => (current.status === "shown" ? current : { status: "loading" }));
    readCopy(backend, snapshot._id)
      .then(async (html) => {
        const element = frame.current;
        if (cancelled || element === null) return;
        // The copy is a picture of a page: its links and buttons do nothing, as in Mockup mode. Until its own document
        // is in the frame and guarded, the frame takes no pointer, so a link in it can't navigate it.
        element.style.pointerEvents = "none";
        // Another copy starts at its top; the same copy keeps its place.
        const { skipped } = await renderSnapshot(element, html, edits, shownCopy.current === snapshot._id ? undefined : 0);
        shownCopy.current = snapshot._id;
        const shown = element.contentDocument;
        if (shown !== null) for (const type of ["click", "auxclick", "submit", "dragstart"]) shown.addEventListener(type, (event) => event.preventDefault(), true);
        element.style.pointerEvents = "";
        if (!cancelled) setState({ status: "shown", skipped: skipped.length > 0 });
      })
      .catch(() => !cancelled && setState({ status: "failed" }));
    return () => {
      cancelled = true;
    };
  }, [backend, snapshot._id, editsKey, attempt]);
  const scale = width > 0 ? Math.min(1, width / snapshot.width) : 1;
  const height = frameHeight(snapshot);
  return (
    <figure className="mockup-copy">
      <div ref={box} className="mockup-stage" style={{ height: Math.ceil(height * scale) }}>
        <iframe
          ref={frame}
          className="mockup-frame"
          title={copy.mockupPage.frame(title)}
          // Set before the copy arrives, so the frame is never without it; `renderSnapshot` sets the same.
          sandbox="allow-same-origin"
          referrerPolicy="no-referrer"
          style={{ width: snapshot.width, height, transform: `scale(${scale})` }}
        />
        {state.status !== "shown" && (
          <div className="mockup-cover">
            {state.status === "loading" ? (
              <span className="note">{copy.mockupPage.loading}</span>
            ) : (
              <>
                <span className="note">{copy.mockupPage.copyFailed}</span>
                <button type="button" className="btn small" onClick={() => setAttempt((count) => count + 1)}>
                  {copy.mockupPage.tryAgain}
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {state.status === "shown" && state.skipped && <figcaption className="note">{copy.mockupPage.skipped}</figcaption>}
    </figure>
  );
}
