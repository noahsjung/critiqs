import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../src/open-store.ts";
import { bunDriver, migrate, SCHEMA_VERSION, SqliteStore } from "../src/sqlite/index.ts";
import { BACKFILL_CREATOR_MEMBERSHIPS, MIGRATIONS } from "../src/sqlite/store.ts";
import { shortenProjectName } from "@critiqs/core";
import { reserveCredits, settleCredits } from "../src/ai/credits.ts";
import * as operations from "../src/operations.ts";
import { saveAboutYou } from "../src/onboarding.ts";
import { listMyOrganizations, removeProjectMember } from "../src/organizations.ts";
import { listManageableProjects } from "../src/project-addresses.ts";
import type { Plan } from "../src/limits.ts";
import { anchor, type ContractBackend, defineContract, reviewer } from "./contract.ts";
import { defineAddressContract } from "./contract-addresses.ts";
import { defineAiContract } from "./contract-ai.ts";
import { defineDeveloperEmailContract, defineOnboardingContract } from "./contract-onboarding.ts";
import { defineProjectAccessContract } from "./contract-project-access.ts";
import { defineProjectDeletionContract } from "./contract-project-deletion.ts";
import { defineSitesContract } from "./contract-sites.ts";
import { defineThumbnailsContract } from "./contract-thumbnails.ts";
import { defineWebhooksContract } from "./contract-webhooks.ts";
import { defineWorkspaceContract } from "./contract-workspace.ts";
import { defineSqlProjectPurgeTests } from "./sql-project-purge.ts";
import { defineSqlMaintenanceTests } from "./sql-maintenance.ts";
import { expectBatchedSearch } from "./sql-search.ts";
import { defineSqlThreadListTests } from "./sql-thread-list.ts";

function sqliteBackend(plans?: Record<string, Plan>): ContractBackend {
  const live = { ...plans };
  const store = new SqliteStore(bunDriver(new Database(":memory:")), plans === undefined ? {} : { plans: live });
  return {
    run: (operation) => store.transaction(operation),
    saveFile: (contentType, content = 64) => store.saveFile(typeof content === "number" ? new Uint8Array(content) : content, contentType),
    storeFile: async (data) => await store.saveFile(new Uint8Array(await data.arrayBuffer()), data.type === "" ? null : data.type),
    readFile: async (fileId) => {
      const file = store.readFile(fileId);
      return file === null ? null : new Blob([file.data as Uint8Array<ArrayBuffer>]);
    },
    withPlans: (next) => sqliteBackend(next),
    changePlans: async (next) => {
      for (const name of Object.keys(live)) delete live[name];
      Object.assign(live, next);
    },
    deleteUser: async (userId) => {
      await store.withSql((sql) => sql.run("DELETE FROM users WHERE id = ?", [userId]));
    },
  };
}

defineContract("SQLite", () => sqliteBackend());
defineAiContract("SQLite", () => sqliteBackend());
defineOnboardingContract("SQLite", () => sqliteBackend());
defineDeveloperEmailContract("SQLite", () => sqliteBackend());
defineAddressContract("SQLite", () => sqliteBackend());
defineWorkspaceContract("SQLite", () => sqliteBackend());
defineProjectAccessContract("SQLite", () => sqliteBackend());
defineProjectDeletionContract("SQLite", () => sqliteBackend());
defineSqlProjectPurgeTests("SQLite", (plans) => {
  const driver = bunDriver(new Database(":memory:"));
  const store = new SqliteStore(driver, plans === undefined ? {} : { plans });
  return {
    store,
    count: async (sql, params = []) => driver.get<{ count: number }>(sql, params)?.count ?? 0,
  };
});
defineSqlThreadListTests("SQLite", async () => {
  const base = bunDriver(new Database(":memory:"));
  const statements: string[] = [];
  const store = new SqliteStore({
    ...base,
    get: (sql, params) => (statements.push(sql), base.get(sql, params)),
    all: (sql, params) => (statements.push(sql), base.all(sql, params)),
  });
  return { store, statements };
});
defineSqlMaintenanceTests("SQLite", () => {
  const driver = bunDriver(new Database(":memory:"));
  const store = new SqliteStore(driver);
  return {
    store,
    exec: async (sql, params = []) => driver.run(sql, params as never[]),
    count: async (sql, params = []) => driver.get<{ count: number }>(sql, params as never[])?.count ?? 0,
  };
});
defineSitesContract("SQLite", () => sqliteBackend());
defineThumbnailsContract("SQLite", () => sqliteBackend());
defineWebhooksContract("SQLite", () => sqliteBackend());

test("SQLite: stores no tickets, so threads list and open without a tickets field", async () => {
  const backend = sqliteBackend();
  const dana = reviewer("Dana");
  const projectId = await backend.run((store) => operations.createProject(store, dana, { name: "Admin prototype" }));
  const threadId = await backend.run((store) =>
    operations.createThread(store, dana, { projectId, anchor, body: "Department is wrong", tags: [], capture: { status: "failed", failureReason: "Blocked" } }),
  );
  expect(await backend.run(async (store) => store.tickets)).toBeUndefined();
  const listed = await backend.run((store) => operations.listThreads(store, dana, { projectId }, { numItems: 40, cursor: null }));
  expect(listed.page[0]).not.toHaveProperty("tickets");
  const opened = await backend.run((store) => operations.getThread(store, dana, { threadId }, { numItems: 40, cursor: null }));
  expect(opened).not.toHaveProperty("tickets");
});

test("SQLite: operations on one database run one at a time", async () => {
  const store = new SqliteStore(bunDriver(new Database(":memory:")));
  const order: string[] = [];
  const slow = store.transaction(async () => {
    order.push("slow start");
    await new Promise((resolve) => setTimeout(resolve, 20));
    order.push("slow end");
  });
  const fast = store.transaction(async () => {
    order.push("fast");
  });
  await Promise.all([slow, fast]);
  expect(order).toEqual(["slow start", "slow end", "fast"]);
});

test("SQLite: the schema is created once and a newer database is refused", () => {
  const db = new Database(":memory:");
  const driver = bunDriver(db);
  migrate(driver);
  migrate(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  driver.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  expect(() => migrate(driver)).toThrow("upgrade Critiqs");
});

test("SQLite: stored files keep their bytes and type", async () => {
  const store = new SqliteStore(bunDriver(new Database(":memory:")));
  const id = await store.saveFile(new Uint8Array([1, 2, 3]), "image/png");
  expect(store.readFile(id)).toEqual({ data: new Uint8Array([1, 2, 3]), contentType: "image/png" });
  expect(store.readFile("../etc/passwd")).toBeNull();
});

test("SQLite: work started inside an operation joins its transaction instead of waiting forever", async () => {
  const store = new SqliteStore(bunDriver(new Database(":memory:")));
  const fileId = await store.transaction(async () => {
    const nested = await store.transaction(async () => "inner");
    expect(nested).toBe("inner");
    return await store.saveFile(new Uint8Array([1]), "image/png");
  });
  expect(store.readFile(fileId)?.contentType).toBe("image/png");
  // The store still accepts new work afterwards.
  expect(await store.transaction(async () => "after")).toBe("after");
});

test("SQLite: listing a project's threads uses the index of threads that are not deleted", () => {
  const db = new Database(":memory:");
  const driver = bunDriver(db);
  migrate(driver);
  const plan = driver.all<{ detail: string }>(
    "EXPLAIN QUERY PLAN SELECT * FROM threads WHERE project_id = ? AND status != 'deleted' AND seq > ? ORDER BY seq LIMIT ?",
    ["p_1", 0, 41],
  );
  expect(plan.map((row) => row.detail).join(" ")).toContain("threads_visible_by_project");
});

test("SQLite: an image uploaded too long ago must be uploaded again", async () => {
  const db = new Database(":memory:");
  const store = new SqliteStore(bunDriver(db));
  const dana = reviewer("Dana");
  const projectId = await store.transaction((s) => operations.createProject(s, dana, { name: "Admin" }));
  const fileId = await store.saveFile(new Uint8Array([1]), "image/png");
  db.query("UPDATE files SET created_at = ? WHERE id = ?").run(Date.now() - 61 * 60 * 1000, fileId);
  await expect(
    store.transaction((s) =>
      operations.createThread(s, dana, { projectId, anchor, body: "Old", tags: [], capture: { status: "captured", fileId } }),
    ),
  ).rejects.toThrow("Upload the image again");
});

test("SQLite: work an operation leaves running after it ends gets its own transaction", async () => {
  const store = new SqliteStore(bunDriver(new Database(":memory:")));
  const dana = reviewer("Dana");
  let later!: Promise<unknown>;
  await store.transaction(async () => {
    // Not awaited: runs after this operation has committed.
    later = new Promise((resolve) => setTimeout(resolve, 10)).then(() =>
      store.transaction(async (s) => {
        await operations.createProject(s, dana, { name: "Deferred" });
        throw new Error("Deferred failure");
      }),
    );
  });
  await expect(later).rejects.toThrow("Deferred failure");
  const mine = await store.transaction((s) => operations.listMyProjects(s, dana, { numItems: 40, cursor: null }));
  expect(mine.page).toEqual([]);

  // A deferred save during another operation waits for it, so that operation's rollback can't remove it.
  let saved!: Promise<string>;
  await store.transaction(async () => {
    saved = new Promise((resolve) => setTimeout(resolve, 5)).then(() => store.saveFile(new Uint8Array([7]), "image/png"));
  });
  await expect(
    store.transaction(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw new Error("Unrelated failure");
    }),
  ).rejects.toThrow("Unrelated failure");
  expect(store.readFile(await saved)?.data).toEqual(new Uint8Array([7]));
});

