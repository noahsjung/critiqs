import { api } from "@critiqs/backend/api";
import type {
  AddressCheck,
  BillingStatus,
  DeletedProjects,
  DeveloperSendResult,
  DeveloperSendSummary,
  DeveloperSetup,
  MessageView,
  MockupDetail,
  MockupSummary,
  NewMention,
  OnboardingAnswers,
  OrganizationSummary,
  ProjectActivity,
  ProjectAddressEntry,
  ProjectInfo,
  ProjectLookup,
  ProjectSetup,
  ProjectSite,
  Role,
  SiteLookup,
  StackId,
  TeamSize,
  ThreadPageDetail,
  ThreadSummary,
  TicketsConfig,
  StartupVisibility,
  TrackerAccountView,
  TrackerId,
  TrackerSignInStart,
  Workspace,
} from "@critiqs/core";
import type { ConvexReactClient } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { GenericId as Id } from "convex/values";
import { createContext, useContext, useEffect } from "react";
import { copy } from "./copy.ts";
import { PAGE_SIZE } from "./insights.ts";
import { type FirstItems, useFirstPages, useWholeNewestFirst } from "./pages.ts";
import { CritiqsRequestError, type Deployment, describeError, type QueryState, resolveDeployment, type Reviewer, scaleThumbnail, uploadCapture, useAllPages, useQueryState, useUtcDay } from "./shared.ts";

// What the pages need from Critiqs's backend, so they can be tested with a
// fake one. `convexBackend` is the real one: Critiqs Cloud's Convex functions.

/** What the setup page shows: a send's setup, naming who asked, or a project's, from a copied message, naming no one. */
export type SetupInfo = ProjectSetup & { inviterName: string | null };

export interface NewProject {
  name: string;
  reviewUrl: string | null;
  organizationId: string | null;
  answers: Pick<OnboardingAnswers, "codeAccess" | "feedbackFrom" | "purpose">;
  stack: StackId | null;
  /** Sent only to backends with `createKeys`: a retry with the same key returns the project the first request created. */
  idempotencyKey?: string;
}

/** What opening a review link gives (`reviewLinks:open`): a lease for its frame, or why not. */
export type ReviewOpen = FunctionReturnType<typeof api.reviewLinks.open>;
export type ReviewReady = Extract<ReviewOpen, { kind: "ready" }>;
export type ReviewRenewal = FunctionReturnType<typeof api.reviewLinks.renew>;
export type ReviewLeaseState = FunctionReturnType<typeof api.reviewLinks.leaseState>;
export type ReviewAdoption = FunctionReturnType<typeof api.reviewLinks.adopt>;
export type ReviewLinkSummary = FunctionReturnType<typeof api.reviewLinks.list>[number];
export type CreatedReviewLink = FunctionReturnType<typeof api.reviewLinks.createLive>;
/** A project's Allow Critiqs token, proof and last check for one origin (`reviewAllow:issue`). */
export type AllowCritiqsSetup = FunctionReturnType<typeof api.reviewAllow.issue>;
/** What **Check again** found through the review proxy, coarsely (`reviewAllow:check`). */
export type AllowCheck = FunctionReturnType<typeof api.reviewAllow.check>;

/** Review links as `/critiqs/config` reports them. */
export interface ReviewLinksCapability {
  version: number;
  live: boolean;
  builds: boolean;
  allowCritiqs: boolean;
}

/**
 * A thread page as it shows: the thread, its project's name and review
 * address, where it was left, and every message so far.
 */
export type ThreadPageData = Omit<ThreadPageDetail, "page" | "isDone" | "continueCursor"> & { messages: Omit<MessageView, "reactions">[] };

