import {
  type Anchor,
  type AnchorTrigger,
  type CaptureOutcome,
  type NewCapture,
  buildLink,
  DEFAULT_FILTERS,
  isOtherSite,
  sameScreen,
  siteKeyIn,
  siteLabel,
  type Occurrence,
  type PageContext,
  type PageDisplay,
  type PageEvents,
  parseLink,
  type Rect,
  removeLink,
  type SearchScope,
  threadPageLink,
  type SidebarFilters,
  type Target,
  type TargetLocation,
  type TicketBadge,
  type ToolbarDefault,
} from "@critiqs/core";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { reportConnected } from "./connected.ts";
import { type Deployment, type PanelSurface, readPublicProject } from "./deployment.ts";
import { CritiqsRootContext, eventPath, madeUp } from "./root.ts";
import type { CritiqsProps } from "./host.ts";
import { errorMessage, useTransport } from "./transport.ts";
import { isHideShortcut, isSidePanelShortcut, isTyping, useStoredFlag, useStoredState } from "./hooks.ts";
import { type LiveThread, locationOf, openTriggerLabel, type ThreadSummary, triggerOf } from "./model.ts";
import { inDocumentPage } from "./page-layer/in-document.ts";
import type { PageLink } from "./page-layer/link.ts";
import { PAGE_ANSWER_MS, PAGE_CAPTURE_MS } from "./page-layer/deadlines.ts";
import { sameViewState } from "./page-layer/view.ts";
import { type ReviewerSession, SignInError } from "./session.ts";
import { type SecretScreens, SecretScreensContext } from "./secrets.ts";
import { openLayer, Toasts, useToasts } from "./ui/common.tsx";
import { ExportDialog } from "./ui/ExportDialog.tsx";
import { HiddenContext } from "./ui/hidden.ts";
import { CloseIcon, SelectIcon, TagsIcon } from "./ui/icons.tsx";
import { EMPTY_MENTION_TEXT, mentionsInText } from "./ui/MentionInput.tsx";
import { NameDialog } from "./ui/NameDialog.tsx";
import { NotificationsDialog } from "./ui/NotificationsDialog.tsx";
import { draftOwner, type KeptDrafts } from "./kept-drafts.ts";
import { Composer, emptyComment, type NewComment } from "./ui/Picker.tsx";
import { DocsPanel } from "./ui/DocsPanel.tsx";
import { ProjectPanel } from "./ui/ProjectPanel.tsx";
import { Setup } from "./ui/Setup.tsx";
import { SearchBox, SearchResults, type SearchState } from "./ui/Search.tsx";
import { TagsAiDialog } from "./ui/TagsAiDialog.tsx";
import { OrganizationDialog } from "./ui/OrganizationDialog.tsx";
import { YourAiDialog } from "./ui/YourAiDialog.tsx";
import { type Awaiting, BillingDialog, type OpenBilling, OpenBillingContext, parseBillingReturn, removeBillingReturn } from "./ui/BillingDialog.tsx";
import { YourTrackersDialog } from "./ui/YourTrackersDialog.tsx";
import { FilterButton, groupMembers, ThreadList } from "./ui/ThreadList.tsx";
import { BulkCreateTicketsDialog } from "./ui/BulkTickets.tsx";
import { connectedTrackers } from "./ui/Tickets.tsx";
import { type ReplyState, type RevealState, ThreadView } from "./ui/ThreadView.tsx";
import { ThreadWindow } from "./ui/ThreadWindow.tsx";
import { SidebarResizer, sidebarWidth, useSidebarDragging, useSidebarWidth, useWindowWidth } from "./ui/sidebar-width.tsx";
import { prefersReducedMotion, shouldPushViewport, useSidebarSlideMotion, useViewportPush } from "./ui/viewport-push.ts";
import { type Mode, Toolbar } from "./ui/Toolbar.tsx";
import { type MockupRequest, MockupMode, type ShowPage } from "./ui/mockup/MockupMode.tsx";
import { InReviewPage, type ReviewPanel } from "./ui/review-panel.ts";
import { pickingHint as pickingHintFor, touchScreen } from "./hints.ts";
import { type ThumbnailRequest, useLiveThumbnail, useThumbnailCapture } from "./thumbnail.ts";
import { toolbarPreferenceToast, useToolbarStartup } from "./toolbar-startup.ts";

interface Selected {
  /** Distinguishes each opening, including reopening the same thread from another pin. */
  id: number;
  threadId: string;
  messageId: string | null;
  /** Reveal the target in the prototype once the thread is known. */
  reveal: boolean;
  /** The occurrence the thread window sits beside: the clicked pin's, or the one revealed. */
  anchor: Occurrence | null;
  /** The control that opened the thread, which gets focus back when it closes. */
  returnFocus: HTMLElement | null;
}

type Panel = "comments" | "setup" | "docs";

/** The element a new comment is about, as the page layer reported it. */
interface Picked {
  /** Distinguishes each pick so an earlier pick's capture never attaches to a later draft. */
  id: number;
  occurrence: Occurrence;
  target: Target;
  /** Optional trigger control that opened the ephemeral surface holding this element. */
  trigger?: AnchorTrigger;
}

/** Anchor evidence and screenshot captured at pick time, before Composer focus can dismiss a host popover. */
interface CapturedDraft {
  measured: {
    context: PageContext;
    url: string;
    viewport: { width: number; height: number };
    marker: Rect | null;
    userAgent: string;
    capturedAt: number;
  };
  captured: CaptureOutcome;
}

type PickCaptureOutcome =
  | { status: "ready"; draft: CapturedDraft }
  | { status: "measure-failed"; error: unknown };

interface PickCapture {
  id: number;
  discarded: boolean;
  settled: boolean;
  /** True once a failed pick-time measurement was reported to submitComment, so a retry measures fresh. */
  retried: boolean;
  promise: Promise<PickCaptureOutcome | null>;
}

/** A comment kept while the panel was drawn anew (`keptDrafts`): the element it is on, which gets a new handle. */
interface KeptComment {
  target: Target;
  trigger?: AnchorTrigger;
  element: Element | null;
  comment: NewComment;
}

/**
 * Takes a screenshot of the view from outside the page, such as an
 * extension's `captureVisibleTab`, while Critiqs's pins are hidden. Null
 * leaves the capture to the page layer's own, from the page's structure.
 * `quiet` marks one the person didn't ask for, such as the project's
 * thumbnail: it shows nothing and asks nothing, whatever happens.
 */
export type SupplyCapture = (request?: { quiet: boolean }) => Promise<Blob | null>;

/** What Mockup mode is asked to open: a mockup's thread, a mockup's own thread (null thread), or the list (null). */
export type MockupOpen = { mockupId: string; threadId: string | null } | null;

/**
 * Where Mockup mode goes when the panel isn't drawn over the page, so its
 * copy can't cover the whole window here. `elsewhere`, such as the browser
 * extension's side panel: the Mockup mode button, M, and Open mockup call
 * `open`, which shows it in a window of its own. `window`: this is that
 * window, for Mockup mode alone; it starts in Mockup mode on `request`, and
 * leaving Mockup mode calls `leave`. `frame`, such as a review link's page:
 * the page is in `frame`, an element of this document, and the copy covers
 * that element's box as far as its container shows it, with the live page
 * beneath, so holding O compares with it.
 */
export type MockupPlace =
  | { kind: "elsewhere"; open: (request: MockupOpen) => void }
  | { kind: "window"; request: MockupOpen; leave: () => void }
  | { kind: "frame"; frame: () => Element | null };

/**
 * A review link's page around the panel. It owns the mode, the frame's width,
 * where the panel shows and whether it is open (`panel`), and sign-in: a
 * reviewer picks and writes before signing in, and signs in inside the review
 * page when they post their first comment, keeping what they picked and
 * wrote. The panel shows its own toolbar there, as installed, over the frame
 * beside the side panel; its buttons ask the page (`onModeChange`,
 * `panel.onOpenChange`, `ensureReviewer`, `signOut`). On a wide screen the
 * sidebar (or Mockup mode's panel) shows beside the frame; on a narrow one it
 * is a sheet over the frame's lower part. Mockup mode is a mode only where
 * the page gives it a place (`MockupPlace` `frame`); M toggles it, and
 * leaving it with M returns to Comment. Its own open menu or dialog, such as
 * its site menu, gets keys before the panel's shortcuts, as the panel's own
 * do.
 */
export interface ReviewSurface {
  mode: Mode;
  onModeChange(mode: Mode): void;
  /** Whether the panel offers Mockup mode now: the backend stores mockups, and the reviewer is signed in with the project known. */
  onMockupOffered?(offered: boolean): void;
  /**
   * Signs a signed-out reviewer in, inside the review page. Resolves to
   * whether they are signed in with the project known; a comment waiting on
   * it is posted once the backend accepts the sign-in.
   */
  ensureReviewer(): Promise<boolean>;
  /** A thread opened from the list or a link: the review page shows the frame at the width it was left at, then it's revealed. */
  onThreadOpened?(viewportWidth: number): Promise<void> | void;
  /** Signs the reviewer out, as the review page does it: it opens the link again for them signed out. */
  signOut(): void;
  /** Where the sidebar shows and whether it is open. */
  panel: ReviewPanel;
  /** Critiqs was hidden or shown again (Ctrl or Cmd + \): while hidden, the review page gives the frame the sidebar's space. */
  onHiddenChange?(hidden: boolean): void;
  /**
   * The panel's toolbar, with the account and Sign out, is up (true) or gone (false). It is up once the page layer
   * answers and the backend is known; the review page offers the account itself until then, as when the site blocked
   * Critiqs.
   */
  onToolbarShown?(shown: boolean): void;
  /**
   * The review page wants the frame's view of one page as the project's
   * thumbnail: the panel captures it once, the first time this is given while
   * the reviewer is signed in, and saves it, only while the frame shows that
   * page and the request is ready (`useThumbnailCapture`).
   */
  captureThumbnail?: ThumbnailRequest;
  /** Project-wide default floating toolbar startup state for a review link (available even while signed out on public/`anyone` links). */
  toolbarDefault?: ToolbarDefault;
  /** Stable per-link localStorage scope used for personal toolbar preferences before sign-in reveals `projectId`. */
  toolbarScope?: string;
}

export type { ReviewPanel };

/** An item the panel's surface adds to the account menu, such as the browser extension's own settings. */
export interface AccountItem {
  label: string;
  onSelect(): void;
}

interface AppProps {
  props: CritiqsProps;
  deployment: Deployment;
  session: ReviewerSession;
  /** The element holding the panel's shadow root. */
  host: HTMLElement;
  /** The panel's shadow root, passed in: a closed one is hidden from `host.shadowRoot`. */
  shadow: ShadowRoot;
  /**
   * The page layer, where it runs elsewhere, such as in a frame or a tab.
   * Without it, the page layer runs in this document, drawing into `host`,
   * as when Critiqs is installed.
   */
  page?: PageLink;
  supplyCapture?: SupplyCapture;
  /** A comment to open as a link to it would, such as the one whose pin opened the extension's side panel. */
  openThread?: string;
  /** Where Mockup mode opens when it can't cover the page from here. */
  mockups?: MockupPlace;
  /** A review link's page around the panel (`ReviewSurface`). */
  review?: ReviewSurface;
  /** The browser extension draws this panel in the reviewed page: no Connected report, and threads say so. */
  surface?: PanelSurface;
  /** Shortcuts ignore key events the page's own scripts make up. */
  trustedEventsOnly?: boolean;
  /** More items in the account menu, after Critiqs's own. */
  accountItems?: AccountItem[];
  /** Hides or shows Critiqs from outside, such as the extension's icon. */
  hidden?: boolean;
  /** Told each time Critiqs is hidden or shown, by either. */
  onHiddenChange?: (hidden: boolean) => void;
  /** Where screens that take a key or token are drawn instead of in their dialogs, such as the browser extension's window. */
  secretScreens?: SecretScreens;
  /** Keeps a comment being written when the sign-in ends, for the same reviewer, where the panel is drawn anew after signing in again (the browser extension). */
  keptDrafts?: KeptDrafts;
  /** Pre-fetched public project toolbar default from Connect's initial `/critiqs/health` check, avoiding a duplicate request. */
  initialToolbarDefault?: { projectId: string; value: ToolbarDefault };
}

/**
 * Critiqs's interface: the panel, connected to a page layer. Installed, both
 * run here and the host's `getContext` and `restoreContext` go to the page
 * layer.
 */
