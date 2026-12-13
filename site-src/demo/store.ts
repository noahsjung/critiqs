import {
  cleanTagLabel,
  DEFAULT_TAGS,
  type ExportData,
  type ExportedThread,
  extractAgentMentions,
  hashtagLabels,
  isUnread,
  type NewMention,
  type NewThread,
  type NotificationSettings,
  type ParticipantInfo,
  type ProjectAgentInfo,
  type ProjectInfo,
  type ProjectTags,
  REACTIONS,
  type Revision,
  type SearchResponse,
  type SearchResult,
  type SearchScope,
  tagKey,
  type TagInfo,
  type TargetLocation,
  type ThreadDetail,
  type ThreadSummary,
  uniqueTags,
} from "../../packages/core/src/index.ts";
import { CritiqsRequestError } from "../../packages/react/src/transport.ts";
import type { Reviewer } from "../../packages/react/src/session.ts";
import {
  createSeedState,
  DEMO_DEFAULT_PAGE_URL,
  DEMO_DEFAULT_REVIEWER_NAME,
  DEMO_PARTICIPANTS,
  DEMO_PROJECT_ID,
  DEMO_PROJECT_NAME,
  DEMO_REVIEWER_ID,
  DEMO_SCHEMA_VERSION,
  DEMO_STORAGE_KEY,
  type DemoPersistedState,
  type StoredMessage,
  type StoredThread,
} from "./seed.ts";

export interface DemoBlobStore {
  put(key: string, blob: Blob): Promise<void>;
  get(key: string): Promise<Blob | null>;
  clear(): Promise<void>;
}

const IDB_NAME = "critiqs-landing-demo-blobs-v1";
const IDB_STORE = "blobs";

export function createBrowserBlobStore(): DemoBlobStore {
  const memory = new Map<string, Blob>();
  let dbPromise: Promise<IDBDatabase | null> | null = null;

  const openDb = (): Promise<IDBDatabase | null> => {
    if (dbPromise !== null) return dbPromise;
    if (typeof indexedDB === "undefined") {
      dbPromise = Promise.resolve(null);
      return dbPromise;
    }
    dbPromise = new Promise((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(IDB_STORE)) req.result.createObjectStore(IDB_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return dbPromise;
  };

  return {
    async put(key, blob) {
      memory.set(key, blob);
      const db = await openDb();
      if (db === null) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, "readwrite");
          tx.objectStore(IDB_STORE).put(blob, key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    },
    async get(key) {
      const cached = memory.get(key);
      if (cached !== undefined) return cached;
      const db = await openDb();
      if (db === null) return null;
      return await new Promise<Blob | null>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, "readonly");
          const req = tx.objectStore(IDB_STORE).get(key);
          req.onsuccess = () => resolve(req.result instanceof Blob ? req.result : null);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    },
    async clear() {
      memory.clear();
      const db = await openDb();
      if (db === null) return;
      await new Promise<void>((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, "readwrite");
          tx.objectStore(IDB_STORE).clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
        } catch {
          resolve();
        }
      });
    },
  };
}

export function createMemoryBlobStore(): DemoBlobStore {
  const memory = new Map<string, Blob>();
  return {
    async put(key, blob) {
      memory.set(key, blob);
    },
    async get(key) {
      return memory.get(key) ?? null;
    },
    async clear() {
      memory.clear();
    },
  };
}

function isValidPersistedState(value: unknown): value is DemoPersistedState {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<DemoPersistedState>;
  return (
    candidate.version === DEMO_SCHEMA_VERSION &&
    typeof candidate.dirty === "boolean" &&
    typeof candidate.reviewerName === "string" &&
    candidate.reviewerName.trim() !== "" &&
    typeof candidate.nextId === "number" &&
    Number.isFinite(candidate.nextId) &&
    Array.isArray(candidate.threads) &&
    typeof candidate.readStates === "object" &&
    candidate.readStates !== null &&
    typeof candidate.notifications === "object" &&
    candidate.notifications !== null &&
    Array.isArray(candidate.agents)
  );
}

