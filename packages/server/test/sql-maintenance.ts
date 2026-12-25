import { expect, test } from "bun:test";
import * as operations from "../src/operations.ts";
import { deleteProject } from "../src/project-deletion.ts";
import type { ServerStore } from "../src/server-store.ts";
import { ORPHAN_FILE_MAX_AGE_MS, type SqlParam } from "../src/sql-store.ts";
import { setProjectThumbnail } from "../src/thumbnails.ts";
import { anchor, reviewer } from "./contract.ts";
import { pngFile } from "./images.ts";

export interface SqlMaintenanceHarness {
  store: ServerStore;
  /** Runs a raw SQL statement in the store's schema (for backdating `files.created_at` and inspecting table counts). */
  exec(sql: string, params?: SqlParam[]): Promise<void>;
  count(sql: string, params?: SqlParam[]): Promise<number>;
}

const HOUR_MS = 60 * 60_000;

/**
 * Shared SQL maintenance tests for SQLite and Postgres:
 * proves `sweepOrphanFiles` protects every referrer type (active & soft-deleted thread captures,
 * active & soft-deleted project thumbnails, prepared email payloads in `deliveries.payload` across
 * all statuses) and fresh (<24h) uploads while sweeping >24h unattached files in bounded batches,
 * and proves `pruneExpiredSignInCounters` removes only expired counters in bounded batches.
 */
