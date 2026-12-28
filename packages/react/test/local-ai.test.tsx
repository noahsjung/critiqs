import { expect, test } from "bun:test";
import type {
  CritiqsLocalAiBridge,
  LocalAiProviderStatus,
  LocalAiStructuredRequest,
  LocalAiStructuredResponse,
  LocalMockupTurnPlan,
  LocalSearchPlan,
  LocalSearchRetrieved,
  LocalTicketDraftPlan,
  MockupTurnInput,
  SearchResponse,
  SearchResult,
} from "@critiqs/core";
import { ticketOutline } from "@critiqs/core";
import { runLocalMockupReply, runLocalSearch, runLocalTicketDraft } from "../src/local-ai-flows.ts";
import { runAiTurn, turnFailure } from "../src/mockup/ai-turn.ts";
import { CritiqsRequestError, type MockupReply } from "../src/transport.ts";

// Requests a person starts, answered by their own AI subscription through the
// host's bridge: the backend plans and saves, the local CLI answers, and its
// answer is checked here with the server's own checks before anything is sent.

const CLAUDE: LocalAiProviderStatus = {
  id: "claude",
  label: "Claude",
  subtitle: "Runs Claude Code",
  binary: "claude",
  available: true,
  ready: true,
  version: "1.2.3",
  statusText: "Signed in",
};