test("SQLite: an operation that doesn't await work it joined rolls back, and the late work cannot write", async () => {
  const store = new SqliteStore(bunDriver(new Database(":memory:")));
  const dana = reviewer("Dana");
  const page = { numItems: 40, cursor: null };
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let child!: Promise<unknown>;
  await expect(
    store.transaction(async () => {
      child = store.transaction(async (s) => {
        await held;
        await operations.createProject(s, dana, { name: "Late" });
      });
      child.catch(() => undefined);
    }),
  ).rejects.toThrow("finished before work it started");
  release();
  await expect(child).rejects.toThrow("transaction has ended");
  expect((await store.transaction((s) => operations.listMyProjects(s, dana, page))).page).toEqual([]);
});

test("SQLite: awaited joined work commits with its operation, and its failure rolls the operation back", async () => {
  const store = new SqliteStore(bunDriver(new Database(":memory:")));
  const dana = reviewer("Dana");
  const page = { numItems: 40, cursor: null };
  await store.transaction(async () => {
    await store.transaction((s) => operations.createProject(s, dana, { name: "Kept" }));
  });
  await expect(
    store.transaction(async (s) => {
      await operations.createProject(s, dana, { name: "Dropped" });
      await store
        .transaction(async () => {
          throw new Error("Joined failure");
        })
        .catch(() => undefined);
    }),
  ).rejects.toThrow("Work joined to this Critiqs transaction failed");
  const names = (await store.transaction((s) => operations.listMyProjects(s, dana, page))).page.map((project) => project.name);
  expect(names).toEqual(["Kept"]);
});

test("SQLite: a store kept after its transaction ended refuses every call", async () => {
  const store = new SqliteStore(bunDriver(new Database(":memory:")));
  let kept!: Parameters<Parameters<typeof store.transaction>[0]>[0];
  await store.transaction(async (s) => {
    kept = s;
  });
  await expect(Promise.resolve().then(() => kept.users.byToken("x"))).rejects.toThrow("transaction has ended");
});

test("SQLite: upgrading a version 1 database keeps its data and lets earlier commenters be mentioned", async () => {
  const db = new Database(":memory:");
  const driver = bunDriver(db);
  driver.exec(MIGRATIONS[0] as string);
  driver.exec("PRAGMA user_version = 1");
  const ids = { dana: `u_${"1".repeat(32)}`, lee: `u_${"2".repeat(32)}`, project: `p_${"3".repeat(32)}`, thread: `t_${"4".repeat(32)}` };
  driver.run("INSERT INTO users (id, token, name, email) VALUES (?, ?, 'Dana', 'dana@example.com'), (?, ?, 'Lee', 'lee@example.com')", [
    ids.dana,
    "https://auth.example|dana",
    ids.lee,
    "https://auth.example|lee",
  ]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at) VALUES (?, 'Admin', '[]', ?, 1)", [ids.project, ids.dana]);
  driver.run(
    `INSERT INTO threads (id, project_id, status, anchor, tags, capture, created_by, created_at, last_message_at, message_count)
     VALUES (?, ?, 'open', ?, '[]', '{"status":"failed","failureReason":"x"}', ?, 1, 3, 2)`,
    [ids.thread, ids.project, JSON.stringify(anchor), ids.dana],
  );
  driver.run(
    "INSERT INTO messages (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, 'First', 1), (?, ?, ?, 'Reply', 3)",
    [`m_${"5".repeat(32)}`, ids.thread, ids.dana, `m_${"6".repeat(32)}`, ids.thread, ids.lee],
  );
  const store = new SqliteStore(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  const dana = reviewer("Dana");
  const suggestions = await store.transaction((s) => operations.listParticipants(s, dana, { projectId: ids.project, query: "" }));
  expect(suggestions.map((person) => person.name)).toEqual(["Lee"]);
  const thread = await store.transaction((s) => operations.getThread(s, dana, { threadId: ids.thread }, { numItems: 40, cursor: null }));
  expect(thread.page.map((message) => message.body)).toEqual(["First", "Reply"]);
});

test("SQLite: upgrading a version 5 database keeps explicit tags and reads hashtags from existing messages", async () => {
  const db = new Database(":memory:");
  const driver = bunDriver(db);
  for (const migration of MIGRATIONS.slice(0, 5)) driver.exec(migration as string);
  driver.exec("PRAGMA user_version = 5");
  const ids = { dana: `u_${"1".repeat(32)}`, project: `p_${"3".repeat(32)}`, thread: `t_${"4".repeat(32)}`, other: `t_${"7".repeat(32)}` };
  // Written before messages were limited to 30 different hashtags.
  const many = `Older ${Array.from({ length: 31 }, (_, i) => `#w${i}`).join(" ")}`;
  driver.run("INSERT INTO users (id, token, name, email) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com')", [ids.dana]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at) VALUES (?, 'Admin', ?, ?, 1)", [
    ids.project,
    JSON.stringify(["Bug", "UX copy change"]),
    ids.dana,
  ]);
  for (const [thread, tags] of [
    [ids.thread, ["Bug"]],
    [ids.other, []],
  ] as const) {
    driver.run(
      `INSERT INTO threads (id, project_id, status, anchor, tags, capture, created_by, created_at, last_message_at, message_count)
       VALUES (?, ?, 'open', ?, ?, '{"status":"failed","failureReason":"x"}', ?, 1, 3, 2)`,
      [thread, ids.project, JSON.stringify(anchor), JSON.stringify(tags), ids.dana],
    );
  }
  driver.run(
    "INSERT INTO messages (id, thread_id, author_id, body, created_at) VALUES (?, ?, ?, 'Label is vague #Wording', 1), (?, ?, ?, 'Yes #wording #layout', 3), (?, ?, ?, ?, 2)",
    [`m_${"5".repeat(32)}`, ids.thread, ids.dana, `m_${"6".repeat(32)}`, ids.thread, ids.dana, `m_${"8".repeat(32)}`, ids.other, ids.dana, many],
  );
  const store = new SqliteStore(driver);
  const dana = reviewer("Dana");
  const page = { numItems: 40, cursor: null };
  const thread = await store.transaction((s) => operations.getThread(s, dana, { threadId: ids.thread }, page));
  expect(thread).toMatchObject({ tags: ["Bug", "Wording", "layout"], textTags: ["Wording", "layout"] });
  expect(thread.page.map((message) => message.body)).toEqual(["Label is vague #Wording", "Yes #wording #layout"]);
  // Counts carried over: removing #wording from one message keeps the tag from the other.
  await store.transaction((s) => operations.editMessage(s, dana, { messageId: `m_${"6".repeat(32)}`, body: "Yes #layout" }));
  expect((await store.transaction((s) => operations.getThread(s, dana, { threadId: ids.thread }, page))).tags).toEqual(["Bug", "Wording", "layout"]);
  const { tags, groups } = await store.transaction((s) => operations.listTags(s, dana, { projectId: ids.project }));
  const copy = groups.find((group) => group.name === "Copy & wording")!;
  expect(tags.find((tag) => tag.key === "wording")).toMatchObject({ label: "Wording", groupIds: [copy._id], grouping: "starter" });
  expect(tags.find((tag) => tag.key === "layout")).toMatchObject({ grouping: "pending" });
  expect(tags.find((tag) => tag.key === "bug")).toMatchObject({ preset: true });
  // Existing messages are searchable.
  const found = await store.transaction((s) => s.messages.search(ids.project, ["vague"], 10));
  expect(found.map((message) => message.body)).toEqual(["Label is vague #Wording"]);
  const tagged = await store.transaction((s) => s.threadTags.byKey(ids.project, "layout", 10));
  expect(tagged.map((row) => row.threadId)).toEqual([ids.thread]);
  // A message with more hashtags than new messages may use keeps its text and its first 30.
  const older = await store.transaction((s) => operations.getThread(s, dana, { threadId: ids.other }, page));
  expect(older.textTags).toEqual(Array.from({ length: 30 }, (_, i) => `w${i}`));
  expect(older.page[0]!.body).toBe(many);
});

