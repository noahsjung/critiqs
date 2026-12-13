import { type ReactNode, useMemo, useSyncExternalStore } from "react";
import type { Deployment } from "../../packages/react/src/deployment.ts";
import type { ReviewerSession } from "../../packages/react/src/session.ts";
import { CritiqsRequestError, type CritiqsTransport } from "../../packages/react/src/transport.ts";
import type { DemoStore } from "./store.ts";

export const DEMO_DEPLOYMENT: Deployment = {
  backendUrl: "local://demo",
  transport: "http",
  signIn: null,
  siteUrl: "local://demo",
  signInUrl: "local://demo",
  mockups: false,
  personalAi: false,
  modelLists: false,
  organizations: false,
  organizationMembers: false,
  overageCap: false,
  billing: false,
  website: undefined,
  addressLists: false,
  addressEdits: false,
  addressNotes: false,
  createKeys: false,
  presetTags: false,
  connections: false,
  threadMadeWith: false,
  threadMentions: true,
  reviewLinks: false,
  sites: false,
  thumbnails: false,
  tickets: null,
  sso: false,
  webhooks: null,
};

const DEMO_AUTH = { isLoading: false, isAuthenticated: true, rejected: false } as const;

export function createDemoSession(store: DemoStore): ReviewerSession {
  let cached = { reviewer: store.getReviewer() };
  return {
    getSnapshot: () => {
      const latest = store.getReviewer();
      if (
        cached.reviewer.id !== latest.id ||
        cached.reviewer.name !== latest.name ||
        cached.reviewer.email !== latest.email
      ) {
        cached = { reviewer: latest };
      }
      return cached;
    },
    subscribe: store.subscribe,
    signIn: async () => undefined,
    signOut: async () => undefined,
    setDisplayName: async (name) => {
      store.setReviewerName(name);
      return true;
    },
  };
}

function readOnlyDemoError(action: string): CritiqsRequestError {
  return new CritiqsRequestError("forbidden", `${action} isn't available in the local landing demo.`);
}

/**
 * Leaves Comment mode back to Browse mode after a landing-demo comment is posted
 * so page controls like "Get started" navigate normally instead of opening another composer.
 */
export function exitCommentMode(shadow: ShadowRoot, win: Window = window): boolean {
  const browseButton = shadow.querySelector<HTMLButtonElement>('button[aria-label="Browse mode"]');
  if (browseButton !== null) {
    if (browseButton.getAttribute("aria-pressed") !== "true") {
      browseButton.click();
    }
    return true;
  }
  // When the toolbar is collapsed, `.mode-hint` may not have re-mounted yet right after
  // cancelComment(). Dispatching `v` directly on `win` exits Comment mode safely without
  // disturbing ThreadWindow focus (and is a no-op if Browse mode is already active).
  const KeyEvent = (win as unknown as { KeyboardEvent?: typeof KeyboardEvent }).KeyboardEvent ?? globalThis.KeyboardEvent;
  if (typeof KeyEvent !== "function") return false;
  win.dispatchEvent(new KeyEvent("keydown", { key: "v", bubbles: true, cancelable: true }));
  return true;
}

