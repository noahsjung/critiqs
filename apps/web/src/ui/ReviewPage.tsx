import {
  type PanelSignedIn,
  type PanelSignIn,
  panelSignIn,
  parseReviewFrameMessage,
  type ReviewFrameMessage,
  reviewPathOf,
  shownPathOf,
  THUMBNAIL_RULES,
  thumbnailStale,
  windowTransport,
} from "@critiqs/core";
import { createContext, Fragment, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { failureMessage, type ReviewReady, useAuth, useBackend } from "../backend.ts";
import { copyText } from "../clipboard.ts";
import { copy } from "../copy.ts";
import { newCreateKey } from "../flow.ts";
import { framesOnlyFrom, ownFramePolicy } from "../frame-policy.ts";
import { REVIEW_KEY } from "../route.ts";
import type { Deployment, MountedPanel, PanelMount, TokenSession } from "../shared.ts";
import { BackIcon, ChevronDownIcon, keepThreadWindowsBelow, Menu, MenuItem, useMenu, useSidebarWidth } from "../shared.ts";
import { type RequestKeys, requestKeys, reviewPageSites, type SiteChoice, siteReviewUrl } from "../workspace.ts";
import { AccountMenu, PageAttribution, ReviewAttribution } from "./parts.tsx";
import { Logo } from "./Preview.tsx";
import { ReviewSignIn } from "./ReviewSignIn.tsx";

// A review link's page, /r/<key>: the prototype in a sandboxed frame served by
// the review proxy on its own lease host, and Critiqs's panel beside it. The
// reviewer browses or comments, chooses the frame's width, and signs in with
// an email code only when they post their first comment, keeping what they
// picked and wrote. Nothing of the reviewer's (tokens, names, the project)
// enters the frame: the panel talks to the page layer the proxy put there,
// checks every address it reports, and sends threads to it only as aliases.

/** What the review page needs beyond the backend: the deployment, the website's sign-in, and the panel. */
export interface ReviewHost {
  deployment: Deployment;
  session: TokenSession & { acceptPanelSignIn(tokens: { accessToken: string; refreshToken: string; expiresAt: number }): void };
  /** Loads and mounts Critiqs's panel; tests pass a fake. */
  mountPanel: PanelMount;
  /** The email-code sign-in for this site; tests pass a fake. */
  signInClient?: PanelSignIn;
  /** Where "Get the extension" goes; none hides the link. */
  extensionUrl: string | null;
  /** The Content-Security-Policy this page was served with (`ownFramePolicy`); tests pass a fake. */
  framePolicy?: () => Promise<string | null>;
}

export const ReviewHostContext = createContext<ReviewHost | null>(null);

function useReviewHost(): ReviewHost {
  const host = useContext(ReviewHostContext);
  if (host === null) throw new Error("The review page needs its host.");
  return host;
}

/** The panel toolbar's modes: Mockup shows only while the panel offers it. */
type ReviewMode = "browse" | "comment" | "mockup";

/** Frame widths: Fit fills the space; the rest are CSS pixels, as a device would show the page. */
export const DEVICE_WIDTHS = ["fit", 1440, 1280, 768, 390] as const;
export type FrameWidth = "fit" | number;

/** Where the extension banner's Dismiss is kept, across visits; the partial-load notice's lasts for the page. */
const BANNER_KEY = "critiqs:review-extension-banner";
/** The review bar's height on one row, in CSS pixels (`.review-bar` in styles.ts); on a phone it takes two. */
const BAR_HEIGHT = 52;

/** How long the bar waits for the panel's toolbar before offering the account itself: as long as the panel waits for the page layer. */
export const TOOLBAR_WAIT_MS = 5_000;

/**
 * Below this width a sidebar beside the frame would leave the prototype and
 * the bar less than about 600 pixels, so the panel becomes a sheet over the
 * frame's lower part instead, opened from the panel toolbar's sidebar button
 * (`.review` in styles.ts).
 */
export const NARROW_QUERY = "(max-width: 959px)";

function subscribeNarrow(listener: () => void) {
  const query = window.matchMedia?.(NARROW_QUERY);
  if (query === undefined) {
    window.addEventListener("resize", listener);
    return () => window.removeEventListener("resize", listener);
  }
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

/** Whether the review page lays out for a narrow screen (`NARROW_QUERY`). */
function useNarrow(): boolean {
  return useSyncExternalStore(subscribeNarrow, () => window.matchMedia?.(NARROW_QUERY).matches ?? window.innerWidth < 960, () => false);
}

/** The frame's origin, if it is a lease host: `v-<26 base32 characters>` under the proxy's domain, `https:`, or `http:` on `.localhost`. */
export function leaseOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.origin !== origin || !/^v-[a-z2-7]{26}\./.test(url.hostname)) return null;
    if (url.protocol === "https:" || (url.protocol === "http:" && url.hostname.endsWith(".localhost"))) return url.origin;
    return null;
  } catch {
    return null;
  }
}

/**
 * The prototype's address for an address in the frame: the source's origin
 * with the frame's path, never its query or fragment (they can hold anything,
 * and the evidence a comment keeps doesn't need them). Null for the proxy's
 * own paths.
 */
