import { afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ConvexReactClient } from "convex/react";
import { getFunctionName } from "convex/server";
import type { Page, ReactionRow, ThreadDetail, ThreadDetailPage, ThreadSummary } from "@critiqs/core";
import type { TokenSession } from "../src/session.ts";
import type { QueryState } from "../src/transport.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Controlled stand-in for convex/react's useQueries so tests can drive exact page object
// references, boundary updates, project switches, and errors without a live Convex server.
let queryHandler: (requests: Record<string, { query: unknown; args: Record<string, unknown> }>) => Record<string, unknown> = () => ({});

const realConvexReact = await import("convex/react");
mock.module("convex/react", () => ({
  ...realConvexReact,
  useQueries: (requests: Record<string, { query: unknown; args: Record<string, unknown> }>) => queryHandler(requests),
}));

const { convexTransport } = await import("../src/convex/transport.tsx");

let root: Root | null = null;
let container: HTMLElement | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  container?.remove();
  container = null;
  queryHandler = () => ({});
});

function makeTransport() {
  const client = { mutation: async () => undefined, query: async () => undefined, action: async () => undefined } as unknown as ConvexReactClient;
  const deployment = {
    backendUrl: "https://backend.convex.cloud",
    siteUrl: "https://backend.convex.site",
    signInUrl: "https://auth.example",
    transport: "convex" as const,
    signIn: null,
  };
  const session: TokenSession = {
    subscribe: () => () => {},
    getSnapshot: () => ({ reviewer: null }),
    fetchAccessToken: async () => null,
    signIn: async () => {},
    signOut: async () => {},
    setDisplayName: async () => true,
  };
  return convexTransport(client, deployment, session);
}

function makeSummary(id: string): ThreadSummary {
  return {
    _id: id,
    status: "open",
    anchor: {
      screen: "/home",
      viewState: {},
      scope: "shared",
      target: { purposeId: id, recordKey: null, clues: { tagName: "button", role: null, label: id, path: "" } },
      evidence: {
        url: "https://app.example/home",
        viewport: { width: 1280, height: 800 },
        marker: null,
        capturedAt: 1,
        revision: null,
        userAgent: null,
        persona: null,
      },
    },
    location: null,
    tags: [],
    createdAt: 1,
    lastMessageAt: 1,
    messageCount: 1,
    unread: false,
    preview: { body: id, authorName: "Dana", authorImageUrl: null },
  };
}

