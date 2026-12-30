import { type ExportPage, isValidOverageCapNumber, loadExport, OVERAGE_CAP_INVALID_MESSAGE, type PageRequest, type ProjectSite } from "@critiqs/core";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { anchorForBackend, creditsArg, type Deployment, locationForBackend, madeWithArg, mentionThreadArg } from "../deployment.ts";
import { useUtcDay } from "../hooks.ts";
import { CritiqsRequestError, type CritiqsTransport, describeError, type QueryState } from "../transport.ts";
import { type CookieSession, REQUEST_HEADER } from "./session.ts";

/** How often to ask a server in the host app whether anything changed. */
export const POLL_MS = 3000;
/** Longest one poll cycle (`/changes` + `/me`) may stay open before aborting and retrying on the next interval. */
export const POLL_TIMEOUT_MS = 15_000;

/** The version a server names in its answer to a change; null from an older server, or when anything but a whole number arrives. */
function versionIn(headers: Headers): number | null {
  const named = headers.get("X-Critiqs-Version");
  if (named === null || !/^\d+$/.test(named)) return null;
  const version = Number(named);
  return Number.isSafeInteger(version) ? version : null;
}

/**
 * Critiqs on a server inside the host app, storing feedback in SQLite. There
 * are no live updates: the transport asks every few seconds whether anything
 * changed, and right after the reviewer's own changes, then reloads what the
 * interface shows.
 */
