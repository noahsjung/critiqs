import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { PROJECT_RESTORE_WINDOW_MS } from "@critiqs/core";
import { DEFAULT_PLANS, sha256Hex, usageKey, utcDay } from "@critiqs/server";
import { pngFile } from "@critiqs/server/test-images";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { convexStore } from "../convex/lib/store";
import { anchor, reviewer, setup, upload } from "./harness";

const SECRET = "proxy-secret-for-tests-0123456789abcdefghij";
const R2_ACCOUNT = "a".repeat(32);
const R2_BUCKET = "critiqs-captures";
const ENV: Record<string, string> = {
  CRITIQS_REVIEW_PROXY_URL: "http://review.localhost:5260",
  CRITIQS_PROXY_SECRET: SECRET,
  CRITIQS_WEB_URL: "https://critiqs.example",
  CONVEX_SITE_URL: "https://test.convex.site",
  CRITIQS_AUTH_ISSUER: "https://test.convex.site",
};
const MANAGED_ENV = [
  ...Object.keys(ENV),
  "CRITIQS_CAPTURE_STORAGE",
  "CRITIQS_R2_ACCOUNT_ID",
  "CRITIQS_R2_BUCKET",
  "CRITIQS_R2_ACCESS_KEY_ID",
  "CRITIQS_R2_SECRET_ACCESS_KEY",
  "CRITIQS_PLANS",
  "CRITIQS_WEB_RISK_API_KEY",
  "RESEND_API_KEY",
  "CRITIQS_EMAIL_FROM",
];
const saved = new Map<string, string | undefined>();
const nativeFetch = globalThis.fetch;

beforeEach(() => {
  for (const name of MANAGED_ENV) saved.set(name, process.env[name]);
  for (const name of MANAGED_ENV) delete process.env[name];
  Object.assign(process.env, ENV);
});

afterEach(() => {
  globalThis.fetch = nativeFetch;
  setSystemTime();
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function installR2Mock() {
  Object.assign(process.env, {
    CRITIQS_CAPTURE_STORAGE: "r2",
    CRITIQS_R2_ACCOUNT_ID: R2_ACCOUNT,
    CRITIQS_R2_BUCKET: R2_BUCKET,
    CRITIQS_R2_ACCESS_KEY_ID: "test-access-key",
    CRITIQS_R2_SECRET_ACCESS_KEY: "test-secret-key",
  });
  const objects = new Map<string, ArrayBuffer>();
  const deletedKeys: string[] = [];
  let failDeleteKeys: Set<string> | "all" = new Set();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname !== `${R2_ACCOUNT}.r2.cloudflarestorage.com`) {
      return await nativeFetch(input, init);
    }
    expect(request.headers.get("Authorization")).toStartWith("AWS4-HMAC-SHA256 ");
    const path = url.pathname;
    if (request.method === "PUT") {
      objects.set(path, await request.arrayBuffer());
      return new Response(null, { status: 200 });
    }
    if (request.method === "DELETE") {
      if (failDeleteKeys === "all" || failDeleteKeys.has(path)) {
        return new Response("simulated r2 outage", { status: 500 });
      }
      deletedKeys.push(path);
      objects.delete(path);
      return new Response(null, { status: 204 });
    }
    const bytes = objects.get(path);
    return bytes ? new Response(bytes) : new Response(null, { status: 404 });
  }) as typeof fetch;

  return {
    objects,
    deletedKeys,
    setFailDelete: (mode: Set<string> | "all") => {
      failDeleteKeys = mode;
    },
  };
}