/** A thread's tickets as the page layer's pins take them: exactly these fields, which it checks, so nothing else is sent. */
function pinTickets(tickets: ThreadSummary["tickets"]): TicketBadge[] {
  return (tickets ?? []).map(({ tracker, key, status }) => ({ tracker, key, status }));
}

export function App({ page, secretScreens, ...args }: AppProps) {
  const own = useInDocumentPage(page === undefined ? args.host : null, args.shadow, args.props, args.trustedEventsOnly === true);
  const link = page ?? own;
  if (link === null) return null;
  return (
    <SecretScreensContext.Provider value={secretScreens ?? null}>
      <PanelApp {...args} page={link} />
    </SecretScreensContext.Provider>
  );
}

/** Runs the page layer in this document for as long as the panel is shown. */
function useInDocumentPage(host: HTMLElement | null, shadow: ShadowRoot, props: CritiqsProps, trustedEventsOnly: boolean): PageLink | null {
  const [made, setMade] = useState<ReturnType<typeof inDocumentPage> | null>(null);
  const { getContext, restoreContext } = props;
  const pageHost = useRef({ getContext, restoreContext });
  pageHost.current = { getContext, restoreContext };
  useLayoutEffect(() => {
    if (host === null) return;
    const created = inDocumentPage(host, shadow, pageHost.current, { trustedEventsOnly });
    setMade(created);
    return () => {
      created.destroy();
      setMade((current) => (current === created ? null : current));
    };
  }, [host, shadow, trustedEventsOnly]);
  // The host's functions as of its latest render: a restore changes the app's
  // state, and the context Critiqs checks afterwards must be the new one.
  useLayoutEffect(() => {
    made?.layer.setHost({ getContext, restoreContext });
  }, [made, getContext, restoreContext]);
  return made?.link ?? null;
}