export interface Backend {
  /**
   * The `backend` property the prototype's <Critiqs /> needs to reach this
   * backend: null for Critiqs Cloud, the component's default. `init
   * <projectId>` doesn't write it, so the install steps say to add it.
   */
  componentBackend: string | null;
  /** The backend takes `idempotencyKey` on creates; older ones refuse arguments they don't know. */
  createKeys: boolean;
  /** The backend sends a developer the setup steps again, 24 hours after their email (`resend` on `sendDeveloperSetup`). */
  developerResends: boolean;
  /** The backend lists a person's workspace (`projects:workspace`) and counts each project's open and unread threads (`projects:activity`). */
  workspace: boolean;
  /** The backend adds one address to a project's address list (`projects:addAddress`), which the browser extension finds projects by. */
  addressEdits: boolean;
  /** The backend lists a project's sites (`projects:sites`) and the review link for each (`reviewLinks:forSite`). */
  sites: boolean;
  /** The backend keeps a thumbnail of each project (`projects:setThumbnail`), which the workspace reports and the review page takes. */
  thumbnails: boolean;
  /** The backend has Mockup mode (`mockups:*` and its `/mockup/snapshot` route), as `/critiqs/config` reports `mockups`. */
  mockups: boolean;
  /**
   * The backend serves the insights page's reads (`insights` in `/critiqs/config`): `threads:list` newest created first
   * (`order: "newest"`), every screen's mockups newest created first (`scope: { all: true }`), and the comments added to a mockup
   * (`linkedThreadCount`, `linkedThreads`). Older backends are read whole and ordered here.
   */
  insights: boolean;
  /** True on self-hosted servers without Cloud plans (omits Cloud-only plan-slot copy). */
  selfHosted?: boolean;
  /** The backend supports soft-deleting and restoring projects (`projects:remove`, `projects:restore`, `projects:recentlyDeleted`). */
  projectDeletion: boolean;
  /** The backend supports project-wide Critiqs startup visibility (`projects:setStartupVisibility`). */
  startupVisibility: boolean;
  /** Sets the project's default startup visibility; owners only. */
  setStartupVisibility(projectId: string, startupVisibility: StartupVisibility): Promise<void>;
  /** Soft-deletes a project immediately (restorable for 30 days); owners only. */
  deleteProject(projectId: string): Promise<{ deletedAt: number; purgeAfter: number }>;
  /** Restores a soft-deleted project within its 30-day restore window; owners only. */
  restoreProject(projectId: string): Promise<ProjectInfo>;
  /** Soft-deleted projects the signed-in person may restore; skipped when disabled or unsupported. */
  useDeletedProjects(enabled: boolean): QueryState<DeletedProjects>;
  /**
   * A thumbnail's image, from the address the workspace gave, read with the
   * person's sign-in; null when it's gone, or the address isn't the backend's
   * own capture route (the sign-in goes nowhere else).
   */
  loadThumbnail(url: string): Promise<Blob | null>;
  /** The backend takes a custom thumbnail from a project's owners (`source: "custom"` on `projects:setThumbnail`) and removes it (`projects:resetThumbnail`). */
  customThumbnails: boolean;
  /**
   * Makes `image` the project's custom thumbnail, for its owners: scaled in
   * the browser to a thumbnail (`scaleThumbnail`: at most 1280 by 4096 px, a
   * JPEG of at most 500 KB), uploaded as a screenshot, and saved. When the
   * browser can't draw it, nothing is sent and it throws an `invalid` error
   * that says so (`copy.thumbnail.unreadable`). Only with `customThumbnails`.
   */
  chooseThumbnail(projectId: string, image: Blob): Promise<void>;
  /** Removes the project's custom thumbnail, for its owners, so an automatic one is taken again. Only with `customThumbnails`. */
  resetThumbnail(projectId: string): Promise<void>;
  checkAddress(address: string): Promise<AddressCheck>;
  saveAboutYou(answers: { role?: Role; teamSize?: TeamSize }): Promise<void>;
  createProject(project: NewProject): Promise<string>;
  /** Emails the steps to each address; `resend` sends them again to addresses whose email went out (only with `developerResends`). */
  sendDeveloperSetup(projectId: string, emails: string[], resend?: boolean): Promise<DeveloperSendResult[]>;
  /**
   * Invites someone to the organization as a member, for its admins; an
   * invite email links to the project's review address. `email` says whether
   * that email is on its way, or this deployment can't send it.
   */
  inviteMember(organizationId: string, email: string, projectId: string): Promise<InviteAnswer>;
  /** Adds an address to the project's address list, for its owners; returns the list. Only with `addressEdits`. */
  addProjectAddress(projectId: string, address: string): Promise<string[]>;
  /** A project's setup, read once: its name, address, saved stack, and commands. */
  projectSetup(projectId: string): Promise<ProjectSetup>;
  useOrganizations(enabled: boolean): QueryState<OrganizationSummary[]>;
  /** A project as the signed-in reviewer sees it, with their role in its organization. */
  useProject(projectId: string | null): QueryState<ProjectInfo>;
  /** Projects the reviewer created, to use one in place of a new project. */
  useMyProjects(enabled: boolean): QueryState<ProjectInfo[]>;
  /**
   * The projects the person can review across their organizations, newest
   * activity first. A backend without `workspace` gives the projects they
   * created (`projects:listMine`), with no activity, as complete.
   */
  useWorkspace(enabled: boolean): QueryState<Workspace>;
  /**
   * A project's sites, where it opens in the review page, for its owners and
   * its organization's members; null for anyone else, and from a backend
   * without `sites`. Null skips it.
   */
  useSites(projectId: string | null): QueryState<ProjectSite[] | null>;
  /** The review link that opens one of a project's sites at `path`, read once; null when none serves the person, and from a backend without `sites`. */
  siteReviewLink(projectId: string, origin: string, path: string): Promise<string | null>;
  /**
   * A project's address list as its owners set it up (`projects:addressEntries`),
   * live: each address with its name, whether it is hidden from Open review,
   * and whether it is a site. Owners only; null from a backend without
   * `sites`. Null skips it.
   */
  useAddressEntries(projectId: string | null): QueryState<ProjectAddressEntry[] | null>;
  /** Names a site on the address list and sets whether Open review leaves it out (`projects:updateAddress`); owners only, with `sites`. */
  updateAddress(projectId: string, address: string, name: string | null, hidden: boolean): Promise<void>;
  /** Removes one address from the project's list (`projects:removeAddress`); returns the list. Owners only, with `addressEdits`. */
  removeProjectAddress(projectId: string, address: string): Promise<string[]>;
  /** Sets the project's review address (`projects:setReviewUrl`), whose origin is its default site; owners only. */
  setReviewUrl(projectId: string, reviewUrl: string): Promise<void>;
  /** A project's open and unread threads; null, or a backend without `workspace`, skips it. */
  useProjectActivity(projectId: string | null): QueryState<ProjectActivity>;
  /**
   * A project's comments, newest created first, at least the first `count`
   * of them (whole pages), and whether that is all of them: mockup threads
   * are left out. Only the pages shown are read, on backends with `insights`;
   * older ones are read whole. A page that fails says so (`failed`, or an
   * error for the first page), and raising `attempt` (Try again) reads that
   * page again, keeping those before it. Null skips it.
   */
  useThreads(projectId: string | null, count: number, attempt: number): QueryState<FirstItems<ThreadSummary>>;
  /** A comment's image (`/capture?threadId=`), read with the person's sign-in; null when it has none or it can't be read. */
  loadThreadCapture(threadId: string): Promise<Blob | null>;
  /** The key of a thread's page (`threads:pageKey`), made the first time it is asked for, as the panel's Copy link does. */
  threadPageKey(threadId: string): Promise<string>;
  /** Resolves or reopens a thread (`threads:setStatus`), for anyone who may review its project, as in the panel. */
  setThreadStatus(threadId: string, status: "open" | "resolved"): Promise<void>;
  /**
   * A project's mockups with threads, every screen's, newest created first
   * (an older backend's, read whole, most recently active first): at least
   * the first `count` (whole pages of `mockups:listPage`),
   * and whether that is all of them; a failed page and `attempt` as in
   * `useThreads`. Null, or a backend without `mockups`, skips it.
   */
  useMockups(projectId: string | null, count: number, attempt: number): QueryState<FirstItems<MockupSummary>>;
  /** A mockup with its page copies, threads and versions (`mockups:get`); null skips it. */
  useMockup(mockupId: string | null): QueryState<MockupDetail>;
  /** A mockup's page copy, its HTML as it was taken (`/mockup/snapshot`), read with the person's sign-in; throws when it can't be read. */
  loadMockupCopy(snapshotId: string): Promise<string>;
  /**
   * The projects whose address lists hold `origin`, among those the person can
   * reach, read once. A backend with `siteLookup` (`projects:findForSite`) also
   * finds those listing the site's other form (`www.` or not, by its rule) and
   * gives the site's `forms`; an older one matches the exact origin only.
   */
  findProjectsForOrigin(origin: string): Promise<ProjectLookup | SiteLookup>;
  /** The deployment's upgrade page, as the plan rows' Upgrade opens it; null when it names none. */
  useUpgradeUrl(enabled: boolean): QueryState<string | null>;
  /** An organization's plan, what each plan includes, and their prices; null where the deployment takes no payment. Null skips it. */
  useBillingStatus(organizationId: string | null): QueryState<BillingStatus | null>;
  useDeveloperSends(projectId: string | null): QueryState<DeveloperSendSummary[]>;
  /** A send's setup, from a setup email's link; null skips it. */
  useDeveloperSetup(sendId: string | null): QueryState<DeveloperSetup>;
  /** A project's setup, from a copied message's link; null skips it. */
  useProjectSetup(projectId: string | null): QueryState<ProjectSetup>;
  /** Clears a project's Connected record, for the people who manage it. */
  clearConnected(projectId: string): Promise<void>;
  /**
   * A thread page by its key, live: new replies arrive as they are posted.
   * Anyone who may not open it, and a key that opens nothing, get the same
   * `not-found`; null skips it.
   */
  useThreadPage(key: string | null): QueryState<ThreadPageData>;
  /**
   * Updates the signed-in person's record from their sign-in and accepts the
   * invitations sent to their address, as the installed panel does when it
   * opens; a thread page waits for it, so someone just invited to the
   * project's organization gets in.
   */
  syncReviewer(): Promise<void>;
  /** Replies from a thread page, which the backend allows only to those who may open it. */
  replyOnThreadPage(threadId: string, body: string, mentions?: NewMention[]): Promise<void>;
  /**
   * A thread page's image, through the same check as the page: null when the
   * backend has none to give (404); throws when the download fails, so the
   * page can offer to try again.
   */
  loadThreadPageCapture(key: string): Promise<Blob | null>;
  /** The deployment's review links, from `/critiqs/config`; null when it has none. */
  reviewLinks: ReviewLinksCapability | null;
  /**
   * Opens a review link by its key, as the signed-in person or signed out.
   * Anything that isn't ready says nothing about whether the key exists.
   */
  openReviewLink(key: string): Promise<ReviewOpen>;
  /** Keeps a lease for another ten minutes while every check still passes; `ended` otherwise. */
  renewReviewLease(leaseId: string, renewalSecret: string): Promise<ReviewRenewal>;
  /** Whether a lease still serves, live: `ended` as soon as its link is removed or closed to the viewer. */
  useReviewLease(leaseId: string, renewalSecret: string): QueryState<ReviewLeaseState>;
  /** Binds a signed-out lease to the person who just signed in, keeping the frame as it is, and names the project. */
  adoptReviewLease(leaseId: string, renewalSecret: string): Promise<ReviewAdoption>;
  /** A project's review links, for its owners, live. */
  useReviewLinks(projectId: string | null): QueryState<ReviewLinkSummary[]>;
  /** A project's review links, for its owners, read once. */
  listReviewLinks(projectId: string): Promise<ReviewLinkSummary[]>;
  createReviewLink(projectId: string, address: string, requestKey: string): Promise<CreatedReviewLink>;
  /** A link's address again, for its owners. */
  copyReviewLink(linkId: string): Promise<string>;
  revokeReviewLink(linkId: string): Promise<void>;
  /** Allow Critiqs for one of a project's origins, made on first use; owners only. */
  issueAllowCritiqs(projectId: string, origin: string): Promise<AllowCritiqsSetup>;
  /** The setup already made for one of a project's origins, or null; reads only. Owners only. */
  useAllowCritiqs(projectId: string, origin: string): QueryState<AllowCritiqsSetup | null>;
  /** Replaces the token and proof with new ones. */
  rotateAllowCritiqs(projectId: string, origin: string): Promise<AllowCritiqsSetup>;
  /** **Check again**: whether the site lets the review proxy in now, with the project's token and proof. */
  checkAllowCritiqs(projectId: string, origin: string): Promise<AllowCheck>;
  /** The review link that opens a thread page's comment in the frame, when the project has one for its address; null skips it. */
  useThreadReviewLink(key: string | null): QueryState<string | null>;
  /**
   * The person's own tracker accounts (Your trackers), where the backend
   * offers tickets: absent elsewhere. As the panel's Your trackers: sign-in in
   * a window the backend serves, or a pasted personal token.
   */
  trackers?: TrackersBackend;
}