test("SQLite: upgrading a version 8 database gives people from before organizations a home organization with their projects, plan, and project count", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 8)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 8");
  const ids = { dana: `u_${"1".repeat(32)}`, sam: `u_${"2".repeat(32)}`, lee: `u_${"3".repeat(32)}`, one: `p_${"4".repeat(32)}`, two: `p_${"5".repeat(32)}`, unnamed: `u_${"9".repeat(32)}` };
  driver.run(
    `INSERT INTO users (id, token, name, email, plan) VALUES
       (?, 'https://auth.example|dana', 'Dana', 'dana@example.com', 'team'),
       (?, 'https://auth.example|sam', 'Sam', 'sam@example.com', 'team'),
       (?, 'https://auth.example|lee', 'Lee', 'lee@example.com', NULL),
       (?, 'https://auth.example|unnamed', ' ', '', 'team')`,
    [ids.dana, ids.sam, ids.lee, ids.unnamed],
  );
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at) VALUES (?, 'One', '[]', ?, 1), (?, 'Two', '[]', ?, 2)", [ids.one, ids.dana, ids.two, ids.dana]);
  driver.run("INSERT INTO usage (id, key, count) VALUES (?, ?, 2), (?, ?, 2), (?, ?, 7), (?, ?, 100), (?, ?, 50)", [
    `c_${"6".repeat(32)}`,
    `projects:${ids.dana}:total`,
    `c_${"7".repeat(32)}`,
    `projects:${ids.dana}:2026-11`,
    `c_${"8".repeat(32)}`,
    `threads:${ids.one}:total`,
    `c_${"a".repeat(32)}`,
    `captureBytes:${ids.one}:total`,
    `c_${"b".repeat(32)}`,
    `captureBytes:${ids.two}:total`,
  ]);
  const team: Plan = { name: "team", label: "Team", limits: [{ metric: "projects", period: "total", max: 3 }] };
  const store = new SqliteStore(driver, { plans: { team } });
  const dana = reviewer("Dana");
  const organization = (await store.transaction((s) => operations.getProject(s, dana, { projectId: ids.two }))).organization;
  expect(organization).toEqual({ id: expect.stringMatching(/^o_/), name: "Dana's organization", role: "admin" });
  expect(driver.all("SELECT organization_id FROM projects_with_access ORDER BY seq")).toEqual([{ organization_id: organization!.id }, { organization_id: organization!.id }]);
  expect(driver.all("SELECT key, count FROM usage WHERE key LIKE ? ORDER BY key", [`projects:${organization!.id}:%`])).toEqual([
    { key: `projects:${organization!.id}:2026-11`, count: 2 },
    { key: `projects:${organization!.id}:total`, count: 2 },
  ]);
  expect(await store.transaction((s) => operations.getUsage(s, dana, { projectId: ids.one }))).toMatchObject({
    plan: "Team",
    rows: [{ metric: "projects", period: "total", used: 2, max: 3 }],
  });
  // Images count per organization now, starting with what its projects store.
  expect(driver.get<{ count: number }>("SELECT count FROM usage WHERE key = ?", [`captureBytes:${organization!.id}:total`])?.count).toBe(150);
  expect(await store.transaction((s) => listMyOrganizations(s, reviewer("Sam")))).toEqual([
    { id: expect.stringMatching(/^o_/), name: "Sam's organization", role: "admin", plan: "Team", home: true },
  ]);
  expect(await store.transaction((s) => listMyOrganizations(s, reviewer("Lee")))).toEqual([]);
  expect(driver.get<{ name: string }>("SELECT name FROM organizations WHERE created_by = ?", [ids.unnamed])?.name).toBe("Critiqs's organization");
  expect((await store.transaction((s) => operations.getProject(s, reviewer("Lee"), { projectId: ids.one }))).isOwner).toBe(false);
  await store.transaction((s) => operations.createProject(s, dana, { name: "Three" }));
  await expect(store.transaction((s) => operations.createProject(s, dana, { name: "Four" }))).rejects.toThrow("Team plan's limit of 3 projects");
  expect(driver.get<{ count: number }>("SELECT count(*) AS count FROM organizations")?.count).toBe(3);
});

test("SQLite: upgrading a version 13 database keeps every project open to anyone who signs in, until its owners limit it", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 13)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 13");
  const ids = { dana: `u_${"1".repeat(32)}`, organization: `o_${"2".repeat(32)}`, project: `p_${"3".repeat(32)}` };
  driver.run("INSERT INTO users (id, token, name, email, home_organization_id) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com', ?)", [ids.dana, ids.organization]);
  driver.run("INSERT INTO organizations (id, name, created_by, created_at) VALUES (?, 'Dana''s organization', ?, 1)", [ids.organization, ids.dana]);
  driver.run("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', 1)", [`b_${"4".repeat(32)}`, ids.organization, ids.dana]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id) VALUES (?, 'One', '[]', ?, 1, ?)", [ids.project, ids.dana, ids.organization]);
  const store = new SqliteStore(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  expect(driver.get<{ review_access: string }>("SELECT review_access FROM projects_with_access WHERE id = ?", [ids.project])?.review_access).toBe("anyone");
  const lee = reviewer("Lee");
  expect((await store.transaction((s) => operations.getProject(s, lee, { projectId: ids.project }))).reviewAccess).toBe("anyone");
  await store.transaction((s) => operations.setReviewAccess(s, reviewer("Dana"), { projectId: ids.project, reviewAccess: "organization" }));
  expect(driver.get<{ review_access: string }>("SELECT review_access FROM projects_with_access WHERE id = ?", [ids.project])?.review_access).toBe("organization");
  await expect(store.transaction((s) => operations.getProject(s, lee, { projectId: ids.project }))).rejects.toThrow("limited to members of its organization");

  // New projects created after the upgrade explicitly persist "organization" in SQLite.
  const created = await store.transaction((s) => operations.createProject(s, reviewer("Dana"), { name: "Fresh" }));
  expect(driver.get<{ review_access: string }>("SELECT review_access FROM projects_with_access WHERE id = ?", [created])?.review_access).toBe("organization");
  await expect(store.transaction((s) => operations.getProject(s, lee, { projectId: created }))).rejects.toThrow("limited to members of its organization");
  const open = await store.transaction((s) => operations.createProject(s, reviewer("Dana"), { name: "Open", reviewAccess: "anyone" }));
  expect(driver.get<{ review_access: string }>("SELECT review_access FROM projects_with_access WHERE id = ?", [open])?.review_access).toBe("anyone");
  expect((await store.transaction((s) => operations.getProject(s, lee, { projectId: open }))).reviewAccess).toBe("anyone");
});

test("SQLite: upgrading a version 10 database holds Critiqs AI credits against what its organizations already used", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 10)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 10");
  const ids = { dana: `u_${"1".repeat(32)}`, organization: `o_${"2".repeat(32)}`, project: `p_${"3".repeat(32)}` };
  driver.run("INSERT INTO users (id, token, name, email, home_organization_id) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com', ?)", [ids.dana, ids.organization]);
  driver.run("INSERT INTO organizations (id, name, created_by, created_at, plan) VALUES (?, 'Dana''s organization', ?, 1, 'plus')", [ids.organization, ids.dana]);
  driver.run("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', 1)", [`b_${"4".repeat(32)}`, ids.organization, ids.dana]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id) VALUES (?, 'One', '[]', ?, 1, ?)", [ids.project, ids.dana, ids.organization]);
  const month = new Date().toISOString().slice(0, 7);
  driver.run("INSERT INTO usage (id, key, count) VALUES (?, ?, 3990)", [`c_${"5".repeat(32)}`, `aiCredits:${ids.organization}:${month}`]);
  const store = new SqliteStore(driver, { plans: {} });
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  const payer = { payer: "project" as const, ownerId: ids.project };
  const reserve = (credits: number) => store.transaction((s) => reserveCredits(s, payer, credits, Date.now()));
  // Plus allows 2,000 credits and 2,000 extra: 10 of them are left.
  // More than is left says so; once held, nothing is left.
  expect(await reserve(11)).toEqual({ ok: false, reason: "This project's organization doesn't have enough Critiqs AI credits left for this request." });
  const held = await reserve(10);
  expect(held).toEqual({ ok: true, hold: expect.stringMatching(/^v_/) });
  expect(await reserve(1)).toEqual({ ok: false, reason: "This project's organization has no Critiqs AI credits left for now." });
  await store.transaction((s) => settleCredits(s, held.ok ? held.hold : null, { ...payer, credits: 7 }, Date.now()));
  expect(await store.transaction((s) => s.usage.find(`aiCredits:${ids.organization}:${month}`))).toMatchObject({ count: 3997 });
  expect(driver.get<{ count: number }>("SELECT count(*) AS count FROM credit_holds")?.count).toBe(0);
});