function PanelApp({
  props,
  deployment,
  session,
  host,
  shadow,
  page,
  supplyCapture,
  openThread,
  mockups,
  review,
  surface,
  trustedEventsOnly = false,
  accountItems,
  hidden: hiddenFromSurface,
  onHiddenChange,
  keptDrafts,
  initialToolbarDefault,
}: Omit<AppProps, "page"> & { page: PageLink }) {
  const root = useMemo(() => ({ shadow, trustedEventsOnly }), [shadow, trustedEventsOnly]);
  const reviewRef = useRef(review);
  reviewRef.current = review;
  const transport = useTransport();
  const { reviewer } = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const { isLoading: authLoading, isAuthenticated, rejected } = transport.useAuth();
  const { toasts, show: notify, dismiss } = useToasts();

  const [rememberedProject, setBrowserProject] = useStoredState<string | null>(`critiqs:project:${deployment.backendUrl}`, null);
  const required = props.requireProjectId === true;
  // A project configured for this deployment is never replaced by one another app on this site remembered.
  const browserProject = required ? null : rememberedProject;
  const configuredProject = props.projectId ?? null;
  const projectId = configuredProject ?? browserProject;

  const [ownMode, setOwnMode] = useState<Mode>("browse");
  // In Mockup mode's own window the mode is always Mockup mode: leaving it leaves the window.
  // In a review link's page, the mode is the page's: its bar shows the switch.
  const mode: Mode = mockups?.kind === "window" ? "mockup" : (review?.mode ?? ownMode);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const setMode = useCallback((next: Mode | ((current: Mode) => Mode)) => {
    const value = typeof next === "function" ? next(modeRef.current) : next;
    const surface = reviewRef.current;
    if (surface === undefined) return setOwnMode(value);
    if (value === modeRef.current) return;
    modeRef.current = value;
    surface.onModeChange(value);
  }, []);
  const [storedSidebarOpen, setStoredSidebarOpen] = useStoredState("critiqs:sidebar-open", false);
  // Deep links open the side panel for this load without overwriting the user's saved sidebar state.
  const [sessionSidebarOpen, setSessionSidebarOpen] = useState(false);
  // A review link's page says whether the sidebar is open, beside the frame or as a sheet, and opens or closes it when asked.
  const reviewPanel: ReviewPanel | null = review?.panel ?? null;
  const sheet = reviewPanel?.layout === "sheet";
  const sidebarOpen = reviewPanel === null ? storedSidebarOpen || sessionSidebarOpen : reviewPanel.open;
  const setSidebarOpen = useCallback(
    (open: boolean) => {
      const asked = reviewRef.current?.panel;
      if (asked === undefined) {
        setSessionSidebarOpen(false);
        setStoredSidebarOpen(open);
      } else {
        asked.onOpenChange(open);
      }
      if (!open) setVisibility((current) => (current === "panel-only" ? "hidden" : current));
    },
    [setStoredSidebarOpen],
  );
  const openSidebarForSession = useCallback(() => {
    const asked = reviewRef.current?.panel;
    if (asked === undefined) setSessionSidebarOpen(true);
    else asked.onOpenChange(true);
  }, []);
  // How much of the window's right side the sidebar covers: a sheet covers none of it.
  const sidebarBeside = sidebarOpen && !sheet;
  // Pins and the composer stay left of the sidebar, as wide as it is now.
  const sideWidth = useSidebarWidth();
  const sidebarDragging = useSidebarDragging();
  // Placing beside the sidebar follows the window as it resizes, even when the sidebar's width doesn't change.
  const windowWidth = useWindowWidth();
  // For revealing a thread, which reads the sidebar as of the latest render.
  const sidebarState = useRef({ open: sidebarOpen, setOpen: setSidebarOpen });
  sidebarState.current = { open: sidebarOpen, setOpen: setSidebarOpen };
  const [panel, setPanel] = useState<Panel>("comments");
  const [filters, setFilters] = useState<SidebarFilters>(DEFAULT_FILTERS);
  const [showOtherSitePins, setShowOtherSitePins] = useStoredFlag(
    projectId === null ? null : `critiqs:other-site-pins:${projectId}`,
    false,
  );
  /** A thread just saved with **Also create a ticket**, whose thread window opens Create ticket. */
  const [ticketFor, setTicketFor] = useState<string | null>(null);
  const [selected, setSelected] = useState<Selected | null>(null);
  const selectedRef = useRef(selected);
  const selections = useRef(0);
  selectedRef.current = selected;
  // Reply boxes by thread, so closing or reopening a thread window keeps an
  // unsent reply and never repeats one that is still sending.
  const [replies, setReplies] = useState<Record<string, ReplyState>>({});
  const repliesRef = useRef(replies);
  repliesRef.current = replies;
  const [picked, setPicked] = useState<Picked | null>(null);
  const pickCounter = useRef(0);
  const pickCaptureRef = useRef<PickCapture | null>(null);
  /** Held false while pick-time capture runs so MentionInput does not steal focus and blur-dismiss a host popover mid-capture. */
  const [pickCaptureSettled, setPickCaptureSettled] = useState(true);
  const [comment, setComment] = useState<NewComment | null>(null);
  const [saving, setSaving] = useState(false);
  /** A review link's comment waiting for its reviewer to sign in. */
  const [awaitingSignIn, setAwaitingSignIn] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [reattaching, setReattaching] = useState<string | null>(null);
  const [reveal, setReveal] = useState<RevealState>({ status: "idle" });
  const [highlight, setHighlight] = useState<{ id: number; location: TargetLocation } | null>(null);
  const highlights = useRef(0);
  const [selecting, setSelecting] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  /** Create tickets for the selected threads (bulk); the person's connected trackers, once read. */
  const [bulkTickets, setBulkTickets] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [yourAiOpen, setYourAiOpen] = useState(false);
  const [yourTrackersOpen, setYourTrackersOpen] = useState(false);
  const [organizationOpen, setOrganizationOpen] = useState(false);
  const [billing, setBilling] = useState<{ organizationId: string | null; awaiting: Awaiting } | null>(null);
  const [tagsDialog, setTagsDialog] = useState<"groups" | "ai" | "tickets" | "webhooks" | null>(null);
  const [search, setSearch] = useState<SearchState>({ status: "idle" });
  /**
   * Session-only visibility of Critiqs (not kept across reloads):
   * - `"visible"`: floating toolbar shown; side panel follows `panelShown`.
   * - `"panel-only"`: floating toolbar hidden; side panel shown (treated as hidden whenever no panel is open).
   * - `"hidden"`: everything hidden (Ctrl or Cmd + `\`), keeping drafts and open windows for when it returns.
   */
  const [visibility, setVisibility] = useState<"visible" | "panel-only" | "hidden">(hiddenFromSurface ? "hidden" : "visible");
  const toolbarVisible = visibility === "visible";
  // The panel's surface may hide or show Critiqs too, and hears of every change, the shortcut's included.
  useEffect(() => {
    if (hiddenFromSurface === undefined) return;
    setVisibility((current) => {
      if (hiddenFromSurface) return "hidden";
      return current === "hidden" ? "visible" : current;
    });
  }, [hiddenFromSurface]);
  const [pendingLink, setPendingLink] = useState(() => parseLink(page.getState().url) ?? (openThread === undefined ? null : { threadId: openThread, messageId: null }));
  // Mockup mode: a mockup to open on entering it, its panel (in the sidebar's place), and what Escape closes there.
  const [mockupRequest, setMockupRequest] = useState<MockupRequest | null>(() =>
    mockups?.kind === "window" && mockups.request !== null ? { id: 1, ...mockups.request } : null,
  );
  const mockupRequests = useRef(1);
  const [mockupPanelOpen, setMockupPanelOpen] = useState(true);
  // A review link's page shows Mockup mode's panel where it shows the sidebar, beside the frame or as its sheet, and opens and closes both alike.
  const mockupOpen = reviewPanel === null ? mockupPanelOpen : reviewPanel.open;
  const setMockupOpen = useCallback((open: boolean) => {
    const asked = reviewRef.current?.panel;
    if (asked === undefined) setMockupPanelOpen(open);
    else asked.onOpenChange(open);
    if (!open) setVisibility((current) => (current === "panel-only" ? "hidden" : current));
  }, []);
  // Its Close button and Escape close it the same way.
  const closeMockupPanel = () => setMockupOpen(false);
  const mockupEscape = useRef<(() => boolean) | null>(null);

  const pageState = useSyncExternalStore(page.subscribe, page.getState);
  const { context } = pageState;
  const signedIn = reviewer !== null && isAuthenticated;
  // A review link's project is known once its reviewer signs in; it never needs setting up.
  const needsSetup = projectId === null && review === undefined;
  // Which reviewer the interface is showing. Work in progress belongs to them:
  // it is cleared when they sign out or another reviewer signs in, but not when
  // the backend briefly re-authenticates the same reviewer, such as after a rename.
  const reviewerId = reviewer?.id ?? null;
  // A backend that checked the token and refused it is a loss of access too,
  // unlike the brief re-check after a rename or a token that couldn't be fetched.
  const backendRejected = reviewer !== null && rejected;
  const accessKey = backendRejected ? null : reviewerId;
  const accessEpoch = useRef({ reviewerId: accessKey });
  if (accessEpoch.current.reviewerId !== accessKey) accessEpoch.current = { reviewerId: accessKey };

  const projectQuery = transport.useProject(signedIn ? projectId : null);
  const projectError = projectQuery.status === "error";
  // A project limited to its organization still shows its refusal to someone outside it, even with `requireProjectId`.
  const projectMissing = projectError && projectQuery.code !== "forbidden";
  useEffect(() => {
    if (required && projectMissing) {
      console.warn(`Critiqs: the project ${configuredProject} isn't available on the Critiqs backend at ${deployment.backendUrl}. Check this app's project ID setting, or run npx critiqs doctor.`);
    }
  }, [required, projectMissing, configuredProject, deployment.backendUrl]);
  const threadsQuery = transport.useThreads(signedIn && projectQuery.status === "ready" ? projectId : null);
  const summaries = threadsQuery.status === "ready" ? threadsQuery.data : EMPTY;
  const projectTags = projectQuery.status === "ready" ? projectQuery.data.tags : EMPTY_TAGS;
  const tagsQuery = transport.useTags(signedIn && projectQuery.status === "ready" ? projectId : null);
  const tagInfo = tagsQuery.status === "ready" ? tagsQuery.data : null;
  // The owners' names for the project's sites, which head the comments left on other sites.
  const sitesQuery = transport.useSites(signedIn && projectQuery.status === "ready" ? projectId : null);
  const sites = sitesQuery.status === "ready" ? sitesQuery.data : null;
  // Which site an address is on, for pins, the sidebar's groups and its other sites alike: its exact origin, or the site
  // the project's sites say covers it (`siteKeyIn`), so `www.` and the bare host are one only where the server says so.
  const siteOf = useCallback((pageUrl: string) => siteKeyIn(pageUrl, sites), [sites]);
  // Where the page is; comments left on other sites stay out of the way.
  const currentSite = siteOf(pageState.url);
  // By site key, as comments are grouped.
  const siteNames = useMemo(() => new Map((sites ?? []).flatMap((site) => (site.name === null ? [] : [[siteKeyIn(site.origin, sites) ?? site.origin, site.name] as const]))), [sites]);

  // Mockup threads belong to Mockup mode's panel only; backends leave them out of the list too.
  const pageSummaries = useMemo(() => summaries.filter((summary) => summary.mockup === undefined), [summaries]);
  const hasOtherSiteThreads = useMemo(() => {
    let any = false;
    for (const summary of pageSummaries) {
      if (!isOtherSite(siteOf(summary.anchor.evidence.url), currentSite)) continue;
      any = true;
      if (filters.status === "all" || summary.status === filters.status) return true;
    }
    // Keep the toggle reachable while on so a reviewer can turn it off even if only resolved threads remain.
    return any && showOtherSitePins;
  }, [pageSummaries, siteOf, currentSite, filters.status, showOtherSitePins]);
  // Where every thread's target is now, as the page layer last located it.
  const threads: LiveThread[] = useMemo(
    () =>
      pageSummaries.map((summary) => {
        const location = locationOf(summary);
        const located = sameScreen(location.screen, context.screen) ? (pageState.located[summary._id] ?? null) : null;
        const sameView = sameViewState(location.viewState, context.viewState);
        return { summary, location, located, sameView };
      }),
    [pageSummaries, pageState],
  );
  const byId = useMemo(() => new Map(threads.map((thread) => [thread.summary._id as string, thread])), [threads]);
  // Mockup is offered where the backend stores mockups and the project is set up; signed out, it asks to sign in, as Comment does.
  // Mockup mode draws its page copy over the page itself, so it needs the panel there too, or a place of its own.
  // A review link's page signs people in only to post, so it offers Mockup once its reviewer is signed in with the project known.
  const mockupsOffered =
    transport.mockups !== undefined &&
    deployment.mockups === true &&
    (page.overPage || mockups !== undefined) &&
    !needsSetup &&
    !backendRejected &&
    !projectError &&
    (review === undefined || (signedIn && projectQuery.status === "ready"));
  const mockupsAvailable = mockupsOffered && signedIn && projectQuery.status === "ready";
  const inMockup = mode === "mockup" && mockupsAvailable;
  // Whether a panel shows now, Mockup mode's or the sidebar: the toolbar keeps beside it, or above a sheet.
  const panelShown = inMockup ? mockupOpen : sidebarOpen;
  // For signed-out visitors on public (`anyone`) installed projects, read `toolbarDefault` from `/critiqs/health`
  // (which reveals nothing for `organization`-only projects to anonymous callers). Skip if Connect already fetched it.
  const [publicToolbarDefault, setPublicToolbarDefault] = useState<{ projectId: string; value: ToolbarDefault } | null>(
    () => initialToolbarDefault ?? null,
  );
  useEffect(() => {
    if (signedIn || projectId === null || deployment.toolbarDefault !== true || review !== undefined) return;
    if (initialToolbarDefault?.projectId === projectId) {
      setPublicToolbarDefault(initialToolbarDefault);
      return;
    }
    let cancelled = false;
    void readPublicProject(deployment, projectId).then((result) => {
      if (!cancelled && result.toolbarDefault !== undefined) {
        setPublicToolbarDefault({ projectId, value: result.toolbarDefault });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [signedIn, projectId, deployment, review, initialToolbarDefault]);
  const toolbarScope = projectId ?? review?.toolbarScope ?? "default";
  const fallbackToolbarPrefScope = projectId !== null && review?.toolbarScope !== undefined ? review.toolbarScope : undefined;
  const serverToolbarDefault =
    projectQuery.status === "ready"
      ? projectQuery.data.toolbarDefault
      : publicToolbarDefault?.projectId === projectId
        ? publicToolbarDefault.value
        : review?.toolbarDefault;
  const toolbarStartup = useToolbarStartup({
    scope: toolbarScope,
    fallbackPrefScope: fallbackToolbarPrefScope,
    serverProjectDefault: serverToolbarDefault,
    hasDeepLink: pendingLink !== null,
    sidebarOpen: panelShown,
  });
  // Panel-only with no open panel (e.g. after leaving Mockup mode or closing from a review bar) is hidden.
  const hidden = visibility === "hidden" || (visibility === "panel-only" && !panelShown);
  const hiddenChanged = useRef(onHiddenChange);
  hiddenChanged.current = onHiddenChange;
  useEffect(() => {
    hiddenChanged.current?.(hidden);
  }, [hidden]);
  // Desktop viewport push: active for any open in-page side panel (Project, Comments, Setup, Docs, or Mockup),
  // never for review links, extension side panel, hidden state, overlay layout, or narrow viewports.
  const unavailable = required && projectMissing;
  const pushManaged = page.overPage && reviewPanel === null && !unavailable;
  const pushAllowed = props.sidebarLayout !== "overlay" && shouldPushViewport(windowWidth, sideWidth);
  const pushActive = pushManaged && pushAllowed && panelShown && !hidden;
  const lastCommitted = useRef({ panelShown, inMockup });
  const panelWasOpen = lastCommitted.current.panelShown;
  const mockupModeTransition = lastCommitted.current.inMockup !== inMockup;
  useLayoutEffect(() => {
    lastCommitted.current = { panelShown, inMockup };
  }, [panelShown, inMockup]);
  useViewportPush({
    managed: pushManaged,
    active: pushActive,
    width: sideWidth,
    dragging: sidebarDragging,
    immediate: hidden,
    // Snap `<html>` across Mockup mode entry/exit so freezing measures the settled width and leaving Mockup never shows a blank strip.
    snap: mockupModeTransition,
  });
  const animateSidebar = pushManaged && !inMockup;
  const wantSidebar = sidebarOpen && !inMockup;
  const [sidebarRendered, setSidebarRendered] = useState(wantSidebar);
  const [animateSidebarEnter, setAnimateSidebarEnter] = useState(false);
  if (wantSidebar && !sidebarRendered) {
    setSidebarRendered(true);
    setAnimateSidebarEnter(animateSidebar && !hidden && !prefersReducedMotion() && !panelWasOpen);
  } else if (!wantSidebar && sidebarRendered && (!animateSidebar || hidden || prefersReducedMotion())) {
    setSidebarRendered(false);
  }
  const sidebarClosing = sidebarRendered && !wantSidebar;
  const finishSidebarClose = useCallback(() => setSidebarRendered(false), []);
  // The review page shows the Mockup segment only while the panel offers it.
  useEffect(() => {
    reviewRef.current?.onMockupOffered?.(mockupsOffered);
  }, [mockupsOffered]);
  // Your AI is offered where the backend keeps each person's own AI settings.
  const openYourAi = signedIn && deployment.personalAi === true ? () => setYourAiOpen(true) : null;
  // Your trackers is offered where the backend stores tickets and offers a tracker.
  const trackersOffered = transport.tickets !== undefined && deployment.tickets != null ? deployment.tickets : null;
  const openYourTrackers = signedIn && trackersOffered !== null ? () => setYourTrackersOpen(true) : null;
  const trackerAccounts = transport.tickets?.useTrackerAccounts(signedIn && trackersOffered?.threadTickets === true && selecting);
  const bulkAccounts = trackersOffered !== null && trackerAccounts?.status === "ready" ? connectedTrackers(trackersOffered, trackerAccounts.data) : [];
  /** Create tickets…: with no tracker connected, Your trackers opens first. */
  const startBulkTickets = () => {
    if (bulkAccounts.length === 0) openYourTrackers?.();
    else setBulkTickets(true);
  };
  const organizationMembers = deployment.organizationMembers === true;
  const openOrganization = signedIn && organizationMembers ? () => setOrganizationOpen(true) : null;
  const billingOffered = signedIn && deployment.billing === true && transport.billing !== undefined;
  const projectOrganizationId = projectQuery.status === "ready" ? (projectQuery.data.organization?.id ?? null) : null;
  const openBilling = useMemo<OpenBilling | null>(
    () =>
      billingOffered
        ? {
            open: (organizationId?: string) => {
              setYourAiOpen(false);
              setTagsDialog(null);
              setOrganizationOpen(false);
              setBilling({ organizationId: organizationId ?? projectOrganizationId, awaiting: null });
            },
            organizationId: projectOrganizationId,
          }
        : null,
    [billingOffered, projectOrganizationId],
  );
  const unreadCount = threads.filter((thread) => thread.summary.unread && thread.summary.status === "open").length;

  // ---------------------------------------------------------------------------
  // Sign-in

  const signIn = useCallback(() => {
    // A review link's page signs in itself, inside the page, without a popup.
    if (reviewRef.current !== undefined) return void reviewRef.current.ensureReviewer().catch(() => false);
    session.signIn().catch((error) => {
      if (error instanceof SignInError && error.reason === "closed") return;
      notify(error instanceof Error ? error.message : "Sign-in failed.");
    });
  }, [session, notify]);

  /** Switches modes as the toolbar and its keys do: entering Comment or Mockup mode signed out asks to sign in. */
  const chooseMode = useCallback(
    (next: Mode) => {
      if (mockups?.kind === "window") {
        if (next !== "mockup") mockups.leave();
        return;
      }
      if (next === "mockup" && mockups?.kind === "elsewhere") {
        if (signedIn) mockups.open(null);
        else signIn();
        return;
      }
      if (next === "mockup") setMockupRequest(null);
      setMode(next);
      // A review link's reviewer signs in when they post, not when they start commenting.
      if ((next === "comment" || next === "mockup") && !signedIn && reviewRef.current === undefined) signIn();
    },
    [signedIn, signIn, setMode, mockups],
  );

  const revealController = useRef<AbortController | null>(null);
  useEffect(() => () => revealController.current?.abort(), []);

  // A comment being written when the sign-in ends goes to the surface's keeper
  // (`keptDrafts`, the browser extension's, which draws the panel anew after
  // signing in again), for the same reviewer in the same project, with the
  // element it is on. Signing out from Critiqs's own menu keeps nothing.
  const draftState = useRef({ keptDrafts, projectId, picked, comment, element: null as Element | null, signingOut: false });
  draftState.current = {
    ...draftState.current,
    keptDrafts,
    projectId,
    picked,
    comment,
    element: picked === null || page.element === null ? null : (page.element(picked.occurrence.ref) ?? draftState.current.element),
  };
  const keepDraft = (reviewerId: string | null) => {
    const { keptDrafts: keeper, projectId: project, picked: target, comment: draft, element, signingOut } = draftState.current;
    if (keeper === undefined || reviewerId === null || signingOut || target === null || draft === null || draft.body.text.trim() === "") return;
    const kept: KeptComment = { target: target.target, ...(target.trigger === undefined ? {} : { trigger: target.trigger }), element, comment: draft };
    keeper.keep(draftOwner(reviewerId, project), kept);
  };
  // The panel drawn anew when the sign-in ended keeps the comment from before.
  useEffect(() => () => keepDraft(shownReviewer.current), []);

  const discardCapture = useCallback(() => {
    if (pickCaptureRef.current !== null) {
      pickCaptureRef.current.discarded = true;
      pickCaptureRef.current = null;
    }
    setPickCaptureSettled(true);
  }, []);
  useEffect(() => () => {
    if (pickCaptureRef.current !== null) {
      pickCaptureRef.current.discarded = true;
      pickCaptureRef.current = null;
    }
  }, []);

  // Auth changes can come from another tab or another component's Session.
  // Remove reviewer-only state whenever the reviewer changes, not only on a toolbar click.
  const shownReviewer = useRef(accessKey);
  useEffect(() => {
    if (accessKey !== null && shownReviewer.current === accessKey) return;
    // A review link's reviewer picks and writes before signing in: signing in
    // for the first time keeps all of it, as does staying signed out.
    if (reviewRef.current !== undefined && shownReviewer.current === null) {
      shownReviewer.current = accessKey;
      return;
    }
    keepDraft(shownReviewer.current);
    draftState.current.signingOut = false;
    shownReviewer.current = accessKey;
    revealController.current?.abort();
    discardCapture();
    setSelected(null);
    setReplies({});
    setExporting(false);
    setRenaming(false);
    setNotificationsOpen(false);
    setYourAiOpen(false);
    setYourTrackersOpen(false);
    setOrganizationOpen(false);
    setBilling(null);
    setTagsDialog(null);
    setSearch({ status: "idle" });
    setSelecting(false);
    setChecked(new Set());
    setPicked(null);
    setComment(null);
    setSaveError(null);
    setSaving(false);
    setReattaching(null);
    setReveal({ status: "idle" });
    setHighlight(null);
    setMode("browse");
  }, [accessKey, discardCapture]);

  // Another document's page layer took over, such as after the prototype's
  // frame loaded another page: a new comment, a replacement being chosen, and
  // the occurrence a thread sits beside were all about the page that went away.
  // Its requests, such as a comment's capture, already failed as cancelled.
  const pageDocument = pageState.document;
  const shownDocument = useRef(pageDocument);
  /** Whether a new comment's thread is being created on the backend, which a page change no longer stops. */
  const creating = useRef(false);
  useEffect(() => {
    if (shownDocument.current === pageDocument) return;
    shownDocument.current = pageDocument;
    revealController.current?.abort();
    setReveal({ status: "idle" });
    setHighlight(null);
    setReattaching(null);
    setSelected((current) => (current === null ? null : { ...current, anchor: null }));
    // A comment already being created is saved anyway; its save says so.
    if (creating.current) return;
    const draft = commentRef.current;
    discardCapture();
    setAwaitingSignIn(false);
    setPicked(null);
    setSaveError(null);
    setSaving(false);
    // In a review link's page the text is kept: the reviewer selects the element again to post it.
    if (reviewRef.current !== undefined && draft !== null && draft.body.text.trim() !== "") {
      notify("The prototype showed another page, so select the element again. Your comment's text is kept.");
      return;
    }
    setComment(null);
    if (draft !== null && draft.body.text.trim() !== "") {
      notify("The prototype showed another page, so the new comment was discarded. Select the element again to comment on it.");
    }
  }, [pageDocument, notify, discardCapture]);

  // Keep the backend's record of the reviewer's name in step with their sign-in,
  // so a changed name shows on their existing comments. The backend may still
  // hold the previous token briefly after a change, so retry until it matches.
  const reviewerName = reviewer?.name ?? null;
  useEffect(() => {
    if (!signedIn || reviewerName === null) return;
    let cancelled = false;
    void (async () => {
      for (let attempt = 0; attempt < 5 && !cancelled; attempt++) {
        const stored = await transport.syncReviewer().catch(() => null);
        if (cancelled || stored === reviewerName) return;
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [signedIn, reviewerName, transport]);

  // Extension discovery is limited to projects in organizations the reviewer belongs to, so the component doesn't record opens.
  void projectQuery;

  // Loading with a project tells the backend, so onboarding on the Critiqs website can say Connected, before anyone signs in.
  // A review link's page isn't the prototype's own page, and the prototype's frame there reports nothing either.
  // Only an install reports: not a review link's page, nor the browser extension drawing the panel in the page.
  const reportsConnections = deployment.connections === true && review === undefined && surface !== "extension";
  useEffect(() => {
    if (reportsConnections && projectId !== null) reportConnected(deployment.siteUrl, projectId);
  }, [reportsConnections, projectId, deployment.siteUrl]);

  const signOut = useCallback(() => {
    draftState.current.signingOut = true;
    revealController.current?.abort();
    setSelected(null);
    setMode("browse");
    // A review link's page signs out itself, and opens its link again for someone signed out.
    if (reviewRef.current !== undefined) return reviewRef.current.signOut();
    void session.signOut();
  }, [session]);

  // ---------------------------------------------------------------------------
  // Selecting and revealing threads

  /**
   * Shows a thread's target where it was left: the page layer restores its
   * saved screen and view state if needed, then finds and scrolls to the target.
   */
  const revealThread = useCallback(
    async (
      thread: { _id: string; location: TargetLocation; trigger?: AnchorTrigger },
      options: { openTrigger?: boolean } = {},
    ) => {
      revealController.current?.abort();
      const controller = new AbortController();
      revealController.current = controller;
      const { location, trigger } = thread;
      const fail = (reason: string, { keepOccurrence }: { keepOccurrence: boolean }) => {
        // After the prototype changed views, the chosen occurrence may be an unrelated
        // element, so the window docks beside the sidebar with the saved context.
        if (!keepOccurrence) {
          setSelected((current) => (current?.threadId === thread._id ? { ...current, anchor: null } : current));
        }
        setReveal({ status: "failed", reason });
      };
      // The view needs restoring unless the target is already shown in its saved view.
      const now = page.getState();
      const located = now.located[thread._id];
      const shown = located?.status === "found" && sameScreen(now.context.screen, location.screen) && sameViewState(location.viewState, now.context.viewState);
      if (!shown && now.restores) setReveal({ status: "restoring" });
      // Keep the occurrence the reviewer chose, such as a clicked pin, while it still matches.
      const chosen = selectedRef.current?.threadId === thread._id ? selectedRef.current.anchor : null;
      let result;
      try {
        result = await page.request(
          "reveal",
          {
            threadId: thread._id,
            location,
            chosen,
            ...(trigger === undefined ? {} : { trigger }),
            ...(options.openTrigger === true ? { openTrigger: true } : {}),
          },
          { signal: controller.signal },
        );
      } catch (error) {
        if (controller.signal.aborted) return;
        fail(errorMessage(error), { keepOccurrence: true });
        return;
      }
      if (controller.signal.aborted) return;
      if (result.status === "failed") {
        if (result.triggerHighlighted === true && trigger !== undefined) {
          setHighlight({
            id: ++highlights.current,
            location: { screen: location.screen, viewState: {}, target: trigger.target, scope: "shared" },
          });
        }
        fail(result.reason, { keepOccurrence: result.keepOccurrence });
        return;
      }
      // A target entirely behind the open sidebar would have no visible pin, so the sidebar makes way.
      if (page.overPage && sidebarState.current.open && result.rect.x >= window.innerWidth - sidebarWidth()) {
        sidebarState.current.setOpen(false);
      }
      const anchor = result.occurrence;
      setSelected((current) => (current?.threadId === thread._id ? { ...current, anchor } : current));
      setHighlight({ id: ++highlights.current, location: { ...location } });
      setReveal({ status: "shown" });
    },
    [page],
  );

  const select = useCallback(
    (threadId: string, options: { messageId?: string | null; reveal?: boolean; anchor?: Occurrence | null } = {}) => {
      revealController.current?.abort();
      setReveal({ status: "idle" });
      setHighlight(null);
      const active = shadow.activeElement;
      setSelected({
        id: ++selections.current,
        threadId,
        messageId: options.messageId ?? null,
        reveal: options.reveal ?? true,
        anchor: options.anchor ?? null,
        returnFocus: active instanceof HTMLElement ? active : null,
      });
      setPanel("comments");
    },
    [shadow],
  );

  const closeThread = useCallback(() => {
    revealController.current?.abort();
    setSelected(null);
    setReveal({ status: "idle" });
  }, []);

  // Reveal once the selected thread's location is known.
  useEffect(() => {
    if (selected === null || !selected.reveal) return;
    const thread = byId.get(selected.threadId);
    if (thread === undefined) return;
    setSelected({ ...selected, reveal: false });
    // A review link's page first shows the frame at the width the thread was left at.
    const resized = reviewRef.current?.onThreadOpened?.(thread.summary.anchor.evidence.viewport.width);
    void Promise.resolve(resized)
      .catch(() => undefined)
      .then(() => revealThread({ _id: selected.threadId, location: thread.location, trigger: triggerOf(thread.summary) }));
  }, [selected, byId, revealThread]);

  // Auto-snap a docked ThreadWindow onto its newly visible pin once the reviewer
  // opens the popover, modal, drawer, or tab holding the target. Only runs after
  // the initial reveal settled as docked (`reveal.status === "failed"`), so it
  // never preempts the first reveal or overrides a chosen occurrence.
  useEffect(() => {
    if (selected === null || selected.anchor !== null || selected.reveal || reveal.status !== "failed") return;
    const thread = byId.get(selected.threadId);
    if (thread === undefined || thread.located?.status !== "found" || thread.located.occurrences.length === 0) return;
    if (!sameScreen(thread.location.screen, context.screen) || !thread.sameView) return;
    const occurrence = thread.located.occurrences[0]!;
    setSelected((current) =>
      current !== null && current.threadId === selected.threadId && current.anchor === null
        ? { ...current, anchor: occurrence }
        : current,
    );
    setReveal({ status: "shown" });
    setHighlight({ id: ++highlights.current, location: { ...thread.location } });
  }, [selected, byId, context.screen, reveal.status]);

  // A link can also arrive through the app's own navigation while Critiqs stays mounted.
  const pageUrl = pageState.url;
  useEffect(() => {
    const link = parseLink(pageUrl);
    if (link === null) return;
    setPendingLink((current) =>
      current?.threadId === link.threadId && current.messageId === link.messageId ? current : link,
    );
  }, [pageUrl]);

  // Checkout returns to the panel's own address, which installed is the page's; checked again as the page changes.
  useEffect(() => {
    if (!billingOffered) return;
    const returned = parseBillingReturn(window.location.href);
    if (returned === null) return;
    setBilling(returned);
    window.history.replaceState(window.history.state, "", removeBillingReturn(window.location.href));
  }, [pageState.version, billingOffered]);

  // Shareable links open their message once the reviewer is signed in (F10).
  useEffect(() => {
    if (pendingLink === null) return;
    toolbarStartup.expand({ persist: false });
    openSidebarForSession();
    if (!signedIn || projectId === null) {
      return;
    }
    select(pendingLink.threadId, { messageId: pendingLink.messageId });
    // Show resolved threads too, so the linked one is visible in context.
    setFilters((current) => ({ ...current, status: "all" }));
    setPendingLink(null);
    // Only a link in the page's address is taken out of it; a comment the panel was asked to open never touched it.
    if (parseLink(page.getState().url) !== null) void page.request("removeLink", {}).catch((error) => console.warn("Critiqs: the link couldn't be taken out of the page's address", error));
  }, [pendingLink, signedIn, projectId, select, openSidebarForSession, page, toolbarStartup.expand]);

  const linkFor = useCallback(
    (pageUrl: string, threadId: string, messageId: string | null) =>
      buildLink(new URL(page.getState().url).origin, pageUrl, { threadId, messageId }),
    [page],
  );
  // A thread's shared link: its page on the Critiqs website, where the backend reports one, so it opens on phones and
  // for people without Critiqs installed; otherwise the prototype's link, as before thread pages.
  const website = deployment.website;
  const shareLink = useCallback(
    async (pageUrl: string, threadId: string) =>
      website === undefined ? linkFor(pageUrl, threadId, null) : threadPageLink(website, await transport.threadPageKey(threadId)),
    [website, transport, linkFor],
  );

  // ---------------------------------------------------------------------------
  // Commenting


  const updateReply = useCallback((threadId: string, change: (reply: ReplyState) => ReplyState) => {
    setReplies((current) => ({ ...current, [threadId]: change(current[threadId] ?? EMPTY_REPLY) }));
  }, []);

  const sendReply = useCallback(
    async (threadId: string) => {
      const { draft, sending } = repliesRef.current[threadId] ?? EMPTY_REPLY;
      if (draft.text.trim() === "" || sending) return;
      const access = accessEpoch.current;
      updateReply(threadId, (reply) => ({ ...reply, sending: true, error: null }));
      try {
        const mentions = mentionsInText(draft);
        await transport.reply({ threadId, body: draft.text, revision: props.version ?? null, mentions });
        if (accessEpoch.current !== access) return;
        // Clear only the text that was sent; anything typed since stays.
        updateReply(threadId, (reply) => ({
          draft: reply.draft.text === draft.text ? EMPTY_MENTION_TEXT : reply.draft,
          sending: false,
          error: null,
        }));
      } catch (error) {
        if (accessEpoch.current !== access) return;
        updateReply(threadId, (reply) => ({ ...reply, sending: false, error: errorMessage(error) }));
      }
    },
    [transport, props.version, updateReply],
  );

  const cancelComment = useCallback(() => {
    discardCapture();
    setPicked(null);
    setComment(null);
    setSaveError(null);
  }, [discardCapture]);

  // One capture at a time, in the order asked: the page layer checks a supplied screenshot against the view it kept
  // when the pins were hidden, and a comment names the view it measured, so a thumbnail's capture and a comment's
  // measuring and capture never interleave. Each takes its turn whole (`inTurn`).
  const turns = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const next = turns.current.then(task, task);
    turns.current = next.catch(() => undefined);
    return next;
  }, []);
  /**
   * Captures the view for a new comment: from a screenshot supplied from
   * outside the page, with Critiqs's pins hidden while it is taken, or else
   * from the page's structure. `quiet` for one the person didn't ask for.
   * Called in a turn of its own (`inTurn`).
   */
  const captureForComment = useCallback(
    async (marker: Rect | null, quiet = false): Promise<CaptureOutcome> => {
      if (supplyCapture === undefined) return await page.request("capture", { marker, image: null }, { timeoutMs: PAGE_CAPTURE_MS });
      let image: Blob | null;
      try {
        // Pins that couldn't be hidden in time, as in a tab that paints no frames, would be in the screenshot: none
        // is taken then, and the pins are shown again either way.
        await page.request("conceal", { concealed: true }, { timeoutMs: PAGE_ANSWER_MS });
        image = await supplyCapture(quiet ? { quiet } : undefined);
      } catch {
        image = null;
      } finally {
        await page.request("conceal", { concealed: false }, { timeoutMs: PAGE_ANSWER_MS }).catch(() => undefined);
      }
      return await page.request("capture", { marker, image }, { timeoutMs: PAGE_CAPTURE_MS });
    },
    [page, supplyCapture],
  );

  /**
   * Measures the picked target and captures a full-screen screenshot for the
   * active draft. Starts at pick time (before Composer focuses and risks
   * dismissing a blur/focusout-driven host popover) and serializes via `inTurn`
   * so thumbnail and comment captures never interleave.
   */
  const captureDraft = useCallback(
    async (occurrence: Occurrence, stillValid: () => boolean): Promise<PickCaptureOutcome | null> => {
      let sentOn: CapturedDraft["measured"];
      try {
        const measured = await page.request("measure", { ref: occurrence.ref }, { timeoutMs: PAGE_ANSWER_MS });
        if (!stillValid()) return null;
        sentOn = {
          context: measured.context,
          url: removeLink(measured.url),
          viewport: measured.viewport,
          marker: measured.marker,
          userAgent: measured.userAgent,
          capturedAt: Date.now(),
        };
      } catch (error) {
        return stillValid() ? { status: "measure-failed", error } : null;
      }
      const sameView = (other: { url: string; context: PageContext }) =>
        removeLink(other.url) === sentOn.url && other.context.screen === sentOn.context.screen && sameViewState(sentOn.context.viewState, other.context.viewState);
      // Its capture waits its turn (a thumbnail's may be under way), then measures the target again, so the marker and
      // the picture are of the same moment. A page or view that changed meanwhile gets no picture: it would mislead.
      return await inTurn(async (): Promise<PickCaptureOutcome | null> => {
        if (!stillValid()) return null;
        try {
          const now = await page.request("measure", { ref: occurrence.ref }, { timeoutMs: PAGE_ANSWER_MS });
          if (!stillValid()) return null;
          if (!sameView(now)) {
            return { status: "ready", draft: { measured: sentOn, captured: { status: "failed", reason: "The view changed before it could be captured." } } };
          }
          const snapshot: CapturedDraft["measured"] = {
            context: now.context,
            url: removeLink(now.url),
            viewport: now.viewport,
            marker: now.marker,
            userAgent: now.userAgent,
            capturedAt: Date.now(),
          };
          let captured = await captureForComment(now.marker);
          if (!stillValid()) return null;
          // The page keeps running while it is copied; a capture of another view
          // than the one the comment names, or with its target elsewhere than the
          // marker says, would mislead, so it is not kept.
          const after = await page.request("measure", { ref: occurrence.ref }, { timeoutMs: PAGE_ANSWER_MS });
          if (!stillValid()) return null;
          const moved = JSON.stringify(after.marker) !== JSON.stringify(now.marker);
          if (moved || !sameView(after)) captured = { status: "failed", reason: "The view changed while it was being captured." };
          return { status: "ready", draft: { measured: snapshot, captured } };
        } catch {
          // The comment's place is already known: a page that stops answering costs it only its picture.
          return stillValid()
            ? { status: "ready", draft: { measured: sentOn, captured: { status: "failed", reason: "The page didn't answer while it was being captured." } } }
            : null;
        }
      });
    },
    [page, inTurn, captureForComment],
  );

  const pick = useCallback(
    (target: PageEvents["picked"]) => {
      if (reattaching !== null) {
        const access = accessEpoch.current;
        const threadId = reattaching;
        const current = target.context;
        const scope = target.target.recordKey === null ? "shared" : (byId.get(threadId)?.location.scope ?? "record");
        setReattaching(null);
        setMode("browse");
        transport
          .reattach({
          threadId,
          location: { screen: current.screen, viewState: current.viewState, target: target.target, scope },
        })
          .then(() => {
            if (accessEpoch.current !== access || access.reviewerId === null) return;
            notify("Thread reattached. Its original capture and context are kept.");
            select(threadId, { anchor: target.occurrence });
          })
          .catch((error) => notify(errorMessage(error)));
        return;
      }
      closeThread();
      discardCapture();
      const pickId = ++pickCounter.current;
      const access = accessEpoch.current;
      const doc = page.getState().document;
      const entry: PickCapture = { id: pickId, discarded: false, settled: false, retried: false, promise: Promise.resolve(null) };
      const stillValid = () =>
        !entry.discarded &&
        pickCaptureRef.current === entry &&
        page.getState().document === doc &&
        // Review links pick signed out and sign in on post; null -> reviewer keeps the draft and its capture.
        (accessEpoch.current === access || (reviewRef.current !== undefined && access.reviewerId === null));
      pickCaptureRef.current = entry;
      setPickCaptureSettled(false);
      entry.promise = captureDraft(target.occurrence, stillValid).finally(() => {
        entry.settled = true;
        if (!entry.discarded && pickCaptureRef.current === entry) setPickCaptureSettled(true);
      });
      setPicked({
        id: pickId,
        occurrence: target.occurrence,
        target: target.target,
        ...(target.trigger === undefined ? {} : { trigger: target.trigger }),
      });
      // In a review link's page, text kept from a page that went away stays with the new selection.
      const kept = reviewRef.current !== undefined && commentRef.current !== null && commentRef.current.body.text.trim() !== "" ? commentRef.current.body : null;
      setComment(kept === null ? emptyComment(target) : { ...emptyComment(target), body: kept });
      setSaveError(null);
    },
    [reattaching, byId, transport, notify, select, closeThread, discardCapture, page, captureDraft],
  );

  // The project's thumbnail: a review link's page asks for it; on the live site the panel decides itself
  // (`useLiveThumbnail`), except in a Mockup mode window of its own (`mockups.kind` `window`). Either way it is
  // captured as a comment's view is, with no marker.
  const liveThumbnail = useLiveThumbnail({
    page,
    transport,
    projectId: review === undefined && mockups?.kind !== "window" && signedIn && projectQuery.status === "ready" ? projectId : null,
    sites,
    reviewUrl: projectQuery.status === "ready" ? projectQuery.data.reviewUrl : null,
  });
  // Nobody asked for it, so a refused screenshot shows nothing.
  const captureView = useCallback(
    (wanted: () => boolean) =>
      inTurn(async (): Promise<CaptureOutcome> => (wanted() ? await captureForComment(null, true) : { status: "failed", reason: "The page changed before its turn." })),
    [inTurn, captureForComment],
  );
  useThumbnailCapture({ request: !signedIn ? null : review === undefined ? liveThumbnail : (review.captureThumbnail ?? null), page, transport, projectId, capture: captureView });

  const submitComment = useCallback(async () => {
    const access = accessEpoch.current;
    // A review link's reviewer signs in here, keeping the draft; it's posted once the backend accepts the sign-in.
    if (review !== undefined && (!signedIn || access.reviewerId === null || projectId === null)) {
      if (picked === null || comment === null) return;
      setAwaitingSignIn(true);
      setSaveError(null);
      const signedInNow = await review.ensureReviewer().catch(() => false);
      if (!signedInNow) setAwaitingSignIn(false);
      return;
    }
    if (!signedIn || access.reviewerId === null || picked === null || comment === null || projectId === null) return;
    // The comment belongs to this reviewer and to the page it was written on:
    // if the prototype showed another page meanwhile, the draft was discarded
    // there, and nothing of it is saved.
    const pageDocument = page.getState().document;
    const stillCurrent = () => accessEpoch.current === access && page.getState().document === pageDocument;
    setSaving(true);
    setSaveError(null);
    try {
      // Reuse the pick-time capture (awaiting it if still in flight) so host
      // popovers that closed when Composer took focus are still in the image.
      // Fall back to a fresh capture when none exists (e.g. restored draft) or
      // when retrying after an earlier pick-time measurement failure.
      const pending = pickCaptureRef.current;
      let outcome: PickCaptureOutcome | null = null;
      if (pending !== null && !pending.discarded && pending.id === picked.id && !pending.retried) {
        const wasSettled = pending.settled;
        outcome = await pending.promise;
        if (!stillCurrent() || pending.discarded) return;
        if (outcome?.status === "measure-failed") {
          pending.retried = true;
          // If the pick-time measurement already failed earlier, retry immediately on this submit;
          // if it was still in flight and just timed out, report it without waiting a second deadline.
          if (wasSettled) outcome = null;
          else throw outcome.error;
        }
      }
      if (outcome === null) {
        outcome = await captureDraft(picked.occurrence, stillCurrent);
        if (!stillCurrent() || outcome === null) return;
        if (outcome.status === "measure-failed") throw outcome.error;
      }
      const { measured, captured } = outcome.draft;
      const anchor: Anchor = {
        screen: measured.context.screen,
        viewState: measured.context.viewState,
        target: picked.target,
        scope: comment.scope,
        evidence: {
          url: measured.url,
          viewport: measured.viewport,
          marker: measured.marker,
          capturedAt: measured.capturedAt,
          revision: props.version ?? null,
          persona: measured.context.persona,
          userAgent: measured.userAgent,
        },
        ...(picked.trigger === undefined ? {} : { trigger: picked.trigger }),
      };
      let capture: NewCapture;
      if (captured.status === "captured") {
        try {
          capture = { status: "captured", fileId: await transport.uploadImage(projectId, captured.image) };
        } catch {
          capture = { status: "failed", failureReason: "The capture could not be uploaded." };
        }
      } else {
        capture = { status: "failed", failureReason: captured.reason };
      }
      if (!stillCurrent()) return;
      // From here the comment is being created: a page change no longer
      // discards it, and the reviewer hears that it was saved.
      creating.current = true;
      let threadId: string;
      try {
        threadId = await transport.createThread({
          projectId,
          anchor,
          body: comment.body.text,
          tags: comment.tags,
          capture,
          mentions: mentionsInText(comment.body),
        });
      } finally {
        creating.current = false;
      }
      if (accessEpoch.current !== access) return;
      cancelComment();
      if (page.getState().document !== pageDocument) {
        notify(
          comment.ticket === true
            ? "Comment saved. The prototype showed another page meanwhile, so it isn't open here; open it to create its ticket."
            : "Comment saved. The prototype showed another page meanwhile, so it isn't open here.",
        );
        return;
      }
      select(threadId, { reveal: false, anchor: picked.occurrence });
      // Also create a ticket: the thread window opens Create ticket for it.
      if (comment.ticket === true) setTicketFor(threadId);
      if (capture.status === "failed") {
        notify("Comment saved. Automatic capture failed; you can attach a screenshot in the thread.");
      }
    } catch (error) {
      if (accessEpoch.current === access && (creating.current || page.getState().document === pageDocument)) setSaveError(errorMessage(error));
    } finally {
      if (accessEpoch.current === access) setSaving(false);
    }
  }, [review, signedIn, picked, comment, projectId, props.version, page, captureDraft, transport, cancelComment, select, notify]);

  // The comment that waited for its reviewer to sign in, posted once the backend accepts them and the project is known.
  useEffect(() => {
    if (!awaitingSignIn || !signedIn || projectId === null) return;
    setAwaitingSignIn(false);
    void submitComment();
  }, [awaitingSignIn, signedIn, projectId, submitComment]);

  // Keyboard: C toggles Comment mode; M toggles Mockup mode; V returns to
  // Browse mode; Escape closes what is innermost, ending with the side panel,
  // and never changes the mode; Ctrl or Cmd + \ hides or shows all of Critiqs
  // (toolbar and side panel); Ctrl or Cmd + Shift + \ hides or shows only the
  // side panel while keeping the floating toolbar's state. Registered once, at
  // mount and in the capture phase, so it runs before Comment mode's listener
  // stops keys from reaching the prototype; it reads current state from a ref.
  const setPanelOpen = useCallback(
    (open: boolean) => {
      if (inMockup) setMockupOpen(open);
      else setSidebarOpen(open);
    },
    [inMockup, setMockupOpen, setSidebarOpen],
  );
  const toggleAllVisibility = () => {
    if (hidden) {
      setVisibility("visible");
      setPanelOpen(true);
    } else {
      setVisibility("hidden");
    }
  };
  const toggleSidePanel = () => {
    if (hidden) {
      setVisibility("panel-only");
      setPanelOpen(true);
    } else if (visibility === "panel-only") {
      setPanelOpen(false);
    } else {
      setPanelOpen(!panelShown);
    }
  };
  const dismissScopeHelp = useRef<(() => void) | null>(null);
  const expandToolbarOnShortcut = useCallback(() => toolbarStartup.expand({ persist: true }), [toolbarStartup.expand]);
  const keys = useRef({ mode, reattaching, picked, needsSetup, cancelComment, closeThread, hidden, toggleAllVisibility, toggleSidePanel, unavailable: required && projectMissing, inMockup, mockupsOffered, chooseMode, signedIn, authLoading, signIn, closeMockupPanel, expandToolbarOnShortcut });
  keys.current = { mode, reattaching, picked, needsSetup, cancelComment, closeThread, hidden, toggleAllVisibility, toggleSidePanel, unavailable: required && projectMissing, inMockup, mockupsOffered, chooseMode, signedIn, authLoading, signIn, closeMockupPanel, expandToolbarOnShortcut };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (keys.current.unavailable || madeUp(event, trustedEventsOnly)) return;
      if (isHideShortcut(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        keys.current.toggleAllVisibility();
        return;
      }
      if (isSidePanelShortcut(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        keys.current.toggleSidePanel();
        return;
      }
      // Hidden, every other key belongs to the host page.
      if (keys.current.hidden) return;
      // Hovered help may be open while focus is elsewhere, including search.
      if (event.key === "Escape" && dismissScopeHelp.current !== null) {
        event.preventDefault();
        event.stopImmediatePropagation();
        dismissScopeHelp.current();
        return;
      }
      const current = keys.current;
      const picking = current.mode === "comment" || current.reattaching !== null;
      // While picking in the same document, Picker already blocks keys from reaching the host page.
      // Host text fields may keep focus to hold combobox popovers open, so only Critiqs's own inputs
      // count as typing here; Escape, V, and C still work.
      const typingInHostWhilePicking = picking && page.overPage && !eventPath(event, shadow).includes(host);
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || (isTyping(event, shadow) && !typingInHostWhilePicking)) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      // An open Critiqs menu, dialog, or confirmation handles its own Escape
      // first, as does one of a review page's own around the panel, such as
      // its account menu (the website draws in a shadow root of its own, the
      // panel's host's root); while picking, C and V are still kept from the
      // prototype but change nothing.
      if (openLayer(shadow) || (reviewRef.current !== undefined && openLayer(host.getRootNode() as ParentNode))) {
        if (picking && (key === "c" || key === "v")) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        return;
      }
      // While picking, the prototype gets no keys, including the ones that end picking.
      if (picking && (key === "Escape" || key === "c" || key === "v")) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      if (key === "v" && (picking || current.inMockup)) {
        // Browse mode, cancelling any reattachment; a comment draft is kept for C.
        setReattaching(null);
        current.chooseMode("browse");
      } else if (key === "Escape" && current.inMockup) {
        // A chosen element closes first, then the Mockup panel; Mockup mode stays on.
        event.preventDefault();
        if (mockupEscape.current?.() !== true) current.closeMockupPanel();
      } else if (key === "Escape") {
        // The innermost thing closes first: a new comment, a replacement being
        // chosen, an open thread, then the side panel. The mode stays as it is.
        // A new comment's composer shows only in Comment mode; in Browse mode
        // its text is kept for C, so Escape leaves it alone.
        if (current.mode === "comment" && current.picked !== null) return current.cancelComment();
        if (current.reattaching !== null) return setReattaching(null);
        if (selectedRef.current !== null) return current.closeThread();
        sidebarState.current.setOpen(false);
      } else if (key === "c" && !current.needsSetup) {
        // Handled, so the key types nothing: C can open a kept draft's comment
        // field, which takes focus before the key's text would arrive.
        event.preventDefault();
        current.expandToolbarOnShortcut();
        setMode((mode) => (mode === "comment" ? "browse" : "comment"));
        // Signed out, entering Comment mode asks to sign in, as the toolbar's Comment button does; not while the
        // backend is still checking a sign-in, and not in a review link's page, whose reviewer signs in to post.
        if (current.mode !== "comment" && !current.signedIn && !current.authLoading && reviewRef.current === undefined) current.signIn();
      } else if (key === "m" && current.mockupsOffered) {
        event.preventDefault();
        current.expandToolbarOnShortcut();
        // A review link's page starts in Comment mode, and leaving Mockup mode returns there.
        current.chooseMode(current.mode === "mockup" ? (reviewRef.current === undefined ? "browse" : "comment") : "mockup");
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shadow, trustedEventsOnly]);

  // Leaving Comment mode discards an empty new comment, but keeps one with
  // text: Comment mode (C) brings it back beside its element.
  const commentRef = useRef(comment);
  commentRef.current = comment;
  useEffect(() => {
    if (mode !== "browse") return;
    const draft = commentRef.current;
    if (draft !== null && draft.body.text.trim() !== "") {
      notify("Comment draft kept. Press C to go back to it.");
      return;
    }
    cancelComment();
  }, [mode, cancelComment, notify]);

  // The same reviewer signed in again: a comment kept from before the sign-in ended comes back, beside its element, for C.
  // After the effect above, which drops an empty new comment as the panel starts in Browse mode.
  useEffect(() => {
    const { keptDrafts: keeper, projectId: project } = draftState.current;
    if (accessKey === null || keeper === undefined) return;
    const kept = keeper.take(draftOwner(accessKey, project)) as KeptComment | null;
    if (kept === null) return;
    const occurrence = kept.element !== null && kept.element.isConnected ? (page.occurrence?.(kept.element) ?? null) : null;
    if (occurrence === null) return notify("The element your comment was on has left the page, so the comment wasn't kept.");
    discardCapture();
    setPicked({
      id: ++pickCounter.current,
      occurrence,
      target: kept.target,
      ...(kept.trigger === undefined ? {} : { trigger: kept.trigger }),
    });
    setComment(kept.comment);
    notify("Comment draft kept. Press C to go back to it.");
  }, [accessKey, page, notify, discardCapture]);

  // Hiding keeps everything mounted, so drafts, the open thread, and dialogs
  // return as they were. Focus leaves Critiqs while hidden and comes back after.
  const focusBeforeHide = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (hidden) {
      const active = shadow.activeElement;
      focusBeforeHide.current = active instanceof HTMLElement ? active : null;
      focusBeforeHide.current?.blur();
      host.style.setProperty("display", "none", "important");
      return;
    }
    host.style.removeProperty("display");
    const previous = focusBeforeHide.current;
    focusBeforeHide.current = null;
    if (previous?.isConnected && previous.closest("[hidden]") === null) previous.focus({ preventScroll: true });
  }, [hidden, host]);
  // A review link's page gives the frame the sidebar's space while Critiqs is hidden.
  useEffect(() => reviewRef.current?.onHiddenChange?.(hidden), [hidden]);
  // The toolbar shows while visible; a review link's page offers the account itself otherwise.
  useEffect(() => {
    reviewRef.current?.onToolbarShown?.(toolbarVisible);
  }, [toolbarVisible]);
  useEffect(() => {
    return () => reviewRef.current?.onToolbarShown?.(false);
  }, []);

  // Mockup mode covers the prototype with its copy, so a thread open beside the prototype closes.
  useEffect(() => {
    if (!inMockup) return;
    closeThread();
    setReattaching(null);
  }, [inMockup, closeThread]);
  useEffect(() => {
    if (mode !== "mockup") setMockupRequest(null);
  }, [mode]);

  /** A frozen copy of the page, with where it came from, for Mockup mode. */
  const copyPage = useCallback(() => page.request("copyPage", {}), [page]);

  /** Shows the page a mockup thread was made on, as showing a thread's view does, and waits for the app to report it and show its record. */
  const showMockupPage: ShowPage = useCallback(
    async ({ threadId, screen, viewState, recordKey, signal }) =>
      (await page.request("showPage", { threadId, screen, viewState, recordKey }, { signal }).catch(() => ({ shown: false }))).shown,
    [page],
  );

  /** Enters Mockup mode on a mockup, such as from a thread linked to it or a link to one of its threads. */
  const openMockup = useCallback(
    (mockupId: string, threadId: string | null) => {
      if (mockups?.kind === "elsewhere") return mockups.open({ mockupId, threadId });
      setMockupRequest({ id: ++mockupRequests.current, mockupId, threadId });
      setMockupPanelOpen(true);
      setMode("mockup");
    },
    [mockups],
  );

  const filterByTag = useCallback(
    (tag: string) => {
      setFilters((current) => ({ ...current, tags: [tag], groups: [], screens: "all" }));
      setSearch({ status: "idle" });
      // The comments list lives in Comment mode; Browse mode's panel shows the project.
      setMode("comment");
      setSidebarOpen(true);
    },
    [setSidebarOpen],
  );

  // ---------------------------------------------------------------------------
  // Pins

  // Every thread whose pin can show; the page layer draws the ones it finds on the page.
  const pins = useMemo(
    () =>
      pageSummaries.flatMap((summary) => {
        // The open thread keeps its pin, such as a resolved thread opened from a link or search.
        const open = summary._id === selected?.threadId;
        if (filters.status !== "all" && summary.status !== filters.status && !open) return [];
        const threadSite = siteOf(summary.anchor.evidence.url);
        const otherSite = isOtherSite(threadSite, currentSite);
        // A comment left on another site stays off this page unless cross-site pins are turned on or the thread is open.
        if (otherSite && !showOtherSitePins && !open) return [];
        const site = otherSite && threadSite !== null ? siteLabel(threadSite, siteNames) : undefined;
        return [
          {
            threadId: summary._id,
            authorName: summary.preview?.authorName ?? "Unknown",
            unread: summary.unread,
            resolved: summary.status === "resolved",
            tickets: pinTickets(summary.tickets),
            ...(site === undefined ? {} : { site }),
          },
        ];
      }),
    [pageSummaries, filters.status, selected?.threadId, siteOf, currentSite, showOtherSitePins, siteNames],
  );
  const watch = useMemo(
    () =>
      pageSummaries.map((summary) => {
        const trigger = triggerOf(summary);
        return { threadId: summary._id, location: locationOf(summary), ...(trigger === undefined ? {} : { trigger }) };
      }),
    [pageSummaries],
  );

  // ---------------------------------------------------------------------------
  // Rendering

  const showSetup = panel === "setup" || needsSetup;

  // The thread window stays beside the chosen occurrence, or its replacement on
  // the same record. A thread opened from the list or a link has none until its
  // target is shown in its saved view; until then the window docks.
  const windowAnchor = (() => {
    if (selected === null || selected.anchor === null) return null;
    const located = byId.get(selected.threadId)?.located;
    return followOccurrence(selected.anchor, located?.status === "found" ? located.occurrences : []);
  })();
  const picking = (mode === "comment" && !needsSetup) || reattaching !== null;
  /** The new comment's popover shows in Comment mode; in Browse mode a draft waits for C. */
  const composing = picked !== null && comment !== null && mode === "comment";
  /** The element itself, where the panel shares the page's document and is drawn beside it. */
  const elementOf = (occurrence: Occurrence | null) => (occurrence === null || page.element === null ? null : page.element(occurrence.ref));
  const pickedElement = composing ? elementOf(picked.occurrence) : null;

  // What the page layer draws: pins, the revealed target's outline, and Comment mode's selection.
  const windowAnchorRef = windowAnchor?.ref ?? null;
  const coveredFrom = page.overPage && sidebarBeside ? windowWidth - sideWidth : null;
  const showPins = signedIn && !showSetup && !inMockup;
  // A review link's reviewer picks before signing in.
  const pickingShown = (signedIn || review !== undefined) && picking && !hidden;
  const pickingHint = picked !== null ? null : pickingHintFor(reattaching !== null, touchScreen());
  const pickedRef = !page.overPage && composing ? picked.occurrence.ref : null;
  const display: PageDisplay = useMemo(
    () => ({
      hidden,
      exposedRight: coveredFrom,
      watch,
      pins: showPins ? pins : [],
      selected: selected === null ? null : { threadId: selected.threadId, ref: windowAnchorRef },
      highlight: signedIn && !inMockup ? highlight : null,
      picking: pickingShown ? { hint: pickingHint, paused: picked !== null } : null,
      picked: pickedRef,
    }),
    [hidden, coveredFrom, watch, showPins, pins, selected?.threadId, windowAnchorRef, signedIn, inMockup, highlight, pickingShown, pickingHint, picked, pickedRef],
  );
  useLayoutEffect(() => page.display(display), [page, display]);

  // What the reviewer does on the page: pick an element, click beside the composer, or click a pin.
  const pageHandlers = useRef({ pick, select, outsideClick: () => {} });
  pageHandlers.current = {
    pick,
    select,
    outsideClick: () => {
      if (comment?.body.text.trim() === "") cancelComment();
    },
  };
  useEffect(() => {
    const stops = [
      page.on("picked", (event) => pageHandlers.current.pick(event)),
      page.on("outsideClick", () => pageHandlers.current.outsideClick()),
      page.on("pin", ({ threadId, occurrence, hint }) =>
        pageHandlers.current.select(threadId, hint === true ? { reveal: true } : { anchor: occurrence, reveal: false }),
      ),
    ];
    return () => stops.forEach((stop) => stop());
  }, [page]);
  const searchScope: SearchScope = { status: filters.status, screen: filters.screens === "current" ? context.screen : null };
  const isOwner = projectQuery.status === "ready" && projectQuery.data.isOwner;

  /** Browse mode's panel shows the project; Comment mode's shows its comments. */
  const projectView = mode === "browse";
  const panelTitle = projectView ? "Project" : "Comments";
  const panelLabel = projectView ? "Critiqs project" : "Critiqs comments";
  const sidebar = (() => {
    if (backendRejected) {
      return (
        <SidebarFrame title={panelTitle} label={panelLabel} onClose={() => setSidebarOpen(false)}>
          <div className="empty">
            <strong>Sign-in not accepted</strong>
            <span>This Critiqs backend did not accept your sign-in. It may trust a different sign-in service.</span>
            <button type="button" className="btn" onClick={signOut}>
              Sign out
            </button>
          </div>
        </SidebarFrame>
      );
    }
    if (showSetup) {
      return (
        <SidebarFrame title="Project setup" onClose={() => setSidebarOpen(false)}>
          <Setup
            reviewer={reviewer}
            signedIn={signedIn}
            organizations={organizationMembers}
            addressEdits={deployment.addressEdits === true}
            addressNotes={deployment.addressNotes === true}
            sites={deployment.sites === true}
            toolbarDefaultSupported={deployment.toolbarDefault === true}
            onSignIn={signIn}
            configuredProjectId={configuredProject}
            browserProjectId={browserProject}
            onUseProject={(id) => {
              setBrowserProject(id);
              // Stay in setup to show the snippet for the new project.
              setPanel("setup");
            }}
            onDone={() => {
              setPanel("comments");
              // "Start commenting" for a project not yet in the code; otherwise back to this mode's panel.
              if (configuredProject === null) setMode("comment");
            }}
            backLabel={projectView ? "Back to project" : "Back to comments"}
            notify={notify}
            reviewLinksAt={deployment.website !== undefined && deployment.reviewLinks === true ? (id) => `${deployment.website!.replace(/\/$/, "")}/review-links/${encodeURIComponent(id)}` : null}
            {...(trackersOffered !== null && openYourTrackers !== null ? { trackers: { offered: trackersOffered, onOpen: openYourTrackers } } : {})}
          />
        </SidebarFrame>
      );
    }
    if (panel === "docs") {
      return (
        <SidebarFrame
          title="Documentation"
          label="Critiqs documentation"
          onClose={() => setSidebarOpen(false)}
          actions={
            <button type="button" className="btn small" onClick={() => setPanel("comments")}>
              {projectView ? "Back to project" : "Back to comments"}
            </button>
          }
        >
          <DocsPanel onClose={() => setSidebarOpen(false)} />
        </SidebarFrame>
      );
    }
    if (!signedIn) {
      return (
        <SidebarFrame title={panelTitle} label={panelLabel} onClose={() => setSidebarOpen(false)}>
          <div className="empty">
            <strong>
              {pendingLink !== null ? "Sign in to open the linked comment" : projectView ? "Sign in to see this project" : "Sign in to see feedback"}
            </strong>
            <span>Reviewers sign in with a verified email so everyone knows who wrote what.</span>
            <button type="button" className="btn primary" onClick={signIn} disabled={reviewer !== null}>
              {reviewer !== null ? "Signing in…" : "Sign in"}
            </button>
          </div>
        </SidebarFrame>
      );
    }
    if (projectQuery.status === "error" && projectQuery.code === "forbidden") {
      return (
        <SidebarFrame title={panelTitle} label={panelLabel} onClose={() => setSidebarOpen(false)}>
          <div className="empty">
            <strong>No access to this project</strong>
            <span>{projectQuery.message}</span>
          </div>
        </SidebarFrame>
      );
    }
    if (projectQuery.status === "error") {
      return (
        <SidebarFrame title={panelTitle} label={panelLabel} onClose={() => setSidebarOpen(false)}>
          <div className="empty">
            <strong>Project not found</strong>
            <span>
              {configuredProject !== null
                ? "The project ID in this prototype's code isn't known to this Critiqs backend."
                : "The project remembered in this browser no longer exists."}
            </span>
            {!required && (
              <button type="button" className="btn" onClick={() => setPanel("setup")}>
                Open project setup
              </button>
            )}
          </div>
        </SidebarFrame>
      );
    }
    if (projectView) {
      return (
        <SidebarFrame title={projectQuery.status === "ready" ? projectQuery.data.name : "Project"} label="Critiqs project" onClose={() => setSidebarOpen(false)}>
          {projectQuery.status !== "ready" || reviewer === null ? (
            <div className="empty">Loading…</div>
          ) : (
            <ProjectPanel
              project={projectQuery.data}
              reviewer={reviewer}
              openCount={threads.filter((thread) => thread.summary.status === "open").length}
              unreadCount={unreadCount}
              onShowComments={() => setMode("comment")}
              onNotifications={() => setNotificationsOpen(true)}
              onWebhooks={deployment.webhooks != null && transport.webhooks !== undefined ? () => setTagsDialog("webhooks") : undefined}
              onSetup={() => setPanel("setup")}
              onDocs={() => setPanel("docs")}
              organizationMembers={organizationMembers}
              toolbarDefaultSupported={deployment.toolbarDefault === true}
              notify={notify}
            />
          )}
        </SidebarFrame>
      );
    }
    return (
      <SidebarFrame
        title="Comments"
        onClose={() => setSidebarOpen(false)}
        actions={
          <>
            {isOwner && (
              <button type="button" className="icon-btn" title="Tags and AI" aria-label="Tags and AI settings" onClick={() => setTagsDialog("groups")}>
                <TagsIcon />
              </button>
            )}
            <button
              type="button"
              className="icon-btn"
              aria-pressed={selecting}
              title="Select threads to export"
              aria-label="Select threads to export"
              onClick={() => {
                setSelecting(!selecting);
                setChecked(new Set());
              }}
            >
              <SelectIcon />
            </button>
            <FilterButton
              filters={filters}
              tags={tagInfo === null ? projectTags : tagInfo.tags.map((tag) => tag.label)}
              groups={(tagInfo?.groups ?? []).map((group) => ({ ...group, members: groupMembers(tagInfo, group._id) }))}
              onFilters={setFilters}
              tickets={trackersOffered !== null}
            />
          </>
        }
        footer={
          selecting ? (
            <div className="selection-footer">
              <div className="row">
                <span className="note">{checked.size} selected</span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setChecked(new Set(threads.map((thread) => thread.summary._id as string)))}
                >
                  Select all
                </button>
                <button type="button" className="link-btn" onClick={() => setChecked(new Set())}>
                  Clear
                </button>
              </div>
              <div className="row selection-actions">
                {trackersOffered?.threadTickets === true && openYourTrackers !== null && reviewerId !== null && (
                  <button type="button" className="btn small" disabled={checked.size === 0} onClick={startBulkTickets}>
                    Create tickets…
                  </button>
                )}
                <button type="button" className="btn primary small" disabled={checked.size === 0} onClick={() => setExporting(true)}>
                  Export…
                </button>
              </div>
            </div>
          ) : null
        }
      >
        {configuredProject === null && (
          <p className="banner">
            This project is remembered only in this browser until its ID is in the prototype's code.{" "}
            <button type="button" className="link-btn" onClick={() => setPanel("setup")}>
              Finish setup
            </button>
          </p>
        )}
        {projectId !== null && <SearchBox projectId={projectId} scope={searchScope} state={search} onState={setSearch} />}
        {search.status !== "idle" ? (
          <SearchResults
            state={search}
            tags={tagInfo}
            onOpen={(threadId, messageId) => select(threadId, { messageId })}
            onTag={filterByTag}
            onSetUpAi={openYourAi}
          />
        ) : threadsQuery.status === "loading" ? (
          <div className="empty">Loading…</div>
        ) : threadsQuery.status === "error" ? (
          <div className="empty">{threadsQuery.message}</div>
        ) : (
          <ThreadList
            tags={tagInfo}
            onTag={filterByTag}
            threads={threads}
            currentScreen={context.screen}
            currentSite={currentSite}
            siteOf={siteOf}
            siteNames={siteNames}
            hasOtherSiteThreads={hasOtherSiteThreads}
            showOtherSitePins={showOtherSitePins}
            onShowOtherSitePins={setShowOtherSitePins}
            filters={filters}
            defaultFilters={DEFAULT_FILTERS}
            onFilters={setFilters}
            selectedId={selected?.threadId ?? null}
            onSelect={(threadId) => select(threadId)}
            selecting={selecting}
            checked={checked}
            onCheck={(threadId, value) =>
              setChecked((current) => {
                const next = new Set(current);
                if (value) next.add(threadId);
                else next.delete(threadId);
                return next;
              })
            }
            onStartCommenting={() => setMode("comment")}
            commenting={mode === "comment"}
          />
        )}
      </SidebarFrame>
    );
  })();

  // Configured deployments keep project failures in the developer console, including failures after health succeeds.
  if (required && projectMissing) return null;

  return (
    <CritiqsRootContext.Provider value={root}>
    <InReviewPage.Provider value={reviewPanel}>
    <HiddenContext.Provider value={hidden}>
    <OpenBillingContext.Provider value={openBilling}>
    <div className="layer" aria-hidden={hidden || undefined}>
      {inMockup && projectId !== null && (
        <MockupMode
          key={mockupRequest?.id ?? 0}
          projectId={projectId}
          context={context}
          copyPage={copyPage}
          version={props.version ?? null}
          pageThreads={threads}
          request={mockupRequest}
          area={mockups?.kind === "frame" ? mockups.frame : undefined}
          panelOpen={mockupOpen}
          sidebarLayout={props.sidebarLayout}
          animatePanel={pushManaged}
          animateInitialEnter={pushManaged && !hidden && !panelWasOpen}
          escapeRef={mockupEscape}
          showPage={pageState.restores ? showMockupPage : null}
          onClose={closeMockupPanel}
          onOpenAiSettings={isOwner ? () => setTagsDialog("ai") : null}
          onSetUpAi={openYourAi}
          modelLists={deployment.modelLists === true}
          livePage={mockups?.kind !== "window"}
          notify={notify}
        />
      )}
      {sidebarRendered && !inMockup && (
        <SidebarMotion
          animate={animateSidebar}
          animateEnter={animateSidebarEnter}
          closing={sidebarClosing}
          onCloseComplete={finishSidebarClose}
        >
          {sidebar}
        </SidebarMotion>
      )}
      {signedIn && !showSetup && !backendRejected && !inMockup && selected !== null && projectId !== null && projectQuery.status === "ready" && (() => {
        const selectedThread = byId.get(selected.threadId);
        const selectedTrigger = selectedThread === undefined ? undefined : triggerOf(selectedThread.summary);
        const onCurrentScreen = selectedThread !== undefined && sameScreen(selectedThread.location.screen, context.screen);
        const hiddenOnThisPage =
          onCurrentScreen &&
          selectedThread !== undefined &&
          selectedThread.sameView &&
          selectedThread.located?.status === "not-found";
        const triggerAction =
          selectedThread !== undefined &&
          selectedTrigger !== undefined &&
          hiddenOnThisPage &&
          pageState.triggers?.[selectedThread.summary._id] === true
            ? {
                label: openTriggerLabel(selectedTrigger),
                onOpen: () =>
                  void revealThread(
                    { _id: selectedThread.summary._id, location: selectedThread.location, trigger: selectedTrigger },
                    { openTrigger: true },
                  ),
              }
            : null;
        const goToScreen = (() => {
          if (!page.overPage || pageState.restores || selectedThread === undefined || onCurrentScreen) return null;
          if (isOtherSite(siteOf(selectedThread.summary.anchor.evidence.url), currentSite)) return null;
          try {
            const current = new URL(pageState.url);
            const href = linkFor(selectedThread.summary.anchor.evidence.url, selectedThread.summary._id, null);
            const target = new URL(href);
            if (target.origin !== current.origin) return null;
            if (!selectedThread.location.screen.startsWith("/") && target.pathname === current.pathname && target.hash === current.hash) {
              return null;
            }
            return { path: target.pathname, href };
          } catch {
            return null;
          }
        })();
        return (
          <ThreadWindow
            key={selected.threadId}
            selectionId={selected.id}
            anchor={elementOf(windowAnchor)}
            sidebarOpen={sidebarBeside}
            host={host}
            returnFocus={selected.returnFocus}
            keepOpenOnPageClick={windowAnchor === null && hiddenOnThisPage && reveal.status !== "restoring"}
            onClose={closeThread}
          >
            {(targetShown) => (
              <ThreadView
                threadId={selected.threadId}
                focusMessageId={selected.messageId}
                selectionId={selected.id}
                projectId={projectId}
                live={selectedThread}
                currentSite={currentSite}
                siteOf={siteOf}
                siteNames={siteNames}
                version={props.version ?? null}
                reveal={reveal}
                linkFor={(pageUrl, messageId) => linkFor(pageUrl, selected.threadId, messageId)}
                shareLink={(pageUrl) => shareLink(pageUrl, selected.threadId)}
                targetShown={targetShown}
                reply={replies[selected.threadId] ?? EMPTY_REPLY}
                onDraft={(draft) => updateReply(selected.threadId, (reply) => ({ ...reply, draft }))}
                onSend={() => void sendReply(selected.threadId)}
                onClose={closeThread}
                onShow={() => {
                  const thread = byId.get(selected.threadId);
                  if (thread !== undefined) {
                    void revealThread({ _id: selected.threadId, location: thread.location, trigger: triggerOf(thread.summary) });
                  }
                }}
                triggerAction={triggerAction}
                goToScreen={goToScreen}
                onReattach={() => {
                  setReattaching(selected.threadId);
                  notify("Select the element this comment should point to. Press Escape to cancel.");
                }}
                notify={notify}
                onTag={filterByTag}
                onOpenMockup={mockupsAvailable ? openMockup : undefined}
                tickets={
                  trackersOffered?.threadTickets === true && openYourTrackers !== null && reviewerId !== null
                    ? { offered: trackersOffered, onYourTrackers: openYourTrackers, personId: reviewerId, modelLists: deployment.modelLists === true, onSetUpAi: openYourAi }
                    : undefined
                }
                ticketStatus={trackersOffered?.ticketStatus === true && reviewerId !== null}
                startCreateTicket={ticketFor === selected.threadId}
                onCreateTicketStarted={() => setTicketFor(null)}
              />
            )}
          </ThreadWindow>
        );
      })()}
      {(signedIn || review !== undefined) && composing && (
        <Composer
          key={picked!.id}
          dismissHelpRef={dismissScopeHelp}
          picked={{ element: pickedElement, target: picked!.target }}
          comment={comment!}
          onChange={setComment}
          context={context}
          projectId={signedIn ? projectId : null}
          reviewer={signedIn ? reviewer : null}
          signInOnPost={review !== undefined && !signedIn}
          autoFocus={pickCaptureSettled}
          saving={saving || awaitingSignIn}
          error={saveError}
          onSignIn={signIn}
          onSubmit={() => void submitComment()}
          onCancel={cancelComment}
          rightEdge={sidebarBeside ? windowWidth - sideWidth : windowWidth}
          ticketOffer={trackersOffered?.threadTickets === true && openYourTrackers !== null}
        />
      )}
      <Toolbar
        hidden={!toolbarVisible}
        mode={mode === "mockup" && !mockupsOffered ? "browse" : mode}
        onMode={(next) => {
          toolbarStartup.markInteracted();
          chooseMode(next);
        }}
        mockupAvailable={mockupsOffered}
        sidebarOpen={inMockup ? mockupOpen : sidebarOpen}
        onToggleSidebar={() => (inMockup ? setMockupOpen(!mockupOpen) : setSidebarOpen(!sidebarOpen))}
        unreadCount={unreadCount}
        reviewer={reviewer}
        onSignIn={signIn}
        onSignOut={signOut}
        onRename={() => setRenaming(true)}
        onYourAi={openYourAi}
        onYourTrackers={openYourTrackers}
        onOrganization={openOrganization}
        onBilling={openBilling === null ? null : () => openBilling.open()}
        onNotifications={signedIn && projectQuery.status === "ready" ? () => setNotificationsOpen(true) : null}
        needsSetup={needsSetup}
        onSetup={() => {
          setPanel("setup");
          setSidebarOpen(true);
        }}
        projects={deployment.website === undefined ? null : { url: `${deployment.website.replace(/\/$/, "")}/projects`, sameTab: review !== undefined }}
        avoid={pickedElement?.getBoundingClientRect() ?? null}
        sidebarLeft={panelShown && !sheet ? windowWidth - sideWidth : undefined}
        aboveSheet={panelShown && sheet}
        accountItems={accountItems ?? NO_ACCOUNT_ITEMS}
        collapsed={toolbarStartup.collapsed}
        onCollapsedChange={toolbarStartup.setCollapsed}
        toolbarPreference={toolbarStartup.preference}
        projectToolbarDefault={toolbarStartup.projectDefault}
        onToolbarPreference={(pref) => {
          toolbarStartup.setPreference(pref);
          notify(toolbarPreferenceToast(pref, toolbarStartup.projectDefault));
        }}
      />
      {signedIn && bulkTickets && projectId !== null && reviewerId !== null && bulkAccounts.length > 0 && (
        <BulkCreateTicketsDialog
          projectId={projectId}
          personId={reviewerId}
          accounts={bulkAccounts}
          drafting={trackersOffered?.drafting === true}
          threads={threads
            .filter((thread) => checked.has(thread.summary._id as string))
            .map((thread) => ({ id: thread.summary._id as string, title: (thread.summary.preview?.body ?? "").split("\n")[0]!.trim(), tickets: thread.summary.tickets ?? [] }))}
          onClose={() => setBulkTickets(false)}
          onDone={(created, missing) =>
            notify(missing === 0 ? `Created ${created} ${created === 1 ? "ticket" : "tickets"}` : `Created ${created}; ${missing} ${missing === 1 ? "thread has" : "threads have"} no ticket`)
          }
        />
      )}
      {signedIn && exporting && projectId !== null && (
        <ExportDialog
          projectId={projectId}
          threadIds={[...checked]}
          linkFor={linkFor}
          onClose={() => setExporting(false)}
          notify={notify}
        />
      )}
      {reviewer !== null && renaming && (
        <NameDialog
          current={reviewer.name}
          onSave={async (name) => {
            const applied = await session.setDisplayName(name);
            notify(applied ? "Display name changed" : "Name saved. It will show once Critiqs reconnects.");
          }}
          onClose={() => setRenaming(false)}
        />
      )}
      {signedIn && notificationsOpen && projectId !== null && projectQuery.status === "ready" && (
        <NotificationsDialog projectId={projectId} projectName={projectQuery.data.name} onClose={() => setNotificationsOpen(false)} />
      )}
      {organizationOpen && openOrganization !== null && (
        <OrganizationDialog
          projectOrganizationId={projectQuery.status === "ready" ? (projectQuery.data.organization?.id ?? null) : null}
          projectId={projectId}
          onClose={() => setOrganizationOpen(false)}
          notify={notify}
        />
      )}
      {yourAiOpen && openYourAi !== null && <YourAiDialog onClose={() => setYourAiOpen(false)} notify={notify} modelLists={deployment.modelLists === true} />}
      {yourTrackersOpen && openYourTrackers !== null && trackersOffered !== null && (
        <YourTrackersDialog offered={trackersOffered} onClose={() => setYourTrackersOpen(false)} notify={notify} />
      )}
      {signedIn && tagsDialog !== null && isOwner && projectId !== null && (
        <TagsAiDialog
          projectId={projectId}
          initialTab={tagsDialog}
          onClose={() => setTagsDialog(null)}
          notify={notify}
          modelLists={deployment.modelLists === true}
          presetTags={deployment.presetTags === true}
          tickets={{
              templates: trackersOffered?.drafting === true && transport.tickets !== undefined,
              resolveWhenDone: trackersOffered?.ticketStatus === true,
              defaults: trackersOffered?.defaultDestinations === true && transport.tickets?.setTicketDefaultDestination !== undefined,
            }}
          webhooks={deployment.webhooks != null && transport.webhooks !== undefined ? deployment.webhooks : undefined}
        />
      )}
      {billing !== null && openBilling !== null && transport.billing !== undefined && (
        <BillingDialog billing={transport.billing} organizationId={billing.organizationId} awaiting={billing.awaiting} onClose={() => setBilling(null)} notify={notify} />
      )}
      <Toasts toasts={toasts} dismiss={dismiss} />
    </div>
    </OpenBillingContext.Provider>
    </HiddenContext.Provider>
    </InReviewPage.Provider>
    </CritiqsRootContext.Provider>
  );
}

/** The occurrence to stay beside after the page changes: the chosen one while it still matches, else the one on the same record. */
function followOccurrence(chosen: Occurrence, occurrences: Occurrence[]): Occurrence | null {
  return occurrences.find((occurrence) => occurrence.ref === chosen.ref) ?? occurrences.find((occurrence) => occurrence.recordKey === chosen.recordKey) ?? null;
}

const EMPTY: ThreadSummary[] = [];
const EMPTY_TAGS: string[] = [];
const NO_ACCOUNT_ITEMS: AccountItem[] = [];

const EMPTY_REPLY: ReplyState = { draft: EMPTY_MENTION_TEXT, sending: false, error: null };

const SidebarMotionContext = createContext<{
  animate: boolean;
  animateEnter: boolean;
  closing: boolean;
  onCloseComplete: () => void;
}>({
  animate: false,
  animateEnter: false,
  closing: false,
  onCloseComplete: () => undefined,
});

function SidebarMotion({
  animate,
  animateEnter,
  closing,
  onCloseComplete,
  children,
}: {
  animate: boolean;
  animateEnter: boolean;
  closing: boolean;
  onCloseComplete: () => void;
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ animate, animateEnter, closing, onCloseComplete }),
    [animate, animateEnter, closing, onCloseComplete],
  );
  return <SidebarMotionContext.Provider value={value}>{children}</SidebarMotionContext.Provider>;
}

function SidebarFrame({
  title,
  label = "Critiqs comments",
  onClose,
  actions,
  footer,
  children,
}: {
  title: string;
  /** The panel's accessible name: Browse mode's panel is the project's. */
  label?: string;
  onClose: () => void;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const width = useSidebarWidth();
  // A review link's page on a narrow screen shows the sidebar as a sheet over the frame's lower part, closing back to the frame.
  const sheet = useContext(InReviewPage)?.layout === "sheet";
  const { animate, animateEnter, closing, onCloseComplete } = useContext(SidebarMotionContext);
  const animated = animate && !sheet;
  const ref = useRef<HTMLElement>(null);
  useSidebarSlideMotion(ref, { animated, animateEnter, closing, onCloseComplete });

  const className = sheet ? "sidebar sheet" : animated ? (closing ? "sidebar animated offscreen" : "sidebar animated") : "sidebar";
  return (
    <aside
      ref={ref}
      className={className}
      aria-label={label}
      aria-hidden={closing || undefined}
      style={sheet ? undefined : { width }}
    >
      {!sheet && <SidebarResizer />}
      <div className="sidebar-header">
        <h2>{title}</h2>
        {actions}
        <button type="button" className="icon-btn" aria-label={sheet ? "Close comments" : "Close sidebar"} title="Close" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <div className="sidebar-body">{children}</div>
      {footer && <div className="sidebar-footer">{footer}</div>}
    </aside>
  );
}