/** Your trackers on the website: the same backend functions the panel's Your trackers uses. */
export interface TrackersBackend {
  offered: TicketsConfig;
  useAccounts(enabled: boolean): QueryState<TrackerAccountView[]>;
  startSignIn(tracker: TrackerId, site?: string): Promise<TrackerSignInStart>;
  connectWithToken(tracker: TrackerId, token: string, site?: { email: string; site: string }): Promise<TrackerAccountView>;
}

/** What reading a thread page's image needs: the deployment's HTTP address and the signed-in person's token. */
export interface CaptureAccess {
  siteUrl: string;
  getToken: () => Promise<string | null>;
}

/** The signed-in person, as the pages see them. `ready`: the backend accepted their sign-in, so calls can start. */
export interface Auth {
  reviewer: Reviewer | null;
  ready: boolean;
  signIn(): Promise<void>;
  signOut(): Promise<void>;
}

export const BackendContext = createContext<Backend | null>(null);
export const AuthContext = createContext<Auth | null>(null);

export function useBackend(): Backend {
  const backend = useContext(BackendContext);
  if (backend === null) throw new Error("The page needs a backend.");
  return backend;
}

export function useAuth(): Auth {
  const auth = useContext(AuthContext);
  if (auth === null) throw new Error("The page needs sign-in.");
  return auth;
}