test("Convex purge: never purges active or unexpired soft-deleted projects, and keeps captureBytes during the 30-day window", async () => {
  process.env.CRITIQS_PLANS = "enabled";
  const start = Date.UTC(2026, 11, 1, 12, 0, 0);
  setSystemTime(new Date(start));
  const t = setup();
  const dana = t.withIdentity(reviewer("Dana"));

  await t.mutation(internal.plans.set, {
    name: "free",
    label: "Free",
    limits: [
      { metric: "projects", period: "total", max: 10 },
      { metric: "captureBytes", period: "total", max: 1_000_000 },
    ],
  });

  const activeId = await dana.mutation(api.projects.create, { name: "Active App" });
  const [org] = await dana.query(api.organizations.mine, {});
  const deletedId = await dana.mutation(api.projects.create, { name: "Deleted App", organizationId: org!.id });

  const png = pngFile(64, 64);
  const capA = await upload(dana, activeId, png, { purpose: "capture", type: "image/png" });
  const capB = await upload(dana, deletedId, png, { purpose: "capture", type: "image/png" });
  await dana.mutation(api.threads.create, { projectId: activeId, anchor, body: "Active", tags: [], capture: { status: "captured", storageId: capA as Id<"_storage"> } });
  await dana.mutation(api.threads.create, { projectId: deletedId, anchor, body: "Deleted", tags: [], capture: { status: "captured", storageId: capB as Id<"_storage"> } });

  const beforeBytes = (await t.run((ctx) => ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("captureBytes", "total", org!.id, ""))).unique()))!.count;
  expect(beforeBytes).toBe(png.byteLength * 2);

  const removed = await dana.mutation(api.projects.remove, { projectId: deletedId });
  await t.finishAllScheduledFunctions(() => undefined);

  // Storage quota stays counted during the 30-day soft-delete restore window.
  expect(
    (await t.run((ctx) => ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("captureBytes", "total", org!.id, ""))).unique()))!.count,
  ).toBe(beforeBytes);

  // 1 ms before purgeAfter: nothing is purged.
  const runResult = await t.action(internal.projectPurge.run, { now: removed.purgeAfter - 1 });
  expect(runResult).toEqual({ purgedProjects: 0, deletedCaptureFiles: 0, more: false });
  expect(await t.run((ctx) => ctx.db.get(activeId))).not.toBeNull();
  expect(await t.run((ctx) => ctx.db.get(deletedId))).not.toBeNull();
  expect(await t.run((ctx) => ctx.db.system.get(capB as Id<"_storage">))).not.toBeNull();
});