test("SQLite: upgrading a version 11 database keeps people and projects, with no onboarding answers until given", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 11)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 11");
  const ids = { dana: `u_${"1".repeat(32)}`, organization: `o_${"2".repeat(32)}`, project: `p_${"3".repeat(32)}` };
  driver.run("INSERT INTO users (id, token, name, email, home_organization_id) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com', ?)", [ids.dana, ids.organization]);
  driver.run("INSERT INTO organizations (id, name, created_by, created_at) VALUES (?, 'Dana''s organization', ?, 1)", [ids.organization, ids.dana]);
  driver.run("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', 1)", [`b_${"4".repeat(32)}`, ids.organization, ids.dana]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id) VALUES (?, 'One', '[\"Bug\"]', ?, 1, ?)", [ids.project, ids.dana, ids.organization]);
  const store = new SqliteStore(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  const dana = reviewer("Dana");
  expect(await store.transaction((s) => s.users.get(ids.dana))).toEqual({
    _id: ids.dana,
    tokenIdentifier: "https://auth.example|dana",
    name: "Dana",
    email: "dana@example.com",
    imageUrl: null,
    homeOrganizationId: ids.organization,
  });
  expect(await store.transaction((s) => s.projects.get(ids.project))).not.toHaveProperty("onboarding");
  await store.transaction((s) => saveAboutYou(s, dana, { role: "founder" }));
  expect(await store.transaction((s) => s.users.get(ids.dana))).toMatchObject({ role: "founder" });
  expect((await store.transaction((s) => operations.getProject(s, dana, { projectId: ids.project }))).tags).toEqual(["Bug"]);
});

test("SQLite: upgrading a version 9 database counts each organization's images from what its projects store", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 9)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 9");
  const ids = { dana: `u_${"1".repeat(32)}`, organization: `o_${"2".repeat(32)}`, one: `p_${"3".repeat(32)}`, two: `p_${"4".repeat(32)}` };
  driver.run("INSERT INTO users (id, token, name, email, home_organization_id) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com', ?)", [ids.dana, ids.organization]);
  driver.run("INSERT INTO organizations (id, name, created_by, created_at) VALUES (?, 'Dana''s organization', ?, 1)", [ids.organization, ids.dana]);
  driver.run("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', 1)", [`b_${"5".repeat(32)}`, ids.organization, ids.dana]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id) VALUES (?, 'One', '[]', ?, 1, ?), (?, 'Two', '[]', ?, 2, ?)", [
    ids.one,
    ids.dana,
    ids.organization,
    ids.two,
    ids.dana,
    ids.organization,
  ]);
  driver.run("INSERT INTO usage (id, key, count) VALUES (?, ?, 1000), (?, ?, 500)", [
    `c_${"6".repeat(32)}`,
    `captureBytes:${ids.one}:total`,
    `c_${"7".repeat(32)}`,
    `captureBytes:${ids.two}:total`,
  ]);
  const store = new SqliteStore(driver, { plans: { free: { name: "free", label: "Free", limits: [{ metric: "captureBytes", period: "total", max: 10_000 }] } } });
  expect(await store.transaction((s) => operations.getUsage(s, reviewer("Dana"), { projectId: ids.one }))).toMatchObject({
    rows: [{ metric: "captureBytes", period: "total", used: 1500, max: 10_000 }],
  });
});

/** The schema version just before `shortenLongProjectNames`, the migration the next three tests upgrade through. */
const BEFORE_NAME_LIMIT = 17;

test("SQLite: the name-shortening migration is the one after version 17", () => {
  expect((MIGRATIONS[BEFORE_NAME_LIMIT] as { name?: string }).name).toBe("shortenLongProjectNames");
});

test(`SQLite: upgrading a version ${BEFORE_NAME_LIMIT} database shortens project names longer than 200 characters and keeps the rest`, async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, BEFORE_NAME_LIMIT)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec(`PRAGMA user_version = ${BEFORE_NAME_LIMIT}`);
  const dana = `u_${"1".repeat(32)}`;
  driver.run("INSERT INTO users (id, token, name, email) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com')", [dana]);
  const names: Record<string, string> = {
    [`p_${"2".repeat(32)}`]: "x".repeat(900_000),
    [`p_${"3".repeat(32)}`]: "x".repeat(200),
    [`p_${"4".repeat(32)}`]: `${"x".repeat(199)}😀 and more`,
    // 150 characters, but 300 code units, as JavaScript and a browser count them.
    [`p_${"5".repeat(32)}`]: "😀".repeat(150),
    // SQLite's length() stops at a NUL character, so it can't find this one by length alone.
    [`p_${"6".repeat(32)}`]: `before\u0000${"x".repeat(1_000)}`,
    [`p_${"7".repeat(32)}`]: "Admin prototype",
  };
  for (const [id, name] of Object.entries(names)) {
    driver.run("INSERT INTO projects (id, name, tags, created_by, created_at) VALUES (?, ?, '[]', ?, 1)", [id, name, dana]);
  }
  new SqliteStore(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  const rows = driver.all<{ id: string; name: Uint8Array }>("SELECT id, CAST(name AS BLOB) AS name FROM projects_with_access");
  const stored = Object.fromEntries(rows.map((row) => [row.id, new TextDecoder().decode(row.name)]));
  expect(stored).toEqual(Object.fromEntries(Object.entries(names).map(([id, name]) => [id, shortenProjectName(name)])));
  expect(stored[`p_${"3".repeat(32)}`]).toBe("x".repeat(200));
  expect(stored[`p_${"2".repeat(32)}`]).not.toBe(names[`p_${"2".repeat(32)}`]);
  expect(stored[`p_${"6".repeat(32)}`]).toMatch(/^before\u0000x+… [0-9a-z]{11}$/);
});

test(`SQLite: upgrading a version ${BEFORE_NAME_LIMIT} database stored as UTF-16 shortens names without garbling them`, async () => {
  for (const encoding of ["UTF-16le", "UTF-16be"]) {
    const driver = bunDriver(new Database(":memory:"));
    driver.exec(`PRAGMA encoding = '${encoding}'`);
    for (const migration of MIGRATIONS.slice(0, BEFORE_NAME_LIMIT)) {
      if (typeof migration === "string") driver.exec(migration);
      else migration(driver);
    }
    driver.exec(`PRAGMA user_version = ${BEFORE_NAME_LIMIT}`);
    const dana = `u_${"1".repeat(32)}`;
    driver.run("INSERT INTO users (id, token, name, email) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com')", [dana]);
    const long = `prototype-${"é".repeat(300)}`;
    driver.run("INSERT INTO projects (id, name, tags, created_by, created_at) VALUES (?, ?, '[]', ?, 1)", [`p_${"2".repeat(32)}`, long, dana]);
    driver.run("INSERT INTO projects (id, name, tags, created_by, created_at) VALUES (?, ?, '[]', ?, 1)", [`p_${"3".repeat(32)}`, "Admin prototype", dana]);
    new SqliteStore(driver);
    const names = driver.all<{ name: string }>("SELECT name FROM projects_with_access ORDER BY id").map((row) => row.name);
    expect([encoding, names]).toEqual([encoding, [shortenProjectName(long), "Admin prototype"]]);
  }
});

test("SQLite: the name upgrade reads long names a few at a time", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, BEFORE_NAME_LIMIT)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec(`PRAGMA user_version = ${BEFORE_NAME_LIMIT}`);
  const dana = `u_${"1".repeat(32)}`;
  driver.run("INSERT INTO users (id, token, name, email) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com')", [dana]);
  for (let i = 0; i < 40; i++) {
    driver.run("INSERT INTO projects (id, name, tags, created_by, created_at) VALUES (?, ?, '[]', ?, 1)", [`p_${String(i).padStart(32, "0")}`, `${i}`.padEnd(300, "x"), dana]);
  }
  let largest = 0;
  const counting = { ...driver, all: <T,>(query: string, params?: unknown[]) => {
    const rows = driver.all<T>(query, params as never);
    if (query.includes("FROM projects")) largest = Math.max(largest, rows.length);
    return rows;
  } } as typeof driver;
  migrate(counting);
  expect(largest).toBeGreaterThan(0);
  expect(largest).toBeLessThanOrEqual(16);
  const names = driver.all<{ name: string }>("SELECT name FROM projects_with_access").map((row) => row.name);
  expect(names.every((name) => name.length <= 200)).toBe(true);
});

test("SQLite: message search finds word beginnings and accents, and treats search syntax as text", async () => {
  const store = new SqliteStore(bunDriver(new Database(":memory:")));
  const dana = reviewer("Dana");
  const projectId = await store.transaction((s) => operations.createProject(s, dana, { name: "P" }));
  const failed = { status: "failed" as const, failureReason: "x" };
  await store.transaction((s) => operations.createThread(s, dana, { projectId, anchor, body: "Le café est fermé", tags: [], capture: failed }));
  await store.transaction((s) => operations.createThread(s, dana, { projectId, anchor, body: 'Weird "quote" OR NEAR(x)', tags: [], capture: failed }));
  const search = (terms: string[]) => store.transaction(async (s) => (await s.messages.search(projectId, terms, 10)).map((message) => message.body));
  expect(await search(["cafe"])).toEqual(["Le café est fermé"]);
  expect(await search(["ferm"])).toEqual(["Le café est fermé"]);
  expect(await search(['"quote"', "NEAR(x)"])).toEqual(['Weird "quote" OR NEAR(x)']);
  expect(await search(["absent"])).toEqual([]);
});

