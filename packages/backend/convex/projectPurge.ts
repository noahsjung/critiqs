import { isProjectPurgeEligible, releaseProjectCaptureBytes } from "@critiqs/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { r2Config, r2Storage } from "./lib/r2";
import { convexStore } from "./lib/store";

// Paginated hard-purge of expired soft-deleted projects (`deletedAt != null &&
// purgeAfter <= now`). Runs hourly from `crons.ts`, deleting Cloudflare R2
// `captureFiles` objects in bounded action batches first, then all project-
// scoped Convex documents and `_storage` blobs in bounded mutation batches,
// and finally releasing `captureBytes:<accountId>:total` and deleting the
// `projects` row LAST so crashes and retries remain completely resumable and
// idempotent.

const DEFAULT_BATCH_SIZE = 100;
/** Caps parent rows inspected per mutation so nested child-index checks stay far under Convex query limits. */
const MAX_PARENTS_PER_BATCH = 25;
/** Due projects fetched per action scan so a transient R2 failure on one project does not starve others. */
const DUE_SCAN_LIMIT = 10;
const R2_CONCURRENCY = 4;

type CaptureFileTarget = Pick<Doc<"captureFiles">, "_id" | "accountId" | "bucket" | "key" | "status">;

type DbBatchResult =
  | { status: "skipped" }
  | { status: "needs-r2" }
  | { status: "more"; prefCursor: string | null }
  | { status: "purged" };

async function deleteStorageIfPresent(ctx: MutationCtx, storageId: Id<"_storage">): Promise<void> {
  if ((await ctx.db.system.get(storageId)) !== null) {
    await ctx.storage.delete(storageId);
  }
}

/** Up to `DUE_SCAN_LIMIT` soft-deleted projects whose `purgeAfter` deadline has passed. */
export const nextDue = internalQuery({
  args: { now: v.number() },
  handler: async (ctx, { now }): Promise<Id<"projects">[]> => {
    const due = await ctx.db
      .query("projects")
      .withIndex("by_purge_after", (q) => q.gt("purgeAfter", 0).lte("purgeAfter", now))
      .take(DUE_SCAN_LIMIT);
    return due.filter((project) => isProjectPurgeEligible(project, now)).map((project) => project._id);
  },
});

/** Lists up to `limit` R2 `captureFiles` rows belonging to an expired project, regardless of status (`attached` included). */
export const listCaptureFiles = internalQuery({
  args: { projectId: v.id("projects"), now: v.number(), limit: v.number() },
  handler: async (ctx, { projectId, now, limit }): Promise<{ eligible: boolean; files: CaptureFileTarget[] }> => {
    const project = await ctx.db.get(projectId);
    if (project === null || !isProjectPurgeEligible(project, now)) return { eligible: false, files: [] };

    const take = Math.min(500, Math.max(1, Math.floor(limit)));
    const rows = await ctx.db
      .query("captureFiles")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .take(take);
    const files: CaptureFileTarget[] = rows.map(({ _id, accountId, bucket, key, status }) => ({ _id, accountId, bucket, key, status }));

    // Defensive check: include a thumbnail stored in `captureFiles` if it wasn't already returned above.
    if (project.thumbnail !== undefined) {
      const thumbCaptureId = ctx.db.normalizeId("captureFiles", project.thumbnail.fileId);
      if (thumbCaptureId !== null && !files.some((file) => file._id === thumbCaptureId)) {
        const thumb = await ctx.db.get(thumbCaptureId);
        if (thumb !== null) {
          files.push({ _id: thumb._id, accountId: thumb.accountId, bucket: thumb.bucket, key: thumb.key, status: thumb.status });
        }
      }
    }
    return { eligible: true, files };
  },
});