test("Convex purge: erases expired project completely across all tables and _storage blobs while preserving active sibling and non-project data", async () => {
  process.env.CRITIQS_PLANS = "enabled";
  const start = Date.UTC(2026, 11, 1, 12, 0, 0);
  const expiredAt = start + PROJECT_RESTORE_WINDOW_MS;
  setSystemTime(new Date(start));
  const t = setup();
  const dana = t.withIdentity(reviewer("Dana"));
  const lee = t.withIdentity(reviewer("Lee"));

  await t.mutation(internal.plans.set, {
    name: "free",
    label: "Free",
    limits: [
      ...DEFAULT_PLANS.free!.limits.filter((l) => l.metric !== "projects"),
      { metric: "projects", period: "total", max: 10 },
    ],
  });

  const doomedId = await dana.mutation(api.projects.create, { name: "Doomed App", reviewUrl: "https://doomed.example", idempotencyKey: "doomed-key", reviewAccess: "anyone" });
  const [org] = await dana.query(api.organizations.mine, {});
  const orgId = org!.id as Id<"organizations">;
  const activeId = await dana.mutation(api.projects.create, {
    name: "Active Sibling",
    reviewUrl: "https://active.example",
    organizationId: orgId,
    idempotencyKey: "active-key",
    reviewAccess: "anyone",
  });
  await lee.mutation(api.users.sync, {});
  const users = await t.run((ctx) => ctx.db.query("users").collect());
  const danaUser = users.find((u) => u.name === "Dana")!;
  const leeUser = users.find((u) => u.name === "Lee")!;

  const png = pngFile(64, 64);

  const seedConvexProject = async (projectId: Id<"projects">, slug: string) => {
    await dana.mutation(api.projects.setAddresses, { projectId, addresses: [`https://${slug}.example`] });
    await lee.mutation(api.projects.recordOpened, { projectId });

    // Convex _storage thumbnail + unattached ready upload + thread capture + legacy capture without uploads row.
    const thumbId = (await upload(dana, projectId, png, { purpose: "capture", type: "image/png" })) as Id<"_storage">;
    await dana.mutation(api.projects.setThumbnail, { projectId, fileId: thumbId, source: "custom" });
    const unattachedUploadStorageId = (await upload(dana, projectId, png, { purpose: "capture", type: "image/png" })) as Id<"_storage">;
    const capStorageId = (await upload(dana, projectId, png, { purpose: "capture", type: "image/png" })) as Id<"_storage">;
    const legacyCaptureStorageId = await t.run((ctx) => ctx.storage.store(new Blob(["legacy-capture-bytes"], { type: "image/png" })));

    const threadId = await dana.mutation(api.threads.create, {
      projectId,
      anchor,
      body: `Thread in ${slug} #${slug}tag`,
      tags: ["Bug"],
      capture: { status: "captured", storageId: capStorageId },
    });
    const legacyThreadId = await dana.mutation(api.threads.create, {
      projectId,
      anchor,
      body: `Legacy thread ${slug}`,
      tags: [],
      capture: { status: "failed", failureReason: "none" },
    });
    await t.run((ctx) => ctx.db.patch(legacyThreadId, { capture: { status: "captured", storageId: legacyCaptureStorageId } }));
    const replyId = await lee.mutation(api.threads.reply, {
      threadId,
      body: `Reply in ${slug}`,
      revision: null,
      mentions: [{ userId: danaUser._id, label: "Dana" }],
    });
    await dana.mutation(api.threads.toggleReaction, { messageId: replyId, emoji: "👍" });
    await dana.mutation(api.threads.markRead, { threadId, seenThrough: start + 10_000 });
    await lee.mutation(api.threads.markRead, { threadId, seenThrough: start + 10_000 });

    // Mockup + snapshot (_storage) + version + mockupLink.
    const snapStorageId = (await upload(dana, projectId, "<html><body><main>Mockup</main></body></html>", { purpose: "pageCopy", type: "text/html" })) as Id<"_storage">;
    const mockupId = await dana.action(api.mockups.create, {
      projectId,
      title: `Mockup ${slug}`,
      source: { url: `https://${slug}.example/`, screen: "home", viewState: {}, revision: null, persona: null },
      snapshot: { storageId: snapStorageId, width: 1280, height: 800, scrollY: 0, viewportHeight: 800, capturedAt: start },
    });
    const mockupDetail = await dana.query(api.mockups.get, { mockupId });
    const snapshotId = mockupDetail.snapshots[0]!._id as Id<"mockupSnapshots">;

    // Live review link + lease + frame host + usage + reviewDeny (link + project) + reviewAllow.
    const liveLink = await dana.mutation(api.reviewLinks.createLive, { projectId, address: `https://${slug}.example/home` });
    await t.finishAllScheduledFunctions(() => undefined);
    const liveKey = liveLink.url.split("/r/")[1]!;
    const opened = await dana.mutation(api.reviewLinks.open, { key: liveKey });
    expect(opened.kind).toBe("ready");

    // Shared build with two paths sharing one deduplicated _storage blob.
    const htmlBytes = new TextEncoder().encode(`<!doctype html><h1>${slug}</h1>`);
    const htmlHash = await sha256Hex(htmlBytes);
    const begun = await dana.mutation(api.reviewBuilds.begin, {
      projectId,
      files: [
        { path: "index.html", size: htmlBytes.byteLength, sha256: htmlHash },
        { path: "copy.html", size: htmlBytes.byteLength, sha256: htmlHash },
      ],
      spa: true,
    });
    const buildUploadUrl = new URL(begun.uploads[0]!.url);
    expect((await t.fetch(`${buildUploadUrl.pathname}${buildUploadUrl.search}`, { method: "POST", body: htmlBytes })).status).toBe(201);
    const build = await dana.mutation(api.reviewBuilds.publish, { buildId: begun.buildId });
    const buildFileStorageId = (await t.run((ctx) =>
      ctx.db.query("reviewBuildFiles").withIndex("by_build_path", (q) => q.eq("buildId", build.buildId)).first(),
    ))!.storageId!;

    // Seed remaining project-scoped rows directly (delivery payload blob, notification, mockupVersion, mockupLink, ticketLinks, ticketSettings, aiSettings, developerSends, planAlerts, reviewAllow, reviewUsage, reviewDeny).
    const payloadStorageId = await t.run((ctx) => ctx.storage.store(new Blob([JSON.stringify({ slug })], { type: "application/json" })));
    await t.run(async (ctx) => {
      await ctx.db.insert("mockupVersions", {
        mockupId,
        number: 1,
        createdAt: start,
        authorId: danaUser._id,
        byAi: false,
        summary: "Edit 1",
        edits: [{ snapshotId, edits: [] }],
      });
      await ctx.db.insert("mockupLinks", { mockupId, threadId, projectId, linkedBy: danaUser._id, linkedAt: start });
      await ctx.db.insert("reviewAllow", {
        projectId,
        origin: `https://${slug}.example`,
        version: 1,
        verifiedAt: start,
        createdBy: danaUser._id,
        createdAt: start,
      });
      await ctx.db.insert("reviewUsage", { linkId: liveLink.linkId, day: "2026-12-01", requests: 5, bytes: 100, leaseHour: "2026-12-01T12", leases: 1 });
      await ctx.db.insert("reviewDeny", { subject: `link:${liveLink.linkId}`, reason: "test", createdAt: start });
      await ctx.db.insert("reviewDeny", { subject: `project:${projectId}`, reason: "test", createdAt: start });
      await ctx.db.insert("aiSettings", { projectId, enabled: true, mode: "managed", epoch: 1, updatedAt: start, updatedBy: danaUser._id });
      await ctx.db.insert("ticketSettings", {
        projectId,
        templates: [],
        resolveWhenDone: false,
        defaults: [],
        updatedBy: danaUser._id,
        updatedAt: start,
      });
      await ctx.db.insert("ticketLinks", {
        projectId,
        threadId,
        tracker: "linear",
        externalId: `ext-${slug}`,
        key: `ENG-${slug}`,
        url: `https://linear.app/${slug}`,
        title: `Ticket ${slug}`,
        state: "linked",
        linkedBy: danaUser._id,
        linkedAt: start,
        createdFromCritiqs: false,
      });
      await ctx.db.insert("developerSends", {
        projectId,
        email: `dev-${slug}@example.com`,
        sentBy: danaUser._id,
        createdAt: start,
        reservedAt: start,
        emailNumber: 0,
        attempts: [{ at: start, answer: "accepted" }],
      });
      await ctx.db.insert("planAlerts", {
        organizationId: orgId,
        kind: slug === "doomed" ? "included" : "paused",
        month: "2026-12",
        plan: "free",
        planLabel: "Free",
        included: 200,
        projectId,
        status: "sent",
        attempts: 1,
        dueAt: start,
        createdAt: start,
        finishedAt: start + 100,
      });
      const deliveryId = await ctx.db.insert("deliveries", {
        recipientId: danaUser._id,
        projectId,
        threadId,
        status: "sent",
        attempts: 1,
        dueAt: start,
        createdAt: start,
        finishedAt: start + 100,
        payload: { fileId: payloadStorageId, to: "dana@example.com" },
      });
      await ctx.db.insert("notifications", {
        deliveryId,
        recipientId: danaUser._id,
        messageId: replyId,
        authorId: leeUser._id,
        createdAt: start,
        kind: "mention",
      });
      await ctx.db.insert("openedProjects", { userId: leeUser._id, projectId, openedAt: start });
      await convexStore(ctx).projectMemberships.insert({ organizationId: orgId, projectId, userId: leeUser._id, addedBy: danaUser._id, createdAt: start });
      await ctx.db.insert("projectInvites", { organizationId: orgId, projectId, email: `invite-${slug}@example.com`, invitedBy: danaUser._id, createdAt: start });
      await ctx.db.insert("tagGroups", {
        projectId,
        name: `Group ${slug}`,
        nameKey: `group ${slug}`,
        origin: "human",
        createdAt: start,
        updatedAt: start,
      });
      await ctx.db.insert("replyEmailJobs", {
        projectId,
        threadId,
        messageId: replyId,
        authorId: leeUser._id,
        createdAt: start,
        position: 2,
        stage: "notify",
        cursor: null,
      });
    });

    return {
      threadId,
      legacyThreadId,
      mockupId,
      liveLinkId: liveLink.linkId,
      buildId: build.buildId,
      storageIds: [thumbId, unattachedUploadStorageId, capStorageId, legacyCaptureStorageId, snapStorageId, buildFileStorageId, payloadStorageId],
    };
  };

  const doomed = await seedConvexProject(doomedId, "doomed");
  const active = await seedConvexProject(activeId, "active");

  // Seed non-project records that MUST be preserved, plus 7 preference rows (> batchSize 5) to exercise prefCursor pagination.
  const extraPrefUsers: Id<"users">[] = [];
  await t.run(async (ctx) => {
    await ctx.db.insert("preferences", { userId: danaUser._id, mentionEmails: true, mutedProjects: [doomedId, activeId] });
    await ctx.db.insert("preferences", { userId: leeUser._id, mentionEmails: true, mutedProjects: [doomedId] });
    for (let i = 0; i < 5; i++) {
      const uid = await ctx.db.insert("users", {
        tokenIdentifier: `test|extra-${i}`,
        name: `Extra ${i}`,
        email: `extra-${i}@example.com`,
        imageUrl: null,
      });
      extraPrefUsers.push(uid);
      await ctx.db.insert("preferences", {
        userId: uid,
        mentionEmails: true,
        mutedProjects: i === 4 ? [doomedId, activeId] : [activeId],
      });
    }
    await ctx.db.insert("reviewDeny", { subject: "origin:https://global-bad.example", reason: "phishing", createdAt: start });
    await ctx.db.insert("billingUsage", { organizationId: orgId, credits: 15, createdAt: start, status: "sent", attempts: 1, dueAt: start, finishedAt: start });
    await ctx.db.insert("usage", { key: usageKey("aiCredits", "month", orgId, utcDay(start)), count: 15 });
    await ctx.db.insert("sessions", {
      refreshHash: "r-hash",
      origin: "https://critiqs.example",
      profile: { subject: "sub-1", name: "Dana", email: "dana@example.com", pictureUrl: null },
      createdAt: start,
      expiresAt: expiredAt + 10_000,
    });
    await ctx.db.insert("siteGrants", { subject: "sub-1", origin: "https://critiqs.example", grantedAt: start });
    await ctx.db.insert("deviceGrants", {
      deviceHash: "d-hash",
      userCodeHash: "u-hash",
      createdAt: start,
      expiresAt: expiredAt + 10_000,
      interval: 5,
      status: "pending",
    });
  });

  const activeBytes = (await t.run((ctx) => ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("captureBytes", "total", activeId, ""))).unique()))!.count;
  const doomedBytes = (await t.run((ctx) => ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("captureBytes", "total", doomedId, ""))).unique()))!.count;
  expect(doomedBytes).toBeGreaterThan(0);
  expect(activeBytes).toBeGreaterThan(0);

  // Soft delete doomed project, then insert an extra lease & replyEmailJob to confirm purge cleans even residual rows.
  const removed = await dana.mutation(api.projects.remove, { projectId: doomedId });
  await t.finishAllScheduledFunctions(() => undefined);
  await t.run(async (ctx) => {
    const leaseId = await ctx.db.insert("reviewLeases", {
      linkId: doomed.liveLinkId,
      renewalHash: "rh",
      issuedAt: start,
      expiresAt: start + 60_000,
      deadline: start + 60_000,
    });
    await ctx.db.insert("reviewFrameHosts", { hostHash: "hh", leaseId, linkId: doomed.liveLinkId });
    const firstMsg = (await ctx.db.query("messages").withIndex("by_thread", (q) => q.eq("threadId", doomed.threadId)).first())!;
    await ctx.db.insert("replyEmailJobs", {
      projectId: doomedId,
      threadId: doomed.threadId,
      messageId: firstMsg._id,
      authorId: danaUser._id,
      createdAt: start,
      position: 1,
      stage: "notify",
      cursor: null,
    });
  });

  // Run purge at expiry with batchSize = 5 to exercise multi-batch pagination across every table.
  setSystemTime(new Date(removed.purgeAfter));
  await t.action(internal.projectPurge.run, { now: removed.purgeAfter, batchSize: 5 });
  await t.finishAllScheduledFunctions(() => undefined);

  // Verify doomed project and ALL of its child rows across every table are gone.
  await t.run(async (ctx) => {
    expect(await ctx.db.get(doomedId)).toBeNull();
    expect(await ctx.db.get(activeId)).not.toBeNull();

    for (const table of [
      "projectAddresses",
      "projectCreations",
      "openedProjects",
      "projectMemberships",
      "projectGrantLists",
      "projectInvites",
      "aiSettings",
      "ticketSettings",
      "threads",
      "threadTags",
      "projectTags",
      "tagGroups",
      "participants",
      "mockups",
      "mockupSnapshots",
      "mockupLinks",
      "reviewLinks",
      "reviewBuilds",
      "reviewAllow",
      "uploads",
      "developerSends",
      "deliveries",
      "replyEmailJobs",
      "ticketLinks",
      "planAlerts",
    ] as const) {
      const rows = (await ctx.db.query(table).collect()) as { projectId?: Id<"projects"> }[];
      expect({ table, doomed: rows.filter((r) => r.projectId === doomedId).length }).toEqual({ table, doomed: 0 });
      expect({ table, active: rows.filter((r) => r.projectId === activeId).length > 0 }).toEqual({ table, active: true });
    }

    // Thread-keyed, mockup-keyed, link-keyed, build-keyed, delivery-keyed child tables.
    expect((await ctx.db.query("messages").collect()).filter((r) => r.threadId === doomed.threadId || r.threadId === doomed.legacyThreadId)).toEqual([]);
    expect((await ctx.db.query("reactions").collect()).filter((r) => r.threadId === doomed.threadId)).toEqual([]);
    expect((await ctx.db.query("readStates").collect()).filter((r) => r.threadId === doomed.threadId)).toEqual([]);
    expect((await ctx.db.query("threadFollowers").collect()).filter((r) => r.threadId === doomed.threadId)).toEqual([]);
    expect((await ctx.db.query("mockupVersions").collect()).filter((r) => r.mockupId === doomed.mockupId)).toEqual([]);
    expect((await ctx.db.query("reviewLeases").collect()).filter((r) => r.linkId === doomed.liveLinkId)).toEqual([]);
    expect((await ctx.db.query("reviewFrameHosts").collect()).filter((r) => r.linkId === doomed.liveLinkId)).toEqual([]);
    expect((await ctx.db.query("reviewUsage").collect()).filter((r) => r.linkId === doomed.liveLinkId)).toEqual([]);
    expect((await ctx.db.query("reviewBuildFiles").collect()).filter((r) => r.buildId === doomed.buildId)).toEqual([]);
    expect(await ctx.db.query("reviewDeny").withIndex("by_subject", (q) => q.eq("subject", `project:${doomedId}`)).collect()).toEqual([]);
    expect(await ctx.db.query("reviewDeny").withIndex("by_subject", (q) => q.eq("subject", `link:${doomed.liveLinkId}`)).collect()).toEqual([]);

    // Active project's notifications, messages, mockupVersions, reviewBuildFiles, and global origin reviewDeny survive.
    expect((await ctx.db.query("notifications").collect()).length).toBeGreaterThan(0);
    expect((await ctx.db.query("messages").collect()).filter((r) => r.threadId === active.threadId).length).toBeGreaterThan(0);
    expect((await ctx.db.query("mockupVersions").collect()).filter((r) => r.mockupId === active.mockupId)).toHaveLength(1);
    expect((await ctx.db.query("reviewBuildFiles").collect()).filter((r) => r.buildId === active.buildId)).toHaveLength(2);
    expect(await ctx.db.query("reviewDeny").withIndex("by_subject", (q) => q.eq("subject", "origin:https://global-bad.example")).collect()).toHaveLength(1);

    // Every Convex _storage blob of doomed project is deleted; active sibling's blobs survive.
    for (const id of doomed.storageIds) expect(await ctx.db.system.get(id)).toBeNull();
    for (const id of active.storageIds) expect(await ctx.db.system.get(id)).not.toBeNull();

    // preferences.mutedProjects scrubbed doomedId across paginated batches, kept activeId.
    const danaPref = await ctx.db.query("preferences").withIndex("by_user", (q) => q.eq("userId", danaUser._id)).unique();
    const leePref = await ctx.db.query("preferences").withIndex("by_user", (q) => q.eq("userId", leeUser._id)).unique();
    const lastExtraPref = await ctx.db.query("preferences").withIndex("by_user", (q) => q.eq("userId", extraPrefUsers[4]!)).unique();
    expect(danaPref?.mutedProjects).toEqual([activeId]);
    expect(leePref?.mutedProjects).toEqual([]);
    expect(lastExtraPref?.mutedProjects).toEqual([activeId]);

    // Non-project / billing / anti-abuse / sign-in tables remain untouched.
    expect(await ctx.db.query("billingUsage").collect()).toHaveLength(1);
    expect(await ctx.db.query("sessions").collect()).toHaveLength(1);
    expect(await ctx.db.query("siteGrants").collect()).toHaveLength(1);
    expect(await ctx.db.query("deviceGrants").collect()).toHaveLength(1);
    expect((await ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("aiCredits", "month", orgId, utcDay(start)))).unique())?.count).toBe(15);
    expect((await ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("messages", "month", doomedId, utcDay(start)))).unique())?.count).toBeGreaterThan(0);

    // captureBytes org total freed to exact activeBytes; doomed project total removed.
    expect((await ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("captureBytes", "total", orgId, ""))).unique())?.count).toBe(activeBytes);
    expect(await ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("captureBytes", "total", doomedId, ""))).unique()).toBeNull();
  });

  // Recounting storage agrees with the freed captureBytes total.
  const recounted = await t.mutation(internal.organizations.recountStorage, {});
  expect(recounted.changed).toBe(0);
});