test("SQLite: upgrading a version 14 database gives older threads a page key only when first shared, and new threads one each", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 14)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 14");
  const ids = { dana: `u_${"1".repeat(32)}`, organization: `o_${"2".repeat(32)}`, project: `p_${"3".repeat(32)}`, thread: `t_${"5".repeat(32)}` };
  driver.run("INSERT INTO users (id, token, name, email, home_organization_id) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com', ?)", [ids.dana, ids.organization]);
  driver.run("INSERT INTO organizations (id, name, created_by, created_at) VALUES (?, 'Dana''s organization', ?, 1)", [ids.organization, ids.dana]);
  driver.run("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', 1)", [`b_${"4".repeat(32)}`, ids.organization, ids.dana]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id) VALUES (?, 'One', '[]', ?, 1, ?)", [ids.project, ids.dana, ids.organization]);
  driver.run(
    `INSERT INTO threads (id, project_id, status, anchor, tags, capture, created_by, created_at, last_message_at, message_count, followers_ready)
     VALUES (?, ?, 'open', ?, '[]', '{"status":"failed","failureReason":"Blocked"}', ?, 1, 1, 0, 1)`,
    [ids.thread, ids.project, JSON.stringify(anchor), ids.dana],
  );
  const store = new SqliteStore(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  const keyOf = (id: string) => driver.get<{ page_key: string | null }>("SELECT page_key FROM threads WHERE id = ?", [id])?.page_key;
  expect(keyOf(ids.thread)).toBeNull();
  const dana = reviewer("Dana");
  const shared = await store.transaction((s) => operations.threadPageKey(s, dana, { threadId: ids.thread }));
  expect(keyOf(ids.thread)).toBe(shared);
  const page = await store.transaction((s) => operations.getThreadPage(s, dana, { key: shared }, { numItems: 40, cursor: null }));
  expect(page._id).toBe(ids.thread);
  const newer = await store.transaction((s) =>
    operations.createThread(s, dana, { projectId: ids.project, anchor, body: "New", tags: [], capture: { status: "failed", failureReason: "Blocked" } }),
  );
  expect(keyOf(newer)).toMatch(/^[A-Za-z0-9_-]{22}$/);
  // Keys are unique.
  expect(() => driver.run("UPDATE threads SET page_key = ? WHERE id = ?", [shared, newer])).toThrow();
});

test("SQLite: upgrading a version 16 database keeps its projects and remembers keyed creates", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 16)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 16");
  const ids = { dana: `u_${"1".repeat(32)}`, organization: `o_${"2".repeat(32)}`, project: `p_${"3".repeat(32)}` };
  driver.run("INSERT INTO users (id, token, name, email, home_organization_id) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com', ?)", [ids.dana, ids.organization]);
  driver.run("INSERT INTO organizations (id, name, created_by, created_at) VALUES (?, 'Dana''s organization', ?, 1)", [ids.organization, ids.dana]);
  driver.run("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', 1)", [`b_${"4".repeat(32)}`, ids.organization, ids.dana]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id) VALUES (?, 'One', '[]', ?, 1, ?)", [ids.project, ids.dana, ids.organization]);
  const store = new SqliteStore(driver, {});
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  const dana = reviewer("Dana");
  const keyed = () => store.transaction((s) => operations.createProject(s, dana, { name: "Two", idempotencyKey: "upgrade-key-0001" }));
  const two = await keyed();
  expect(await keyed()).toBe(two);
  const listed = await store.transaction((s) => listManageableProjects(s, dana));
  expect(listed.projects.map((project) => project.name)).toEqual(["One", "Two"]);
});

test("SQLite: upgrading a version 18 database marks projects that already have threads connected, at their first thread's page", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 18)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 18");
  const dana = `u_${"1".repeat(32)}`;
  const [used, unused, unreadable] = [`p_${"2".repeat(32)}`, `p_${"3".repeat(32)}`, `p_${"6".repeat(32)}`];
  driver.run("INSERT INTO users (id, token, name, email) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com')", [dana]);
  for (const id of [used, unused, unreadable]) driver.run("INSERT INTO projects (id, name, tags, created_by, created_at) VALUES (?, 'Pilot', '[]', ?, 1)", [id, dana]);
  const thread = (id: string, url: string, at: number, status = "open") =>
    driver.run(
      "INSERT INTO threads (id, project_id, status, anchor, tags, capture, created_by, created_at, last_message_at, message_count) VALUES (?, ?, ?, ?, '[]', '{\"status\":\"failed\",\"failureReason\":\"x\"}', ?, ?, ?, 1)",
      [id, used, status, JSON.stringify({ ...anchor, evidence: { ...anchor.evidence, url } }), dana, at, at],
    );
  thread(`t_${"5".repeat(32)}`, "https://second.example/b", 5_000);
  // An anchor stored without its page, or not as JSON, still counts, with no origin: no row stops the upgrade.
  for (const [id, stored, at] of [[`t_${"7".repeat(32)}`, "{}", 7_000], [`t_${"8".repeat(32)}`, "not json", 8_000]] as const) {
    driver.run(
      "INSERT INTO threads (id, project_id, status, anchor, tags, capture, created_by, created_at, last_message_at, message_count) VALUES (?, ?, 'open', ?, '[]', '{\"status\":\"failed\",\"failureReason\":\"x\"}', ?, ?, ?, 1)",
      [id, unreadable, stored, dana, at, at],
    );
  }
  // The first thread counts even once deleted: it was still left with the install.
  thread(`t_${"4".repeat(32)}`, "https://Acme-Proto.example:443/users/alex?x=1", 4_000, "deleted");
  new SqliteStore(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  const rows = driver.all<{ id: string; connected_at: number | null; connected_origin: string | null }>("SELECT id, connected_at, connected_origin FROM projects_with_access ORDER BY id");
  expect(rows).toEqual([
    { id: used, connected_at: 4_000, connected_origin: "https://acme-proto.example" },
    { id: unused, connected_at: null, connected_origin: null },
    { id: unreadable, connected_at: 7_000, connected_origin: null },
  ]);
});

test("SQLite: upgrading a version 20 database keeps its threads, which say nothing about how they were left; new ones do", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 20)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 20");
  const dana = `u_${"1".repeat(32)}`;
  const project = `p_${"2".repeat(32)}`;
  const old = `t_${"3".repeat(32)}`;
  driver.run("INSERT INTO users (id, token, name, email) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com')", [dana]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at) VALUES (?, 'Pilot', '[]', ?, 1)", [project, dana]);
  driver.run(
    "INSERT INTO threads (id, project_id, status, anchor, tags, capture, created_by, created_at, last_message_at, message_count) VALUES (?, ?, 'open', ?, '[]', '{\"status\":\"failed\",\"failureReason\":\"x\"}', ?, 5, 5, 1)",
    [old, project, JSON.stringify(anchor), dana],
  );
  const store = new SqliteStore(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  const kept = await store.transaction((s) => s.threads.get(old));
  expect([kept?._id, kept?.createdAt, kept !== null && "madeWith" in kept]).toEqual([old, 5, false]);
  const made = await store.transaction(async (s) => {
    const id = await s.threads.insert({ projectId: project, status: "open", anchor, tags: [], capture: { status: "failed", failureReason: "x" }, createdBy: dana, createdAt: 6, lastMessageAt: 6, messageCount: 1, madeWith: "extension" });
    return await s.threads.get(id);
  });
  expect(made?.madeWith).toBe("extension");
});

test("SQLite: upgrading a version 21 database keeps each project's address list, with no names and nothing hidden", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 21)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 21");
  const project = `p_${"2".repeat(32)}`;
  const organization = `o_${"4".repeat(32)}`;
  const address = `e_${"5".repeat(32)}`;
  driver.run("INSERT INTO project_addresses (id, project_id, organization_id, address, key, position) VALUES (?, ?, ?, 'https://qa.acme.com', 'https://qa.acme.com', 0)", [
    address,
    project,
    organization,
  ]);
  const store = new SqliteStore(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  expect(await store.transaction((s) => s.projectAddresses.forProject(project, 20))).toEqual([
    { _id: address, projectId: project, organizationId: organization, address: "https://qa.acme.com", key: "https://qa.acme.com", position: 0 },
  ]);
  await store.transaction((s) => s.projectAddresses.patch(address, { name: "QA", hidden: true }));
  expect((await store.transaction((s) => s.projectAddresses.forProject(project, 20)))[0]).toMatchObject({ name: "QA", hidden: true });
});

