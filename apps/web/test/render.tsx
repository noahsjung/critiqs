import { afterEach } from "bun:test";
import type { BillingStatus, DeletedProjects, DeveloperSendSummary, DeveloperSetup, MockupDetail, MockupSummary, OrganizationSummary, ProjectActivity, ProjectAddressEntry, ProjectInfo, ProjectSetup, ProjectSite, ThreadSummary, Workspace } from "@critiqs/core";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type Auth, AuthContext, type Backend, BackendContext, type ThreadPageData } from "../src/backend.ts";
import type { QueryState } from "../src/shared.ts";

// Renders the app's pages the way packages/react's tests do: happy-dom, act,
// and a fake backend whose calls the test sees.

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
let container: HTMLElement | null = null;
async function cleanup() {
  await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
}
afterEach(cleanup);

export async function render(node: ReactNode, { backend = fakeBackend(), auth = fakeAuth() }: { backend?: Backend; auth?: Auth } = {}) {
  // Bun runs a module's afterEach only in the first test file that imports it, so in a run of several files the last page is still up here: a page left open, such as a dialog listening for Escape, would answer for this one.
  await cleanup();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () =>
    root!.render(
      <BackendContext.Provider value={backend}>
        <AuthContext.Provider value={auth}>{node}</AuthContext.Provider>
      </BackendContext.Provider>,
    ),
  );
  return container;
}

/** A reload of the page: the page now showing goes away, with whatever it was waiting on, and `node` renders fresh. Storage stays. */
export async function reload(node: ReactNode, options: { backend?: Backend; auth?: Auth } = {}) {
  return await render(node, options);
}

export async function rerender(node: ReactNode, { backend = fakeBackend(), auth = fakeAuth() }: { backend?: Backend; auth?: Auth } = {}) {
  await act(async () =>
    root!.render(
      <BackendContext.Provider value={backend}>
        <AuthContext.Provider value={auth}>{node}</AuthContext.Provider>
      </BackendContext.Provider>,
    ),
  );
}

export function fakeAuth(email: string | null = "sam@acme.com", id = "r1"): Auth {
  return {
    reviewer: email === null ? null : { id, name: "Sam Lee", email, pictureUrl: null },
    ready: email !== null,
    signIn: async () => {},
    signOut: async () => {},
  };
}

/** The first `count` of a list, whole pages of 20 as the backend reads them, as `useThreads` and `useMockups` give them. */
function firstOf<T>(items: T[], count: number) {
  const shown = Math.ceil(count / 20) * 20;
  return { items: items.slice(0, shown), complete: items.length <= shown, loadingMore: false, failed: null };
}

export interface FakeBackend extends Backend {
  calls: { name: string; args: unknown[] }[];
}

const loading = { status: "loading" } as const;

/**
 * A backend whose calls the test sees, without create keys unless
 * `createKeys` says so. Queries answer from the overrides:
 * `organizations` (or `organizationsState` for an error), `sends`, `project`,
 * the person's own projects (`mine`), the deployment's `upgradeUrl`, and a
 * setup link's send (`sendSetup`) or project (`projectSetupState`), and a
 * thread page (`threadPageState`; its image is a 1-byte PNG unless
 * `loadThreadPageCapture` says otherwise). With `workspace`, the workspace
 * (`workspaceState`) and each project's `activity`; without it, the
 * workspace is the person's own projects (`mine`), with no activity.
 * With `sites`, each project's sites (`projectSites`, by project ID; none
 * listed reads as null, as for someone outside the project's organization)
 * and each project's address list (`addressEntries`, by project ID; none
 * listed reads as empty). Each project's comments (`threads`, by project
 * ID; none listed is loading), newest created first, a page of 20 at a time
 * as a backend with `insights` (the default) gives them; with `mockups`, each project's mockups
 * (`mockupList`, by project ID; none listed reads as empty), each mockup
 * (`mockupDetail`, by mockup ID; none listed is loading), and their page
 * copies (`mockupCopies`, by snapshot ID; none listed fails to load).
 */
