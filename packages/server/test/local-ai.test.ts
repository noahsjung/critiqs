import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { MOCKUP_LIMITS } from "@critiqs/core";
import { applyAiSettings } from "../src/ai/connection.ts";
import { authorizeLocalMockupTurn, MOCKUP_AI, validateLocalMockupAnswer } from "../src/ai/mockup.ts";
import { keyBinding } from "../src/ai/secrets.ts";
import { type AiDeployment, checkLocalAiAllowed, prepareSettings, sealKey } from "../src/ai/settings.ts";
import * as ops from "../src/operations.ts";
import { bunDriver, SqliteStore } from "../src/sqlite/index.ts";
import type { AiSettingsRecord, Store } from "../src/store.ts";
import { anchor, reviewer } from "./contract.ts";

const KEY = "operator-encryption-key-".padEnd(48, "x");
const aiDeployment: AiDeployment = {
  managed: null,
  defaultProvider: null,
  encryptionKey: KEY,
  endpoints: { allowed: [], allowLocal: false },
};

function settings(overrides: Partial<AiSettingsRecord>): AiSettingsRecord {
  return {
    _id: "ai1",
    projectId: "p1",
    updatedBy: "u1",
    enabled: true,
    mode: "own",
    epoch: 1,
    updatedAt: 1,
    ...overrides,
  };
}

describe("checkLocalAiAllowed", () => {
  test("allows null, either, and personal; blocks disabled projects and project-only rule", () => {
    expect(checkLocalAiAllowed(null)).toEqual({ allowed: true });
    expect(checkLocalAiAllowed(settings({ enabled: true }))).toEqual({ allowed: true });
    expect(checkLocalAiAllowed(settings({ enabled: true, rule: "either" }))).toEqual({ allowed: true });
    expect(checkLocalAiAllowed(settings({ enabled: true, rule: "personal" }))).toEqual({ allowed: true });
    expect(checkLocalAiAllowed(settings({ enabled: false, rule: "personal" }))).toEqual({
      allowed: false,
      reason: "AI is turned off for this project.",
    });
    expect(checkLocalAiAllowed(settings({ enabled: true, rule: "project" }))).toEqual({
      allowed: false,
      reason: "This project uses only its own AI connection.",
    });
  });
});

describe("authorizeLocalMockupTurn", () => {
  const dana = reviewer("Dana");
  const lee = reviewer("Lee");

  async function setup() {
    const sqlStore = new SqliteStore(bunDriver(new Database(":memory:")));
    const { projectId, threadId } = await sqlStore.transaction(async (store) => {
      const projectId = await ops.createProject(store, dana, { name: "Mockup test", reviewAccess: "anyone" });
      const threadId = await ops.createThread(store, dana, {
        projectId,
        anchor,
        body: "Make it bigger",
        tags: [],
        capture: { status: "failed", failureReason: "Blocked" },
      });
      return { projectId, threadId };
    });
    const asMockupStore = (store: Store): Store => ({
      ...store,
      threads: {
        ...store.threads,
        get: async (id) => {
          const thread = await store.threads.get(id);
          if (thread === null || id !== threadId) return thread;
          return { ...thread, mockup: { mockupId: "m1", snapshotId: "s1", node: 2 } };
        },
      },
    });
    const saveAi = async (input: { enabled: boolean; rule?: "project" | "personal" | "either" }) => {
      const prepared = await sealKey(
        await prepareSettings({ projectId, mode: "own", ...input }, aiDeployment),
        keyBinding("project", projectId),
        aiDeployment,
      );
      await sqlStore.transaction((store) => applyAiSettings(store, dana, { projectId, prepared }, aiDeployment, Date.now()));
    };
    return { sqlStore, projectId, threadId, asMockupStore, saveAi };
  }

  test("enforces auth, project AI policy, and per-minute rate limit", async () => {
    const { sqlStore, threadId, asMockupStore, saveAi } = await setup();
    const now = 1_700_000_000_000;

    await expect(sqlStore.transaction((s) => authorizeLocalMockupTurn(asMockupStore(s), null, { threadId }, now))).rejects.toThrow("Sign in");
    const ok = await sqlStore.transaction((s) => authorizeLocalMockupTurn(asMockupStore(s), lee, { threadId }, now));
    expect(ok.thread.mockup).toEqual({ mockupId: "m1", snapshotId: "s1", node: 2 });
    expect(ok).not.toHaveProperty("connection");

    await saveAi({ enabled: false });
    await expect(sqlStore.transaction((s) => authorizeLocalMockupTurn(asMockupStore(s), lee, { threadId }, now))).rejects.toThrow("AI is turned off for this project.");

    await saveAi({ enabled: true, rule: "project" });
    await expect(sqlStore.transaction((s) => authorizeLocalMockupTurn(asMockupStore(s), lee, { threadId }, now))).rejects.toThrow("uses only its own AI connection");

    await saveAi({ enabled: true, rule: "personal" });
    await expect(sqlStore.transaction((s) => authorizeLocalMockupTurn(asMockupStore(s), lee, { threadId }, now))).resolves.toMatchObject({
      thread: { _id: threadId },
    });

    const rateNow = now + 120_000;
    for (let i = 0; i < MOCKUP_AI.requestsPerMinute; i++) {
      await sqlStore.transaction((s) => authorizeLocalMockupTurn(asMockupStore(s), dana, { threadId }, rateNow));
    }
    await expect(sqlStore.transaction((s) => authorizeLocalMockupTurn(asMockupStore(s), dana, { threadId }, rateNow))).rejects.toThrow("lot of Critiqs AI requests");
  });
});

describe("validateLocalMockupAnswer", () => {
  const allowed = new Set(["snap-1", "snap-2"]);

  test("rejects XSS vectors, unknown keys, and duplicate merges exceeding per-copy limits", () => {
    const vectors = [
      { kind: "insert", node: 1, position: "append", html: "<script>alert(1)</script>" },
      { kind: "replace", node: 1, html: '<a href="javascript:alert(1)">click</a>' },
      { kind: "insert", node: 1, position: "after", html: '<img src="x" onerror="alert(1)">' },
      { kind: "attribute", node: 1, name: "href", value: "data:text/html,<script>x</script>" },
      { kind: "css", css: "@import url(https://evil.test/a.css);" },
      { kind: "css", css: "a { color: red; }</style><script>x</script>" },
    ];
    for (const edit of vectors) {
      expect(() =>
        validateLocalMockupAnswer({ reply: "ok", summary: "ok", edits: [{ snapshotId: "snap-1", edits: [edit] }], remaining: false }, allowed, true),
      ).toThrow("change that isn't allowed");
    }

    expect(() =>
      validateLocalMockupAnswer({ reply: "ok", summary: "ok", edits: [], remaining: false, extra: 1 }, allowed, true),
    ).toThrow("not expected");

    const half = Array.from({ length: Math.floor(MOCKUP_LIMITS.editsPerVersion / 2) + 1 }, (_, i) => ({ kind: "remove", node: i + 1 }));
    expect(() =>
      validateLocalMockupAnswer(
        {
          reply: "ok",
          summary: "ok",
          edits: [
            { snapshotId: "snap-1", edits: half },
            { snapshotId: "snap-1", edits: half },
          ],
          remaining: false,
        },
        allowed,
        true,
      ),
    ).toThrow("per-copy mockup limit");
  });
});