test("SQLite: upgrading a version 25 database keeps existing projects active and enables soft delete and restore", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 25)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 25");
  const dana = `u_${"1".repeat(32)}`;
  const org = `o_${"2".repeat(32)}`;
  const project = `p_${"3".repeat(32)}`;
  driver.run("INSERT INTO users (id, token, name, email, home_organization_id) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com', ?)", [dana, org]);
  driver.run("INSERT INTO organizations (id, name, created_by, created_at) VALUES (?, 'Dana Org', ?, 1)", [org, dana]);
  driver.run("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', 1)", [`b_${"4".repeat(32)}`, org, dana]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id) VALUES (?, 'Legacy App', '[]', ?, 1, ?)", [project, dana, org]);
  const store = new SqliteStore(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  const loaded = await store.transaction((s) => s.projects.get(project));
  expect(loaded?.deletedAt).toBeUndefined();
  expect(loaded?.deletedBy).toBeUndefined();
  expect(loaded?.purgeAfter).toBeUndefined();
  await store.transaction((s) => s.projects.patch(project, { deletion: { deletedAt: 100, deletedBy: dana, purgeAfter: 200 } }));
  expect(await store.transaction((s) => s.projects.inOrganization(org, 10))).toEqual([]);
  expect((await store.transaction((s) => s.projects.deletedInOrganization(org, 10))).map((p) => p._id)).toEqual([project]);
  await store.transaction((s) => s.projects.patch(project, { deletion: null }));
  expect((await store.transaction((s) => s.projects.inOrganization(org, 10))).map((p) => p._id)).toEqual([project]);
});

test("SQLite: upgrading a version 28 database adds startup_visibility with null defaulting to remember", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 28)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 28");
  const dana = `u_${"5".repeat(32)}`;
  const org = `o_${"6".repeat(32)}`;
  const project = `p_${"7".repeat(32)}`;
  driver.run("INSERT INTO users (id, token, name, email, home_organization_id) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com', ?)", [dana, org]);
  driver.run("INSERT INTO organizations (id, name, created_by, created_at) VALUES (?, 'Dana Org', ?, 1)", [org, dana]);
  driver.run("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', 1)", [`b_${"8".repeat(32)}`, org, dana]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id) VALUES (?, 'Pre-visibility App', '[]', ?, 1, ?)", [project, dana, org]);
  const store = new SqliteStore(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  expect((await store.transaction((s) => s.projects.get(project)))?.startupVisibility).toBeUndefined();
  const id = { tokenIdentifier: "https://auth.example|dana", name: "Dana", email: "dana@example.com", emailVerified: true, pictureUrl: null, profileVersion: null };
  expect((await store.transaction((s) => operations.getProject(s, id, { projectId: project }))).startupVisibility).toBe("remember");
  await store.transaction((s) => operations.setStartupVisibility(s, id, { projectId: project, startupVisibility: "hidden" }));
  expect((await store.transaction((s) => operations.getProject(s, id, { projectId: project }))).startupVisibility).toBe("hidden");
});

test("SQLite: readVersion uses a queued read-only SELECT without BEGIN IMMEDIATE once initialized and never sees uncommitted writes", async () => {
  const db = new Database(":memory:");
  const inner = bunDriver(db);
  const execCalls: string[] = [];
  const instrumented = {
    ...inner,
    exec: (sql: string) => {
      execCalls.push(sql);
      inner.exec(sql);
    },
  };
  const store = new SqliteStore(instrumented);
  execCalls.length = 0;

  // First read initializes the revision row inside a write transaction.
  const initial = await store.readVersion();
  expect(typeof initial).toBe("number");
  expect(execCalls.filter((s) => s === "BEGIN IMMEDIATE")).toHaveLength(1);
  execCalls.length = 0;

  // Subsequent reads run a queued read-only SELECT with zero BEGIN IMMEDIATE write locks.
  expect(await store.readVersion()).toBe(initial);
  expect(execCalls.filter((s) => s === "BEGIN IMMEDIATE")).toHaveLength(0);

  // A readVersion queued during a rolling-back transaction waits for rollback and never reads the uncommitted bump.
  let releaseWrite!: () => void;
  const writeHold = new Promise<void>((resolve) => (releaseWrite = resolve));
  let bumped!: () => void;
  const bumpedReady = new Promise<void>((resolve) => (bumped = resolve));
  const rollingBack = store
    .transaction(async () => {
      await store.bumpVersion();
      bumped();
      await writeHold;
      throw new Error("rollback");
    })
    .catch(() => "rolled-back");
  await bumpedReady;
  const queuedRead = store.readVersion();
  releaseWrite();
  expect(await rollingBack).toBe("rolled-back");
  expect(await queuedRead).toBe(initial);
  expect(execCalls.filter((s) => s === "BEGIN IMMEDIATE")).toHaveLength(1);
});

test("SQLite: listThreads reads a page's first messages, read states, and authors in one statement each", async () => {
  const base = bunDriver(new Database(":memory:"));
  const statements: string[] = [];
  const store = new SqliteStore({
    ...base,
    get: (sql, params) => (statements.push(sql), base.get(sql, params)),
    all: (sql, params) => (statements.push(sql), base.all(sql, params)),
  });
  const dana = reviewer("Dana");
  const people = [dana, reviewer("Lee"), reviewer("Sam")];
  const projectId = await store.transaction((s) => operations.createProject(s, dana, { name: "Batched", reviewAccess: "anyone" }));
  const list = async () => {
    statements.length = 0;
    const listed = await store.transaction((s) => operations.listThreads(s, dana, { projectId }, { numItems: 40, cursor: null }));
    return { authors: listed.page.map((thread) => thread.preview?.authorName), tables: statements.map((sql) => /FROM (\w+)/.exec(sql)![1]!) };
  };
  expect(await list()).toEqual({ authors: [], tables: ["users", "projects_with_access", "threads"] });
  const create = (author: typeof dana) =>
    store.transaction((s) => operations.createThread(s, author, { projectId, anchor, body: "Hi", tags: [], capture: { status: "failed", failureReason: "x" } }));
  // Dana's own record is already read, so her threads need no author read.
  await create(dana);
  await create(dana);
  const before = ["users", "projects_with_access", "threads", "threads", "read_states"];
  expect(await list()).toEqual({ authors: ["Dana", "Dana"], tables: before });
  for (let i = 0; i < 9; i++) await create(people[i % 3]!);
  expect(await list()).toEqual({ authors: ["Dana", "Dana", ...Array(3).fill(["Dana", "Lee", "Sam"]).flat()], tables: [...before, "users"] });
});

test("SQLite: listParticipants and listParticipantsNamed read candidate users in bounded batches", async () => {
  const base = bunDriver(new Database(":memory:"));
  const queries: { sql: string; paramCount: number }[] = [];
  const store = new SqliteStore({
    ...base,
    get: (sql, params) => (queries.push({ sql, paramCount: params?.length ?? 0 }), base.get(sql, params)),
    all: (sql, params) => (queries.push({ sql, paramCount: params?.length ?? 0 }), base.all(sql, params)),
  });
  const dana = reviewer("Dana");
  const projectId = await store.transaction((s) => operations.createProject(s, dana, { name: "Batched Mentions", reviewAccess: "anyone" }));
  await store.transaction(async (s) => {
    for (let i = 1; i <= 250; i++) {
      const userId = await s.users.insert({
        tokenIdentifier: `https://auth.example|person-${i}`,
        name: `Person${String(i).padStart(3, "0")}`,
        email: `person-${i}@example.com`,
        imageUrl: null,
      });
      await s.participants.insert({ projectId, userId, lastActiveAt: 1_000 + i });
    }
  });
  const userBatches = () => queries.filter((entry) => /FROM users WHERE id IN/.test(entry.sql)).map((entry) => entry.paramCount);

  // Empty query reads one small batch (16) and stops at 8 matches.
  queries.length = 0;
  const empty = await store.transaction((s) => operations.listParticipants(s, dana, { projectId, query: "" }));
  expect(empty.map((person) => person.name)).toEqual(["Person250", "Person249", "Person248", "Person247", "Person246", "Person245", "Person244", "Person243"]);
  expect(userBatches()).toEqual([16]);
  expect(queries).toHaveLength(14);

  // Non-matching query scans all 200 candidates in 4 growing batches, never one-by-one.
  queries.length = 0;
  expect(await store.transaction((s) => operations.listParticipants(s, dana, { projectId, query: "zzz" }))).toEqual([]);
  expect(userBatches()).toEqual([16, 32, 64, 88]);
  expect(queries).toHaveLength(9);

  // Exact-name lookup across 250 participants chunks into batches of at most 200 IDs.
  queries.length = 0;
  const named = await store.transaction((s) => operations.listParticipantsNamed(s, dana, { projectId, name: "Person001" }));
  expect(named.complete).toBe(true);
  expect(named.people.map((person) => person.name)).toEqual(["Person001"]);
  expect(userBatches()).toEqual([200, 50]);
  expect(queries).toHaveLength(5);

  // A thread's creator who completes the list ends the search before the thread's followers are read.
  const kim = reviewer("Kim Creator");
  const threadId = await store.transaction((s) =>
    operations.createThread(s, kim, { projectId, anchor, body: "Hi", tags: [], capture: { status: "failed", failureReason: "x" } }),
  );
  await store.transaction(async (s) => {
    for (let i = 1; i <= 200; i++) {
      const name = i <= 7 ? `Kim ${i}` : `Later ${i}`;
      const userId = await s.users.insert({ tokenIdentifier: `https://auth.example|later-${i}`, name, email: `later-${i}@example.com`, imageUrl: null });
      await s.participants.insert({ projectId, userId, lastActiveAt: Date.now() + 1_000 + i });
    }
  });
  queries.length = 0;
  const suggested = await store.transaction((s) => operations.listParticipants(s, dana, { projectId, threadId, query: "kim" }));
  expect(suggested.map((person) => person.name)).toEqual([...[7, 6, 5, 4, 3, 2, 1].map((i) => `Kim ${i}`), "Kim Creator"]);
  expect(queries.filter((entry) => /FROM thread_followers/.test(entry.sql))).toEqual([]);
});