function textTagsOf(messages: readonly StoredMessage[]): string[] {
  const found: string[] = [];
  for (const message of messages) {
    found.push(...hashtagLabels(message.body));
  }
  return uniqueTags(found);
}

function allTagsOf(thread: StoredThread): { tags: string[]; textTags: string[] } {
  const textTags = textTagsOf(thread.messages);
  const tags = uniqueTags([...thread.tags, ...textTags]);
  return { tags, textTags };
}

function mentionsOf(mentions: NewMention[], knownParticipants: readonly ParticipantInfo[], reviewer: Reviewer): StoredMessage["mentions"] {
  const byId = new Map<string, ParticipantInfo>([
    ...knownParticipants.map((p) => [p._id, p] as const),
    [reviewer.id, { _id: reviewer.id, name: reviewer.name, imageUrl: null }],
  ]);
  return mentions.map((mention) => ({
    _id: mention.userId,
    name: byId.get(mention.userId)?.name ?? mention.label,
    label: mention.label,
  }));
}

function excerptAround(body: string, needle: string): string {
  const single = body.replace(/\s+/g, " ").trim();
  if (needle === "") return single.slice(0, 80);
  const idx = single.toLowerCase().indexOf(needle.toLowerCase());
  if (idx === -1) return single.slice(0, 80);
  const start = Math.max(0, idx - 24);
  const end = Math.min(single.length, idx + needle.length + 36);
  return `${start > 0 ? "…" : ""}${single.slice(start, end)}${end < single.length ? "…" : ""}`;
}

/**
 * Pure browser-local state store for the Critiqs landing page interactive demo.
 * Never performs network requests; persists strictly in browser storage.
 */
export class DemoStore {
  private readonly storage: Storage | null;
  private readonly blobs: DemoBlobStore;
  private readonly pageUrl: string;
  private readonly now: () => number;
  private readonly listeners = new Set<() => void>();
  private state: DemoPersistedState;
  private version = 0;

  constructor(options: {
    storage?: Storage | null;
    blobs?: DemoBlobStore;
    pageUrl?: string;
    now?: () => number;
  } = {}) {
    this.storage = options.storage !== undefined ? options.storage : typeof window !== "undefined" ? window.localStorage : null;
    this.blobs = options.blobs ?? createMemoryBlobStore();
    this.pageUrl = options.pageUrl ?? DEMO_DEFAULT_PAGE_URL;
    this.now = options.now ?? (() => Date.now());
    this.state = this.load();

    if (typeof window !== "undefined" && this.storage === window.localStorage) {
      window.addEventListener("storage", (event) => {
        if (event.key !== DEMO_STORAGE_KEY && event.key !== null) return;
        this.state = this.load();
        this.notify();
      });
    }
  }