test("useThreads preserves flattened summaries identity across unrelated UI re-renders and handles boundary shifts, project switches, and errors", async () => {
  const transport = makeTransport();
  const page0A: Page<ThreadSummary> = { page: [makeSummary("t1")], continueCursor: "c1", isDone: false };
  const page1A: Page<ThreadSummary> = { page: [makeSummary("t2")], continueCursor: "", isDone: true };
  const page0B: Page<ThreadSummary> = { page: [makeSummary("b1")], continueCursor: "", isDone: true };

  let currentPages: Record<string, Page<ThreadSummary> | Error | undefined> = { "0": page0A, "1": page1A };
  queryHandler = (requests) => {
    const out: Record<string, unknown> = {};
    for (const [key, req] of Object.entries(requests)) {
      const projectId = req.args.projectId as string;
      const cursor = (req.args.paginationOpts as { cursor: string | null }).cursor;
      if (projectId === "proj-a") {
        out[key] = cursor === null ? currentPages["0"] : cursor === "c1" ? currentPages["1"] : currentPages[cursor];
      } else if (projectId === "proj-b") {
        out[key] = cursor === null ? page0B : undefined;
      }
    }
    return out;
  };

  const seen: QueryState<ThreadSummary[]>[] = [];
  function Probe({ projectId, tick }: { projectId: string | null; tick: number }) {
    void tick;
    seen.push(transport.useThreads(projectId));
    return null;
  }

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => root!.render(<Probe projectId="proj-a" tick={0} />));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  const firstReady = seen.at(-1)!;
  expect(firstReady.status).toBe("ready");
  expect(firstReady.status === "ready" ? firstReady.data.map((t) => t._id) : []).toEqual(["t1", "t2"]);

  // Unrelated re-render: exact same QueryState and summaries array identity.
  await act(async () => root!.render(<Probe projectId="proj-a" tick={1} />));
  const afterRerender = seen.at(-1)!;
  expect(afterRerender).toBe(firstReady);
  expect(afterRerender.status === "ready" && firstReady.status === "ready" && afterRerender.data === firstReady.data).toBe(true);

  // Live boundary shift (page 0 cursor changes from "c1" to "c2", replacement page "c2" still loading):
  // keeps last complete result for the same project and rejects the stale "c1" tail.
  const shiftedPage0: Page<ThreadSummary> = { page: [makeSummary("t0")], continueCursor: "c2", isDone: false };
  currentPages = { "0": shiftedPage0, "1": page1A, c2: undefined };
  await act(async () => root!.render(<Probe projectId="proj-a" tick={2} />));
  const whileShifting = seen.at(-1)!;
  expect(whileShifting).toBe(firstReady);

  // Replacement page finishes loading -> updates to the new complete result.
  const replacementPage1: Page<ThreadSummary> = { page: [makeSummary("t2-new")], continueCursor: "", isDone: true };
  currentPages = { "0": shiftedPage0, c2: replacementPage1 };
  await act(async () => root!.render(<Probe projectId="proj-a" tick={3} />));
  const afterReplacement = seen.at(-1)!;
  expect(afterReplacement.status).toBe("ready");
  expect(afterReplacement.status === "ready" ? afterReplacement.data.map((t) => t._id) : []).toEqual(["t0", "t2-new"]);

  // Switching projects never reuses the previous project's summaries.
  await act(async () => root!.render(<Probe projectId="proj-b" tick={4} />));
  const switched = seen.at(-1)!;
  expect(switched.status).toBe("ready");
  expect(switched.status === "ready" ? switched.data.map((t) => t._id) : []).toEqual(["b1"]);

  // Errors surface immediately instead of returning a partial or stale success.
  currentPages = { "0": new Error("Backend unavailable") };
  await act(async () => root!.render(<Probe projectId="proj-a" tick={5} />));
  expect(seen.at(-1)!.status).toBe("error");
});

test("useThread aggregates reactions in first-seen order and preserves result identity across unrelated re-renders", async () => {
  const transport = makeTransport();
  const detailPage: ThreadDetailPage = {
    _id: "t1",
    projectId: "proj-a",
    status: "open",
    anchor: makeSummary("t1").anchor,
    tags: [],
    capture: { status: "failed", failureReason: "none" },
    createdAt: 1,
    lastMessageAt: 2,
    messageCount: 2,
    statusChangedByName: null,
    reattachedByName: null,
    readState: null,
    isDone: true,
    continueCursor: "",
    page: [
      {
        _id: "m1",
        body: "First",
        mentions: [],
        createdAt: 1,
        editedAt: null,
        revision: null,
        author: { name: "Dana", imageUrl: null },
        isMine: true,
      },
      {
        _id: "m2",
        body: "Second",
        mentions: [],
        createdAt: 2,
        editedAt: null,
        revision: null,
        author: { name: "Sam", imageUrl: null },
        isMine: false,
      },
    ],
  };
  const reactionPage: Page<ReactionRow> = {
    isDone: true,
    continueCursor: "",
    page: [
      { messageId: "m1", emoji: "🎉", mine: false },
      { messageId: "m2", emoji: "👍", mine: false },
      { messageId: "m1", emoji: "👍", mine: true },
      { messageId: "m1", emoji: "🎉", mine: true },
    ],
  };

  const { getFunctionName } = await import("convex/server");
  queryHandler = (requests) => {
    const out: Record<string, unknown> = {};
    for (const [key, req] of Object.entries(requests)) {
      const fnName = getFunctionName(req.query as never);
      out[key] = fnName.endsWith("listReactions") ? reactionPage : detailPage;
    }
    return out;
  };

  const seen: QueryState<ThreadDetail>[] = [];
  function Probe({ tick }: { tick: number }) {
    void tick;
    seen.push(transport.useThread("t1"));
    return null;
  }

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);

  await act(async () => root!.render(<Probe tick={0} />));
  const first = seen.at(-1)!;
  expect(first.status).toBe("ready");
  expect(first.status === "ready" ? first.data.messages.map((m) => [m._id, m.reactions]) : []).toEqual([
    [
      "m1",
      [
        { emoji: "🎉", count: 2, mine: true },
        { emoji: "👍", count: 1, mine: true },
      ],
    ],
    ["m2", [{ emoji: "👍", count: 1, mine: false }]],
  ]);

  await act(async () => root!.render(<Probe tick={1} />));
  expect(seen.at(-1)).toBe(first);
});