test("SQLite: opening and exporting a 50-comment thread read each person once in bounded batches", async () => {
  const base = bunDriver(new Database(":memory:"));
  const queries: { sql: string; paramCount: number }[] = [];
  const store = new SqliteStore({
    ...base,
    get: (sql, params) => (queries.push({ sql, paramCount: params?.length ?? 0 }), base.get(sql, params)),
    all: (sql, params) => (queries.push({ sql, paramCount: params?.length ?? 0 }), base.all(sql, params)),
  });
  const people = ["Dana", "Lee", "Sam", "Riley", "Alex", "Jordan"].map((name) => reviewer(name));
  const dana = people[0]!;
  const projectId = await store.transaction((s) => operations.createProject(s, dana, { name: "Batched Thread", reviewAccess: "anyone" }));
  const userIds: string[] = [];
  for (const person of people) {
    await store.transaction((s) =>
      operations.createThread(s, person, { projectId, anchor, body: `Seed ${person.name}`, tags: [], capture: { status: "failed", failureReason: "x" } }),
    );
    const record = await store.transaction((s) => s.users.byToken(person.tokenIdentifier));
    userIds.push(record!._id);
  }
  const threadId = await store.transaction((s) =>
    operations.createThread(s, dana, {
      projectId,
      anchor,
      body: "Opening",
      tags: [],
      capture: { status: "failed", failureReason: "x" },
      mentions: people.slice(1).map((p, i) => ({ userId: userIds[i + 1]!, label: p.name! })),
    }),
  );
  for (let i = 1; i < 50; i++) {
    const mentionIdx = (i + 1) % people.length;
    await store.transaction((s) =>
      operations.reply(s, people[i % people.length]!, {
        threadId,
        body: `Reply ${i}`,
        revision: null,
        mentions: [{ userId: userIds[mentionIdx]!, label: people[mentionIdx]!.name! }],
      }),
    );
  }
  await store.transaction((s) => operations.setStatus(s, people[1]!, { threadId, status: "resolved" }));
  const moved = {
    screen: "user-details",
    viewState: { tab: "roles" },
    target: { purposeId: "user-details.role", recordKey: "user:alex", clues: { tagName: "div", role: null, label: "Role", path: "main:1/div:2" } },
    scope: "record" as const,
  };
  await store.transaction((s) => operations.reattach(s, people[2]!, { threadId, location: moved }));

  const userBatches = () => queries.filter((entry) => /FROM users WHERE id IN/.test(entry.sql)).map((entry) => entry.paramCount);

  // Page 1 (40 messages + 44 mentions + status/reattach) and page 2 (10 messages + 10 mentions) each take 6 statements.
  queries.length = 0;
  const page1 = await store.transaction((s) => operations.getThread(s, dana, { threadId }, { numItems: 40, cursor: null }));
  expect(page1.page).toHaveLength(40);
  expect(page1.statusChangedByName).toBe("Lee");
  expect(page1.reattachedByName).toBe("Sam");
  expect(userBatches()).toEqual([5]);
  expect(queries).toHaveLength(6);

  queries.length = 0;
  const page2 = await store.transaction((s) => operations.getThread(s, dana, { threadId }, { numItems: 40, cursor: page1.continueCursor }));
  expect(page2.page).toHaveLength(10);
  expect(page2.isDone).toBe(true);
  expect(userBatches()).toEqual([5]);
  expect(queries).toHaveLength(6);

  // Exporting the same 50-comment thread takes 5 statements per page (one batch of the 5 other authors).
  queries.length = 0;
  const exp1 = await store.transaction((s) => operations.exportThreads(s, dana, { projectId, threadIds: [threadId], threadIndex: 0 }, { numItems: 40, cursor: null }));
  expect(exp1.page).toHaveLength(40);
  expect(userBatches()).toEqual([5]);
  expect(queries).toHaveLength(5);

  queries.length = 0;
  const exp2 = await store.transaction((s) =>
    operations.exportThreads(s, dana, { projectId, threadIds: [threadId], threadIndex: 0 }, { numItems: 40, cursor: exp1.continueCursor }),
  );
  expect(exp2.page).toHaveLength(10);
  expect(exp2.isDone).toBe(true);
  expect(userBatches()).toEqual([5]);
  expect(queries).toHaveLength(5);

  // A 1-comment thread authored by the viewer needs no extra user query at all.
  const ownThread = await store.transaction((s) =>
    operations.createThread(s, dana, { projectId, anchor, body: "Just me", tags: [], capture: { status: "failed", failureReason: "x" } }),
  );
  queries.length = 0;
  const own = await store.transaction((s) => operations.getThread(s, dana, { threadId: ownThread }, { numItems: 40, cursor: null }));
  expect(own.page[0]!.author.name).toBe("Dana");
  expect(userBatches()).toEqual([]);
  expect(queries).toHaveLength(5);

  // A 1-comment thread authored by someone else reads only that one author.
  const otherThread = await store.transaction((s) =>
    operations.createThread(s, people[1]!, { projectId, anchor, body: "Lee only", tags: [], capture: { status: "failed", failureReason: "x" } }),
  );
  queries.length = 0;
  const other = await store.transaction((s) => operations.getThread(s, dana, { threadId: otherThread }, { numItems: 40, cursor: null }));
  expect(other.page[0]!.author.name).toBe("Lee");
  expect(userBatches()).toEqual([1]);

  // More than 200 distinct people on one page are split into batches of at most 200 IDs.
  const crowdThread = await store.transaction((s) =>
    operations.createThread(s, dana, { projectId, anchor, body: "Crowd", tags: [], capture: { status: "failed", failureReason: "x" } }),
  );
  const crowdIds: string[] = [];
  await store.transaction(async (s) => {
    for (let i = 1; i <= 250; i++) {
      crowdIds.push(
        await s.users.insert({
          tokenIdentifier: `https://auth.example|crowd-${i}`,
          name: `Crowd ${i}`,
          email: `crowd-${i}@example.com`,
          imageUrl: null,
        }),
      );
    }
    const now = Date.now();
    for (let offset = 0; offset < crowdIds.length; offset += 20) {
      const slice = crowdIds.slice(offset, offset + 20);
      await s.messages.insert({
        threadId: crowdThread,
        authorId: userIds[0]!,
        body: `Wave ${offset}`,
        createdAt: now + offset + 1,
        editedAt: null,
        revision: null,
        mentions: slice.map((id, idx) => ({ userId: id, label: `Label ${offset + idx + 1}` })),
        projectId,
      });
    }
  });
  queries.length = 0;
  const crowd = await store.transaction((s) => operations.getThread(s, dana, { threadId: crowdThread }, { numItems: 40, cursor: null }));
  expect(crowd.page.flatMap((m) => m.mentions).map((m) => m.name)).toEqual(Array.from({ length: 250 }, (_, i) => `Crowd ${i + 1}`));
  expect(userBatches()).toEqual([200, 50]);
});

test("SQLite: a search with 50 results takes at most 35 statements", async () => {
  const base = bunDriver(new Database(":memory:"));
  const statements: string[] = [];
  const store = new SqliteStore({
    ...base,
    run: (sql, params) => (statements.push(sql), base.run(sql, params)),
    get: (sql, params) => (statements.push(sql), base.get(sql, params)),
    all: (sql, params) => (statements.push(sql), base.all(sql, params)),
  });
  await expectBatchedSearch(store, statements);
});