export function fakeBackend(
  overrides: Partial<Backend> & {
    organizations?: OrganizationSummary[];
    organizationsState?: QueryState<OrganizationSummary[]>;
    sends?: DeveloperSendSummary[];
    sendsState?: QueryState<DeveloperSendSummary[]>;
    billing?: QueryState<BillingStatus | null>;
    project?: ProjectInfo;
    mine?: ProjectInfo[];
    upgradeUrl?: string | null;
    sendSetup?: QueryState<DeveloperSetup>;
    projectSetupState?: QueryState<ProjectSetup>;
    projectState?: QueryState<ProjectInfo>;
    threadPageState?: QueryState<ThreadPageData>;
    workspaceState?: QueryState<Workspace>;
    deletedProjectsState?: QueryState<DeletedProjects>;
    activity?: Record<string, QueryState<ProjectActivity>>;
    projectSites?: Record<string, ProjectSite[] | null>;
    addressEntries?: Record<string, ProjectAddressEntry[]>;
    threads?: Record<string, QueryState<ThreadSummary[]>>;
    mockupList?: Record<string, QueryState<MockupSummary[]>>;
    mockupDetail?: Record<string, QueryState<MockupDetail>>;
    mockupCopies?: Record<string, string>;
  } = {},
): FakeBackend {
  const calls: FakeBackend["calls"] = [];
  const record =
    <A extends unknown[], R>(name: string, run: (...args: A) => Promise<R>) =>
    (...args: A) => {
      calls.push({ name, args });
      return run(...args);
    };
  return {
    calls,
    componentBackend: overrides.componentBackend ?? null,
    selfHosted: overrides.selfHosted ?? false,
    createKeys: overrides.createKeys ?? false,
    addressEdits: overrides.addressEdits ?? false,
    workspace: overrides.workspace ?? false,
    developerResends: overrides.developerResends ?? false,
    sites: overrides.sites ?? false,
    thumbnails: overrides.thumbnails ?? false,
    customThumbnails: overrides.customThumbnails ?? false,
    chooseThumbnail: record("chooseThumbnail", overrides.chooseThumbnail ?? (async () => {})),
    resetThumbnail: record("resetThumbnail", overrides.resetThumbnail ?? (async () => {})),
    mockups: overrides.mockups ?? false,
    insights: overrides.insights ?? true,
    projectDeletion: overrides.projectDeletion ?? false,
    startupVisibility: overrides.startupVisibility ?? false,
    setStartupVisibility: record("setStartupVisibility", overrides.setStartupVisibility ?? (async () => {})),
    deleteProject: record("deleteProject", overrides.deleteProject ?? (async () => ({ deletedAt: Date.now(), purgeAfter: Date.now() + 30 * 24 * 60 * 60 * 1000 }))),
    restoreProject: record("restoreProject", overrides.restoreProject ?? (async (projectId: string) => ({ _id: projectId, name: "Restored", tags: [], createdAt: 1, reviewUrl: null, isOwner: true }))),
    useDeletedProjects: overrides.useDeletedProjects ?? ((enabled) => (enabled ? (overrides.deletedProjectsState ?? { status: "ready", data: { projects: [], complete: true } }) : loading)),
    loadThumbnail: record("loadThumbnail", overrides.loadThumbnail ?? (async () => new Blob([new Uint8Array([255, 216])], { type: "image/jpeg" }))),
    checkAddress: record("checkAddress", overrides.checkAddress ?? (async () => ({ kind: "public", stack: null }) as const)),
    saveAboutYou: record("saveAboutYou", overrides.saveAboutYou ?? (async () => {})),
    createProject: record("createProject", overrides.createProject ?? (async () => "k57abcdefghijklmnop")),
    inviteMember: record("inviteMember", overrides.inviteMember ?? (async () => ({ status: "invited" as const, email: "pending" as const }))),
    addProjectAddress: record("addProjectAddress", overrides.addProjectAddress ?? (async (_projectId: string, address: string) => [address])),
    sendDeveloperSetup: record("sendDeveloperSetup", overrides.sendDeveloperSetup ?? (async (_projectId: string, emails: string[]) => emails.map((email) => ({ email, status: "sent" as const, sendId: "s1", invite: "none" as const })))),
    projectSetup: record("projectSetup", overrides.projectSetup ?? (async (projectId: string) => ({ projectId, projectName: "Old prototype", address: null, stack: null, installCommands: null }))),
    useOrganizations: () => overrides.organizationsState ?? { status: "ready", data: overrides.organizations ?? [] },
    useProject: overrides.useProject ?? ((projectId) => (projectId === null ? loading : (overrides.projectState ?? (overrides.project === undefined ? loading : { status: "ready", data: overrides.project })))),
    useMyProjects: (enabled) => (enabled ? { status: "ready", data: overrides.mine ?? [] } : loading),
    useWorkspace: (enabled) => {
      if (!enabled) return loading;
      if (overrides.workspace === true) return overrides.workspaceState ?? loading;
      return { status: "ready", data: { projects: (overrides.mine ?? []).map((project) => ({ ...project, lastActivityAt: null })), complete: true } };
    },
    useThreads: (projectId, count, attempt) => {
      if (projectId === null) return loading;
      calls.push({ name: "useThreads", args: [projectId, count, attempt] });
      const state = overrides.threads?.[projectId] ?? loading;
      return state.status === "ready" ? { status: "ready", data: firstOf([...state.data].sort((a, b) => b.createdAt - a.createdAt), count) } : state;
    },
    loadThreadCapture: record("loadThreadCapture", overrides.loadThreadCapture ?? (async () => null)),
    threadPageKey: record("threadPageKey", overrides.threadPageKey ?? (async (threadId: string) => `key-${threadId}`)),
    setThreadStatus: record("setThreadStatus", overrides.setThreadStatus ?? (async () => {})),
    useMockups: (projectId, count) => {
      if (projectId === null) return loading;
      const state = overrides.mockups !== true ? { status: "ready" as const, data: [] } : (overrides.mockupList?.[projectId] ?? { status: "ready" as const, data: [] });
      return state.status === "ready" ? { status: "ready", data: firstOf(state.data, count) } : state;
    },
    useMockup: (mockupId) => (mockupId === null || overrides.mockups !== true ? loading : (overrides.mockupDetail?.[mockupId] ?? loading)),
    loadMockupCopy: record(
      "loadMockupCopy",
      overrides.loadMockupCopy ??
        (async (snapshotId: string) => {
          const html = overrides.mockupCopies?.[snapshotId];
          if (html === undefined) throw new Error("The page copy couldn't be loaded (404).");
          return html;
        }),
    ),
    useProjectActivity: (projectId) => (projectId === null || overrides.workspace !== true ? loading : (overrides.activity?.[projectId] ?? loading)),
    useSites: (projectId) => (projectId === null ? loading : { status: "ready", data: overrides.sites === true ? (overrides.projectSites?.[projectId] ?? null) : null }),
    siteReviewLink: record("siteReviewLink", overrides.siteReviewLink ?? (async () => null)),
    useAddressEntries: (projectId) => (projectId === null ? loading : { status: "ready", data: overrides.sites === true ? (overrides.addressEntries?.[projectId] ?? []) : null }),
    updateAddress: record("updateAddress", overrides.updateAddress ?? (async () => {})),
    removeProjectAddress: record("removeProjectAddress", overrides.removeProjectAddress ?? (async () => [])),
    setReviewUrl: record("setReviewUrl", overrides.setReviewUrl ?? (async () => {})),
    findProjectsForOrigin: record("findProjectsForOrigin", overrides.findProjectsForOrigin ?? (async () => ({ status: "none" }) as const)),
    useUpgradeUrl: (enabled) => (enabled ? { status: "ready", data: overrides.upgradeUrl ?? null } : loading),
    useBillingStatus: (organizationId) => (organizationId === null ? loading : (overrides.billing ?? { status: "ready", data: null })),
    useDeveloperSends: () => overrides.sendsState ?? { status: "ready", data: overrides.sends ?? [] },
    useDeveloperSetup: (sendId) => (sendId === null ? loading : (overrides.sendSetup ?? loading)),
    useProjectSetup: (projectId) => (projectId === null ? loading : (overrides.projectSetupState ?? loading)),
    clearConnected: record("clearConnected", overrides.clearConnected ?? (async () => {})),
    useThreadPage: (key) => {
      if (key !== null) calls.push({ name: "useThreadPage", args: [key] });
      return key === null ? loading : (overrides.threadPageState ?? loading);
    },
    syncReviewer: record("syncReviewer", overrides.syncReviewer ?? (async () => {})),
    replyOnThreadPage: record("replyOnThreadPage", overrides.replyOnThreadPage ?? (async () => {})),
    loadThreadPageCapture: record("loadThreadPageCapture", overrides.loadThreadPageCapture ?? (async () => new Blob([new Uint8Array([137])], { type: "image/png" }))),
    reviewLinks: overrides.reviewLinks ?? null,
    openReviewLink: record("openReviewLink", overrides.openReviewLink ?? (async () => ({ kind: "unavailable" }) as const)),
    renewReviewLease: record("renewReviewLease", overrides.renewReviewLease ?? (async () => ({ kind: "renewed", expiresAt: Date.now() + 600_000 }) as const)),
    useReviewLease: overrides.useReviewLease ?? (() => ({ status: "ready", data: { kind: "live" } }) as const),
    adoptReviewLease: record("adoptReviewLease", overrides.adoptReviewLease ?? (async () => ({ kind: "ended" }) as const)),
    useReviewLinks: (projectId) => (projectId === null ? loading : (overrides.useReviewLinks?.(projectId) ?? { status: "ready", data: [] })),
    listReviewLinks: record("listReviewLinks", overrides.listReviewLinks ?? (async () => [])),
    createReviewLink: record("createReviewLink", overrides.createReviewLink ?? (async () => { throw new Error("Not offered"); })),
    copyReviewLink: record("copyReviewLink", overrides.copyReviewLink ?? (async () => "http://localhost/r/key")),
    revokeReviewLink: record("revokeReviewLink", overrides.revokeReviewLink ?? (async () => {})),
    issueAllowCritiqs: record("issueAllowCritiqs", overrides.issueAllowCritiqs ?? (async () => { throw new Error("Not offered"); })),
    useAllowCritiqs: (projectId, origin) => overrides.useAllowCritiqs?.(projectId, origin) ?? { status: "ready", data: null },
    rotateAllowCritiqs: record("rotateAllowCritiqs", overrides.rotateAllowCritiqs ?? (async () => { throw new Error("Not offered"); })),
    checkAllowCritiqs: record("checkAllowCritiqs", overrides.checkAllowCritiqs ?? (async () => ({ result: "unreachable", verified: false }) as const)),
    useThreadReviewLink: (key) => (key === null ? loading : (overrides.useThreadReviewLink?.(key) ?? { status: "ready", data: null })),
    // Your trackers only where a test gives the backend tickets.
    ...(overrides.trackers === undefined ? {} : { trackers: overrides.trackers }),
  };
}

