import type { Anchor, ParticipantInfo, ProjectAgentInfo, Revision, Scope, ThreadStatus } from "../../packages/core/src/index.ts";

export const DEMO_SCHEMA_VERSION = 1;
export const DEMO_STORAGE_KEY = "critiqs:landing-demo:v1";
export const DEMO_PROJECT_ID = "demo-critiqs-landing";
export const DEMO_PROJECT_NAME = "Critiqs landing demo";
export const DEMO_REVIEWER_ID = "demo-you";
export const DEMO_DEFAULT_REVIEWER_NAME = "You";
export const DEMO_DEFAULT_PAGE_URL = "https://critiqs.app/";
export const DEMO_VERSION = "critiqs-0.7.0";

export const DEMO_PARTICIPANTS: readonly ParticipantInfo[] = [
  { _id: "demo-priya", name: "Priya", imageUrl: null },
  { _id: "demo-mei", name: "Mei", imageUrl: null },
  { _id: "demo-daniel", name: "Daniel", imageUrl: null },
];

export const DEMO_AGENT_CLAUDE: ProjectAgentInfo = {
  _id: "demo-agent-claude",
  handle: "claude",
  name: "Claude Code",
  createdAt: 1_760_000_000_000,
  updatedAt: 1_760_000_000_000,
};

export interface StoredReaction {
  emoji: string;
  userIds: string[];
}

export interface StoredMessage {
  _id: string;
  authorId: string;
  authorName: string;
  body: string;
  mentions: { _id: string; name: string; label: string }[];
  createdAt: number;
  editedAt: number | null;
  revision: Revision;
  via?: "agent";
  reactions: StoredReaction[];
}

export interface StoredThread {
  _id: string;
  status: ThreadStatus;
  anchor: Anchor;
  location: {
    screen: string;
    viewState: Record<string, string | number | boolean | null>;
    target: Anchor["target"];
    scope: Scope;
  } | null;
  tags: string[];
  capture:
    | { status: "captured"; blobKey?: string }
    | { status: "supplied"; failureReason: string; blobKey: string }
    | { status: "failed"; failureReason: string };
  createdAt: number;
  lastMessageAt: number;
  createdBy: string;
  statusChangedByName: string | null;
  statusChangedAt?: number;
  reattachment?: {
    location: NonNullable<StoredThread["location"]>;
    reattachedAt: number;
  };
  reattachedByName: string | null;
  messages: StoredMessage[];
}

export interface DemoReadState {
  lastReadAt: number;
  manualUnread: boolean;
}

export interface DemoNotificationSettings {
  mentionEmails: boolean;
  replyEmails: boolean;
  projectMuted: boolean;
}