export function prototypeUrl(source: string, frameUrl: URL): string | null {
  if (frameUrl.pathname.startsWith("/__critiqs/")) return null;
  return `${source}${frameUrl.pathname}`;
}

type Opening =
  | { status: "opening" }
  | { status: "sign-in" }
  | { status: "unavailable" }
  | { status: "pending" }
  | { status: "limited" }
  | { status: "failed"; message: string }
  | { status: "ended" }
  /** A shared build that ran out, said only to someone it was open to. */
  | { status: "expired"; expiredAt: number }
  | { status: "ready"; ready: ReviewReady };

/** One showing of the review page's email-code sign-in, and who to tell how it ended. */
interface SignInRequest {
  id: number;
  lead: string;
  done: (signedIn: boolean) => void;
}
/** Numbers each sign-in request, so each gets a fresh dialog. */
let signInRequests = 0;

export function ReviewPage({ linkKey }: { linkKey: string }) {
  const backend = useBackend();
  const auth = useAuth();
  const host = useReviewHost();
  const [opening, setOpening] = useState<Opening>({ status: "opening" });
  const [attempt, setAttempt] = useState(0);
  const [signingIn, setSigningIn] = useState<SignInRequest | null>(null);
  const client = useMemo(() => host.signInClient ?? panelSignIn(host.deployment.signInUrl), [host]);
  const settled = auth.reviewer === null || auth.ready;
  const openingRef = useRef(opening);
  openingRef.current = opening;
  // Whether the website's host sent the frame policy that keeps the frame on the review proxy (frame-policy.ts): no frame without it.
  const [walled, setWalled] = useState<{ origin: string; walled: boolean } | null>(null);
  const leaseOriginNow = opening.status === "ready" ? opening.ready.entry.origin : null;
  useEffect(() => {
    if (leaseOriginNow === null || walled?.origin === leaseOriginNow) return;
    let cancelled = false;
    (host.framePolicy ?? ownFramePolicy)().then(
      (header) => !cancelled && setWalled({ origin: leaseOriginNow, walled: framesOnlyFrom(header, leaseOriginNow) }),
      () => !cancelled && setWalled({ origin: leaseOriginNow, walled: false }),
    );
    return () => {
      cancelled = true;
    };
  }, [leaseOriginNow, host]);

  useEffect(() => {
    document.title = "Review · Critiqs";
    // Kept out of search engines and referrers.
    const metas = [meta("robots", "noindex, nofollow"), meta("referrer", "no-referrer")];
    return () => metas.forEach((restore) => restore());
  }, []);

  useEffect(() => {
    if (!REVIEW_KEY.test(linkKey)) return setOpening({ status: "unavailable" });
    // Wait for a saved sign-in to be accepted, so a member opens as themselves.
    if (!settled) return;
    // A lease is opened once; signing in on the page adopts it instead (`adopt`).
    if (openingRef.current.status === "ready") return;
    let cancelled = false;
    setOpening((current) => (current.status === "ready" ? current : { status: "opening" }));
    backend.openReviewLink(linkKey).then(
      (opened) => {
        if (cancelled) return;
        setOpening(
          opened.kind === "ready"
            ? leaseOrigin(opened.entry.origin) === null
              ? { status: "unavailable" }
              : { status: "ready", ready: opened }
            : opened.kind === "expired"
              ? { status: "expired", expiredAt: opened.expiredAt }
              : { status: opened.kind },
        );
      },
      (error) => !cancelled && setOpening({ status: "failed", message: failureMessage(error, copy.review.failed) }),
    );
    return () => {
      cancelled = true;
    };
  }, [linkKey, attempt, settled]);

  // Checking the address takes a moment: ask again until it's done.
  useEffect(() => {
    if (opening.status !== "pending") return;
    const timer = setTimeout(() => setAttempt((value) => value + 1), 2_000);
    return () => clearTimeout(timer);
  }, [opening.status, attempt]);

  /**
   * Shows the email-code sign-in; resolves to whether the person signed in. Asked again while it shows, it answers
   * both. Each showing is its own request: an answer that arrives for a request no longer showing (cancelled, or
   * replaced by a newer one) is ignored, keeps no session, and never closes the newer dialog.
   */
  const shownSignIn = useRef<SignInRequest | null>(null);
  const showSignIn = useCallback((request: SignInRequest | null) => {
    shownSignIn.current = request;
    setSigningIn(request);
  }, []);
  const pendingSignIn = useRef<Promise<boolean> | null>(null);
  const askToSignIn = useCallback(
    (lead: string) => {
      pendingSignIn.current ??= new Promise<boolean>((resolve) => showSignIn({ id: ++signInRequests, lead, done: resolve })).finally(() => {
        pendingSignIn.current = null;
      });
      return pendingSignIn.current;
    },
    [showSignIn],
  );
  const signedIn = async (request: SignInRequest, result: PanelSignedIn) => {
    if (shownSignIn.current !== request) return;
    // Only the tokens are kept, in the website's own session, as its other pages keep them.
    host.session.acceptPanelSignIn({ accessToken: result.accessToken, refreshToken: result.refreshToken, expiresAt: result.expiresAt });
    showSignIn(null);
    request.done(true);
  };
  /**
   * The website's own sign-in window, for an address whose organization signs in only through its own sign-in page.
   * It keeps its tokens itself, in the same session. Called straight from the click, so the browser allows the window.
   * An answer for a request no longer showing is ignored, as above: it never closes a newer dialog or answers again.
   */
  const signedInWithOrganization = async (request: SignInRequest) => {
    await host.session.signIn();
    if (shownSignIn.current !== request) return;
    showSignIn(null);
    request.done(true);
  };
  const cancelSignIn = useCallback(() => {
    const request = shownSignIn.current;
    showSignIn(null);
    request?.done(false);
  }, [showSignIn]);

  const dialog =
    signingIn === null ? null : (
      <ReviewSignIn
        key={signingIn.id}
        client={client}
        lead={signingIn.lead}
        onSignedIn={(result) => signedIn(signingIn, result)}
        onOrganizationSignIn={() => signedInWithOrganization(signingIn)}
        onCancel={cancelSignIn}
      />
    );

  // A review page framed by another site could trick people into clicking; it shows only on its own.
  if (window.top !== window.self) return null;
  const policyKnown = opening.status === "ready" && walled?.origin === opening.ready.entry.origin;
  if (opening.status === "ready" && policyKnown && walled.walled) {
    return (
      <>
        <ReviewCanvas
          key={opening.ready.entry.leaseId}
          linkKey={linkKey}
          ready={opening.ready}
          askToSignIn={askToSignIn}
          onEnded={() => setOpening({ status: "ended" })}
          onExpired={(expiredAt) => setOpening({ status: "expired", expiredAt })}
          onSignedOut={() => {
            setOpening({ status: "opening" });
            setAttempt((value) => value + 1);
          }}
        />
        {dialog}
      </>
    );
  }
  const again = () => setAttempt((value) => value + 1);
  return (
    <div className="app review-message-page">
      <header className="topbar">
        <span className="brand">
          <Logo />
          {copy.appName}
        </span>
      </header>
      <main className="page narrow" aria-live="polite">
        {(opening.status === "opening" || (opening.status === "ready" && !policyKnown)) && <p className="note">{copy.review.opening}</p>}
        {opening.status === "ready" && policyKnown && !walled.walled && <Message title={copy.review.unwalledTitle} line={copy.review.unwalled} />}
        {opening.status === "sign-in" && (
          <Message title={copy.review.signIn.title} line={copy.review.signIn.toOpen}>
            <button type="button" className="btn primary" onClick={() => void askToSignIn(copy.review.signIn.toOpen)}>
              {copy.review.signIn.button}
            </button>
          </Message>
        )}
        {opening.status === "unavailable" && <Message title={copy.review.unavailableTitle} line={copy.review.unavailable} />}
        {opening.status === "expired" && <Message title={copy.review.expiredTitle} line={copy.review.expired(opening.expiredAt)} />}
        {opening.status === "pending" && <Message title={copy.review.pendingTitle} line={copy.review.pending} />}
        {opening.status === "limited" && (
          <Message title={copy.review.limitedTitle} line={copy.review.limited}>
            <button type="button" className="btn" onClick={again}>{copy.review.tryAgain}</button>
          </Message>
        )}
        {opening.status === "failed" && (
          <Message title={copy.review.unavailableTitle} line={opening.message}>
            <button type="button" className="btn" onClick={again}>{copy.review.tryAgain}</button>
          </Message>
        )}
        {opening.status === "ended" && (
          <Message title={copy.review.endedTitle} line={copy.review.ended}>
            <button type="button" className="btn primary" onClick={again}>{copy.review.openAgain}</button>
          </Message>
        )}
      </main>
      <PageAttribution />
      {dialog}
    </div>
  );
}