export function httpTransport(
  deployment: Deployment,
  session: CookieSession,
  fetchFn: (input: string, init?: RequestInit) => Promise<Response> = (input, init) => fetch(input, init),
  options?: { pollTimeoutMs?: number },
): CritiqsTransport {
  const base = deployment.backendUrl;
  const pollTimeoutMs = options?.pollTimeoutMs ?? POLL_TIMEOUT_MS;

  // The server's change counter, and the components waiting on it.
  let version = 0;
  const listeners = new Set<() => void>();
  const changed = () => {
    version++;
    for (const listener of listeners) listener();
  };
  /** The server's version everything shown is at least as new as. Moves only together with `changed()`, or a change could stay hidden for good. */
  let seen: number | null = null;
  /** Queries that failed, retried once the server answers again, even if nothing changed. */
  const retries = new Set<() => void>();
  let active = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pollController: AbortController | null = null;
  let pollRunId = 0;
  /** When the last check ended, answered or not. The system clock, so time asleep counts. */
  let endedAt = -Infinity;
  let unsubSession: (() => void) | null = null;

  // Through globalThis: this may run, or be torn down, where there is no document.
  const tabHidden = () => globalThis.document?.visibilityState === "hidden";

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  /**
   * Checks POLL_MS after the last check ended, or at once if that has passed,
   * so hiding and showing the tab never brings checks closer together. A
   * hidden tab keeps no timer; showing it schedules again.
   */
  const schedule = () => {
    clearTimer();
    if (!active || pollController !== null || tabHidden()) return;
    const since = Date.now() - endedAt;
    // Below zero, the system clock was moved back: check now rather than wait for it to catch up.
    if (since < 0 || since >= POLL_MS) {
      void poll();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      void poll();
    }, POLL_MS - since);
  };

  const stopPolling = () => {
    active = false;
    pollRunId++;
    globalThis.document?.removeEventListener("visibilitychange", schedule);
    clearTimer();
    if (pollController !== null) {
      pollController.abort();
      pollController = null;
    }
    if (unsubSession !== null) {
      unsubSession();
      unsubSession = null;
    }
  };

  const poll = async () => {
    if (!active || tabHidden()) return;
    const runId = ++pollRunId;
    const controller = new AbortController();
    pollController = controller;
    const deadline = setTimeout(() => controller.abort(), pollTimeoutMs);
    const before = seen;
    try {
      const response = await fetchFn(`${base}/changes`, {
        credentials: "same-origin",
        headers: REQUEST_HEADER,
        signal: controller.signal,
      });
      if (!active || pollRunId !== runId || controller.signal.aborted || !response.ok) return;
      const { version: current } = (await response.json()) as { version: number };
      if (!active || pollRunId !== runId || controller.signal.aborted) return;
      // An own change was answered, and reloaded, while this check was open: its version may be the older one, so the next check compares.
      if (seen === before) {
        // The first answer reloads too: what loaded before it may predate this version.
        if (seen === null || current !== seen) changed();
        seen = current;
      }
      const waiting = [...retries];
      retries.clear();
      for (const retry of waiting) retry();
      await session.refresh({ signal: controller.signal });
    } catch {} finally {
      clearTimeout(deadline);
      if (pollRunId === runId) {
        pollController = null;
        endedAt = Date.now();
        schedule();
      }
    }
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    if (!active) {
      active = true;
      // Reviewers change who is signed in through the sign-in window; reload then too.
      unsubSession = session.subscribe(changed);
      globalThis.document?.addEventListener("visibilitychange", schedule);
      void poll();
    }
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) stopPolling();
    };
  };

  async function send<T>(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ value: T; headers: Headers }> {
    const response = await fetchFn(`${base}/api/${name}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { ...REQUEST_HEADER, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      ...(signal === undefined ? {} : { signal }),
    });
    const body = (await response.json().catch(() => null)) as { value?: T; error?: { code: string; message: string } } | null;
    if (!response.ok || body === null || body.error !== undefined) {
      throw new CritiqsRequestError((body?.error?.code ?? "error") as never, body?.error?.message ?? "Something went wrong. Try again.");
    }
    return { value: body.value as T, headers: response.headers };
  }
  /** Anything that isn't a change. It reloads nothing, so it must never move `seen`. */
  async function call<T>(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    return (await send<T>(name, args, signal)).value;
  }
  /** A change: afterwards, everything shown reloads, once when the server names the version it made. */
  async function change<T>(name: string, args: Record<string, unknown>): Promise<T> {
    try {
      const { value, headers } = await send<T>(name, args);
      const made = versionIn(headers);
      // Changes can be answered out of order, so never back; only a check, which hears the real version, does that.
      if (made !== null && (seen === null || made > seen)) seen = made;
      return value;
    } finally {
      changed();
    }
  }

  /** Loads a query, and loads it again whenever something changed. Keeps showing the last result while reloading. */
  function useQuery<T>(name: string, args: Record<string, unknown> | "skip"): QueryState<T> {
    const current = useSyncExternalStore(subscribe, () => version);
    const key = args === "skip" ? "skip" : `${name}:${JSON.stringify(args)}`;
    const [state, setState] = useState<{ key: string; value: QueryState<T> }>({ key, value: { status: "loading" } });
    const latest = useRef(0);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
      if (args === "skip") return;
      const request = ++latest.current;
      const controller = new AbortController();
      let retry: (() => void) | null = null;
      call<T>(name, args, controller.signal).then(
        (data) => {
          if (request === latest.current && !controller.signal.aborted) {
            setState({ key, value: { status: "ready", data } });
          }
        },
        (error: unknown) => {
          if (request !== latest.current || controller.signal.aborted) return;
          setState({ key, value: describeError(error) });
          retry = () => setAttempt((count) => count + 1);
          retries.add(retry);
        },
      );
      return () => {
        latest.current++;
        controller.abort();
        if (retry !== null) retries.delete(retry);
      };
    }, [key, current, attempt]);
    if (args === "skip" || state.key !== key) return { status: "loading" };
    return state.value;
  }

  return {
    wrap: (children: ReactNode) => children,
    useAuth: () => {
      const { reviewer, loaded } = useSyncExternalStore(session.subscribe, session.getSnapshot);
      useSyncExternalStore(subscribe, () => version);
      return { isLoading: !loaded, isAuthenticated: reviewer !== null, rejected: false };
    },
    useProject: (projectId) => useQuery("project", projectId === null ? "skip" : { projectId }),
    useMyProjects: (enabled) => useQuery("myProjects", enabled ? {} : "skip"),
    useMyOrganizations: (enabled) => useQuery("myOrganizations", enabled ? {} : "skip"),
    useOrganization: (organizationId) => useQuery("organization", organizationId === null ? "skip" : { organizationId }),
    renameOrganization: (organizationId, name) => change("renameOrganization", { organizationId, name }),
    inviteMember: (args) => change("inviteMember", args),
    revokeInvite: (inviteId) => change("revokeInvite", { inviteId }),
    resendProjectInvite: (inviteId) => change("resendProjectInvite", { inviteId }),
    setMemberRole: (args) => change("setMemberRole", args),
    removeMember: (args) => change("removeMember", args),
    useThreads: (projectId) => useQuery("threads", projectId === null ? "skip" : { projectId }),
    useThread: (threadId) => useQuery("thread", { threadId }),
    useParticipants: (projectId, query, threadId = null) =>
      useQuery("participants", projectId === null ? "skip" : { projectId, query, ...mentionThreadArg(deployment, threadId) }),
    useNotificationSettings: (projectId) => useQuery("notificationSettings", projectId === null ? "skip" : { projectId }),
    useUsage: (projectId) => {
      const day = useUtcDay();
      return useQuery("usage", projectId === null ? "skip" : { projectId, day, ...creditsArg(deployment) });
    },
    setNotificationSettings: (args) => change("setNotificationSettings", args),

    syncReviewer: () => call("sync", {}),
    createProject: (name, reviewUrl, organizationId) =>
      change("createProject", { name, reviewUrl, ...(organizationId === undefined ? {} : { organizationId }) }),
    setReviewUrl: (args) => change("setReviewUrl", args),
    setReviewAccess: (args) => change("setReviewAccess", args),
    setStartupVisibility: (args) => change("setStartupVisibility", args),
    // Changes nothing the interface shows, so other queries aren't reloaded.
    recordProjectOpened: async (projectId) => void (await call("recordProjectOpened", { projectId })),
    useProjectAddresses: (projectId) => useQuery("projectAddresses", projectId === null ? "skip" : { projectId }),
    useProjectAddressNotes: (projectId) => useQuery("projectAddressNotes", projectId === null ? "skip" : { projectId }),
    addProjectAddress: (args) => change("addProjectAddress", args),
    removeProjectAddress: (args) => change("removeProjectAddress", args),
    useProjectAddressEntries: (projectId) => useQuery("projectAddressEntries", projectId === null || deployment.sites !== true ? "skip" : { projectId }),
    updateProjectAddress: (args) => change("updateProjectAddress", args),
    useSites: (projectId) => {
      const sites = useQuery<ProjectSite[] | null>("projectSites", projectId === null || deployment.sites !== true ? "skip" : { projectId });
      return deployment.sites === true ? sites : { status: "ready", data: null };
    },
    // This server serves no review links.
    siteReviewLink: async () => null,
    setOverageCap: (args) => {
      if (typeof args.cap === "number" && !isValidOverageCapNumber(args.cap)) {
        return Promise.reject(new CritiqsRequestError("invalid", OVERAGE_CAP_INVALID_MESSAGE));
      }
      return change("setOverageCap", args);
    },
    uploadImage: async (projectId, image) => {
      const response = await fetchFn(`${base}/upload?projectId=${encodeURIComponent(projectId)}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { ...REQUEST_HEADER, "Content-Type": image.type },
        body: image,
      });
      const body = (await response.json().catch(() => null)) as { fileId?: string; error?: { code: string; message: string } } | null;
      if (!response.ok || typeof body?.fileId !== "string") {
        throw new CritiqsRequestError((body?.error?.code ?? "error") as never, body?.error?.message ?? "The image could not be uploaded.");
      }
      return body.fileId;
    },
    createThread: (thread) =>
      change("createThread", {
        ...thread,
        ...(thread.anchor === undefined ? {} : { anchor: anchorForBackend(deployment, thread.anchor) }),
        ...madeWithArg(deployment),
      }),
    reply: (args) => change("reply", args),
    editMessage: (args) => change("editMessage", args),
    toggleReaction: (args) => change("toggleReaction", args),
    setStatus: (args) => change("setStatus", args),
    remove: (threadId) => change("remove", { threadId }),
    setTags: (args) => change("setTags", args),
    reattach: (args) =>
      change("reattach", {
        ...args,
        ...(args.location === undefined ? {} : { location: locationForBackend(deployment, args.location) }),
      }),
    attachScreenshot: (args) => change("attachScreenshot", args),
    markRead: (args) => change("markRead", args),
    markUnread: (threadId) => change("markUnread", { threadId }),
    threadPageKey: (threadId) => call<string>("threadPageKey", { threadId }),

    exportThreads: (projectId, threadIds, cancelled) =>
      loadExport(
        (args: { projectId: string; threadIds: string[]; threadIndex: number; paginationOpts: PageRequest }) => call<ExportPage>("exportPage", args),
        projectId,
        threadIds,
        cancelled,
      ),
    loadCapture: async (threadId) => {
      const response = await fetchFn(`${base}/capture?threadId=${encodeURIComponent(threadId)}`, { credentials: "same-origin" });
      return response.ok ? await response.blob() : null;
    },

    useTags: (projectId) => useQuery("tags", projectId === null ? "skip" : { projectId }),
    createTagGroup: (args) => change("createTagGroup", args),
    renameTagGroup: (args) => change("renameTagGroup", args),
    deleteTagGroup: (args) => change("deleteTagGroup", args),
    mergeTagGroups: (args) => change("mergeTagGroups", args),
    setTagGroups: (args) => change("setTagGroups", args),
    setPresetTags: (args) => change("setPresetTags", args),
    search: (args) => call("search", args),
    ...(deployment.localAi === true
      ? {
          prepareLocalSearch: (args) => call("prepareLocalSearch", args),
          retrieveLocalSearch: (args) => call("retrieveLocalSearch", args),
          finalizeLocalSearch: (args) => call("finalizeLocalSearch", args),
        }
      : {}),
    useAiSettings: (projectId) => useQuery("aiSettings", projectId === null ? "skip" : { projectId }),
    saveAiSettings: (input) => change("saveAiSettings", { ...input }),
    testAiConnection: (projectId, draft) => call("testAiConnection", draft === undefined ? { projectId } : { projectId, draft }),
    usePersonalAiSettings: (enabled) => useQuery("personalAiSettings", enabled ? {} : "skip"),
    savePersonalAiSettings: (input) => change("savePersonalAiSettings", { ...input }),
    testPersonalAiConnection: (draft) => call("testPersonalAiConnection", draft === undefined ? {} : { draft }),
    removePersonalAiSettings: () => change("removePersonalAiSettings", {}),
    usePersonalAiUsage: (enabled) => {
      const day = useUtcDay();
      return useQuery("personalAiUsage", enabled ? { day } : "skip");
    },
    listAiModels: (projectId, draft) => call("listAiModels", draft === undefined ? { projectId } : { projectId, draft }),
    listPersonalAiModels: (draft) => call("listPersonalAiModels", draft === undefined ? {} : { draft }),
    useAiChoice: (projectId) => useQuery("aiChoice", projectId === null ? "skip" : { projectId }),
    ...(deployment.webhooks != null
      ? {
          webhooks: {
            useAgents: (projectId) => useQuery("projectAgents", projectId === null ? "skip" : { projectId }),
            createAgent: (args) => change("createProjectAgent", args),
            updateAgent: (args) => change("updateProjectAgent", args),
            deleteAgent: (args) => change("deleteProjectAgent", args),
            useWebhooks: (projectId) => useQuery("webhooks", projectId === null ? "skip" : { projectId }),
            useDeliveries: (projectId, webhookId, limit) =>
              useQuery(
                "webhookDeliveries",
                projectId === null || webhookId === null ? "skip" : { projectId, webhookId, ...(limit === undefined ? {} : { limit }) },
              ),
            createWebhook: (args) => change("createWebhook", { ...args }),
            updateWebhook: (args) => change("updateWebhook", { ...args }),
            rotateSecret: (args) => change("rotateWebhookSecret", args),
            deleteWebhook: (args) => change("deleteWebhook", args),
            sendTest: (args) => change("sendTestWebhook", args),
          },
        }
      : {}),
  };
}