test("SQLite: reading by a list of IDs sends one statement for 200, and never more than 200 IDs in one", async () => {
  const base = bunDriver(new Database(":memory:"));
  const listed: number[] = [];
  const store = new SqliteStore({ ...base, all: (sql, params) => (listed.push(params?.length ?? 0), base.all(sql, params)) });
  const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}_${i.toString(16).padStart(32, "0")}`);
  await store.transaction(async (s) => {
    for (const read of [(count: number) => s.threads.getMany(ids("t", count)), (count: number) => s.users.getMany(ids("u", count)), (count: number) => s.messages.firstForThreads(ids("t", count))]) {
      for (const [count, expected] of [[0, []], [40, [40]], [200, [200]], [201, [200, 1]], [1_000, [200, 200, 200, 200, 200]]] as const) {
        listed.length = 0;
        await read(count);
        expect(listed).toEqual([...expected]);
      }
    }
    listed.length = 0;
    await s.users.getMany([...ids("u", 150), ...ids("u", 150)]);
    expect(listed).toEqual([150]);
    // Read states also send whose they are, once a statement.
    for (const [count, expected] of [[0, []], [200, [201]], [250, [201, 51]]] as const) {
      listed.length = 0;
      await s.readStates.findForThreads(ids("u", 1)[0]!, [...ids("t", count), ...ids("t", count)]);
      expect(listed).toEqual([...expected]);
    }
  });
});

test("SQLite: openStore from file path drains queued work, closes deterministically and idempotently, and never closes external drivers", async () => {
  const dir = mkdtempSync(join(tmpdir(), "critiqs-close-"));
  try {
    const dbPath = join(dir, "owned.sqlite");
    const owned = await openStore(dbPath);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const events: string[] = [];
    const inFlight = owned.transaction(async () => {
      events.push("tx-start");
      await gate;
      events.push("tx-end");
      return "ok";
    });
    // Start closing while a transaction is active; new work rejects immediately while queued work drains cleanly.
    const close1 = owned.close().then(() => events.push("closed-1"));
    const close2 = owned.close().then(() => events.push("closed-2"));
    await expect(owned.transaction(async () => "late")).rejects.toThrow("closed");
    await expect(owned.readVersion()).rejects.toThrow("closed");
    release();
    expect(await inFlight).toBe("ok");
    await Promise.all([close1, close2]);
    // A subsequent close is also an idempotent no-op.
    await owned.close();
    expect(events.slice(0, 2)).toEqual(["tx-start", "tx-end"]);

    // Init failure on a newer schema version closes the file handle rather than leaking it.
    const futurePath = join(dir, "future.sqlite");
    const prep = new Database(futurePath, { create: true });
    prep.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    prep.close();
    await expect(openStore(futurePath)).rejects.toThrow("upgrade Critiqs");

    // External driver: close() drains work but NEVER closes the caller's Database instance.
    const externalDb = new Database(":memory:");
    let externalClosed = false;
    const origClose = externalDb.close.bind(externalDb);
    externalDb.close = (...args: Parameters<typeof externalDb.close>) => {
      externalClosed = true;
      return origClose(...args);
    };
    const externalStore = await openStore(bunDriver(externalDb));
    await externalStore.readVersion();
    await externalStore.close();
    expect(externalClosed).toBe(false);
    // Caller can still query the external database directly.
    expect(externalDb.query<{ one: number }, []>("SELECT 1 AS one").get()?.one).toBe(1);
    origClose();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SQLite: upgrading a version 29 database defaults existing memberships and invites to all projects, backfills creator rows, and creates project_memberships and project_invites", async () => {
  const driver = bunDriver(new Database(":memory:"));
  for (const migration of MIGRATIONS.slice(0, 29)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 29");
  const dana = `u_${"1".repeat(32)}`;
  const lee = `u_${"2".repeat(32)}`;
  const former = `u_${"8".repeat(32)}`;
  const org = `o_${"3".repeat(32)}`;
  const proj = `p_${"4".repeat(32)}`;
  const leeProj = `p_${"9".repeat(32)}`;
  const formerProj = `p_${"a".repeat(32)}`;
  const inviteId = `i_${"5".repeat(32)}`;
  driver.run("INSERT INTO users (id, token, name, email, home_organization_id) VALUES (?, 'https://auth.example|dana', 'Dana', 'dana@example.com', ?)", [dana, org]);
  driver.run("INSERT INTO users (id, token, name, email) VALUES (?, 'https://auth.example|lee', 'Lee', 'lee@example.com')", [lee]);
  driver.run("INSERT INTO users (id, token, name, email) VALUES (?, 'https://auth.example|former', 'Former', 'former@example.com')", [former]);
  driver.run("INSERT INTO organizations (id, name, created_by, created_at) VALUES (?, 'Dana Org', ?, 1)", [org, dana]);
  driver.run("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'admin', 1)", [`b_${"6".repeat(32)}`, org, dana]);
  driver.run("INSERT INTO memberships (id, organization_id, user_id, role, created_at) VALUES (?, ?, ?, 'member', 2)", [`b_${"7".repeat(32)}`, org, lee]);
  driver.run("INSERT INTO invites (id, organization_id, email, role, invited_by, created_at) VALUES (?, ?, 'riley@example.com', 'member', ?, 3)", [inviteId, org, dana]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id, review_access) VALUES (?, 'Legacy App', '[]', ?, 1, ?, 'organization')", [proj, dana, org]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id, review_access) VALUES (?, 'Lee App', '[]', ?, 2, ?, 'organization')", [leeProj, lee, org]);
  driver.run("INSERT INTO projects (id, name, tags, created_by, created_at, organization_id, review_access) VALUES (?, 'Former App', '[]', ?, 3, ?, 'organization')", [formerProj, former, org]);

  const store = new SqliteStore(driver);
  expect(driver.get<{ user_version: number }>("PRAGMA user_version")?.user_version).toBe(SCHEMA_VERSION);
  expect((await store.transaction((s) => s.memberships.find(org, lee)))?.projectScope).toBe("all");
  expect((await store.transaction((s) => s.invites.get(inviteId)))?.projectScope).toBe("all");
  // Creators still in the org receive backfilled explicit rows; former members do not.
  expect((await store.transaction((s) => s.projectMemberships.find(proj, dana)))?.userId).toBe(dana);
  expect((await store.transaction((s) => s.projectMemberships.find(leeProj, lee)))?.userId).toBe(lee);
  expect(await store.transaction((s) => s.projectMemberships.find(formerProj, former))).toBeNull();

  await store.transaction((s) => operations.setReviewAccess(s, reviewer("Dana"), { projectId: leeProj, reviewAccess: "invited" }));
  await store.transaction((s) => removeProjectMember(s, reviewer("Dana"), { projectId: leeProj, userId: lee }));
  for (let attempt = 0; attempt < 2; attempt++) {
    driver.exec(BACKFILL_CREATOR_MEMBERSHIPS);
    expect(driver.get("SELECT changes() AS added")).toEqual({ added: 0 });
    expect(await store.transaction((s) => s.projectMemberships.find(leeProj, lee))).toBeNull();
    await expect(store.transaction((s) => operations.getProject(s, reviewer("Lee"), { projectId: leeProj }))).rejects.toMatchObject({ code: "forbidden" });
  }


  // New tables and "invited" reviewAccess work after upgrade.
  await store.transaction(async (s) => {
    await s.projects.patch(proj, { reviewAccess: "invited" });
    await s.projectMemberships.insert({ organizationId: org, projectId: proj, userId: lee, addedBy: dana, createdAt: 10 });
    await s.projectInvites.insert({ organizationId: org, projectId: proj, email: "sam@example.com", invitedBy: dana, createdAt: 11 });
  });
  expect((await store.transaction((s) => s.projects.get(proj)))?.reviewAccess).toBe("invited");
  expect((await store.transaction((s) => s.projectMemberships.find(proj, lee)))?.userId).toBe(lee);
  expect((await store.transaction((s) => s.projectInvites.findPending(proj, "sam@example.com")))?.email).toBe("sam@example.com");
});

test("SQLite: pre-upgrade readers cannot use the old access rules after migration", () => {
  const db = new Database(":memory:");
  const driver = bunDriver(db);
  for (const migration of MIGRATIONS.slice(0, 29)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 29");
  const old = [
    db.query("SELECT * FROM projects WHERE id = ?"),
    db.query("SELECT * FROM memberships WHERE user_id = ?"),
    db.query("SELECT * FROM invites WHERE email = ? AND accepted_at IS NULL"),
  ];
  for (const statement of old) expect(statement.all("old")).toEqual([]);
  new SqliteStore(driver);
  for (const statement of old) expect(() => statement.all("old")).toThrow(/no such table/);
  db.close();
});

test("SQLite: v30 invitations keep their age and a running v30 reader fails closed", async () => {
  const db = new Database(":memory:");
  const driver = bunDriver(db);
  for (const migration of MIGRATIONS.slice(0, 30)) {
    if (typeof migration === "string") driver.exec(migration);
    else migration(driver);
  }
  driver.exec("PRAGMA user_version = 30");
  driver.exec("INSERT INTO project_invites (id, organization_id, project_id, email, invited_by, created_at) VALUES ('one', 'org', 'proj', 'sam@example.com', 'admin', 42)");
  const old = db.query("SELECT id FROM project_invites WHERE email = ? AND accepted_at IS NULL");
  expect(old.all("sam@example.com")).toEqual([{ id: "one" }]);
  const store = new SqliteStore(driver);
  expect(() => old.all("sam@example.com")).toThrow(/no such table/);
  expect(await store.transaction((s) => s.projectInvites.get("one"))).toMatchObject({ createdAt: 42, expiresAt: 604800042 });
  db.close();
});