test("convexTransport.setOverageCap refuses non-finite and out-of-range caps before calling the mutation", async () => {
  const sent: unknown[] = [];
  const client = {
    mutation: async (_ref: unknown, args: unknown) => {
      sent.push(args);
      return undefined;
    },
    query: async () => undefined,
    action: async () => undefined,
  } as unknown as ConvexReactClient;
  const deployment = {
    backendUrl: "https://backend.convex.cloud",
    siteUrl: "https://backend.convex.site",
    signInUrl: "https://auth.example",
    transport: "convex" as const,
    signIn: null,
  };
  const session: TokenSession = {
    subscribe: () => () => {},
    getSnapshot: () => ({ reviewer: null }),
    fetchAccessToken: async () => null,
    signIn: async () => {},
    signOut: async () => {},
    setDisplayName: async () => true,
  };
  const transport = convexTransport(client, deployment, session);
  for (const invalid of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, -1, 2.5, 100_000_001]) {
    await expect(transport.setOverageCap({ organizationId: "org-1", cap: invalid })).rejects.toMatchObject({ code: "invalid" });
  }
  expect(sent).toEqual([]);

  await transport.setOverageCap({ organizationId: "org-1", cap: -0 });
  await transport.setOverageCap({ organizationId: "org-1", cap: 100_000_000 });
  await transport.setOverageCap({ organizationId: "org-1", cap: null });
  await transport.setOverageCap({ organizationId: "org-1", cap: "default" });
  expect(sent).toEqual([
    { organizationId: "org-1", cap: 0 },
    { organizationId: "org-1", cap: 100_000_000 },
    { organizationId: "org-1", cap: null },
    { organizationId: "org-1", cap: "default" },
  ]);
  expect(Object.is((sent[0] as { cap: number }).cap, 0)).toBe(true);
});

test("convexTransport.resendProjectInvite calls projects:resendInvite with the invite's ID and passes on its answer", async () => {
  const sent: unknown[] = [];
  const client = {
    mutation: async (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      sent.push([getFunctionName(ref), args]);
      return { status: "invited", email: "pending" };
    },
  } as unknown as ConvexReactClient;
  const deployment = { backendUrl: "https://backend.convex.cloud", siteUrl: "https://backend.convex.site", signInUrl: "https://auth.example", transport: "convex" as const, signIn: null };
  const session: TokenSession = {
    subscribe: () => () => {},
    getSnapshot: () => ({ reviewer: null }),
    fetchAccessToken: async () => null,
    signIn: async () => {},
    signOut: async () => {},
    setDisplayName: async () => true,
  };
  expect(await convexTransport(client, deployment, session).resendProjectInvite("invite")).toEqual({ status: "invited", email: "pending" });
  expect(sent).toEqual([["projects:resendInvite", { inviteId: "invite" }]]);
});