/** The reviewers each backend already accepted pending invitations for on this page. */
const invitesAccepted = new WeakMap<Backend, Set<string>>();

/**
 * Accepts the signed-in person's pending invitations to organizations
 * (`syncReviewer`), once per page load and reviewer, as signing in through an
 * install does: someone invited who signs in on the website joins too. A
 * failure is tried again on the next page load.
 */
export function useAcceptInvites(): void {
  const auth = useAuth();
  const backend = useBackend();
  const reviewerId = auth.ready ? (auth.reviewer?.id ?? null) : null;
  useEffect(() => {
    if (reviewerId === null) return;
    const accepted = invitesAccepted.get(backend) ?? new Set<string>();
    invitesAccepted.set(backend, accepted);
    if (accepted.has(reviewerId)) return;
    accepted.add(reviewerId);
    backend.syncReviewer().catch(() => accepted.delete(reviewerId));
  }, [backend, reviewerId]);
}

/** A failed call's message for people: Critiqs's own explanation when the backend gave one. */
export function failureMessage(error: unknown, fallback: string): string {
  const described = describeError(error);
  return described.code === "error" ? fallback : described.message;
}

/** A failed call's code, such as `limit` for a plan's limit. */
export function failureCode(error: unknown): string {
  return describeError(error).code;
}

