import { expect, test } from "bun:test";
import { PROJECT_RESTORE_WINDOW_MS } from "@critiqs/core";
import { DEFAULT_PLANS, type Plan, usageKey, utcDay } from "../src/limits.ts";
import * as ops from "../src/operations.ts";
import { setProjectAddresses, recordProjectOpened } from "../src/project-addresses.ts";
import { deleteProject, purgeExpiredProjects } from "../src/project-deletion.ts";
import type { ServerStore } from "../src/server-store.ts";
import { setProjectThumbnail } from "../src/thumbnails.ts";
import { anchor, reviewer } from "./contract.ts";
import { pngFile } from "./images.ts";

export interface SqlPurgeHarness {
  store: ServerStore;
  /** Runs a raw read-only count query against the test store's schema. */
  count(sql: string, params?: (string | number)[]): Promise<number>;
}

const PNG_SMALL = pngFile(64, 64);
const PNG_OTHER = pngFile(80, 80);

/**
 * Parity tests for permanent hard-purge of expired soft-deleted projects on
 * self-hosted SQL stores (SQLite and Postgres).
 */
export function defineSqlProjectPurgeTests(name: string, fresh: (plans?: Record<string, Plan>) => SqlPurgeHarness) {
  const dana = reviewer("Dana");
  const lee = reviewer("Lee");
  const kim = reviewer("Kim");
  const start = Date.now();
  const expiredAt = start + PROJECT_RESTORE_WINDOW_MS;

  test(`${name}: never purges active projects or soft-deleted projects before purgeAfter, and keeps captureBytes until purge`, async () => {
    const h = fresh({ free: { ...DEFAULT_PLANS.free!, limits: [{ metric: "projects", period: "total", max: 10 }, { metric: "captureBytes", period: "total", max: 100_000 }] } });
    const activeId = await h.store.transaction((s) => ops.createProject(s, dana, { name: "Active App" }));
    const orgId = (await h.store.transaction((s) => ops.getProject(s, dana, { projectId: activeId }))).organization!.id;
    const deletedId = await h.store.transaction((s) => ops.createProject(s, dana, { name: "Soft Deleted App", organizationId: orgId }));

    const fileA = await h.store.saveFile(PNG_SMALL, "image/png");
    const fileB = await h.store.saveFile(PNG_OTHER, "image/png");
    await h.store.transaction((s) =>
      ops.createThread(s, dana, { projectId: activeId, anchor, body: "Active comment", tags: [], capture: { status: "captured", fileId: fileA } }),
    );
    await h.store.transaction((s) =>
      ops.createThread(s, dana, { projectId: deletedId, anchor, body: "Deleted comment", tags: [], capture: { status: "captured", fileId: fileB } }),
    );

    const beforeTotal = (await h.store.transaction((s) => s.usage.find(usageKey("captureBytes", "total", orgId, ""))))!.count;
    expect(beforeTotal).toBe(PNG_SMALL.byteLength + PNG_OTHER.byteLength);

    await h.store.transaction((s) => deleteProject(s, dana, { projectId: deletedId }, start));

    // Soft delete keeps captureBytes counted during the 30-day restore window.
    expect((await h.store.transaction((s) => s.usage.find(usageKey("captureBytes", "total", orgId, ""))))!.count).toBe(beforeTotal);

    // Running purge 1 ms before purgeAfter touches nothing.
    const beforeDue = await purgeExpiredProjects(h.store, { now: expiredAt - 1 });
    expect(beforeDue).toEqual({ purgedProjects: 0, batches: 1 });
    expect(await h.store.transaction((s) => s.projects.get(activeId))).not.toBeNull();
    expect(await h.store.transaction((s) => s.projects.get(deletedId))).not.toBeNull();
    expect(await h.store.readFile(fileA)).not.toBeNull();
    expect(await h.store.readFile(fileB)).not.toBeNull();
    expect((await h.store.transaction((s) => s.usage.find(usageKey("captureBytes", "total", orgId, ""))))!.count).toBe(beforeTotal);
  });

  test(`${name}: purges expired project across all self-hosted tables, FTS/search, files, and mutedProjects while preserving active sibling and historical counters`, async () => {
    const plans: Record<string, Plan> = {
      free: {
        name: "free",
        label: "Free",
        limits: [
          { metric: "projects", period: "total", max: 10 },
          { metric: "captureBytes", period: "total", max: 1_000_000 },
          { metric: "messages", period: "month", max: 1_000 },
          { metric: "reviewers", period: "month", max: 100 },
          { metric: "aiCredits", period: "month", max: 1_000 },
        ],
      },
    };
    const h = fresh(plans);

    // Create two projects in the same organization: one to expire & purge, one to stay active.
    const expiredId = await h.store.transaction((s) =>
      ops.createProject(s, dana, { name: "Doomed App", reviewUrl: "https://doomed.example", idempotencyKey: "key-doomed", reviewAccess: "anyone" }),
    );
    const orgId = (await h.store.transaction((s) => ops.getProject(s, dana, { projectId: expiredId }))).organization!.id;
    const activeId = await h.store.transaction((s) =>
      ops.createProject(s, dana, { name: "Survivor App", reviewUrl: "https://survivor.example", organizationId: orgId, idempotencyKey: "key-survivor", reviewAccess: "anyone" }),
    );

    const danaUser = (await h.store.transaction((s) => ops.requireUser(s, dana)))!;
    const leeUser = (await h.store.transaction((s) => ops.requireUser(s, lee)))!;
    const kimUser = (await h.store.transaction((s) => ops.requireUser(s, kim)))!;

    // Seed every project-scoped table for BOTH expiredId and activeId.
    const seedProjectData = async (projectId: string, tokenWord: string) => {
      await h.store.transaction((s) => setProjectAddresses(s, dana, { projectId, addresses: [`https://${tokenWord}.example`] }));
      await h.store.transaction((s) => recordProjectOpened(s, dana, { projectId }));
      await h.store.transaction((s) => recordProjectOpened(s, lee, { projectId }));

      const thumbFile = await h.store.saveFile(PNG_SMALL, "image/png");
      await h.store.transaction((s) => setProjectThumbnail(s, dana, { projectId, fileId: thumbFile, source: "custom" }, start));

      const cap1 = await h.store.saveFile(PNG_SMALL, "image/png");
      const cap2 = await h.store.saveFile(PNG_OTHER, "image/png");
      const openThreadId = await h.store.transaction((s) =>
        ops.createThread(s, dana, {
          projectId,
          anchor,
          body: `Unique${tokenWord}Alpha #${tokenWord}tag`,
          tags: ["Bug"],
          capture: { status: "captured", fileId: cap1 },
        }),
      );
      const deletedThreadId = await h.store.transaction((s) =>
        ops.createThread(s, dana, {
          projectId,
          anchor,
          body: `Unique${tokenWord}Deleted`,
          tags: ["Bug"],
          capture: { status: "captured", fileId: cap2 },
        }),
      );
      const replyId = await h.store.transaction((s) =>
        ops.reply(s, lee, { threadId: openThreadId, body: `Reply ${tokenWord} @Dana`, revision: null, mentions: [{ userId: danaUser._id, label: "Dana" }] }),
      );
      await h.store.transaction((s) => ops.toggleReaction(s, dana, { messageId: replyId, emoji: "👍" }));
      await h.store.transaction((s) => ops.markRead(s, dana, { threadId: openThreadId, seenThrough: start + 10_000 }));
      await h.store.transaction((s) => ops.markRead(s, lee, { threadId: deletedThreadId, seenThrough: start + 10_000 }));
      await h.store.transaction((s) => ops.removeThread(s, dana, { threadId: deletedThreadId }));

      const payloadFile = await h.store.saveFile(new TextEncoder().encode(JSON.stringify({ subject: tokenWord })), "application/json");
      await h.store.transaction(async (s) => {
        await s.openedProjects.insert({ userId: leeUser._id, projectId, openedAt: start });
        await s.tagGroups.insert({
          projectId,
          name: `Group ${tokenWord}`,
          nameKey: `group ${tokenWord}`,
          origin: "human",
          createdAt: start,
          updatedAt: start,
        });
        const deliveryId = await s.deliveries.insert({
          recipientId: danaUser._id,
          projectId,
          threadId: openThreadId,
          status: "sent",
          attempts: 1,
          dueAt: start,
          createdAt: start,
          finishedAt: start + 1000,
        });
        await s.deliveries.patch(deliveryId, { payload: { fileId: payloadFile, to: "dana@example.com" } });
        await s.notifications.insert({
          deliveryId,
          recipientId: danaUser._id,
          messageId: replyId,
          authorId: leeUser._id,
          createdAt: start,
          kind: "mention",
        });
        await s.replyEmailJobs.insert({
          projectId,
          threadId: openThreadId,
          messageId: replyId,
          authorId: leeUser._id,
          createdAt: start,
          position: 2,
          stage: "notify",
          cursor: null,
        });
        await s.aiSettings.insert({
          projectId,
          enabled: true,
          mode: "managed",
          epoch: 1,
          updatedAt: start,
          updatedBy: danaUser._id,
        });
        await s.planAlerts.insert({
          organizationId: orgId,
          kind: projectId === expiredId ? "included" : "paused",
          month: "2026-12",
          plan: "free",
          planLabel: "Free",
          included: 200,
          projectId,
          status: "sent",
          attempts: 1,
          dueAt: start,
          createdAt: start,
          finishedAt: start + 500,
        });
        await s.developerSends.insert({
          projectId,
          email: `dev-${tokenWord}@example.com`,
          sentBy: danaUser._id,
          createdAt: start,
          reservedAt: start,
          emailNumber: 0,
          attempts: [{ at: start, answer: "accepted" }],
        });
        await s.projectMemberships.insert({
          organizationId: orgId,
          projectId,
          userId: leeUser._id,
          addedBy: danaUser._id,
          createdAt: start,
        });
        await s.projectInvites.insert({
          organizationId: orgId,
          projectId,
          email: `invite-${tokenWord}@example.com`,
          invitedBy: danaUser._id,
          createdAt: start,
        });
      });

      return { thumbFile, cap1, cap2, payloadFile, openThreadId, deletedThreadId };
    };

    const doomed = await seedProjectData(expiredId, "doomed");
    const survivor = await seedProjectData(activeId, "survivor");

    // Seed preferences with both projects muted (plus a user with only active muted), personal AI settings, and a session.
    await h.store.withServer(async (records, s) => {
      await s.preferences.insert({ userId: danaUser._id, mentionEmails: true, mutedProjects: [expiredId, activeId] });
      await s.preferences.insert({ userId: leeUser._id, mentionEmails: true, mutedProjects: [expiredId] });
      await s.preferences.insert({ userId: kimUser._id, mentionEmails: true, mutedProjects: [activeId] });
      await s.personalAiSettings.insert({ userId: danaUser._id, enabled: true, mode: "managed", epoch: 1, updatedAt: start });
      await records.sessions.start("unused-attempt", { tokenHash: "sess-hash-1", userId: danaUser._id, createdAt: start, endsAt: expiredAt + 10_000 }, start);
      await s.usage.insert({ key: usageKey("aiCredits", "month", orgId, utcDay(start)), count: 42 });
    });

    const today = utcDay(Date.now());
    const expectedActiveBytes = PNG_SMALL.byteLength + PNG_OTHER.byteLength;
    const expectedExpiredBytes = PNG_SMALL.byteLength + PNG_OTHER.byteLength;
    expect((await h.store.transaction((s) => s.usage.find(usageKey("captureBytes", "total", orgId, ""))))!.count).toBe(
      expectedActiveBytes + expectedExpiredBytes,
    );
    const messagesMonthBefore = (await h.store.transaction((s) => s.usage.find(usageKey("messages", "month", expiredId, today))))?.count ?? 0;
    const reviewersMonthBefore = (await h.store.transaction((s) => s.usage.find(usageKey("reviewers", "month", expiredId, today))))?.count ?? 0;
    expect(messagesMonthBefore).toBeGreaterThan(0);
    expect(reviewersMonthBefore).toBeGreaterThan(0);

    // Soft delete doomed project (note: soft delete also clears reply_email_jobs; re-insert one to verify hard purge deletes any residual job too).
    await h.store.transaction((s) => deleteProject(s, dana, { projectId: expiredId }, start));
    await h.store.transaction(async (s) => {
      const msg = (await s.messages.first(doomed.openThreadId))!;
      await s.replyEmailJobs.insert({
        projectId: expiredId,
        threadId: doomed.openThreadId,
        messageId: msg._id,
        authorId: danaUser._id,
        createdAt: start,
        position: 1,
        stage: "notify",
        cursor: null,
      });
    });

    // Purge with a tiny batchSize (2) to force many paginated transactions across all tables and preferences.
    const result = await purgeExpiredProjects(h.store, { now: expiredAt, batchSize: 2 });
    expect(result.purgedProjects).toBe(1);
    expect(result.batches).toBeGreaterThan(10);

    // Verify ZERO rows remain for expiredId across every project-scoped table.
    expect(await h.count("SELECT count(*) AS count FROM projects_with_access WHERE id = ?", [expiredId])).toBe(0);
    for (const table of [
      "project_addresses",
      "opened_projects",
      "project_memberships",
      "project_invites_with_expiry",
      "project_creations",
      "threads",
      "participants",
      "deliveries",
      "reply_email_jobs",
      "tags",
      "tag_groups",
      "thread_tags",
      "ai_settings",
      "plan_alerts",
      "developer_sends",
    ]) {
      expect({ table, doomed: await h.count(`SELECT count(*) AS count FROM ${table} WHERE project_id = ?`, [expiredId]) }).toEqual({ table, doomed: 0 });
      expect({ table, active: (await h.count(`SELECT count(*) AS count FROM ${table} WHERE project_id = ?`, [activeId])) > 0 }).toEqual({ table, active: true });
    }
    for (const table of ["messages", "reactions", "read_states", "thread_followers"]) {
      expect(await h.count(`SELECT count(*) AS count FROM ${table} WHERE thread_id IN (?, ?)`, [doomed.openThreadId, doomed.deletedThreadId])).toBe(0);
    }
    // Notifications for doomed project's deliveries are gone; only survivor's remain.
    expect(await h.count("SELECT count(*) AS count FROM notifications WHERE delivery_id NOT IN (SELECT id FROM deliveries WHERE project_id = ?)", [activeId])).toBe(0);
    expect(await h.count("SELECT count(*) AS count FROM notifications")).toBe(2);

    // All doomed files BLOBs are deleted; all survivor files BLOBs remain readable.
    for (const goneFile of [doomed.thumbFile, doomed.cap1, doomed.cap2, doomed.payloadFile]) {
      expect(await h.store.readFile(goneFile)).toBeNull();
    }
    for (const keptFile of [survivor.thumbFile, survivor.cap1, survivor.cap2, survivor.payloadFile]) {
      expect(await h.store.readFile(keptFile)).not.toBeNull();
    }

    // Message search (SQLite FTS5 / Postgres GIN) returns 0 hits for doomed project and still finds survivor's message.
    expect(await h.store.transaction((s) => s.messages.search(expiredId, ["UniquedoomedAlpha"], 10))).toEqual([]);
    const survivorHits = await h.store.transaction((s) => s.messages.search(activeId, ["UniquesurvivorAlpha"], 10));
    expect(survivorHits).toHaveLength(1);

    // preferences.muted_projects scrubbed expiredId while preserving activeId.
    expect((await h.store.transaction((s) => s.preferences.find(danaUser._id)))!.mutedProjects).toEqual([activeId]);
    expect((await h.store.transaction((s) => s.preferences.find(leeUser._id)))!.mutedProjects).toEqual([]);
    expect((await h.store.transaction((s) => s.preferences.find(kimUser._id)))!.mutedProjects).toEqual([activeId]);

    // Active sibling project and user/org/session data remain completely intact.
    expect(await h.store.transaction((s) => s.projects.get(activeId))).not.toBeNull();
    expect(await h.count("SELECT count(*) AS count FROM threads WHERE project_id = ?", [activeId])).toBe(2);
    expect(await h.count("SELECT count(*) AS count FROM project_addresses WHERE project_id = ?", [activeId])).toBe(1);
    expect(await h.count("SELECT count(*) AS count FROM ai_settings WHERE project_id = ?", [activeId])).toBe(1);
    expect(await h.count("SELECT count(*) AS count FROM plan_alerts WHERE project_id = ?", [activeId])).toBe(1);
    expect(await h.count("SELECT count(*) AS count FROM developer_sends WHERE project_id = ?", [activeId])).toBe(1);
    expect(await h.store.transaction((s) => s.personalAiSettings.find(danaUser._id))).not.toBeNull();
    expect(await h.store.withServer((r) => r.sessions.find("sess-hash-1"))).not.toBeNull();

    // captureBytes org total is freed by doomed project's bytes; per-project total deleted; historical counters stay intact!
    expect((await h.store.transaction((s) => s.usage.find(usageKey("captureBytes", "total", orgId, ""))))!.count).toBe(expectedActiveBytes);
    expect(await h.store.transaction((s) => s.usage.find(usageKey("captureBytes", "total", expiredId, "")))).toBeNull();
    expect((await h.store.transaction((s) => s.usage.find(usageKey("captureBytes", "total", activeId, ""))))!.count).toBe(expectedActiveBytes);
    expect((await h.store.transaction((s) => s.usage.find(usageKey("messages", "month", expiredId, today))))!.count).toBe(messagesMonthBefore);
    expect((await h.store.transaction((s) => s.usage.find(usageKey("reviewers", "month", expiredId, today))))!.count).toBe(reviewersMonthBefore);
    expect((await h.store.transaction((s) => s.usage.find(usageKey("aiCredits", "month", orgId, utcDay(start)))))!.count).toBe(42);
    expect(await h.count("SELECT count(*) AS count FROM usage_members")).toBeGreaterThan(0);

    // Idempotency: re-running purge is a no-op and never double-decrements captureBytes.
    const rerun = await purgeExpiredProjects(h.store, { now: expiredAt, batchSize: 2 });
    expect(rerun).toEqual({ purgedProjects: 0, batches: 1 });
    expect((await h.store.transaction((s) => s.usage.find(usageKey("captureBytes", "total", orgId, ""))))!.count).toBe(expectedActiveBytes);
  });

  test(`${name}: resumes cleanly after partial batch execution and keeps the project row until all children are gone`, async () => {
    const h = fresh({ free: { ...DEFAULT_PLANS.free!, limits: [{ metric: "projects", period: "total", max: 10 }, { metric: "captureBytes", period: "total", max: 1_000_000 }] } });
    const projectId = await h.store.transaction((s) => ops.createProject(s, dana, { name: "Resumable App" }));
    const threadId = await h.store.transaction((s) =>
      ops.createThread(s, dana, { projectId, anchor, body: "First message", tags: [], capture: { status: "failed", failureReason: "none" } }),
    );
    for (let i = 0; i < 6; i++) {
      await h.store.transaction((s) => ops.reply(s, dana, { threadId, body: `Reply ${i}`, revision: null }));
    }
    await h.store.transaction((s) => deleteProject(s, dana, { projectId }, start));

    // Run only 2 small steps (simulating a crash mid-purge).
    const step1 = await h.store.withServer((r) => r.purgeExpiredProjectsStep(expiredAt, { batchSize: 2 }));
    expect(step1).toMatchObject({ more: true, purgedProjects: 0 });
    const step2 = await h.store.withServer((r) => r.purgeExpiredProjectsStep(expiredAt, { batchSize: 2 }));
    expect(step2).toMatchObject({ more: true, purgedProjects: 0 });

    // Project and thread rows must still exist while messages remain!
    expect(await h.store.transaction((s) => s.projects.get(projectId))).not.toBeNull();
    expect(await h.count("SELECT count(*) AS count FROM messages WHERE thread_id = ?", [threadId])).toBe(3);

    // A fresh worker resumes from scratch with no saved cursor and completes erasure cleanly.
    const finished = await purgeExpiredProjects(h.store, { now: expiredAt, batchSize: 2 });
    expect(finished.purgedProjects).toBe(1);
    expect(await h.store.transaction((s) => s.projects.get(projectId))).toBeNull();
    expect(await h.count("SELECT count(*) AS count FROM messages WHERE thread_id = ?", [threadId])).toBe(0);
    expect(await h.count("SELECT count(*) AS count FROM threads WHERE project_id = ?", [projectId])).toBe(0);
  });
}