export async function click(element: Element | null | undefined) {
  if (!(element instanceof HTMLElement)) throw new Error("Nothing to click.");
  await act(async () => element.click());
}

/** Types into a field as React sees it. */
export async function type(field: Element | null | undefined, value: string) {
  if (!(field instanceof HTMLInputElement)) throw new Error("Not a field.");
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

export function button(scope: ParentNode, name: string | RegExp): HTMLButtonElement | undefined {
  return [...scope.querySelectorAll("button")].find((candidate) => {
    const label = candidate.getAttribute("aria-label") ?? candidate.textContent ?? "";
    return typeof name === "string" ? label.trim() === name || candidate.textContent?.trim() === name : name.test(label);
  });
}

export function labelled(scope: ParentNode, label: string): HTMLInputElement | undefined {
  for (const element of scope.querySelectorAll("label")) {
    if (element.textContent?.trim() !== label) continue;
    const id = element.getAttribute("for");
    if (id !== null) return (document.getElementById(id) as HTMLInputElement | null) ?? undefined;
    return element.querySelector("input") ?? undefined;
  }
  return undefined;
}

/** Lets pending promises settle inside act. */
export async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

export function text(scope: Element): string {
  return (scope.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** A clipboard the copy buttons write to. */
export function fakeClipboard(): { text: string } {
  const clipboard = { text: "" };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (value: string) => void (clipboard.text = value), readText: async () => clipboard.text },
  });
  return clipboard;
}

/** A browser that refuses to copy: the clipboard API throws, and the copy command copies nothing. */
export function refusingClipboard() {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => Promise.reject(new Error("Not allowed")) } });
  Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
}