/** Deletes `captureFiles` rows whose R2 objects have already been removed by the purge action. */
export const deleteCaptureFiles = internalMutation({
  args: { projectId: v.id("projects"), fileIds: v.array(v.id("captureFiles")), now: v.number() },
  handler: async (ctx, { projectId, fileIds, now }): Promise<number> => {
    const project = await ctx.db.get(projectId);
    if (project === null || !isProjectPurgeEligible(project, now)) return 0;
    let deleted = 0;
    for (const fileId of fileIds) {
      const file = await ctx.db.get(fileId);
      if (file === null) continue;
      if (file.projectId !== projectId && project.thumbnail?.fileId !== file._id) continue;
      await ctx.db.delete(file._id);
      deleted++;
    }
    return deleted;
  },
});

/**
 * Deletes up to one bounded batch of database documents and Convex `_storage`
 * blobs for an expired soft-deleted project. Deletes child rows before parent
 * rows and deletes the `projects` row LAST (atomically with freeing
 * `captureBytes:<accountId>:total`) so partial runs are safely resumable.
 */
export const purgeDbBatch = internalMutation({
  args: {
    projectId: v.id("projects"),
    now: v.number(),
    limit: v.number(),
    prefCursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, { projectId, now, limit, prefCursor = null }): Promise<DbBatchResult> => {
    const project = await ctx.db.get(projectId);
    if (project === null || !isProjectPurgeEligible(project, now)) return { status: "skipped" };

    // Never erase DB rows or the project itself while R2 `captureFiles` still exist for it.
    const remainingCapture = await ctx.db
      .query("captureFiles")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .first();
    if (remainingCapture !== null) return { status: "needs-r2" };
    if (project.thumbnail !== undefined) {
      const thumbCaptureId = ctx.db.normalizeId("captureFiles", project.thumbnail.fileId);
      if (thumbCaptureId !== null && (await ctx.db.get(thumbCaptureId)) !== null) return { status: "needs-r2" };
    }

    let remaining = Math.min(500, Math.max(1, Math.floor(limit)));
    const takeParents = () => Math.min(remaining, MAX_PARENTS_PER_BATCH);

    const deleteDocs = async <T extends TableNames>(docs: { _id: Id<T> }[]): Promise<void> => {
      for (const doc of docs) {
        await ctx.db.delete(doc._id);
        remaining--;
      }
    };

    // 1. Threads and thread-scoped children (children deleted before the thread).
    {
      const cap = takeParents();
      const threads = await ctx.db
        .query("threads")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .take(cap);
      for (const thread of threads) {
        await deleteDocs(await ctx.db.query("messages").withIndex("by_thread", (q) => q.eq("threadId", thread._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await deleteDocs(await ctx.db.query("reactions").withIndex("by_thread", (q) => q.eq("threadId", thread._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await deleteDocs(await ctx.db.query("readStates").withIndex("by_thread", (q) => q.eq("threadId", thread._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await deleteDocs(await ctx.db.query("threadFollowers").withIndex("by_thread_user", (q) => q.eq("threadId", thread._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await deleteDocs(await ctx.db.query("threadTags").withIndex("by_thread", (q) => q.eq("threadId", thread._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await deleteDocs(await ctx.db.query("mockupLinks").withIndex("by_thread", (q) => q.eq("threadId", thread._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await deleteDocs(await ctx.db.query("ticketLinks").withIndex("by_thread_state", (q) => q.eq("threadId", thread._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        if (thread.capture.status !== "failed") {
          const storageId = ctx.db.system.normalizeId("_storage", thread.capture.storageId);
          if (storageId !== null) await deleteStorageIfPresent(ctx, storageId);
        }
        await ctx.db.delete(thread._id);
        remaining--;
        if (remaining <= 0) return { status: "more", prefCursor: null };
      }
      if (threads.length === cap) return { status: "more", prefCursor: null };
    }

    // 2. Mockups, snapshots (with `_storage` blobs), versions, and links.
    {
      const cap = takeParents();
      const mockups = await ctx.db
        .query("mockups")
        .withIndex("by_project", (q) => q.eq("projectId", projectId))
        .take(cap);
      for (const mockup of mockups) {
        const snapshots = await ctx.db
          .query("mockupSnapshots")
          .withIndex("by_mockup", (q) => q.eq("mockupId", mockup._id))
          .take(remaining);
        for (const snapshot of snapshots) {
          await deleteStorageIfPresent(ctx, snapshot.storageId);
          await ctx.db.delete(snapshot._id);
          remaining--;
        }
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await deleteDocs(await ctx.db.query("mockupVersions").withIndex("by_mockup_number", (q) => q.eq("mockupId", mockup._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await deleteDocs(await ctx.db.query("mockupLinks").withIndex("by_mockup", (q) => q.eq("mockupId", mockup._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await ctx.db.delete(mockup._id);
        remaining--;
        if (remaining <= 0) return { status: "more", prefCursor: null };
      }
      if (mockups.length === cap) return { status: "more", prefCursor: null };
    }

    // 3. Review links, leases, frame hosts, usage, and project/link takedown rows.
    {
      const cap = takeParents();
      const links = await ctx.db
        .query("reviewLinks")
        .withIndex("by_project_status", (q) => q.eq("projectId", projectId))
        .take(cap);
      for (const link of links) {
        const leaseCap = takeParents();
        const leases = await ctx.db
          .query("reviewLeases")
          .withIndex("by_link", (q) => q.eq("linkId", link._id))
          .take(leaseCap);
        for (const lease of leases) {
          await deleteDocs(await ctx.db.query("reviewFrameHosts").withIndex("by_lease", (q) => q.eq("leaseId", lease._id)).take(remaining));
          if (remaining <= 0) return { status: "more", prefCursor: null };
          await ctx.db.delete(lease._id);
          remaining--;
          if (remaining <= 0) return { status: "more", prefCursor: null };
        }
        if (leases.length === leaseCap) return { status: "more", prefCursor: null };

        await deleteDocs(await ctx.db.query("reviewFrameHosts").withIndex("by_link", (q) => q.eq("linkId", link._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await deleteDocs(await ctx.db.query("reviewUsage").withIndex("by_link_day", (q) => q.eq("linkId", link._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await deleteDocs(
          await ctx.db
            .query("reviewDeny")
            .withIndex("by_subject", (q) => q.eq("subject", `link:${link._id}`))
            .take(remaining),
        );
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await ctx.db.delete(link._id);
        remaining--;
        if (remaining <= 0) return { status: "more", prefCursor: null };
      }
      if (links.length === cap) return { status: "more", prefCursor: null };

      await deleteDocs(
        await ctx.db
          .query("reviewDeny")
          .withIndex("by_subject", (q) => q.eq("subject", `project:${projectId}`))
          .take(remaining),
      );
      if (remaining <= 0) return { status: "more", prefCursor: null };
    }

    // 4. Review builds and build files (with deduplicated `_storage` blobs).
    {
      const cap = takeParents();
      const builds = await ctx.db
        .query("reviewBuilds")
        .withIndex("by_project_status", (q) => q.eq("projectId", projectId))
        .take(cap);
      for (const build of builds) {
        const files = await ctx.db
          .query("reviewBuildFiles")
          .withIndex("by_build_path", (q) => q.eq("buildId", build._id))
          .take(remaining);
        const deletedStorage = new Set<string>();
        for (const file of files) {
          if (file.storageId !== undefined && !deletedStorage.has(file.storageId)) {
            deletedStorage.add(file.storageId);
            await deleteStorageIfPresent(ctx, file.storageId);
          }
          await ctx.db.delete(file._id);
          remaining--;
        }
        if (remaining <= 0) return { status: "more", prefCursor: null };

        await ctx.db.delete(build._id);
        remaining--;
        if (remaining <= 0) return { status: "more", prefCursor: null };
      }
      if (builds.length === cap) return { status: "more", prefCursor: null };
    }

    // 5. Deliveries, notifications, and prepared email payload blobs.
    {
      const cap = takeParents();
      const deliveries = await ctx.db
        .query("deliveries")
        .withIndex("by_project_status", (q) => q.eq("projectId", projectId))
        .take(cap);
      for (const delivery of deliveries) {
        await deleteDocs(await ctx.db.query("notifications").withIndex("by_delivery", (q) => q.eq("deliveryId", delivery._id)).take(remaining));
        if (remaining <= 0) return { status: "more", prefCursor: null };

        if (delivery.payload !== undefined) {
          await deleteStorageIfPresent(ctx, delivery.payload.fileId);
        }
        await ctx.db.delete(delivery._id);
        remaining--;
        if (remaining <= 0) return { status: "more", prefCursor: null };
      }
      if (deliveries.length === cap) return { status: "more", prefCursor: null };
    }

    // 6. Convex storage upload reservations and any remaining blobs (including unattached uploads).
    {
      const uploads = await ctx.db
        .query("uploads")
        .withIndex("by_project_status", (q) => q.eq("projectId", projectId))
        .take(remaining);
      for (const upload of uploads) {
        if (upload.storageId !== undefined) await deleteStorageIfPresent(ctx, upload.storageId);
        await ctx.db.delete(upload._id);
        remaining--;
      }
      if (remaining <= 0) return { status: "more", prefCursor: null };
    }

    // 7. Direct project-scoped tables.
    await deleteDocs(await ctx.db.query("threadTags").withIndex("by_project_key", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("ticketLinks").withIndex("by_project", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("replyEmailJobs").withIndex("by_project", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("projectTags").withIndex("by_project_key", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("tagGroups").withIndex("by_project_name", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("participants").withIndex("by_project_user", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("developerSends").withIndex("by_project_email", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("planAlerts").withIndex("by_project", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("reviewAllow").withIndex("by_project_origin", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("projectAddresses").withIndex("by_project", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("projectCreations").withIndex("by_project", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("openedProjects").withIndex("by_project", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("projectMemberships").withIndex("by_project", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("projectGrantLists").withIndex("by_project", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("projectInvites").withIndex("by_project_email", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("aiSettings").withIndex("by_project", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("ticketSettings").withIndex("by_project", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("webhookDeliveries").withIndex("by_project_status", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("webhooks").withIndex("by_project", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    await deleteDocs(await ctx.db.query("projectAgents").withIndex("by_project_handle", (q) => q.eq("projectId", projectId)).take(remaining));
    if (remaining <= 0) return { status: "more", prefCursor: null };

    // 8. Scrub the purged projectId from users' `preferences.mutedProjects`, paginated.
    const prefs = await ctx.db.query("preferences").paginate({ numItems: remaining, cursor: prefCursor });
    for (const pref of prefs.page) {
      if (pref.mutedProjects.includes(projectId)) {
        await ctx.db.patch(pref._id, {
          mutedProjects: pref.mutedProjects.filter((id) => id !== projectId),
        });
      }
    }
    if (!prefs.isDone) return { status: "more", prefCursor: prefs.continueCursor };

    // 9. Final atomic commit: remove any remaining `_storage` thumbnail, release `captureBytes`, delete `projects` row LAST.
    if (project.thumbnail !== undefined) {
      const thumbStorageId = ctx.db.system.normalizeId("_storage", project.thumbnail.fileId);
      if (thumbStorageId !== null) await deleteStorageIfPresent(ctx, thumbStorageId);
    }
    await releaseProjectCaptureBytes(convexStore(ctx), project);
    await ctx.db.delete(project._id);
    return { status: "purged" };
  },
});

/**
 * Scheduled action entry point: erases expired soft-deleted projects in bounded
 * R2 and database batches, rescheduling itself immediately while more work
 * remains. Transient R2 failures leave metadata intact for the next cron run
 * without blocking other expired projects.
 */
export const run = internalAction({
  args: {
    now: v.optional(v.number()),
    batchSize: v.optional(v.number()),
    projectId: v.optional(v.id("projects")),
    prefCursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args): Promise<{ purgedProjects: number; deletedCaptureFiles: number; more: boolean }> => {
    const now = args.now ?? Date.now();
    const batchSize = Math.min(500, Math.max(1, Math.floor(args.batchSize ?? DEFAULT_BATCH_SIZE)));
    const rescheduleArgs = (extra?: { projectId?: Id<"projects">; prefCursor?: string | null }) => ({
      ...(args.now === undefined ? {} : { now: args.now }),
      ...(args.batchSize === undefined ? {} : { batchSize }),
      ...(extra?.projectId === undefined ? {} : { projectId: extra.projectId }),
      ...(extra?.prefCursor === undefined ? {} : { prefCursor: extra.prefCursor }),
    });

    const candidates = await ctx.runQuery(internal.projectPurge.nextDue, { now });
    const ordered =
      args.projectId !== undefined && candidates.includes(args.projectId)
        ? [args.projectId, ...candidates.filter((id) => id !== args.projectId)]
        : candidates;

    const failedProjects = new Set<Id<"projects">>();

    for (const projectId of ordered) {
      const captureBatch = await ctx.runQuery(internal.projectPurge.listCaptureFiles, { projectId, now, limit: batchSize });
      if (!captureBatch.eligible) continue;

      if (captureBatch.files.length > 0) {
        const storage = r2Storage(r2Config());
        const succeeded: Id<"captureFiles">[] = [];
        let failed = 0;
        for (let offset = 0; offset < captureBatch.files.length; offset += R2_CONCURRENCY) {
          await Promise.all(
            captureBatch.files.slice(offset, offset + R2_CONCURRENCY).map(async (file) => {
              try {
                await storage.remove(file);
                succeeded.push(file._id);
              } catch {
                failed++;
              }
            }),
          );
        }
        if (succeeded.length > 0) {
          await ctx.runMutation(internal.projectPurge.deleteCaptureFiles, { projectId, fileIds: succeeded, now });
        }
        if (failed > 0) {
          failedProjects.add(projectId);
          continue;
        }
        await ctx.scheduler.runAfter(0, internal.projectPurge.run, rescheduleArgs({ projectId }));
        return { purgedProjects: 0, deletedCaptureFiles: succeeded.length, more: true };
      }

      const dbResult = await ctx.runMutation(internal.projectPurge.purgeDbBatch, {
        projectId,
        now,
        limit: batchSize,
        prefCursor: args.projectId === projectId ? (args.prefCursor ?? null) : null,
      });

      if (dbResult.status === "skipped") continue;
      if (dbResult.status === "needs-r2") {
        await ctx.scheduler.runAfter(0, internal.projectPurge.run, rescheduleArgs({ projectId }));
        return { purgedProjects: 0, deletedCaptureFiles: 0, more: true };
      }
      if (dbResult.status === "more") {
        await ctx.scheduler.runAfter(0, internal.projectPurge.run, rescheduleArgs({ projectId, prefCursor: dbResult.prefCursor }));
        return { purgedProjects: 0, deletedCaptureFiles: 0, more: true };
      }

      const remaining = await ctx.runQuery(internal.projectPurge.nextDue, { now });
      if (remaining.some((id) => !failedProjects.has(id))) {
        await ctx.scheduler.runAfter(0, internal.projectPurge.run, rescheduleArgs());
        return { purgedProjects: 1, deletedCaptureFiles: 0, more: true };
      }
      return { purgedProjects: 1, deletedCaptureFiles: 0, more: false };
    }

    return { purgedProjects: 0, deletedCaptureFiles: 0, more: false };
  },
});