/** A host name that wraps after its dots on a narrow bar (`acme.` / `example.com`), never inside a word. */
function breakableHost(host: string): ReactNode {
  return host.split(".").map((part, index, parts) => (
    <Fragment key={index}>
      {part}
      {index < parts.length - 1 && (
        <>
          .<wbr />
        </>
      )}
    </Fragment>
  ));
}

function Message({ title, line, children }: { title: string; line: string; children?: ReactNode }) {
  return (
    <div className="review-message">
      <h1>{title}</h1>
      <p className="lead">{line}</p>
      {children !== undefined && <div className="actions">{children}</div>}
    </div>
  );
}

/** Sets a meta tag for as long as the page shows; returns what puts it back. */
function meta(name: string, content: string): () => void {
  let element = document.head.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  const before = element?.content ?? null;
  if (element === null) {
    element = document.createElement("meta");
    element.name = name;
    document.head.append(element);
  }
  element.content = content;
  return () => {
    if (before === null) element!.remove();
    else element!.content = before;
  };
}

/** How long the frame's first page must go without changing before its thumbnail is taken, and the longest a busy page is waited for. */
const SETTLE_MS = 1_500;
const SETTLE_LIMIT_MS = 6_000;

/** An address's path, or null when it can't be read. */
function pathOf(address: string): string | null {
  try {
    return new URL(address).pathname;
  } catch {
    return null;
  }
}