  private load(): DemoPersistedState {
    try {
      const raw = this.storage?.getItem(DEMO_STORAGE_KEY) ?? null;
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw);
        if (isValidPersistedState(parsed)) return parsed;
      }
    } catch {
      // Fall back cleanly when storage is inaccessible or contains invalid JSON.
    }
    return createSeedState(this.pageUrl, this.now());
  }

  private save() {
    try {
      this.storage?.setItem(DEMO_STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Ignore quota/private-mode storage errors; in-memory state stays intact.
    }
  }

  private notify() {
    this.version++;
    for (const listener of this.listeners) listener();
  }

  private commit(mutate: (draft: DemoPersistedState) => void) {
    mutate(this.state);
    this.save();
    this.notify();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = () => this.version;

  isDirty = () => this.state.dirty;

  getReviewer(): Reviewer {
    return {
      id: DEMO_REVIEWER_ID,
      name: this.state.reviewerName,
      email: "Local browser demo · stays on this device",
      pictureUrl: null,
    };
  }

  setReviewerName(rawName: string): string {
    const cleaned = rawName.trim().replace(/\s+/g, " ");
    if (cleaned.length < 1 || cleaned.length > 60) {
      throw new CritiqsRequestError("invalid", "Use a name of 1 to 60 characters.");
    }
    this.commit((draft) => {
      const previousName = draft.reviewerName;
      draft.reviewerName = cleaned;
      if (cleaned !== DEMO_DEFAULT_REVIEWER_NAME) draft.dirty = true;
      for (const thread of draft.threads) {
        for (const msg of thread.messages) {
          if (msg.authorId === DEMO_REVIEWER_ID) msg.authorName = cleaned;
        }
        if (thread.statusChangedByName === previousName) thread.statusChangedByName = cleaned;
        if (thread.reattachedByName === previousName) thread.reattachedByName = cleaned;
      }
    });
    return cleaned;
  }

  getProject(projectId: string): ProjectInfo {
    if (projectId !== DEMO_PROJECT_ID) {
      throw new CritiqsRequestError("not-found", "Project not found.");
    }
    return {
      _id: DEMO_PROJECT_ID,
      name: DEMO_PROJECT_NAME,
      tags: [...DEFAULT_TAGS],
      createdAt: 1_760_000_000_000,
      reviewUrl: this.pageUrl,
      isOwner: false,
      reviewAccess: "anyone",
    };
  }

  getAgents(projectId: string): ProjectAgentInfo[] {
    if (projectId !== DEMO_PROJECT_ID) return [];
    return [...this.state.agents];
  }

  getParticipants(projectId: string, query: string): ParticipantInfo[] {
    if (projectId !== DEMO_PROJECT_ID) return [];
    const needle = query.trim().toLowerCase();
    const all = [...DEMO_PARTICIPANTS];
    if (needle === "") return all;
    return all.filter((person) => person.name.toLowerCase().includes(needle));
  }

  getTags(projectId: string): ProjectTags {
    if (projectId !== DEMO_PROJECT_ID) {
      return { tags: [], groups: [], canOrganize: false };
    }
    const presetKeys = new Set(DEFAULT_TAGS.map((label) => tagKey(label)));
    const infoByKey = new Map<string, TagInfo>();
    for (const label of DEFAULT_TAGS) {
      infoByKey.set(tagKey(label), {
        key: tagKey(label),
        label,
        preset: true,
        lastUsedAt: null,
        groupIds: [],
        grouping: "none",
      });
    }
    for (const thread of this.state.threads) {
      if (thread.status === "deleted") continue;
      const { tags } = allTagsOf(thread);
      for (const label of tags) {
        const key = tagKey(label);
        const existing = infoByKey.get(key);
        if (existing === undefined) {
          infoByKey.set(key, {
            key,
            label,
            preset: presetKeys.has(key),
            lastUsedAt: thread.lastMessageAt,
            groupIds: [],
            grouping: "none",
          });
        } else {
          existing.lastUsedAt = existing.lastUsedAt === null ? thread.lastMessageAt : Math.max(existing.lastUsedAt, thread.lastMessageAt);
        }
      }
    }
    const tags = [...infoByKey.values()].sort((a, b) => {
      if (a.lastUsedAt !== null && b.lastUsedAt !== null) return b.lastUsedAt - a.lastUsedAt;
      if (a.lastUsedAt !== null) return -1;
      if (b.lastUsedAt !== null) return 1;
      return a.label.localeCompare(b.label);
    });
    return { tags, groups: [], canOrganize: false };
  }

  getThreads(projectId: string): ThreadSummary[] {
    if (projectId !== DEMO_PROJECT_ID) return [];
    return this.state.threads
      .filter((thread) => thread.status !== "deleted")
      .map((thread) => {
        const first = thread.messages[0] ?? null;
        const { tags, textTags } = allTagsOf(thread);
        const read = this.state.readStates[thread._id] ?? null;
        return {
          _id: thread._id,
          status: thread.status === "resolved" ? "resolved" : "open",
          anchor: thread.anchor,
          location: thread.location,
          tags,
          textTags,
          createdAt: thread.createdAt,
          lastMessageAt: thread.lastMessageAt,
          messageCount: thread.messages.length,
          unread: isUnread(thread.lastMessageAt, read),
          preview:
            first === null
              ? null
              : {
                  body: first.body,
                  authorName: first.authorName,
                  authorImageUrl: null,
                },
        };
      });
  }

  getThread(threadId: string): ThreadDetail {
    const thread = this.state.threads.find((item) => item._id === threadId);
    if (thread === undefined) {
      throw new CritiqsRequestError("not-found", "This comment does not exist.");
    }
    if (thread.status === "deleted") {
      throw new CritiqsRequestError("unavailable", "This thread was deleted.");
    }
    const { tags, textTags } = allTagsOf(thread);
    const readState = this.state.readStates[thread._id] ?? null;
    const capture =
      thread.capture.status === "captured"
        ? { status: "captured" as const }
        : thread.capture.status === "supplied"
          ? { status: "supplied" as const, failureReason: thread.capture.failureReason }
          : { status: "failed" as const, failureReason: thread.capture.failureReason };

    return {
      _id: thread._id,
      projectId: DEMO_PROJECT_ID,
      status: thread.status === "resolved" ? "resolved" : "open",
      anchor: thread.anchor,
      tags,
      textTags,
      capture,
      createdAt: thread.createdAt,
      lastMessageAt: thread.lastMessageAt,
      messageCount: thread.messages.length,
      statusChangedByName: thread.statusChangedByName,
      ...(thread.statusChangedAt === undefined ? {} : { statusChangedAt: thread.statusChangedAt }),
      ...(thread.reattachment === undefined ? {} : { reattachment: thread.reattachment }),
      reattachedByName: thread.reattachedByName,
      readState,
      canDelete: thread.createdBy === DEMO_REVIEWER_ID,
      messages: thread.messages.map((message) => ({
        _id: message._id,
        body: message.body,
        mentions: message.mentions,
        agentMentions: extractAgentMentions(message.body, this.state.agents, message.mentions),
        createdAt: message.createdAt,
        editedAt: message.editedAt,
        revision: message.revision,
        author: { name: message.authorName, imageUrl: null },
        authorId: message.authorId,
        ...(message.via === undefined ? {} : { via: message.via }),
        isMine: message.authorId === DEMO_REVIEWER_ID,
        reactions: message.reactions
          .filter((reaction) => reaction.userIds.length > 0)
          .map((reaction) => ({
            emoji: reaction.emoji,
            count: reaction.userIds.length,
            mine: reaction.userIds.includes(DEMO_REVIEWER_ID),
          })),
      })),
    };
  }

  async uploadImage(projectId: string, image: Blob): Promise<string> {
    if (projectId !== DEMO_PROJECT_ID) {
      throw new CritiqsRequestError("not-found", "Project not found.");
    }
    const key = `demo-blob-${++this.state.nextId}-${this.now()}`;
    this.save();
    await this.blobs.put(key, image);
    return key;
  }

  async loadCapture(threadId: string): Promise<Blob | null> {
    const thread = this.state.threads.find((item) => item._id === threadId);
    if (thread === undefined || thread.status === "deleted") return null;
    if (thread.capture.status === "failed" || thread.capture.blobKey === undefined) return null;
    return await this.blobs.get(thread.capture.blobKey);
  }

  createThread(input: NewThread): string {
    if (input.projectId !== DEMO_PROJECT_ID) {
      throw new CritiqsRequestError("not-found", "Project not found.");
    }
    const body = input.body.trim();
    if (body === "") {
      throw new CritiqsRequestError("invalid", "Write a comment before posting.");
    }
    const timestamp = this.now();
    const reviewer = this.getReviewer();
    const threadId = `demo-thread-${++this.state.nextId}`;
    const messageId = `demo-msg-${++this.state.nextId}`;
    const explicitTags = uniqueTags(input.tags.map(cleanTagLabel).filter((tag): tag is string => tag !== null));
    this.commit((draft) => {
      draft.dirty = true;
      draft.threads.push({
        _id: threadId,
        status: "open",
        anchor: input.anchor,
        location: null,
        tags: explicitTags,
        capture:
          input.capture.status === "captured"
            ? { status: "captured", blobKey: input.capture.fileId }
            : { status: "failed", failureReason: input.capture.failureReason },
        createdAt: timestamp,
        lastMessageAt: timestamp,
        createdBy: reviewer.id,
        statusChangedByName: null,
        reattachedByName: null,
        messages: [
          {
            _id: messageId,
            authorId: reviewer.id,
            authorName: reviewer.name,
            body,
            mentions: mentionsOf(input.mentions, DEMO_PARTICIPANTS, reviewer),
            createdAt: timestamp,
            editedAt: null,
            revision: input.anchor.evidence.revision,
            reactions: [],
          },
        ],
      });
      draft.readStates[threadId] = { lastReadAt: timestamp, manualUnread: false };
    });
    return threadId;
  }

  reply(args: { threadId: string; body: string; revision: Revision; mentions: NewMention[] }): string {
    const body = args.body.trim();
    if (body === "") {
      throw new CritiqsRequestError("invalid", "Write a reply before sending.");
    }
    const timestamp = this.now();
    const reviewer = this.getReviewer();
    const messageId = `demo-msg-${++this.state.nextId}`;
    this.commit((draft) => {
      const thread = draft.threads.find((item) => item._id === args.threadId && item.status !== "deleted");
      if (thread === undefined) {
        throw new CritiqsRequestError("not-found", "This thread no longer exists.");
      }
      draft.dirty = true;
      thread.messages.push({
        _id: messageId,
        authorId: reviewer.id,
        authorName: reviewer.name,
        body,
        mentions: mentionsOf(args.mentions, DEMO_PARTICIPANTS, reviewer),
        createdAt: timestamp,
        editedAt: null,
        revision: args.revision,
        reactions: [],
      });
      thread.lastMessageAt = timestamp;
      draft.readStates[thread._id] = { lastReadAt: timestamp, manualUnread: false };
    });
    return messageId;
  }

  editMessage(args: { messageId: string; body: string; mentions: NewMention[] }): void {
    const body = args.body.trim();
    if (body === "") {
      throw new CritiqsRequestError("invalid", "Message text can't be empty.");
    }
    const timestamp = this.now();
    const reviewer = this.getReviewer();
    this.commit((draft) => {
      for (const thread of draft.threads) {
        if (thread.status === "deleted") continue;
        const message = thread.messages.find((item) => item._id === args.messageId);
        if (message === undefined) continue;
        if (message.authorId !== DEMO_REVIEWER_ID) {
          throw new CritiqsRequestError("forbidden", "You can edit only your own demo comments.");
        }
        draft.dirty = true;
        message.body = body;
        message.mentions = mentionsOf(args.mentions, DEMO_PARTICIPANTS, reviewer);
        message.editedAt = timestamp;
        return;
      }
      throw new CritiqsRequestError("not-found", "Message not found.");
    });
  }

  toggleReaction(args: { messageId: string; emoji: string }): void {
    if (!REACTIONS.includes(args.emoji as (typeof REACTIONS)[number])) {
      throw new CritiqsRequestError("invalid", "Unsupported reaction.");
    }
    this.commit((draft) => {
      for (const thread of draft.threads) {
        if (thread.status === "deleted") continue;
        const message = thread.messages.find((item) => item._id === args.messageId);
        if (message === undefined) continue;
        draft.dirty = true;
        const existing = message.reactions.find((item) => item.emoji === args.emoji);
        if (existing === undefined) {
          message.reactions.push({ emoji: args.emoji, userIds: [DEMO_REVIEWER_ID] });
        } else if (existing.userIds.includes(DEMO_REVIEWER_ID)) {
          existing.userIds = existing.userIds.filter((id) => id !== DEMO_REVIEWER_ID);
        } else {
          existing.userIds.push(DEMO_REVIEWER_ID);
        }
        return;
      }
      throw new CritiqsRequestError("not-found", "Message not found.");
    });
  }

  setStatus(args: { threadId: string; status: "open" | "resolved" }): void {
    const timestamp = this.now();
    const reviewerName = this.state.reviewerName;
    this.commit((draft) => {
      const thread = draft.threads.find((item) => item._id === args.threadId && item.status !== "deleted");
      if (thread === undefined) {
        throw new CritiqsRequestError("not-found", "Thread not found.");
      }
      draft.dirty = true;
      thread.status = args.status;
      thread.statusChangedByName = reviewerName;
      thread.statusChangedAt = timestamp;
    });
  }

  remove(threadId: string): void {
    this.commit((draft) => {
      const thread = draft.threads.find((item) => item._id === threadId && item.status !== "deleted");
      if (thread === undefined) {
        throw new CritiqsRequestError("not-found", "Thread not found.");
      }
      if (thread.createdBy !== DEMO_REVIEWER_ID) {
        throw new CritiqsRequestError("forbidden", "Sample threads can be resolved, or use Reset demo.");
      }
      draft.dirty = true;
      thread.status = "deleted";
    });
  }

  setTags(args: { threadId: string; tags: string[] }): void {
    const cleaned = uniqueTags(args.tags.map(cleanTagLabel).filter((tag): tag is string => tag !== null));
    this.commit((draft) => {
      const thread = draft.threads.find((item) => item._id === args.threadId && item.status !== "deleted");
      if (thread === undefined) {
        throw new CritiqsRequestError("not-found", "Thread not found.");
      }
      draft.dirty = true;
      thread.tags = cleaned;
    });
  }

  reattach(args: { threadId: string; location: TargetLocation }): void {
    const timestamp = this.now();
    const reviewerName = this.state.reviewerName;
    this.commit((draft) => {
      const thread = draft.threads.find((item) => item._id === args.threadId && item.status !== "deleted");
      if (thread === undefined) {
        throw new CritiqsRequestError("not-found", "Thread not found.");
      }
      draft.dirty = true;
      thread.location = args.location;
      thread.reattachment = { location: args.location, reattachedAt: timestamp };
      thread.reattachedByName = reviewerName;
    });
  }

  attachScreenshot(args: { threadId: string; fileId: string }): void {
    this.commit((draft) => {
      const thread = draft.threads.find((item) => item._id === args.threadId && item.status !== "deleted");
      if (thread === undefined) {
        throw new CritiqsRequestError("not-found", "Thread not found.");
      }
      draft.dirty = true;
      thread.capture = {
        status: "supplied",
        failureReason: thread.capture.status === "failed" ? thread.capture.failureReason : "",
        blobKey: args.fileId,
      };
    });
  }

  markRead(args: { threadId: string; seenThrough: number }): void {
    const current = this.state.readStates[args.threadId];
    if (current !== undefined && !current.manualUnread && current.lastReadAt >= args.seenThrough) return;
    this.commit((draft) => {
      const previous = draft.readStates[args.threadId]?.lastReadAt ?? 0;
      draft.readStates[args.threadId] = {
        lastReadAt: Math.max(previous, args.seenThrough),
        manualUnread: false,
      };
    });
  }

  markUnread(threadId: string): void {
    this.commit((draft) => {
      const previous = draft.readStates[threadId]?.lastReadAt ?? 0;
      draft.readStates[threadId] = {
        lastReadAt: previous,
        manualUnread: true,
      };
    });
  }

  getNotificationSettings(projectId: string): NotificationSettings {
    if (projectId !== DEMO_PROJECT_ID) {
      throw new CritiqsRequestError("not-found", "Project not found.");
    }
    return { ...this.state.notifications };
  }

  setNotificationSettings(args: { projectId: string; mentionEmails?: boolean; replyEmails?: boolean; projectMuted?: boolean }): void {
    if (args.projectId !== DEMO_PROJECT_ID) {
      throw new CritiqsRequestError("not-found", "Project not found.");
    }
    this.commit((draft) => {
      if (args.mentionEmails !== undefined) draft.notifications.mentionEmails = args.mentionEmails;
      if (args.replyEmails !== undefined) draft.notifications.replyEmails = args.replyEmails;
      if (args.projectMuted !== undefined) draft.notifications.projectMuted = args.projectMuted;
    });
  }

  search(args: { projectId: string; question: string; scope: SearchScope }): SearchResponse {
    if (args.projectId !== DEMO_PROJECT_ID) {
      throw new CritiqsRequestError("not-found", "Project not found.");
    }
    const rawTokens = args.question.trim().split(/\s+/).filter(Boolean);
    const wantedTags: string[] = [];
    const terms: string[] = [];
    for (const token of rawTokens) {
      if (token.startsWith("#") && token.length > 1) wantedTags.push(tagKey(token));
      else terms.push(token.toLowerCase());
    }

    const results: SearchResult[] = [];
    for (const thread of this.state.threads) {
      if (thread.status === "deleted") continue;
      if (args.scope.status !== "all" && thread.status !== args.scope.status) continue;
      const screen = (thread.location ?? thread.anchor).screen;
      if (args.scope.screen !== null && screen !== args.scope.screen) continue;
      const { tags } = allTagsOf(thread);
      const threadTagKeys = new Set(tags.map(tagKey));
      if (wantedTags.length > 0 && !wantedTags.every((t) => threadTagKeys.has(t))) continue;

      const matches: { messageId: string; excerpt: string }[] = [];
      for (const message of thread.messages) {
        const hay = `${message.authorName} ${message.body}`.toLowerCase();
        if (terms.length === 0 || terms.every((term) => hay.includes(term))) {
          matches.push({ messageId: message._id, excerpt: terms.length === 0 ? "" : excerptAround(message.body, terms[0]!) });
        }
      }
      const tagsMatch = terms.some((term) => tags.some((tag) => tag.toLowerCase().includes(term)));
      if (terms.length > 0 && matches.length === 0 && !tagsMatch) continue;

      const first = thread.messages[0] ?? null;
      results.push({
        threadId: thread._id,
        status: thread.status === "resolved" ? "resolved" : "open",
        screen,
        tags,
        lastMessageAt: thread.lastMessageAt,
        messageCount: thread.messages.length,
        preview: first === null ? null : { body: first.body, authorName: first.authorName },
        matches,
      });
    }
    results.sort((a, b) => b.lastMessageAt - a.lastMessageAt);
    return {
      mode: "basic",
      notice: "Local demo runs word and #tag search in your browser.",
      query: {
        terms,
        tags: wantedTags,
        groupIds: [],
        status: args.scope.status,
        screen: args.scope.screen,
        since: null,
        until: null,
      },
      results,
      truncated: false,
      insights: [],
      insightNotice: null,
    };
  }

  exportThreads(projectId: string, threadIds: string[]): ExportData {
    if (projectId !== DEMO_PROJECT_ID) {
      throw new CritiqsRequestError("not-found", "Project not found.");
    }
    const wanted = new Set(threadIds);
    const threads: ExportedThread[] = this.state.threads
      .filter((thread) => thread.status !== "deleted" && wanted.has(thread._id))
      .map((thread) => {
        const { tags } = allTagsOf(thread);
        return {
          _id: thread._id,
          status: thread.status === "resolved" ? "resolved" : "open",
          tags,
          anchor: thread.anchor,
          location: thread.location,
          hasCapture: thread.capture.status !== "failed" && thread.capture.blobKey !== undefined,
          messages: thread.messages.map((message) => ({
            _id: message._id,
            author: message.authorName,
            authorId: message.authorId,
            ...(message.via === undefined ? {} : { via: message.via }),
            body: message.body,
            createdAt: message.createdAt,
            editedAt: message.editedAt,
            revision: message.revision,
          })),
        };
      });
    return { projectName: DEMO_PROJECT_NAME, threads };
  }

  async reset(): Promise<void> {
    this.state = createSeedState(this.pageUrl, this.now());
    this.save();
    await this.blobs.clear();
    this.notify();
  }
}