export function defineSqlMaintenanceTests(label: string, create: () => SqlMaintenanceHarness | Promise<SqlMaintenanceHarness>) {
  test(`${label}: orphan file sweep protects all referrer types and <24h uploads while sweeping >24h orphans in bounded batches`, async () => {
    const h = await create();
    const dana = reviewer("Dana");
    const lee = reviewer("Lee");
    const now = Date.now();
    const staleAt = now - ORPHAN_FILE_MAX_AGE_MS - HOUR_MS; // 25h old
    const freshAt = now - ORPHAN_FILE_MAX_AGE_MS + HOUR_MS; // 23h old

    const activeProjectId = await h.store.transaction((s) => operations.createProject(s, dana, { name: "Active App", reviewAccess: "anyone" }));
    const deletedProjectId = await h.store.transaction((s) => operations.createProject(s, dana, { name: "Deleted App", reviewAccess: "anyone" }));

    const png = pngFile();

    // 1. Active thread capture file (>24h old) -> MUST BE KEPT
    const activeCaptureFile = await h.store.saveFile(png, "image/png");
    const activeThreadId = await h.store.transaction((s) =>
      operations.createThread(s, dana, {
        projectId: activeProjectId,
        anchor,
        body: "Active capture",
        tags: [],
        capture: { status: "captured", fileId: activeCaptureFile },
      }),
    );

    // 2. Soft-deleted thread capture file (>24h old) -> MUST BE KEPT
    const deletedThreadCaptureFile = await h.store.saveFile(png, "image/png");
    const deletedThreadId = await h.store.transaction((s) =>
      operations.createThread(s, dana, {
        projectId: activeProjectId,
        anchor,
        body: "Deleted thread capture",
        tags: [],
        capture: { status: "captured", fileId: deletedThreadCaptureFile },
      }),
    );
    await h.store.transaction((s) => operations.removeThread(s, dana, { threadId: deletedThreadId }));

    // 3. Active project thumbnail file (>24h old) -> MUST BE KEPT
    const activeThumbFile = await h.store.saveFile(png, "image/png");
    await h.store.transaction((s) => setProjectThumbnail(s, dana, { projectId: activeProjectId, fileId: activeThumbFile, source: "custom" }, now));

    // 4. Soft-deleted project thumbnail file (>24h old) -> MUST BE KEPT
    const deletedThumbFile = await h.store.saveFile(png, "image/png");
    await h.store.transaction((s) => setProjectThumbnail(s, dana, { projectId: deletedProjectId, fileId: deletedThumbFile, source: "auto" }, now));
    await h.store.transaction((s) => deleteProject(s, dana, { projectId: deletedProjectId }, now));

    // 5. Prepared email payload files referenced in deliveries.payload JSON across statuses (>24h old) -> MUST BE KEPT
    const leeUser = await h.store.transaction((s) => operations.requireUser(s, lee));
    const deliveryFiles: string[] = [];
    for (const status of ["pending", "sending", "sent", "skipped", "failed"] as const) {
      const payloadFile = await h.store.saveFile(new TextEncoder().encode(`{"to":["lee@example.com"],"status":"${status}"}`), "application/json");
      deliveryFiles.push(payloadFile);
      await h.store.transaction(async (s) => {
        const deliveryId = await s.deliveries.insert({
          recipientId: leeUser._id,
          projectId: activeProjectId,
          threadId: activeThreadId,
          status,
          attempts: 1,
          dueAt: staleAt,
          createdAt: staleAt,
          ...(status === "sent" || status === "skipped" || status === "failed" ? { finishedAt: staleAt } : {}),
        });
        await s.deliveries.patch(deliveryId, { payload: { fileId: payloadFile, to: "lee@example.com" } });
      });
    }

    // 6. Fresh unattached upload (<24h old) -> MUST BE KEPT
    const freshOrphan = await h.store.saveFile(png, "image/png");

    // 7. Three expired unattached uploads (>24h old) -> MUST BE SWEPT in bounded batches
    const staleOrphan1 = await h.store.saveFile(png, "image/png");
    const staleOrphan2 = await h.store.saveFile(png, "image/png");
    const staleOrphan3 = await h.store.saveFile(png, "image/png");

    // Backdate every file except freshOrphan to >24h old.
    for (const fileId of [
      activeCaptureFile,
      deletedThreadCaptureFile,
      activeThumbFile,
      deletedThumbFile,
      ...deliveryFiles,
      staleOrphan1,
      staleOrphan2,
      staleOrphan3,
    ]) {
      await h.exec("UPDATE files SET created_at = ? WHERE id = ?", [staleAt, fileId]);
    }
    await h.exec("UPDATE files SET created_at = ? WHERE id = ?", [freshAt, freshOrphan]);

    // Bounded batch of 2 deletes only 2 of the 3 stale orphans (and is not blocked by protected files earlier in `seq`).
    const firstPass = await h.store.withServer((records) => records.sweepOrphanFiles(now, { limit: 2 }));
    expect(firstPass).toBe(2);
    const secondPass = await h.store.withServer((records) => records.sweepOrphanFiles(now, { limit: 2 }));
    expect(secondPass).toBe(1);
    const thirdPass = await h.store.withServer((records) => records.sweepOrphanFiles(now, { limit: 2 }));
    expect(thirdPass).toBe(0);

    // All three stale orphans are gone.
    for (const orphanId of [staleOrphan1, staleOrphan2, staleOrphan3]) {
      expect(await h.store.readFile(orphanId)).toBeNull();
    }

    // Every protected referrer AND the fresh (<24h) upload survived intact.
    for (const keptId of [
      activeCaptureFile,
      deletedThreadCaptureFile,
      activeThumbFile,
      deletedThumbFile,
      ...deliveryFiles,
      freshOrphan,
    ]) {
      expect(await h.store.readFile(keptId)).not.toBeNull();
    }
  });

  test(`${label}: expired sign_in_counters are pruned in bounded batches while active counters survive`, async () => {
    const h = await create();
    const now = Date.now();
    await h.store.withServer(async (records) => {
      await records.counters.put("email:old1@example.com", { count: 2, expiresAt: now - 10_000 });
      await records.counters.put("email:old2@example.com", { count: 1, expiresAt: now - 5_000 });
      await records.counters.put("email:boundary@example.com", { count: 1, expiresAt: now });
      await records.counters.put("email:active@example.com", { count: 3, expiresAt: now + 60_000 });
      await records.counters.put("global", { count: 10, expiresAt: now + 300_000 });
    });

    expect(await h.store.withServer((records) => records.pruneExpiredSignInCounters(now, 2))).toBe(2);
    expect(await h.store.withServer((records) => records.pruneExpiredSignInCounters(now, 2))).toBe(1);
    expect(await h.store.withServer((records) => records.pruneExpiredSignInCounters(now, 2))).toBe(0);

    expect(await h.count("SELECT COUNT(*) AS count FROM sign_in_counters")).toBe(2);
    expect(await h.store.withServer((records) => records.counters.get("email:active@example.com"))).toEqual({ count: 3, expiresAt: now + 60_000 });
    expect(await h.store.withServer((records) => records.counters.get("global"))).toEqual({ count: 10, expiresAt: now + 300_000 });
  });
}