/**
 * The first page the frame shows, from what the panel reports of it (`onState`): its path and width, and whether it
 * has settled, gone `SETTLE_MS` without a change, or shown for `SETTLE_LIMIT_MS`. Null before the first report, and
 * for good once the frame shows another path.
 */
function useFirstPage() {
  type Shown = { path: string; width: number; since: number; changedAt: number; settled: boolean };
  const [page, setPage] = useState<Shown | "left" | null>(null);
  const onState = useCallback((path: string, width: number) => {
    const now = Date.now();
    setPage((before) => {
      if (before === "left") return before;
      if (before === null) return { path, width, since: now, changedAt: now, settled: false };
      if (before.path !== path) return "left";
      return { ...before, width, changedAt: now };
    });
  }, []);
  const waiting = page !== null && page !== "left" && !page.settled ? page : null;
  useEffect(() => {
    if (waiting === null) return;
    const wait = Math.max(0, Math.min(waiting.changedAt + SETTLE_MS, waiting.since + SETTLE_LIMIT_MS) - Date.now());
    const timer = setTimeout(() => setPage((before) => (before === null || before === "left" ? before : { ...before, settled: true })), wait);
    return () => clearTimeout(timer);
  }, [waiting]);
  return { page: page === "left" ? null : page, onState };
}