export function createDemoTransport(
  store: DemoStore,
  options: { onThreadCreated?: (threadId: string) => void } = {},
): CritiqsTransport {
  function useStoreQuery<T>(enabled: boolean, key: string, read: () => T) {
    const version = useSyncExternalStore(store.subscribe, store.getVersion);
    return useMemo(() => {
      if (!enabled) return { status: "loading" as const };
      try {
        return { status: "ready" as const, data: read() };
      } catch (error) {
        if (error instanceof CritiqsRequestError) {
          return { status: "error" as const, code: error.code, message: error.message };
        }
        return { status: "error" as const, code: "error", message: error instanceof Error ? error.message : "Something went wrong." };
      }
    }, [enabled, key, version]);
  }

  return {
    wrap: (children: ReactNode) => children,
    useAuth: () => DEMO_AUTH,
    useProject: (projectId) => useStoreQuery(projectId !== null, `project:${projectId}`, () => store.getProject(projectId!)),
    useMyProjects: (enabled) => useStoreQuery(enabled, "myProjects", () => []),
    useMyOrganizations: (enabled) => useStoreQuery(enabled, "myOrganizations", () => []),
    useOrganization: () => ({ status: "loading" as const }),
    renameOrganization: async () => { throw readOnlyDemoError("Organization settings"); },
    inviteMember: async () => { throw readOnlyDemoError("Invites"); },
    revokeInvite: async () => { throw readOnlyDemoError("Invites"); },
    setMemberRole: async () => { throw readOnlyDemoError("Member roles"); },
    removeMember: async () => { throw readOnlyDemoError("Members"); },

    useThreads: (projectId) => useStoreQuery(projectId !== null, `threads:${projectId}`, () => store.getThreads(projectId!)),
    useThread: (threadId) => useStoreQuery(true, `thread:${threadId}`, () => store.getThread(threadId)),
    useParticipants: (projectId, query) =>
      useStoreQuery(projectId !== null, `participants:${projectId}:${query}`, () => store.getParticipants(projectId!, query)),
    useNotificationSettings: (projectId) =>
      useStoreQuery(projectId !== null, `notifications:${projectId}`, () => store.getNotificationSettings(projectId!)),
    useUsage: (projectId) => useStoreQuery(projectId !== null, `usage:${projectId}`, () => null),
    setNotificationSettings: async (args) => store.setNotificationSettings(args),

    syncReviewer: async () => store.getReviewer().name,
    createProject: async () => { throw readOnlyDemoError("Creating projects"); },
    setReviewUrl: async () => { throw readOnlyDemoError("Review URL settings"); },
    setReviewAccess: async () => { throw readOnlyDemoError("Access settings"); },
    recordProjectOpened: async () => undefined,
    useProjectAddresses: () => ({ status: "ready" as const, data: [] }),
    useProjectAddressNotes: () => ({ status: "ready" as const, data: [] }),
    addProjectAddress: async () => [],
    removeProjectAddress: async () => [],
    useProjectAddressEntries: () => ({ status: "ready" as const, data: [] }),
    updateProjectAddress: async () => { throw readOnlyDemoError("Sites"); },
    useSites: (projectId) => useStoreQuery(projectId !== null, `sites:${projectId}`, () => null),
    siteReviewLink: async () => null,
    setOverageCap: async () => { throw readOnlyDemoError("Billing"); },

    uploadImage: (projectId, image) => store.uploadImage(projectId, image),
    createThread: async (thread) => {
      const threadId = store.createThread(thread);
      if (options.onThreadCreated !== undefined) {
        // Defer one macrotask so App.tsx finishes cancelComment() and select(threadId) first.
        setTimeout(() => options.onThreadCreated?.(threadId), 0);
      }
      return threadId;
    },
    reply: async (args) => store.reply(args),
    editMessage: async (args) => store.editMessage(args),
    toggleReaction: async (args) => store.toggleReaction(args),
    setStatus: async (args) => store.setStatus(args),
    remove: async (threadId) => store.remove(threadId),
    setTags: async (args) => store.setTags(args),
    reattach: async (args) => store.reattach(args),
    attachScreenshot: async (args) => store.attachScreenshot(args),
    markRead: async (args) => store.markRead(args),
    markUnread: async (threadId) => store.markUnread(threadId),
    threadPageKey: async (threadId) => threadId,
    exportThreads: async (projectId, threadIds) => store.exportThreads(projectId, threadIds),
    loadCapture: (threadId) => store.loadCapture(threadId),

    useTags: (projectId) => useStoreQuery(projectId !== null, `tags:${projectId}`, () => store.getTags(projectId!)),
    createTagGroup: async () => { throw readOnlyDemoError("Tag groups"); },
    renameTagGroup: async () => { throw readOnlyDemoError("Tag groups"); },
    deleteTagGroup: async () => { throw readOnlyDemoError("Tag groups"); },
    mergeTagGroups: async () => { throw readOnlyDemoError("Tag groups"); },
    setTagGroups: async () => { throw readOnlyDemoError("Tag groups"); },
    setPresetTags: async () => { throw readOnlyDemoError("Preset tags"); },
    search: async (args) => store.search(args),
    useAiSettings: () => ({ status: "loading" as const }),
    saveAiSettings: async () => { throw readOnlyDemoError("AI settings"); },
    testAiConnection: async () => { throw readOnlyDemoError("AI settings"); },
    usePersonalAiSettings: () => ({ status: "loading" as const }),
    savePersonalAiSettings: async () => { throw readOnlyDemoError("Your AI"); },
    testPersonalAiConnection: async () => { throw readOnlyDemoError("Your AI"); },
    removePersonalAiSettings: async () => { throw readOnlyDemoError("Your AI"); },
    usePersonalAiUsage: () => ({ status: "ready" as const, data: null }),
    listAiModels: async () => { throw readOnlyDemoError("AI settings"); },
    listPersonalAiModels: async () => { throw readOnlyDemoError("Your AI"); },
    useAiChoice: () => ({ status: "loading" as const }),

    // Provided for MentionInput @claude autocomplete; deployment.webhooks stays null so settings remain hidden.
    webhooks: {
      useAgents: (projectId) => useStoreQuery(projectId !== null, `agents:${projectId}`, () => store.getAgents(projectId!)),
      createAgent: async () => { throw readOnlyDemoError("Agent handles"); },
      updateAgent: async () => { throw readOnlyDemoError("Agent handles"); },
      deleteAgent: async () => { throw readOnlyDemoError("Agent handles"); },
      useWebhooks: () => ({ status: "ready" as const, data: [] }),
      useDeliveries: () => ({ status: "ready" as const, data: [] }),
      createWebhook: async () => { throw readOnlyDemoError("Webhooks"); },
      updateWebhook: async () => { throw readOnlyDemoError("Webhooks"); },
      rotateSecret: async () => { throw readOnlyDemoError("Webhooks"); },
      deleteWebhook: async () => { throw readOnlyDemoError("Webhooks"); },
      sendTest: async () => { throw readOnlyDemoError("Webhooks"); },
    },
  };
}