/** A bridge that answers each request in turn, recording what it was asked. */
function bridgeAnswering(...answers: (LocalAiStructuredResponse | Error)[]) {
  const asked: LocalAiStructuredRequest[] = [];
  const bridge: CritiqsLocalAiBridge = {
    detectProviders: async () => ({ providers: [CLAUDE], anthropicApiKeyOverride: false, detectedAt: 1 }),
    generateStructured: async (request) => {
      asked.push(request);
      const answer = answers.shift();
      if (answer === undefined) throw new Error("Nothing more to answer");
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { bridge, asked };
}

const runner = (bridge: CritiqsLocalAiBridge) => ({ bridge, provider: CLAUDE, model: "sonnet" });

// ---------------------------------------------------------------------------
// Search

const SCOPE = { status: "open" as const, screen: null };

function plan(overrides: Partial<LocalSearchPlan> = {}): LocalSearchPlan {
  return {
    projectId: "project",
    question: "what do people say about checkout #payments",
    scope: SCOPE,
    tags: [{ key: "payments", label: "payments" }],
    groups: [{ id: "group-1", name: "Money", tagKeys: ["payments"] }],
    today: "2026-12-19",
    allowed: true,
    disabledReason: null,
    ...overrides,
  };
}

const result = (threadId: string): SearchResult => ({
  threadId,
  status: "open",
  screen: "checkout",
  tags: [],
  lastMessageAt: 1,
  messageCount: 1,
  preview: { body: "The pay button is hidden", authorName: "Dana" },
  matches: [],
});

/** Search's backend steps, recording what each was sent; finalize returns what it got. */
function searchSteps(searchPlan: LocalSearchPlan, results: SearchResult[] = [result("thread-1"), result("thread-2")]) {
  const sent: { retrieve: unknown[]; finalize: SearchResponse[] } = { retrieve: [], finalize: [] };
  return {
    sent,
    transport: {
      prepareLocalSearch: async () => searchPlan,
      retrieveLocalSearch: async (args: { query: LocalSearchRetrieved["query"] }): Promise<LocalSearchRetrieved> => {
        sent.retrieve.push(args);
        return {
          query: args.query,
          results,
          truncated: false,
          candidates: results.map((each) => ({ threadId: each.threadId, status: "open", screen: "checkout", tags: [], messages: [{ author: "Dana", body: "The pay button is hidden" }] })),
        };
      },
      finalizeLocalSearch: async ({ response }: { response: SearchResponse }) => {
        sent.finalize.push(response);
        return response;
      },
    },
  };
}

const INTERPRETED = { terms: ["checkout", "pay"], tags: ["payments"], groups: ["G1"], status: "all", since: "", until: "", screen: "" };

test("a local search: the person's CLI turns the question into filters and sums up the threads, citing only those found", async () => {
  const { bridge, asked } = bridgeAnswering(
    { ok: true, output: INTERPRETED },
    { ok: true, output: { findings: [{ title: "Pay button hidden", detail: "Two people couldn't find it.", threads: ["T1", "T2", "T9"] }] } },
  );
  const { transport, sent } = searchSteps(plan());
  const response = await runLocalSearch({ ...runner(bridge), transport, projectId: "project", question: "what do people say about checkout #payments", scope: SCOPE });

  expect(asked.map((request) => [request.task, request.provider, request.model])).toEqual([
    ["search", "claude", "sonnet"],
    ["insights", "claude", "sonnet"],
  ]);
  // The interpretation picks known tags and groups only, and keeps the question's own #tags.
  expect(sent.retrieve[0]).toMatchObject({ projectId: "project", query: { terms: ["checkout", "pay"], tags: ["payments"], groupIds: ["group-1"], status: "all" }, groups: plan().groups });
  expect(response.mode).toBe("ai");
  expect(response.notice).toBeNull();
  // T9 was never given: its citation is dropped.
  expect(response.insights).toEqual([{ title: "Pay button hidden", detail: "Two people couldn't find it.", threadIds: ["thread-1", "thread-2"] }]);
  expect(sent.finalize).toHaveLength(1);
});

test("where the project doesn't allow Local AI, search is basic, says why, and never asks the CLI", async () => {
  const { bridge, asked } = bridgeAnswering();
  const { transport, sent } = searchSteps(plan({ allowed: false, disabledReason: "This project uses only its own AI connection." }));
  const response = await runLocalSearch({ ...runner(bridge), transport, projectId: "project", question: "what do people say about checkout #payments", scope: SCOPE });

  expect(asked).toEqual([]);
  expect(sent.retrieve[0]).toMatchObject({ query: { terms: ["people", "say", "checkout"], tags: ["payments"], groupIds: [], status: "open" } });
  expect(response).toMatchObject({ mode: "basic", notice: "AI unavailable: basic search. This project uses only its own AI connection.", insights: [], insightNotice: null });
});

test("when the CLI fails, search falls back to basic search and says what the CLI said", async () => {
  const { bridge } = bridgeAnswering({ ok: false, code: "auth", message: "Sign in to Claude Code again." });
  const { transport } = searchSteps(plan());
  const response = await runLocalSearch({ ...runner(bridge), transport, projectId: "project", question: "checkout", scope: SCOPE });
  expect(response).toMatchObject({ mode: "basic", notice: "AI unavailable: basic search. Claude couldn't answer. Sign in to Claude Code again.", insights: [], insightNotice: null });

  const thrown = bridgeAnswering(new Error("spawn claude ENOENT"));
  const again = await runLocalSearch({ ...runner(thrown.bridge), transport, projectId: "project", question: "checkout", scope: SCOPE });
  expect(again.notice).toBe("AI unavailable: basic search. Claude couldn't answer. spawn claude ENOENT");
});

test("answers that don't fit the request's own check are refused, as the server would refuse them", async () => {
  // An interpretation without terms isn't one.
  const { bridge } = bridgeAnswering({ ok: true, output: { tags: ["payments"] } });
  const { transport, sent } = searchSteps(plan());
  const response = await runLocalSearch({ ...runner(bridge), transport, projectId: "project", question: "checkout", scope: SCOPE });
  expect(response.mode).toBe("basic");
  expect(response.notice).toBe("AI unavailable: basic search. Claude's answer didn't fit what Critiqs asked for. Try again.");
  // Basic search reads the question as the backend received it.
  expect(sent.retrieve[0]).toMatchObject({ query: { terms: ["people", "say", "checkout"], tags: ["payments"] } });

  // Insights citing no thread it was given are dropped, and the search says so.
  const cites = bridgeAnswering({ ok: true, output: INTERPRETED }, { ok: true, output: { findings: [{ title: "Made up", detail: "Nothing supports it.", threads: ["T7"] }] } });
  const unsupported = await runLocalSearch({ ...runner(cites.bridge), transport: searchSteps(plan()).transport, projectId: "project", question: "checkout", scope: SCOPE });
  expect(unsupported).toMatchObject({ mode: "ai", insights: [], insightNotice: "The model found no finding it could support with these threads." });

  // Insights that aren't insights keep the AI search and explain the missing summary.
  const broken = bridgeAnswering({ ok: true, output: INTERPRETED }, { ok: true, output: "not json" });
  const partial = await runLocalSearch({ ...runner(broken.bridge), transport: searchSteps(plan()).transport, projectId: "project", question: "checkout", scope: SCOPE });
  expect(partial).toMatchObject({ mode: "ai", insights: [], insightNotice: "No insights: Claude's answer didn't fit what Critiqs asked for. Try again." });
});

// ---------------------------------------------------------------------------
// Mockup turns

const INPUT: MockupTurnInput = {
  title: "Checkout",
  page: { url: "https://prototype.example/checkout", screen: "checkout" },
  copies: [{ snapshotId: "snap-1", width: 390, description: 'body #1\n  button #2 "Pay"', complete: true, edits: [] }],
  focus: null,
  conversation: [{ author: "Dana", ai: false, body: "Make the pay button red" }],
  linked: [],
  continuation: false,
};

function mockupSteps(head = 3, finish?: (args: { head: number }) => Promise<MockupReply>) {
  const sent: { prepare: unknown[]; finish: unknown[] } = { prepare: [], finish: [] };
  return {
    sent,
    mockups: {
      prepareLocalAi: async (args: unknown): Promise<LocalMockupTurnPlan> => {
        sent.prepare.push(args);
        return { head, input: INPUT };
      },
      finishLocalAi: async (args: { threadId: string; head: number }): Promise<MockupReply> => {
        sent.finish.push(args);
        return finish === undefined ? { messageId: "message-1", version: head + 1, remaining: false } : await finish(args);
      },
    },
  };
}

const SNAPSHOTS = [{ snapshotId: "snap-1", description: 'body #1\n  button #2 "Pay"', complete: true }];
const RED = { reply: "Made the 390 px copy's pay button red.", summary: "Red pay button", edits: [{ copy: "S1", changes: [{ kind: "css", css: '[data-critiqs-node="2"] { background: red; }' }] }], remaining: false };

test("a local mockup turn: the backend plans it, the CLI answers, and the checked answer is saved on the version it built on", async () => {
  const { bridge, asked } = bridgeAnswering({ ok: true, output: RED });
  const { mockups, sent } = mockupSteps();
  const reply = await runLocalMockupReply({ ...runner(bridge), mockups, threadId: "thread-1", snapshots: SNAPSHOTS, continuation: false });

  expect(sent.prepare).toEqual([{ threadId: "thread-1", snapshots: SNAPSHOTS, continuation: false }]);
  expect(asked.map((request) => request.task)).toEqual(["mockup"]);
  expect(sent.finish).toEqual([
    {
      threadId: "thread-1",
      head: 3,
      partial: false,
      answer: { reply: RED.reply, summary: "Red pay button", edits: [{ snapshotId: "snap-1", edits: [{ kind: "css", css: '[data-critiqs-node="2"] { background: red; }' }] }], remaining: false },
    },
  ]);
  expect(reply).toEqual({ messageId: "message-1", version: 4, remaining: false });
});

test("runAiTurn runs local turns in place of Critiqs AI's, and a mockup that moved meanwhile reads as moved", async () => {
  const { bridge } = bridgeAnswering({ ok: true, output: RED });
  const { mockups } = mockupSteps(3, async () => {
    throw new CritiqsRequestError("invalid", "Someone saved another version of this mockup while Critiqs AI was working. Ask again to build on it.");
  });
  const local = runner(bridge);
  const failure = await runAiTurn({
    threadId: "thread-1",
    snapshotIds: ["snap-1"],
    describe: async () => ({ text: SNAPSHOTS[0]!.description, complete: true, nextTop: null }),
    reply: (request) => runLocalMockupReply({ ...local, mockups, ...request }),
    onProgress: () => undefined,
  }).then(
    () => null,
    (error: unknown) => turnFailure(error),
  );
  expect(failure).toEqual({ status: "failed", kind: "moved", message: "Someone changed this mockup meanwhile. Ask again." });
});

test("a local answer with a script, an event handler, or no JSON at all is refused here, and nothing is saved", async () => {
  const answers: unknown[] = [
    { ...RED, edits: [{ copy: "S1", changes: [{ kind: "insert", node: 2, position: "after", html: "<script>alert(1)</script>" }] }] },
    { ...RED, edits: [{ copy: "S1", changes: [{ kind: "attribute", node: 2, name: "onclick", value: "alert(1)" }] }] },
    { ...RED, edits: [{ copy: "S9", changes: [{ kind: "remove", node: 2 }] }] },
    "Sure! Here is your JSON: {",
  ];
  for (const output of answers) {
    const { bridge } = bridgeAnswering({ ok: true, output });
    const { mockups, sent } = mockupSteps();
    const failure = await runLocalMockupReply({ ...runner(bridge), mockups, threadId: "thread-1", snapshots: SNAPSHOTS, continuation: false }).then(
      () => null,
      (error: unknown) => turnFailure(error),
    );
    expect(failure).toEqual({ status: "failed", kind: "other", message: "Claude's answer didn't fit what Critiqs asked for. Try again." });
    expect(sent.finish).toEqual([]);
  }
});

test("a CLI that can't answer a mockup turn says so in the thread, as the person's own problem, not the project's", async () => {
  const { bridge } = bridgeAnswering({ ok: false, code: "rate-limit", message: "Your Claude usage limit resets at 5pm." });
  const { mockups, sent } = mockupSteps();
  const failure = await runLocalMockupReply({ ...runner(bridge), mockups, threadId: "thread-1", snapshots: SNAPSHOTS, continuation: false }).then(
    () => null,
    (error: unknown) => turnFailure(error),
  );
  expect(failure).toEqual({ status: "failed", kind: "other", message: "Claude couldn't answer. Your Claude usage limit resets at 5pm." });
  expect(sent.finish).toEqual([]);
});

// ---------------------------------------------------------------------------
// Ticket drafts

function draftPlan(overrides: Partial<LocalTicketDraftPlan> = {}): LocalTicketDraftPlan {
  return {
    source: "Dana: The pay button is hidden below the fold on checkout.",
    template: null,
    outline: ticketOutline(null),
    link: "https://critiqs.example/t#abc",
    plain: { title: "The pay button is hidden", body: "Dana: The pay button is hidden below the fold on checkout.\n" },
    allowed: true,
    disabledReason: null,
    ...overrides,
  };
}

const ARGS = { threadId: "thread-1", tracker: "linear" as const, destinationId: "team-eng", templateId: null };

test("a local ticket draft: the CLI writes plain text by section, and Critiqs lays it out and adds the thread's link", async () => {
  const outline = ticketOutline(null);
  const heading = outline.sections.find((section) => section.name !== "")!.name;
  const { bridge, asked } = bridgeAnswering({ ok: true, output: { title: "Pay button hidden on checkout", sections: [{ heading, text: "The pay button sits below the fold.", items: [], numbered: false }] } });
  const sent: unknown[] = [];
  const draft = await runLocalTicketDraft({
    ...runner(bridge),
    tickets: {
      prepareLocalDraft: async (args) => {
        sent.push(args);
        return draftPlan();
      },
    },
    ...ARGS,
  });
  expect(sent).toEqual([ARGS]);
  expect(asked.map((request) => [request.task, request.provider])).toEqual([["ticket", "claude"]]);
  expect(draft.drafted).toBe("ai");
  expect(draft.notice).toBeNull();
  expect(draft.title).toBe("Pay button hidden on checkout");
  expect(draft.body).toContain("The pay button sits below the fold.");
  expect(draft.body.trimEnd().endsWith("Thread: [open the thread](<https://critiqs.example/t#abc>)")).toBe(true);
});

test("a local ticket draft falls back to the draft without AI, saying why, when the project doesn't allow it or the CLI fails", async () => {
  const quiet = bridgeAnswering();
  const disallowed = await runLocalTicketDraft({ ...runner(quiet.bridge), tickets: { prepareLocalDraft: async () => draftPlan({ allowed: false, disabledReason: "AI is turned off for this project." }) }, ...ARGS });
  expect(quiet.asked).toEqual([]);
  expect(disallowed).toEqual({ ...draftPlan().plain, drafted: "plain", notice: "AI is turned off for this project. The draft is filled from the thread without AI." });

  const failing = bridgeAnswering({ ok: false, code: "auth", message: "Run codex login." });
  const failed = await runLocalTicketDraft({ ...runner(failing.bridge), tickets: { prepareLocalDraft: async () => draftPlan() }, ...ARGS });
  expect(failed).toEqual({ ...draftPlan().plain, drafted: "plain", notice: "Claude couldn't answer. Run codex login. The draft is filled from the thread without AI." });

  // A draft with nothing in any section isn't one.
  const empty = bridgeAnswering({ ok: true, output: { title: "Something", sections: [] } });
  const refused = await runLocalTicketDraft({ ...runner(empty.bridge), tickets: { prepareLocalDraft: async () => draftPlan() }, ...ARGS });
  expect(refused.drafted).toBe("plain");
  expect(refused.notice).toBe("Claude's answer didn't fit what Critiqs asked for. Try again. The draft is filled from the thread without AI.");

  // Without a link, none is added.
  const outline = ticketOutline(null);
  const heading = outline.sections.find((section) => section.name !== "")!.name;
  const unlinked = bridgeAnswering({ ok: true, output: { title: "Hidden", sections: [{ heading, text: "Below the fold.", items: [], numbered: false }] } });
  const noLink = await runLocalTicketDraft({ ...runner(unlinked.bridge), tickets: { prepareLocalDraft: async () => draftPlan({ link: null }) }, ...ARGS });
  expect(noLink.body).not.toContain("Thread:");
});