export interface DemoPersistedState {
  version: typeof DEMO_SCHEMA_VERSION;
  dirty: boolean;
  reviewerName: string;
  nextId: number;
  threads: StoredThread[];
  readStates: Record<string, DemoReadState>;
  notifications: DemoNotificationSettings;
  agents: ProjectAgentInfo[];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function seedEvidence(pageUrl: string, capturedAt: number) {
  return {
    url: pageUrl,
    viewport: { width: 1280, height: 800 },
    marker: null,
    capturedAt,
    revision: DEMO_VERSION,
    userAgent: null,
    persona: null,
  };
}

export function createSeedState(pageUrl = DEMO_DEFAULT_PAGE_URL, now = Date.now()): DemoPersistedState {
  const t1 = now - 3 * HOUR;
  const t2 = now - 2 * HOUR;
  const t3 = now - 45 * MINUTE;
  const t4 = now - 5 * HOUR;

  const threads: StoredThread[] = [
    {
      _id: "demo-thread-1",
      status: "open",
      anchor: {
        screen: "/",
        viewState: {},
        target: {
          purposeId: "demo.hero-install",
          recordKey: null,
          clues: { tagName: "div", role: null, label: "$ npx critiqs init", path: "" },
        },
        scope: "shared",
        evidence: seedEvidence(pageUrl, t1),
      },
      location: null,
      tags: ["User feedback"],
      capture: { status: "captured" },
      createdAt: t1,
      lastMessageAt: t1 + 4 * MINUTE,
      createdBy: "demo-priya",
      statusChangedByName: null,
      reattachedByName: null,
      messages: [
        {
          _id: "demo-msg-1a",
          authorId: "demo-priya",
          authorName: "Priya",
          body: "This page is running Critiqs right now. Press C (or click Comment) and click any element to pin your own note. Everything you add stays only in your browser.",
          mentions: [],
          createdAt: t1,
          editedAt: null,
          revision: DEMO_VERSION,
          reactions: [],
        },
        {
          _id: "demo-msg-1b",
          authorId: "demo-daniel",
          authorName: "Daniel",
          body: "On a real staging or preview build, npx critiqs init sets this up across 11 framework packages (React, Vue, Svelte, Rails, Django, and more) or one script tag so the whole team sees threads live.",
          mentions: [],
          createdAt: t1 + 4 * MINUTE,
          editedAt: null,
          revision: DEMO_VERSION,
          reactions: [],
        },
      ],
    },
    {
      _id: "demo-thread-2",
      status: "open",
      anchor: {
        screen: "/",
        viewState: {},
        target: {
          purposeId: "demo.agent-handoff",
          recordKey: null,
          clues: { tagName: "li", role: null, label: "3 Build from the threads", path: "" },
        },
        scope: "shared",
        evidence: seedEvidence(pageUrl, t2),
      },
      location: null,
      tags: ["UX copy change"],
      capture: { status: "captured" },
      createdAt: t2,
      lastMessageAt: t2 + 12 * MINUTE,
      createdBy: "demo-mei",
      statusChangedByName: null,
      reattachedByName: null,
      messages: [
        {
          _id: "demo-msg-2a",
          authorId: "demo-mei",
          authorName: "Mei",
          body: "@claude can we make sure step 3 mentions outgoing @agent webhooks alongside npx critiqs mcp? #wording",
          mentions: [],
          createdAt: t2,
          editedAt: null,
          revision: DEMO_VERSION,
          reactions: [],
        },
        {
          _id: "demo-msg-2b",
          authorId: "demo-daniel",
          authorName: "Daniel",
          body: "Updated step 3 to include @agent webhooks and linked /docs/webhooks. Ready to verify on this build.",
          mentions: [],
          createdAt: t2 + 7 * MINUTE,
          editedAt: null,
          revision: DEMO_VERSION,
          via: "agent",
          reactions: [{ emoji: "✅", userIds: ["demo-mei"] }],
        },
        {
          _id: "demo-msg-2c",
          authorId: "demo-mei",
          authorName: "Mei",
          body: "Looks good. Tip if you're testing this demo: click Export in the sidebar to see the exact Markdown and JSON a coding agent reads.",
          mentions: [],
          createdAt: t2 + 12 * MINUTE,
          editedAt: null,
          revision: DEMO_VERSION,
          reactions: [],
        },
      ],
    },
    {
      _id: "demo-thread-3",
      status: "open",
      anchor: {
        screen: "/",
        viewState: {},
        target: {
          purposeId: "demo.mockup-mode",
          recordKey: null,
          clues: { tagName: "div", role: null, label: "Try a change on the page before anyone builds it", path: "" },
        },
        scope: "shared",
        evidence: seedEvidence(pageUrl, t3),
      },
      location: null,
      tags: ["Design change request"],
      capture: { status: "captured" },
      createdAt: t3,
      lastMessageAt: t3 + 5 * MINUTE,
      createdBy: "demo-mei",
      statusChangedByName: null,
      reattachedByName: null,
      messages: [
        {
          _id: "demo-msg-3a",
          authorId: "demo-mei",
          authorName: "Mei",
          body: "Mockup mode freezes a static copy of the page so designers can test spacing or copy changes without touching app code. Holding O (Hold to compare) flashes the live page underneath. #design",
          mentions: [],
          createdAt: t3,
          editedAt: null,
          revision: DEMO_VERSION,
          reactions: [],
        },
        {
          _id: "demo-msg-3b",
          authorId: "demo-priya",
          authorName: "Priya",
          body: "Worth noting: Mockup mode uses your team's own AI provider key today (OpenAI, Anthropic, Gemini, OpenRouter, or Vercel AI Gateway). Plain commenting and threads never need AI.",
          mentions: [],
          createdAt: t3 + 5 * MINUTE,
          editedAt: null,
          revision: DEMO_VERSION,
          reactions: [],
        },
      ],
    },
    {
      _id: "demo-thread-4",
      status: "resolved",
      anchor: {
        screen: "/",
        viewState: {},
        target: {
          purposeId: "demo.self-hosted",
          recordKey: null,
          clues: { tagName: "article", role: null, label: "Self-hosted $0 MIT license", path: "" },
        },
        scope: "shared",
        evidence: seedEvidence(pageUrl, t4),
      },
      location: null,
      tags: ["User feedback"],
      capture: { status: "captured" },
      createdAt: t4,
      lastMessageAt: t4 + 15 * MINUTE,
      createdBy: "demo-daniel",
      statusChangedByName: "Priya",
      statusChangedAt: t4 + 20 * MINUTE,
      reattachedByName: null,
      messages: [
        {
          _id: "demo-msg-4a",
          authorId: "demo-daniel",
          authorName: "Daniel",
          body: "Let's list SQLite and Postgres alongside Convex here now that npx critiqs init --self-hosted is live in 0.7.0.",
          mentions: [],
          createdAt: t4,
          editedAt: null,
          revision: DEMO_VERSION,
          reactions: [],
        },
        {
          _id: "demo-msg-4b",
          authorId: "demo-priya",
          authorName: "Priya",
          body: "Updated. Also confirmed that leaving the project ID unset in production (requireProjectId) adds nothing to the page and makes zero network requests.",
          mentions: [],
          createdAt: t4 + 15 * MINUTE,
          editedAt: null,
          revision: DEMO_VERSION,
          reactions: [{ emoji: "👍", userIds: ["demo-daniel"] }],
        },
      ],
    },
  ];

  return {
    version: DEMO_SCHEMA_VERSION,
    dirty: false,
    reviewerName: DEMO_DEFAULT_REVIEWER_NAME,
    nextId: 100,
    threads,
    readStates: {},
    notifications: { mentionEmails: false, replyEmails: false, projectMuted: false },
    agents: [DEMO_AGENT_CLAUDE],
  };
}