function ReviewCanvas({
  linkKey,
  ready,
  askToSignIn,
  onEnded,
  onExpired,
  onSignedOut,
}: {
  linkKey: string;
  ready: ReviewReady;
  askToSignIn: (lead: string) => Promise<boolean>;
  onEnded: () => void;
  /** A shared build reached its end date while open. */
  onExpired: (expiredAt: number) => void;
  onSignedOut: () => void;
}) {
  const backend = useBackend();
  const auth = useAuth();
  const host = useReviewHost();
  const { entry, source } = ready;
  // A shared build has no address of its own: the bar says what it is and until when.
  const sourceHost = source.kind === "share" ? copy.review.sharedBuild(source.expiresAt) : new URL(source.origin).host;
  const [mode, setMode] = useState<ReviewMode>("comment");
  // The panel says when it offers Mockup mode (signed in, the project known, a backend that stores mockups); its toolbar shows it only then.
  const [mockupOffered, setMockupOffered] = useState(false);
  const [width, setWidth] = useState<FrameWidth>("fit");
  const [shownAt, setShownAt] = useState<{ width: number; before: FrameWidth } | null>(null);
  const [projectId, setProjectId] = useState<string | null>(ready.projectId);
  const [path, setPath] = useState(() => reviewPathOf(window.location.hash) ?? entry.path);
  const [notice, setNotice] = useState<ReviewFrameMessage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(() => {
    try {
      return localStorage.getItem(BANNER_KEY) === "dismissed";
    } catch {
      return false;
    }
  });
  // The partial-load notice has its own Dismiss, for this page only: a page that partly loads is worth saying again on the next one.
  const [partialDismissed, setPartialDismissed] = useState(false);
  const [shared, setShared] = useState(false);
  // Leaving for another site's review link: the site control waits, and starts over if the browser shows this page again from its cache.
  const [switching, setSwitching] = useState(false);
  const siteKeys = useRef<RequestKeys | null>(null);
  const siteMenu = useMenu();
  const narrow = useNarrow();
  // On a narrow screen the panel is a sheet, closed until the reviewer opens it from the toolbar.
  const [sheetOpen, setSheetOpen] = useState(false);
  // On a wide one it shows beside the frame until the reviewer closes it; the frame then takes its width.
  const [sideOpen, setSideOpen] = useState(true);
  // Critiqs hidden with its shortcut: the frame takes the sidebar's space, and a sheet goes down.
  const [panelHidden, setPanelHidden] = useState(false);
  // Whether the panel's toolbar, with the account and Sign out, is up. Until it is, as when the site blocked Critiqs
  // and no page layer answers, the bar offers the account itself: at once when the frame says it failed, else after
  // the page layer has had as long to answer as the panel waits for it.
  const [toolbarUp, setToolbarUp] = useState(false);
  const [waitedForToolbar, setWaitedForToolbar] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaitedForToolbar(true), TOOLBAR_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const onHiddenChange = useCallback((hidden: boolean) => {
    setPanelHidden(hidden);
    if (hidden) setSheetOpen(false);
  }, []);
  const bar = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const panelBox = useRef<HTMLDivElement>(null);
  const mounted = useRef<MountedPanel | null>(null);
  const viewport = useRef<number | null>(null);
  const firstPage = useFirstPage();
  // The iframe's width as the browser lays it out, measured after each change: a chosen phone width narrows it before the frame reports it.
  const [laidOutWidth, setLaidOutWidth] = useState(0);
  useLayoutEffect(() => {
    const measured = frame.current?.getBoundingClientRect().width ?? 0;
    setLaidOutWidth((before) => (before === measured ? before : measured));
  });
  const sideWidth = useSidebarWidth();
  // The frame opens once at the path the link or its address names; afterwards it navigates itself.
  const [src] = useState(() => `${entry.origin}${path.startsWith("/") ? path : `/${path}`}`);

  // The panel's thread windows stay below the bar, so the site, widths and Share stay reachable, however many rows it takes.
  useEffect(() => {
    const element = bar.current;
    const below = () => keepThreadWindowsBelow(Math.ceil(element?.getBoundingClientRect().bottom ?? BAR_HEIGHT) || BAR_HEIGHT);
    below();
    const observer = typeof ResizeObserver === "function" && element !== null ? new ResizeObserver(below) : null;
    if (observer !== null && element !== null) observer.observe(element);
    return () => {
      observer?.disconnect();
      keepThreadWindowsBelow(0);
    };
  }, []);

  // The lease, watched: a link removed or closed to this viewer ends the session here at once, as the proxy stops serving it.
  const leaseState = backend.useReviewLease(entry.leaseId, entry.renewalSecret);
  const leaseEnded = leaseState.status === "ready" && leaseState.data.kind === "ended";
  useEffect(() => {
    if (leaseEnded) onEnded();
  }, [leaseEnded, onEnded]);

  // A shared build ends at its end date, which the page knows: said then, not at the next renewal.
  const sharedUntil = source.kind === "share" ? source.expiresAt : null;
  useEffect(() => {
    if (sharedUntil === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      const left = sharedUntil - Date.now();
      if (left <= 0) return onExpired(sharedUntil);
      // A timer can wait about 24 days at most; a build can be shared for 30.
      timer = setTimeout(arm, Math.min(left, 2 ** 31 - 1));
    };
    arm();
    return () => clearTimeout(timer);
  }, [sharedUntil, onExpired]);

  // Keep the lease while the page is open; when it can't be kept, the frame has stopped serving anyway.
  useEffect(() => {
    const timer = setInterval(() => {
      backend.renewReviewLease(entry.leaseId, entry.renewalSecret).then(
        (renewal) => renewal.kind === "ended" && onEnded(),
        () => undefined,
      );
    }, entry.renewEveryMs);
    return () => clearInterval(timer);
  }, [backend, entry, onEnded]);

  // What the frame says about itself: shown, never acted on beyond that.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== entry.origin) return;
      const message = parseReviewFrameMessage(event.data);
      if (message !== null) setNotice(message);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [entry.origin]);

  /** Binds the lease to the person who just signed in and learns the project; false when the link no longer opens for them. */
  const adopt = useCallback(async (): Promise<boolean> => {
    const adopted = await backend.adoptReviewLease(entry.leaseId, entry.renewalSecret).catch(() => null);
    if (adopted === null || adopted.kind !== "adopted") {
      setProblem(copy.review.adoptEnded);
      return false;
    }
    setProjectId(adopted.projectId);
    return true;
  }, [backend, entry]);

  const authRef = useRef(auth);
  authRef.current = auth;
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  // One at a time: asked again while signing in or adopting, as the toolbar's Sign in can be behind a post's, it waits for the same answer.
  const pendingReviewer = useRef<Promise<boolean> | null>(null);
  const ensureReviewer = useCallback(() => {
    pendingReviewer.current ??= (async () => {
      if (authRef.current.reviewer === null && !(await askToSignIn(copy.review.signIn.toComment))) return false;
      if (projectRef.current !== null) return true;
      return await adopt();
    })().finally(() => {
      pendingReviewer.current = null;
    });
    return pendingReviewer.current;
  }, [askToSignIn, adopt]);

  const onThreadOpened = useCallback(async (threadWidth: number) => {
    // On a narrow screen the sheet goes down, so the thread shows over the frame beside its pin.
    setSheetOpen(false);
    if (!Number.isFinite(threadWidth) || threadWidth < 200 || threadWidth > 4000) return;
    const rounded = Math.round(threadWidth);
    setWidth((before) => {
      if (before !== rounded) setShownAt({ width: rounded, before });
      return rounded;
    });
    // Wait until the frame shows that width, briefly, so the thread is revealed in it.
    const started = Date.now();
    while (Date.now() - started < 1_500 && viewport.current !== rounded) await new Promise((resolve) => setTimeout(resolve, 50));
  }, []);

  const onState = useCallback(
    (state: { url: string; viewport: { width: number } }) => {
      viewport.current = state.viewport.width;
      firstPage.onState(new URL(state.url).pathname, state.viewport.width);
      const shownPath = shownPathOf(new URL(state.url).pathname);
      // The proxy's own pages, or a path no review address can hold: the bar keeps the last one.
      if (shownPath === null) return;
      setPath(shownPath);
      // The address bar follows the frame, so a copied address reopens this page. A browser that
      // limits how often a page may change its address refuses some of these; the bar still shows the path.
      if (window.location.hash === `#${shownPath}`) return;
      try {
        window.history.replaceState(window.history.state, "", `/r/${linkKey}#${shownPath}`);
      } catch {
        // Kept as it was.
      }
    },
    [linkKey, firstPage.onState],
  );

  /** Browse, Comment, or Mockup, from the panel's toolbar or keys. Commenting picks on the frame, and Mockup mode on its copy, so a sheet over it goes down. */
  const chooseMode = useCallback((next: ReviewMode) => {
    setMode(next);
    if (next !== "browse") setSheetOpen(false);
  }, []);
  // Mockup mode no longer offered, such as after signing out: back to Comment, where the page starts.
  useEffect(() => {
    if (!mockupOffered && mode === "mockup") setMode("comment");
  }, [mockupOffered, mode]);

  // A site that blocked Critiqs: its project's owners can let review links in (Allow Critiqs), so they are shown the way there.
  const blockedSite = notice?.kind === "failed" && notice.reason === "blocked" && source.kind === "site" && backend.reviewLinks?.allowCritiqs === true;
  // The project's other sites, for its owners and its organization's members; a shared build is no site.
  const sites = backend.useSites(source.kind === "site" ? projectId : null);
  const siteList = sites.status === "ready" ? sites.data : null;
  const project = backend.useProject(blockedSite || (siteList !== null && siteList.length > 0) ? projectId : null);
  // The project's thumbnail is taken here (`captureThumbnail`) by its owners and its organization's members (those who get its
  // sites), on its primary site at its review address's path, once the frame has settled on the first page it showed, at least
  // `THUMBNAIL_RULES.minFrameWidth` wide and not in the narrow layout, when the project has none or only an old one. The workspace
  // says how old; it is read only for those who could take one. The panel takes only that page, and asks `frameSuits` again right
  // before the capture and before saving: choosing a phone width narrows the frame at once, before the frame reports it.
  const primarySite = siteList?.find((site) => site.primary)?.origin ?? null;
  const thumbnailTaker = backend.thumbnails && backend.workspace && source.kind === "site" && auth.reviewer !== null && projectId !== null && primarySite === source.origin;
  const workspace = backend.useWorkspace(thumbnailTaker);
  const listed = workspace.status === "ready" ? workspace.data.projects.find((entry) => entry._id === projectId) : undefined;
  const reviewPath = project.status === "ready" && project.data.reviewUrl !== null ? pathOf(project.data.reviewUrl) : null;
  const shown = firstPage.page;
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;
  /** Whether a frame laid out this wide suits a thumbnail: so is the width it last reported, outside the narrow layout. */
  const wideEnough = useCallback((laidOut: number) => !narrowRef.current && Math.min(laidOut, viewport.current ?? 0) >= THUMBNAIL_RULES.minFrameWidth, []);
  /** Whether the frame suits a thumbnail right now, as the browser lays the iframe out this moment. */
  const frameSuits = useCallback(() => wideEnough(frame.current?.getBoundingClientRect().width ?? 0), [wideEnough]);
  const thumbnailPage =
    thumbnailTaker &&
    listed !== undefined &&
    thumbnailStale(listed.thumbnail ?? null, Date.now()) &&
    shown !== null &&
    shown.settled &&
    shown.path === reviewPath &&
    wideEnough(laidOutWidth)
      ? `${source.origin}${reviewPath}`
      : null;
  const captureThumbnail = useMemo(() => (thumbnailPage === null ? undefined : { page: thumbnailPage, ready: frameSuits }), [thumbnailPage, frameSuits]);

  // The toolbar's Sign out: the link opens again for someone signed out.
  const signOut = useCallback(() => {
    void auth.signOut().then(onSignedOut);
  }, [auth, onSignedOut]);

  const surface = useCallback(
    (currentMode: ReviewMode) => ({
      frameOrigin: entry.origin,
      mapUrl: (url: URL) => prototypeUrl(source.origin, url),
      onState,
      mode: currentMode,
      onModeChange: chooseMode,
      onMockupOffered: setMockupOffered,
      ensureReviewer,
      onThreadOpened,
      signOut,
      panel: narrow ? { layout: "sheet" as const, open: sheetOpen, onOpenChange: setSheetOpen } : { layout: "side" as const, open: sideOpen, onOpenChange: setSideOpen },
      onHiddenChange,
      onToolbarShown: setToolbarUp,
      captureThumbnail,
      ...(ready.startupVisibility === undefined ? {} : { startupVisibility: ready.startupVisibility }),
      visibilityScope: `review-link:${hashReviewLinkScope(linkKey)}`,
    }),
    [entry.origin, source.origin, onState, chooseMode, ensureReviewer, onThreadOpened, signOut, narrow, sheetOpen, sideOpen, onHiddenChange, captureThumbnail, ready.startupVisibility, linkKey],
  );

  // Critiqs's panel, for this lease's frame.
  useEffect(() => {
    let cancelled = false;
    void host.mountPanel().then((mount) => {
      if (cancelled || panelBox.current === null || frame.current?.contentWindow == null) return;
      const panel = mount(panelBox.current, {
        transport: windowTransport({ self: window, peer: frame.current.contentWindow, peerOrigin: entry.origin }),
        channel: "review-link",
        backend: host.deployment.backendUrl,
        session: host.session,
        ...(projectRef.current === null ? {} : { projectId: projectRef.current }),
        // Mockup mode shows the frame's page copy over the frame, in this page, sandboxed without scripts.
        mockups: { kind: "frame", frame: () => frame.current },
        review: surface(mode),
      });
      mounted.current = panel;
    });
    return () => {
      cancelled = true;
      mounted.current?.destroy();
      mounted.current = null;
    };
    // One panel per lease; later changes go through `update`.
  }, [entry.leaseId]);
  useEffect(() => {
    mounted.current?.update({ ...(projectId === null ? {} : { projectId }), review: surface(mode) });
  }, [mode, projectId, surface]);

  /** Opens another of the project's sites at the path shown now, in this tab. */
  // A switch answered after this page has gone (signed out, another page shown) opens nothing.
  const present = useRef(true);
  useEffect(() => {
    present.current = true;
    return () => {
      present.current = false;
    };
  }, []);
  const switchSite = async (choice: SiteChoice) => {
    if (viewer === null) return;
    setSwitching(true);
    siteKeys.current ??= requestKeys(newCreateKey);
    try {
      const address = await siteKeys.current(`site ${choice.url.href}`, (key) => siteReviewUrl(backend, viewer, choice.url, key));
      if (!present.current) return;
      if (address === null) {
        setProblem(copy.review.noSiteLink);
        setSwitching(false);
        return;
      }
      window.location.assign(address);
    } catch (failure) {
      if (!present.current) return;
      setProblem(failureMessage(failure, copy.review.siteFailed));
      setSwitching(false);
    }
  };
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) setSwitching(false);
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);
  const share = async () => {
    const copied = await copyText(`${window.location.origin}/r/${linkKey}#${path}`);
    setShared(copied);
    if (copied) setTimeout(() => setShared(false), 2_000);
  };

  // What a notice is: a sign-in or form the extension handles (its banner, dismissed for good), part of the
  // page not loading (its own quiet strip, dismissed for this page), files held back for a moment (a quiet
  // line: waiting helps), or anything else (one line, as a problem).
  // A shared build has no address the extension could open: its notices never point there.
  const isBuild = source.kind === "share";
  const extensionNotice = !isBuild && notice !== null && ((notice.kind === "left" && notice.signIn) || (notice.kind === "failed" && notice.reason === "needs-sign-in") || (notice.kind === "unsupported" && (notice.feature === "form" || notice.feature === "password")));
  const partialNotice = notice?.kind === "unsupported" && notice.feature === "load";
  const heldNotice = notice?.kind === "unsupported" && notice.feature === "limit";
  const showBanner = (extensionNotice && !bannerDismissed) || (partialNotice && !partialDismissed);
  // A link to another site: said plainly, with the way to open it there and the way back.
  const leftTo = notice?.kind === "left" && !extensionNotice ? notice.url : null;
  const noticeLine =
    notice === null || extensionNotice || partialNotice || heldNotice || notice.kind === "left"
      ? null
      : notice.kind === "failed"
        ? copy.review.frame[notice.reason] ?? null
        : copy.review.unsupportedForm;
  // Part of the page didn't load: one quiet line with the extension as the way to see it all.
  const bannerLine = partialNotice ? (isBuild ? copy.review.partial : copy.review.partialBanner) : copy.review.extension;
  // Until the project loads, the person gets only the sites a link is served to them on, as a member does.
  const viewer = projectId === null ? null : { _id: projectId, isOwner: project.status === "ready" && project.data.isOwner };
  const siteChoices = source.kind === "site" && viewer !== null ? reviewPageSites(siteList, viewer, source.origin, path) : [];
  const allowHref = blockedSite && projectId !== null && project.status === "ready" && project.data.isOwner ? `/allow-critiqs?project=${encodeURIComponent(projectId)}&origin=${encodeURIComponent(source.origin)}` : null;
  const widthLabel = (value: FrameWidth) => copy.review.widths[String(value)] ?? copy.review.customWidth(value as number);
  // The site the frame is on, by the name its owners gave it, for going back to it.
  const siteName = siteChoices.find((choice) => choice.origin === source.origin)?.name ?? sourceHost;
  /** Back to the last page the frame showed on the site, from wherever a link took it. */
  const backToSite = () => {
    frame.current?.setAttribute("src", `${entry.origin}${path.startsWith("/") ? path : `/${path}`}`);
    setNotice(null);
  };

  const source_ = (
    <span className={source.kind === "share" ? "review-source shared" : "review-source"} title={source.kind === "share" ? sourceHost : `${source.origin}${path}`}>
      {siteChoices.length > 1 ? (
        // The site's name and its chevron are one button, opening the menu of the project's sites; the name stays whole.
        <>
          <button type="button" className="review-site" title={copy.review.chooseSite} aria-haspopup="menu" aria-expanded={siteMenu.open} disabled={switching} onClick={siteMenu.toggle}>
            <strong>{breakableHost(sourceHost)}</strong>
            <ChevronDownIcon />
          </button>
          {siteMenu.open && (
            <Menu anchor={siteMenu.anchor!} onClose={siteMenu.close} matchWidth>
              {siteChoices.map((choice) => (
                <MenuItem
                  key={choice.origin}
                  selected={choice.origin === source.origin}
                  onSelect={() => {
                    siteMenu.close();
                    if (choice.origin !== source.origin) void switchSite(choice);
                  }}
                >
                  {choice.name}
                </MenuItem>
              ))}
            </Menu>
          )}
        </>
      ) : (
        <strong>{source.kind === "share" ? sourceHost : breakableHost(sourceHost)}</strong>
      )}
      <span className="review-path">{path}</span>
    </span>
  );
  const widths = (
    <label className="review-width">
      <span className="visually-hidden">{copy.review.width}</span>
      <select
        value={String(width)}
        onChange={(event) => {
          setShownAt(null);
          setWidth(event.target.value === "fit" ? "fit" : Number(event.target.value));
        }}
      >
        {DEVICE_WIDTHS.map((value) => (
          <option key={value} value={String(value)}>{widthLabel(value)}</option>
        ))}
        {typeof width === "number" && !DEVICE_WIDTHS.includes(width as never) && <option value={String(width)}>{widthLabel(width)}</option>}
      </select>
    </label>
  );
  const shareButton = (
    <button type="button" className="btn small" onClick={() => void share()}>
      {shared ? copy.review.shareCopied : copy.review.share}
    </button>
  );
  // The account, while the panel's toolbar that holds it isn't shown: hidden with its shortcut, or not up at all.
  const accountInBar = panelHidden || (!toolbarUp && (waitedForToolbar || notice?.kind === "failed"));
  const account = !accountInBar ? null : (
    <span className="review-account">
      {auth.reviewer !== null ? (
        <AccountMenu reviewer={auth.reviewer} onSignOut={signOut} />
      ) : (
        <button type="button" className="quiet" onClick={() => void ensureReviewer()}>
          {copy.review.signIn.button}
        </button>
      )}
    </span>
  );
  // Back to the person's projects; signed out there are none to go back to.
  const back = auth.reviewer === null ? null : (
    <a className="review-back" href="/projects" aria-label={narrow ? copy.review.projects : undefined}>
      <BackIcon />
      {!narrow && <span>{copy.review.projects}</span>}
    </a>
  );
  const brand = (
    <a className="brand" href="https://critiqs.app/" target="_blank" rel="noreferrer noopener">
      <Logo />
      <span className="visually-hidden">{copy.appName}</span>
    </a>
  );

  return (
    <div className={["review", narrow && "narrow", panelHidden && "panel-hidden"].filter(Boolean).join(" ")} style={{ right: narrow || panelHidden || !sideOpen ? 0 : sideWidth }}>
      {/* The logo, back to Projects, the site, then the frame's width, Share, and quiet attribution; the modes, the panel and the account are on the panel's toolbar, and the account is here while that isn't shown. */}
      <header ref={bar} className="review-bar">
        {brand}
        {back}
        {source_}
        {widths}
        {shareButton}
        {account}
        <ReviewAttribution />
      </header>
      {shownAt !== null && (
        <p className="review-strip" role="status">
          {copy.review.shownAt(shownAt.width)}{" "}
          <button type="button" className="link-btn" onClick={() => (setWidth(shownAt.before), setShownAt(null))}>
            {copy.review.backTo(widthLabel(shownAt.before))}
          </button>
        </p>
      )}
      {showBanner && (
        <p className="review-strip extension" role="status">
          {bannerLine}{" "}
          {host.extensionUrl !== null && !isBuild && (
            <a href={host.extensionUrl} target="_blank" rel="noreferrer noopener">{copy.review.getExtension}</a>
          )}
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              if (partialNotice) return setPartialDismissed(true);
              setBannerDismissed(true);
              try {
                localStorage.setItem(BANNER_KEY, "dismissed");
              } catch {
                // Shown again on the next visit.
              }
            }}
          >
            {copy.review.dismiss}
          </button>
        </p>
      )}
      {leftTo !== null && (
        <p className="review-strip" role="status">
          {copy.review.left(new URL(leftTo).host)}{" "}
          <a href={leftTo} target="_blank" rel="noreferrer noopener">{copy.review.openLeft(new URL(leftTo).host)}</a>
          <button type="button" className="link-btn" onClick={backToSite}>
            {isBuild ? copy.review.backToPrototype : copy.review.backTo(siteName)}
          </button>
        </p>
      )}
      {heldNotice && (
        <p className="review-strip" role="status">
          {copy.review.held}
        </p>
      )}
      {(problem !== null || noticeLine !== null) && (
        <p className="review-strip problem" role="alert">
          {problem ?? noticeLine}
          {problem === null && allowHref !== null && (
            <>
              {" "}
              <a href={allowHref}>{copy.review.allowCritiqs}</a>
            </>
          )}
        </p>
      )}
      <div className="review-canvas">
        <iframe
          ref={frame}
          className="review-frame"
          title={copy.review.frameTitle(sourceHost)}
          src={src}
          sandbox="allow-scripts allow-same-origin"
          referrerPolicy="no-referrer"
          style={width === "fit" ? { width: "100%" } : { width, flex: "none" }}
        />
      </div>
      <div ref={panelBox} className="review-panel" />
    </div>
  );
}

/** Non-reversible 64-bit FNV-1a hex digest so the secret review-link key is never persisted in localStorage keys. */
function hashReviewLinkScope(linkKey: string): string {
  let hi = 0x811c9dc5;
  let lo = 0x9e3779b9;
  for (let i = 0; i < linkKey.length; i += 1) {
    const c = linkKey.charCodeAt(i);
    hi = Math.imul(hi ^ c, 0x01000193);
    lo = Math.imul(lo ^ (c + i), 0x85ebca6b);
  }
  return `${(hi >>> 0).toString(16).padStart(8, "0")}${(lo >>> 0).toString(16).padStart(8, "0")}`;
}