/** What inviting someone did: invited (with whether the invite email is on its way), or nothing, as they're already a member or invited. */
export type InviteAnswer = { status: "invited"; email?: "pending" | "not-sent" } | { status: "member" } | { status: "pending" };

/** What a backend reports it can do, beyond what every backend the website works with does. */
export type BackendFeatures = Pick<
  Backend,
  "createKeys" | "addressEdits" | "developerResends" | "workspace" | "sites" | "thumbnails" | "customThumbnails" | "mockups" | "insights" | "projectDeletion" | "startupVisibility" | "reviewLinks"
> & {
  /** The backend finds a pasted link's projects by every form of its site (`projects:findForSite`). */
  siteLookup: boolean;
};

/**
 * The deployment at `given`, as critiqs-react's `resolveDeployment` finds
 * it, and what it can do: `createKeys`, `addressEdits`, `developerResends`, `workspace`, `sites`, `siteLookup`, `thumbnails`, `customThumbnails`, `mockups`, `insights`, and `reviewLinks` in the same
 * reading of its `/critiqs/config`, so a backend that reports one is never
 * treated as one that doesn't. Backends that don't say get neither, so an
 * older one is never sent a call or an argument it refuses.
 */
export async function resolveBackend(given: string, fetchFn: typeof fetch = fetch): Promise<{ deployment: Deployment } & BackendFeatures> {
  const configs = new Map<string, unknown>();
  const reading = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await fetchFn(input, init);
    const url = String(input);
    if (url.endsWith("/critiqs/config") && response.ok) configs.set(url, await response.clone().json().catch(() => null));
    return response;
  }) as typeof fetch;
  const deployment = await resolveDeployment(given, reading);
  const config = configs.get(`${deployment.siteUrl}/critiqs/config`) as Record<string, unknown> | null | undefined;
  return {
    deployment,
    createKeys: config?.createKeys === true,
    addressEdits: config?.addressEdits === true,
    developerResends: config?.developerResends === true,
    workspace: config?.workspace === true,
    sites: config?.sites === true,
    siteLookup: config?.siteLookup === true,
    thumbnails: config?.thumbnails === true,
    customThumbnails: config?.thumbnails === true && config?.customThumbnails === true,
    mockups: config?.mockups === true,
    insights: config?.insights === true,
    projectDeletion: config?.projectDeletion === true,
    startupVisibility: config?.startupVisibility === true,
    reviewLinks: reviewLinksOf(config?.reviewLinks),
  };
}

/** The review links a config reports, read field by field; null for anything else. */
export function reviewLinksOf(raw: unknown): ReviewLinksCapability | null {
  if (raw === null || typeof raw !== "object") return null;
  const { version, live, builds, allowCritiqs } = raw as Record<string, unknown>;
  if (version !== 1 || typeof live !== "boolean") return null;
  return { version, live, builds: builds === true, allowCritiqs: allowCritiqs === true };
}