test("Convex purge: deletes R2 captureFiles (including attached and thumbnails), paginates batches, retries transient R2 failures without starving other projects, and is idempotent", async () => {
  process.env.CRITIQS_PLANS = "enabled";
  const r2 = installR2Mock();
  const start = Date.UTC(2026, 11, 1, 12, 0, 0);
  const expiredAt = start + PROJECT_RESTORE_WINDOW_MS;
  setSystemTime(new Date(start));

  const t = setup();
  const dana = t.withIdentity(reviewer("Dana"));
  await t.mutation(internal.plans.set, {
    name: "free",
    label: "Free",
    limits: [
      { metric: "projects", period: "total", max: 10 },
      { metric: "captureBytes", period: "total", max: 10_000_000 },
    ],
  });

  const projectA = await dana.mutation(api.projects.create, { name: "R2 Failing First" });
  const [org] = await dana.query(api.organizations.mine, {});
  const orgId = org!.id as Id<"organizations">;
  const projectB = await dana.mutation(api.projects.create, { name: "R2 Healthy Second", organizationId: orgId });
  const activeProject = await dana.mutation(api.projects.create, { name: "R2 Active", organizationId: orgId });

  const uploadR2 = async (projectId: Id<"projects">, bytes: Uint8Array) => {
    const url = new URL(await dana.mutation(api.captures.generateUploadUrl, { projectId }));
    const res = await dana.fetch(url.pathname + url.search, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "image/png" }),
    });
    expect(res.status).toBe(200);
    return ((await res.json()) as { storageId: Id<"captureFiles"> }).storageId;
  };

  const png = pngFile(64, 64);
  // Seed 5 R2 files on projectA: 3 attached thread captures, 1 attached R2 thumbnail, 1 unattached ready upload.
  const aFiles: Id<"captureFiles">[] = [];
  for (let i = 0; i < 3; i++) {
    const fileId = await uploadR2(projectA, png);
    await dana.mutation(api.threads.create, { projectId: projectA, anchor, body: `A-${i}`, tags: [], capture: { status: "captured", storageId: fileId } });
    aFiles.push(fileId);
  }
  const aThumb = await uploadR2(projectA, png);
  await dana.mutation(api.projects.setThumbnail, { projectId: projectA, fileId: aThumb, source: "custom" });
  aFiles.push(aThumb);
  const aReady = await uploadR2(projectA, png);
  aFiles.push(aReady);

  // Seed 1 attached R2 capture on projectB and 1 on activeProject.
  const bFile = await uploadR2(projectB, png);
  await dana.mutation(api.threads.create, { projectId: projectB, anchor, body: "B-0", tags: [], capture: { status: "captured", storageId: bFile } });
  const activeFile = await uploadR2(activeProject, png);
  await dana.mutation(api.threads.create, { projectId: activeProject, anchor, body: "Active-0", tags: [], capture: { status: "captured", storageId: activeFile } });

  expect(r2.objects.size).toBe(7);

  // Soft-delete projectA first (earlier purgeAfter) and projectB second.
  await dana.mutation(api.projects.remove, { projectId: projectA });
  setSystemTime(new Date(start + 1000));
  await dana.mutation(api.projects.remove, { projectId: projectB });
  await t.finishAllScheduledFunctions(() => undefined);

  const totalBefore = (await t.run((ctx) => ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("captureBytes", "total", orgId, ""))).unique()))!.count;
  expect(totalBefore).toBe(png.byteLength * 5); // 3 attached on A + 1 on B + 1 on active (thumbnail & ready not charged)

  // Simulate R2 failure ONLY for projectA's first attached capture file.
  const failPath = `/${R2_BUCKET}/captures/${aFiles[0]}`;
  r2.setFailDelete(new Set([failPath]));

  // Run 1 with batchSize = 2: projectA hits transient failure on aFiles[0], keeps projectA alive,
  // deletes any succeeded sibling in that batch, and does NOT starve projectB!
  setSystemTime(new Date(expiredAt + 2000));
  await t.action(internal.projectPurge.run, { now: expiredAt + 2000, batchSize: 2 });
  await t.finishAllScheduledFunctions(() => undefined);

  // projectB was completely purged, while projectA and failed aFiles[0] remain for retry.
  expect(await t.run((ctx) => ctx.db.get(projectB))).toBeNull();
  expect(await t.run((ctx) => ctx.db.get(bFile))).toBeNull();
  expect(await t.run((ctx) => ctx.db.get(projectA))).not.toBeNull();
  expect(await t.run((ctx) => ctx.db.get(aFiles[0]!))).not.toBeNull();
  expect(r2.objects.has(failPath)).toBe(true);
  expect(r2.objects.has(`/${R2_BUCKET}/captures/${bFile}`)).toBe(false);
  expect(r2.objects.has(`/${R2_BUCKET}/captures/${activeFile}`)).toBe(true);
  // projectB's bytes were freed; projectA's and activeProject's remain counted.
  expect(
    (await t.run((ctx) => ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("captureBytes", "total", orgId, ""))).unique()))!.count,
  ).toBe(png.byteLength * 4);

  // R2 recovers: next scheduled cron run finishes deleting projectA's remaining R2 files across batches and purges projectA.
  r2.setFailDelete(new Set());
  const firstStep = await t.action(internal.projectPurge.run, { now: expiredAt + 2000, batchSize: 2 });
  expect(firstStep.more).toBe(true);
  await t.finishAllScheduledFunctions(() => undefined);

  expect(await t.run((ctx) => ctx.db.get(projectA))).toBeNull();
  expect((await t.run((ctx) => ctx.db.query("captureFiles").collect())).map((f) => f._id)).toEqual([activeFile]);
  expect([...r2.objects.keys()]).toEqual([`/${R2_BUCKET}/captures/${activeFile}`]);
  expect(r2.deletedKeys).toContain(failPath);
  expect(r2.deletedKeys).toContain(`/${R2_BUCKET}/captures/${aThumb}`);
  expect(
    (await t.run((ctx) => ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("captureBytes", "total", orgId, ""))).unique()))!.count,
  ).toBe(png.byteLength);

  // Idempotent re-run does nothing and never double-decrements captureBytes.
  const rerun = await t.action(internal.projectPurge.run, { now: expiredAt + 2000, batchSize: 2 });
  expect(rerun).toEqual({ purgedProjects: 0, deletedCaptureFiles: 0, more: false });
  expect(
    (await t.run((ctx) => ctx.db.query("usage").withIndex("by_key", (q) => q.eq("key", usageKey("captureBytes", "total", orgId, ""))).unique()))!.count,
  ).toBe(png.byteLength);
});

test("Convex purge: refuses to touch a project that was restored before a batch runs", async () => {
  const start = Date.UTC(2026, 11, 1, 12, 0, 0);
  setSystemTime(new Date(start));
  const t = setup();
  const dana = t.withIdentity(reviewer("Dana"));
  const projectId = await dana.mutation(api.projects.create, { name: "Restored App" });
  const threadId = await dana.mutation(api.threads.create, {
    projectId,
    anchor,
    body: "Keep me",
    tags: [],
    capture: { status: "failed", failureReason: "none" },
  });

  await dana.mutation(api.projects.remove, { projectId });
  await dana.mutation(api.projects.restore, { projectId });

  const dbResult = await t.mutation(internal.projectPurge.purgeDbBatch, {
    projectId,
    now: start + PROJECT_RESTORE_WINDOW_MS + 10_000,
    limit: 100,
  });
  expect(dbResult).toEqual({ status: "skipped" });
  expect(await t.run((ctx) => ctx.db.get(projectId))).not.toBeNull();
  expect(await t.run((ctx) => ctx.db.get(threadId))).not.toBeNull();
});