export function convexBackend(client: ConvexReactClient, componentBackend: string | null, captures: CaptureAccess, features: BackendFeatures, tickets: TicketsConfig | null = null): Backend {
  return {
    ...(tickets === null
      ? {}
      : {
          trackers: {
            offered: tickets,
            useAccounts: (enabled) => useQueryState(api.trackers.mine, enabled ? {} : "skip"),
            startSignIn: (tracker, site) => client.action(api.trackers.startSignIn, { tracker, ...(site === undefined ? {} : { site }) }),
            connectWithToken: (tracker, token, site) => client.action(api.trackers.connectWithToken, { tracker, token, ...site }),
          } satisfies TrackersBackend,
        }),
    componentBackend,
    selfHosted: false,
    ...features,
    openReviewLink: (key) => client.mutation(api.reviewLinks.open, { key }),
    renewReviewLease: (leaseId, renewalSecret) => client.mutation(api.reviewLinks.renew, { leaseId, renewalSecret }),
    useReviewLease: (leaseId, renewalSecret) => useQueryState(api.reviewLinks.leaseState, { leaseId, renewalSecret }),
    adoptReviewLease: (leaseId, renewalSecret) => client.mutation(api.reviewLinks.adopt, { leaseId, renewalSecret }),
    useReviewLinks: (projectId) => useQueryState(api.reviewLinks.list, projectId === null ? "skip" : { projectId }),
    listReviewLinks: (projectId) => client.query(api.reviewLinks.list, { projectId }),
    createReviewLink: (projectId, address, requestKey) => client.mutation(api.reviewLinks.createLive, { projectId, address, requestKey }),
    copyReviewLink: async (linkId) => (await client.query(api.reviewLinks.copy, { linkId })).url,
    issueAllowCritiqs: (projectId, origin) => client.mutation(api.reviewAllow.issue, { projectId, origin }),
    useAllowCritiqs: (projectId, origin) => useQueryState(api.reviewAllow.current, { projectId, origin }),
    rotateAllowCritiqs: (projectId, origin) => client.mutation(api.reviewAllow.rotate, { projectId, origin }),
    checkAllowCritiqs: (projectId, origin) => client.action(api.reviewAllow.check, { projectId, origin }),
    useThreadReviewLink: (key) => useQueryState(api.reviewLinks.forThreadPage, key === null ? "skip" : { key }),
    revokeReviewLink: async (linkId) => {
      await client.mutation(api.reviewLinks.revoke, { linkId });
    },
    checkAddress: (address) => client.action(api.addressCheck.check, { address }),
    saveAboutYou: async (answers) => {
      await client.mutation(api.onboarding.saveAboutYou, answers);
    },
    createProject: async ({ name, reviewUrl, organizationId, answers, stack, idempotencyKey }) =>
      await client.mutation(api.projects.create, {
        name,
        reviewUrl,
        ...(organizationId === null ? {} : { organizationId }),
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
        onboarding: { codeAccess: answers.codeAccess, purpose: answers.purpose, feedbackFrom: answers.feedbackFrom === undefined ? undefined : [...answers.feedbackFrom] },
        ...(stack === null ? {} : { stack }),
      }),
    sendDeveloperSetup: (projectId, emails, resend) => client.mutation(api.onboarding.sendDeveloperSetup, { projectId, emails, ...(resend === true ? { resend } : {}) }),
    inviteMember: (organizationId, email, projectId) => client.mutation(api.organizations.invite, { organizationId, email, role: "member", projectId }) as Promise<InviteAnswer>,
    addProjectAddress: (projectId, address) => client.mutation(api.projects.addAddress, { projectId: projectId as Id<"projects">, address }),
    projectSetup: (projectId) => client.query(api.onboarding.projectSetup, { projectId }),
    useOrganizations: (enabled) => useQueryState(api.organizations.mine, enabled ? {} : "skip"),
    useProject: (projectId) => useQueryState(api.projects.get, projectId === null ? "skip" : { projectId: projectId as Id<"projects"> }),
    useMyProjects: (enabled) => {
      const pages = useAllPages(api.projects.listMine, enabled ? {} : "skip");
      return pages.status === "ready" ? { status: "ready", data: pages.data.flatMap((page) => page.page) } : pages;
    },
    // `workspace` never changes for a backend, so each page calls the same hooks on every render.
    useWorkspace: features.workspace
      ? (enabled) => useQueryState(api.projects.workspace, enabled ? {} : "skip")
      : (enabled) => {
          const pages = useAllPages(api.projects.listMine, enabled ? {} : "skip");
          return pages.status === "ready" ? { status: "ready", data: { projects: pages.data.flatMap((page) => page.page).map((project) => ({ ...project, lastActivityAt: null })), complete: true } } : pages;
        },
    useProjectActivity: (projectId) => useQueryState(api.projects.activity, projectId === null || !features.workspace ? "skip" : { projectId }),
    useThreads: (projectId, count, attempt) => {
      const args = projectId === null ? "skip" : { projectId: projectId as Id<"projects"> };
      // Only one of these reads at a time: the other is skipped.
      const newest = useFirstPages(api.threads.list, features.insights && args !== "skip" ? { ...args, order: "newest" as const } : "skip", Math.ceil(count / PAGE_SIZE), PAGE_SIZE, attempt);
      // An older backend lists oldest first only, so it is read whole and ordered here, by creation as `order: "newest"` is.
      const whole = useWholeNewestFirst(api.threads.list, features.insights ? "skip" : args, (thread) => thread.createdAt, count, attempt);
      return features.insights ? newest : whole;
    },
    loadThreadCapture: async (threadId) => {
      const token = await captures.getToken();
      if (token === null) return null;
      const response = await fetch(`${captures.siteUrl}/capture?threadId=${encodeURIComponent(threadId)}`, { headers: { Authorization: `Bearer ${token}` }, redirect: "error" });
      return response.ok ? await response.blob() : null;
    },
    threadPageKey: (threadId) => client.mutation(api.threads.pageKey, { threadId: threadId as Id<"threads"> }),
    setThreadStatus: async (threadId, status) => {
      await client.mutation(api.threads.setStatus, { threadId: threadId as Id<"threads">, status });
    },
    useMockups: (projectId, count, attempt) => {
      const args = projectId === null || !features.mockups ? "skip" : { projectId: projectId as Id<"projects"> };
      const every = useFirstPages(api.mockups.listPage, features.insights && args !== "skip" ? { ...args, scope: { all: true as const } } : "skip", Math.ceil(count / PAGE_SIZE), PAGE_SIZE, attempt);
      // An older backend has no scope for every screen: it is read whole as every screen but one named exactly "\u0000",
      // so there a mockup whose screen has that name is left out.
      const whole = useWholeNewestFirst(
        api.mockups.listPage,
        features.insights || args === "skip" ? "skip" : { ...args, scope: { otherThan: "\u0000" } },
        (mockup) => mockup.listedAt ?? mockup.updatedAt,
        count,
        attempt,
      );
      if (projectId !== null && !features.mockups) return { status: "ready", data: { items: [], complete: true, loadingMore: false, failed: null } };
      return features.insights ? every : whole;
    },
    useMockup: (mockupId) => useQueryState(api.mockups.get, mockupId === null || !features.mockups ? "skip" : { mockupId: mockupId as Id<"mockups"> }),
    loadMockupCopy: async (snapshotId) => {
      const token = await captures.getToken();
      if (token === null) throw new Error("Couldn't confirm your sign-in to load the page copy.");
      const response = await fetch(`${captures.siteUrl}/mockup/snapshot?snapshotId=${encodeURIComponent(snapshotId)}`, { headers: { Authorization: `Bearer ${token}` }, redirect: "error" });
      if (!response.ok) throw new Error(`The page copy couldn't be loaded (${response.status}).`);
      return await response.text();
    },
    useSites: (projectId) => {
      const sites = useQueryState(api.projects.sites, projectId === null || !features.sites ? "skip" : { projectId });
      return features.sites ? sites : { status: "ready", data: null };
    },
    siteReviewLink: async (projectId, origin, path) => (features.sites ? await client.query(api.reviewLinks.forSite, { projectId, origin, path }) : null),
    useAddressEntries: (projectId) => {
      const entries = useQueryState(api.projects.addressEntries, projectId === null || !features.sites ? "skip" : { projectId: projectId as Id<"projects"> });
      return features.sites ? entries : { status: "ready", data: null };
    },
    updateAddress: async (projectId, address, name, hidden) => {
      await client.mutation(api.projects.updateAddress, { projectId: projectId as Id<"projects">, address, name, hidden });
    },
    removeProjectAddress: (projectId, address) => client.mutation(api.projects.removeAddress, { projectId: projectId as Id<"projects">, address }),
    setReviewUrl: async (projectId, reviewUrl) => {
      await client.mutation(api.projects.setReviewUrl, { projectId: projectId as Id<"projects">, reviewUrl });
    },
    setStartupVisibility: async (projectId, startupVisibility) => {
      await client.mutation(api.projects.setStartupVisibility, { projectId: projectId as Id<"projects">, startupVisibility });
    },
    findProjectsForOrigin: (origin) => (features.siteLookup ? client.query(api.projects.findForSite, { origin }) : client.query(api.projects.findForOrigin, { origin })),
    useUpgradeUrl: (enabled) => {
      // The deployment's upgrade page comes with plan usage, as on the plan rows in Critiqs; a person's own usage needs no project.
      const day = useUtcDay();
      const usage = useQueryState(api.aiSettings.myUsage, enabled ? { day } : "skip");
      return usage.status === "ready" ? { status: "ready", data: usage.data?.upgradeUrl ?? null } : usage;
    },
    useBillingStatus: (organizationId) => useQueryState(api.billing.status, organizationId === null ? "skip" : { organizationId }),
    useDeveloperSends: (projectId) => useQueryState(api.onboarding.developerSends, projectId === null ? "skip" : { projectId }),
    useDeveloperSetup: (sendId) => useQueryState(api.onboarding.developerSetup, sendId === null ? "skip" : { sendId }),
    useProjectSetup: (projectId) => useQueryState(api.onboarding.projectSetup, projectId === null ? "skip" : { projectId }),
    clearConnected: async (projectId) => {
      await client.mutation(api.onboarding.clearConnected, { projectId });
    },
    useThreadPage: (key) => {
      const pages = useAllPages(api.threads.page, key === null ? "skip" : { key });
      if (pages.status !== "ready") return pages;
      const first = pages.data[0];
      if (first === undefined) return { status: "loading" };
      const { page: _page, isDone: _isDone, continueCursor: _cursor, ...thread } = first;
      return { status: "ready", data: { ...(thread as Omit<ThreadPageDetail, "page" | "isDone" | "continueCursor">), messages: pages.data.flatMap((page) => page.page) } };
    },
    syncReviewer: async () => {
      await client.mutation(api.users.sync, {});
    },
    replyOnThreadPage: async (threadId, body, mentions = []) => {
      await client.mutation(api.threads.reply, { threadId: threadId as Id<"threads">, body, revision: null, threadPage: true, ...(mentions.length === 0 ? {} : { mentions: mentions.map(({ userId, label }) => ({ userId: userId as Id<"users">, label })) }) });
    },
    deleteProject: (projectId) => client.mutation(api.projects.remove, { projectId }),
    restoreProject: (projectId) => client.mutation(api.projects.restore, { projectId }),
    useDeletedProjects: (enabled) => {
      const state = useQueryState(api.projects.recentlyDeleted, enabled && features.projectDeletion ? {} : "skip");
      return features.projectDeletion ? state : { status: "ready", data: { projects: [], complete: true } };
    },
    loadThumbnail: async (url) => {
      const address = new URL(url);
      if (address.origin !== new URL(captures.siteUrl).origin || address.pathname !== "/capture" || !address.searchParams.has("thumbnail")) return null;
      const token = await captures.getToken();
      if (token === null) return null;
      const response = await fetch(address, { headers: { Authorization: `Bearer ${token}` }, redirect: "error" });
      return response.ok ? await response.blob() : null;
    },
    chooseThumbnail: async (projectId, image) => {
      const scaled = await scaleThumbnail(image);
      if (scaled === null) throw new CritiqsRequestError("invalid", copy.thumbnail.unreadable);
      const uploadUrl = await client.mutation(api.captures.generateUploadUrl, { projectId: projectId as Id<"projects"> });
      const fileId = await uploadCapture(uploadUrl, captures.siteUrl, scaled, captures.getToken);
      await client.mutation(api.projects.setThumbnail, { projectId: projectId as Id<"projects">, fileId: fileId as Id<"_storage"> | Id<"captureFiles">, source: "custom" });
    },
    resetThumbnail: async (projectId) => {
      await client.mutation(api.projects.resetThumbnail, { projectId: projectId as Id<"projects"> });
    },
    // Convex file URLs alone would bypass the page's check, so the image comes through Critiqs's route, as in the panel.
    loadThreadPageCapture: async (key) => {
      const token = await captures.getToken();
      // Signed in but the token didn't refresh, such as offline: worth trying again.
      if (token === null) throw new Error("Couldn't confirm your sign-in to load the image.");
      // The key goes in a header: request logs record addresses, and a key opens the page for anyone the page lets in.
      const response = await fetch(`${captures.siteUrl}/capture`, { headers: { Authorization: `Bearer ${token}`, "X-Critiqs-Thread-Page": key } });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`The image couldn't be loaded (${response.status}).`);
      return await response.blob();
    },
  };
}
