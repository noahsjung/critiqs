import { afterEach, expect, setSystemTime, test } from "bun:test";
import { PROJECT_RESTORE_WINDOW_DAYS, PROJECT_RESTORE_WINDOW_MS } from "@critiqs/core";
import { reserveCredits, settleCredits } from "../src/ai/credits.ts";
import { getDeveloperSetup, getProjectSetup, reserveDeveloperSends } from "../src/developer-setup.ts";
import { DEFAULT_PLANS, usageKey, utcDay } from "../src/limits.ts";
import { advanceReplyEmails, beginDelivery, claimDue, deliveryAllowed } from "../src/notify.ts";
import { reportConnected } from "../src/onboarding.ts";
import * as ops from "../src/operations.ts";
import { getOrganizationUsage } from "../src/organizations.ts";
import {
  addProjectAddress,
  findProjectsForOrigin,
  findProjectsForSite,
  listManageableProjects,
  setProjectAddresses,
} from "../src/project-addresses.ts";
import {
  deleteProject,
  listDeletedProjects,
  PROJECT_DELETED_DELIVERY_REASON,
  projectDeletionEmails,
  restoreProject,
} from "../src/project-deletion.ts";
import { listProjectSites } from "../src/sites.ts";
import type { Identity } from "../src/store.ts";
import { applyTicketStatus, resolveWhenDone } from "../src/tickets/status.ts";
import { getProjectActivity, listWorkspace } from "../src/workspace.ts";
import { anchor, type ContractBackend, reviewer } from "./contract.ts";

/**
 * Project soft deletion, restore, quota release/enforcement, access gating,
 * email cancellation, and admin notifications across every backend (SQLite,
 * Postgres, and Convex).
 */
export function defineProjectDeletionContract(name: string, fresh: () => ContractBackend) {
  const dana = reviewer("Dana");
  const kim = reviewer("Kim");
  const lee = reviewer("Lee");
  const riley = reviewer("Riley");
  const page = { numItems: 40, cursor: null };
  const failed = { status: "failed" as const, failureReason: "Blocked" };

  afterEach(() => setSystemTime());

  const refusal = (call: Promise<unknown>) =>
    call.then(
      () => null,
      (error: { code?: string; message?: string }) => ({ code: error.code, message: error.message }),
    );

  const create = (backend: ContractBackend, who: Identity, projectName: string, options: { organizationId?: string; reviewUrl?: string; idempotencyKey?: string; reviewAccess?: "anyone" | "organization" } = {}) =>
    backend.run((store) => ops.createProject(store, who, { name: projectName, ...options }));

  async function join(backend: ContractBackend, who: Identity, organizationId: string, role: "admin" | "member") {
    await backend.run(async (store) => {
      const user = await ops.requireUser(store, who);
      await store.memberships.insert({ organizationId, userId: user._id, role, createdAt: Date.now() });
    });
  }

  test(`${name}: only organization admins and the project creator while a member can delete and restore`, async () => {
    const backend = fresh();
    const start = Date.UTC(2026, 11, 1, 12);
    setSystemTime(new Date(start));
    const danaProject = await create(backend, dana, "Dana's app");
    const orgId = (await backend.run((store) => ops.getProject(store, dana, { projectId: danaProject }))).organization!.id;
    await join(backend, kim, orgId, "admin");
    await join(backend, lee, orgId, "member");
    const leeProject = await create(backend, lee, "Lee's app", { organizationId: orgId });

    // Non-owner member (Lee) and outsider (Riley) cannot delete Dana's project.
    expect((await refusal(backend.run((store) => deleteProject(store, lee, { projectId: danaProject }, start))))?.code).toBe("forbidden");
    expect((await refusal(backend.run((store) => deleteProject(store, riley, { projectId: danaProject }, start))))?.code).toBe("forbidden");

    // Org admin (Kim, not the creator) can delete Dana's project.
    const deleted = await backend.run((store) => deleteProject(store, kim, { projectId: danaProject }, start));
    expect(deleted).toEqual({
      status: "deleted",
      projectId: danaProject,
      deletedAt: start,
      purgeAfter: start + PROJECT_RESTORE_WINDOW_MS,
    });

    // Non-owner member (Lee) and outsider (Riley) cannot see or restore Dana's deleted project.
    expect((await backend.run((store) => listDeletedProjects(store, lee, start))).projects).toEqual([]);
    expect((await backend.run((store) => listDeletedProjects(store, riley, start))).projects).toEqual([]);
    expect((await refusal(backend.run((store) => restoreProject(store, lee, { projectId: danaProject }, start + 1000))))?.code).toBe("forbidden");
    expect((await refusal(backend.run((store) => restoreProject(store, riley, { projectId: danaProject }, start + 1000))))?.code).toBe("forbidden");

    // Both org admins (Dana and Kim) see it in Recently deleted; Kim can restore it.
    const adminDeleted = await backend.run((store) => listDeletedProjects(store, dana, start + 1000));
    expect(adminDeleted.projects).toMatchObject([
      { _id: danaProject, name: "Dana's app", deletedAt: start, deletedByName: "Kim", purgeAfter: start + PROJECT_RESTORE_WINDOW_MS },
    ]);
    await backend.run((store) => restoreProject(store, kim, { projectId: danaProject }, start + 1000));
    expect((await backend.run((store) => ops.getProject(store, dana, { projectId: danaProject }))).name).toBe("Dana's app");

    // Creator while a member (Lee) can delete and see their own project in Recently deleted, then restore it.
    await backend.run((store) => deleteProject(store, lee, { projectId: leeProject }, start + 2000));
    expect((await backend.run((store) => listDeletedProjects(store, lee, start + 2500))).projects.map((p) => p._id)).toEqual([leeProject]);
    // Admins see it too.
    expect((await backend.run((store) => listDeletedProjects(store, kim, start + 2500))).projects.map((p) => p._id)).toEqual([leeProject]);
    await backend.run((store) => restoreProject(store, lee, { projectId: leeProject }, start + 3000));
    expect((await backend.run((store) => ops.getProject(store, lee, { projectId: leeProject }))).name).toBe("Lee's app");

    // Once Lee leaves the organization, Lee can no longer delete or restore Lee's project.
    await backend.run(async (store) => {
      const leeUser = (await store.users.byToken(lee.tokenIdentifier))!;
      const membership = (await store.memberships.find(orgId, leeUser._id))!;
      await store.memberships.delete(membership._id);
    });
    expect((await refusal(backend.run((store) => deleteProject(store, lee, { projectId: leeProject }, start + 4000))))?.code).toBe("forbidden");
    await backend.run((store) => deleteProject(store, dana, { projectId: leeProject }, start + 4000));
    expect((await backend.run((store) => listDeletedProjects(store, lee, start + 4500))).projects).toEqual([]);
    expect((await refusal(backend.run((store) => restoreProject(store, lee, { projectId: leeProject }, start + 4500))))?.code).toBe("forbidden");
  });

  test(`${name}: soft delete frees the Free plan's 1-project slot immediately and restore enforces the quota`, async () => {
    const backend = fresh().withPlans({ free: DEFAULT_PLANS.free! });
    const start = Date.UTC(2026, 11, 1, 12);
    setSystemTime(new Date(start));
    const first = await create(backend, dana, "First");
    const orgId = (await backend.run((store) => ops.getProject(store, dana, { projectId: first }))).organization!.id;

    // At the 1-project limit: creating a second project fails.
    expect((await refusal(create(backend, dana, "Second", { organizationId: orgId })))?.code).toBe("limit");

    // Soft-deleting First immediately frees the slot so usage drops to 0 and Second can be created.
    await backend.run((store) => deleteProject(store, dana, { projectId: first }, start));
    const usageAfterDelete = await backend.run((store) => getOrganizationUsage(store, dana, { organizationId: orgId, day: "2026-12-01" }));
    expect(usageAfterDelete?.rows.find((row) => row.metric === "projects")).toMatchObject({ used: 0, max: 1 });

    // Creating Second now succeeds immediately.
    const second = await create(backend, dana, "Second", { organizationId: orgId });
    const usageAfterSecond = await backend.run((store) => getOrganizationUsage(store, dana, { organizationId: orgId, day: "2026-12-01" }));
    expect(usageAfterSecond?.rows.find((row) => row.metric === "projects")).toMatchObject({ used: 1, max: 1 });

    // Restoring First while Second is active is refused by the plan limit, leaving First deleted.
    const blocked = await refusal(backend.run((store) => restoreProject(store, dana, { projectId: first }, start + 1000)));
    expect(blocked?.code).toBe("limit");
    expect((await refusal(backend.run((store) => ops.getProject(store, dana, { projectId: first }))))?.code).toBe("not-found");

    // Soft-deleting Second frees the slot again; restoring First now succeeds and counts against the limit.
    await backend.run((store) => deleteProject(store, dana, { projectId: second }, start + 2000));
    const restored = await backend.run((store) => restoreProject(store, dana, { projectId: first }, start + 3000));
    expect(restored._id).toBe(first);
    const usageAfterRestore = await backend.run((store) => getOrganizationUsage(store, dana, { organizationId: orgId, day: "2026-12-01" }));
    expect(usageAfterRestore?.rows.find((row) => row.metric === "projects")).toMatchObject({ used: 1, max: 1 });
    expect((await refusal(create(backend, dana, "Third", { organizationId: orgId })))?.code).toBe("limit");
  });

  test(`${name}: deleteProject is idempotent and never double-decrements quota`, async () => {
    const backend = fresh().withPlans({ free: { ...DEFAULT_PLANS.plus!, name: "free" } });
    const start = Date.UTC(2026, 11, 1, 12);
    setSystemTime(new Date(start));
    const first = await create(backend, dana, "First");
    const orgId = (await backend.run((store) => ops.getProject(store, dana, { projectId: first }))).organization!.id;
    await create(backend, dana, "Second", { organizationId: orgId });

    const firstCall = await backend.run((store) => deleteProject(store, dana, { projectId: first }, start));
    expect(firstCall.status).toBe("deleted");
    const secondCall = await backend.run((store) => deleteProject(store, dana, { projectId: first }, start + 60_000));
    expect(secondCall).toEqual({
      status: "already-deleted",
      projectId: first,
      deletedAt: start,
      purgeAfter: start + PROJECT_RESTORE_WINDOW_MS,
    });

    // Quota dropped from 2 to 1 once, not to 0.
    const usage = await backend.run((store) => getOrganizationUsage(store, dana, { organizationId: orgId, day: "2026-12-01" }));
    expect(usage?.rows.find((row) => row.metric === "projects")?.used).toBe(1);
  });

  test(`${name}: restore succeeds within the 30-day window and fails once expired or when already active`, async () => {
    const backend = fresh();
    const start = Date.UTC(2026, 11, 1, 12);
    setSystemTime(new Date(start));
    const projectId = await create(backend, dana, "Windowed");

    // Restoring an active project fails.
    expect((await refusal(backend.run((store) => restoreProject(store, dana, { projectId }, start))))?.code).toBe("invalid");

    await backend.run((store) => deleteProject(store, dana, { projectId }, start));
    const justBefore = start + PROJECT_RESTORE_WINDOW_MS - 1;
    const atExpiry = start + PROJECT_RESTORE_WINDOW_MS;

    // Visible and restorable just before expiry; hidden and un-restorable at/after expiry.
    expect((await backend.run((store) => listDeletedProjects(store, dana, justBefore))).projects.map((p) => p._id)).toEqual([projectId]);
    expect((await backend.run((store) => listDeletedProjects(store, dana, atExpiry))).projects).toEqual([]);
    expect((await refusal(backend.run((store) => restoreProject(store, dana, { projectId }, atExpiry))))?.code).toBe("unavailable");

    // Restoring 1 ms before expiry succeeds.
    const restored = await backend.run((store) => restoreProject(store, dana, { projectId }, justBefore));
    expect(restored._id).toBe(projectId);
  });

  test(`${name}: soft-deleted projects are hidden from all reads and reject all writes`, async () => {
    const backend = fresh();
    const start = Date.UTC(2026, 11, 1, 12);
    setSystemTime(new Date(start));
    const projectId = await create(backend, dana, "Hidden app", {
      reviewUrl: "https://hidden.acme.com/home",
      idempotencyKey: "create-key-12345678",
    });
    await backend.run((store) => setProjectAddresses(store, dana, { projectId, addresses: ["https://hidden.acme.com"] }));
    const threadId = await backend.run((store) =>
      ops.createThread(store, dana, { projectId, anchor, body: "Initial comment", tags: [], capture: failed }),
    );
    const pageKey = await backend.run((store) => ops.threadPageKey(store, dana, { threadId }));
    const { reserved } = await backend.run((store) => reserveDeveloperSends(store, dana, { projectId, emails: ["dev@acme.com"] }, start));
    const sendId = reserved[0]!.sendId;

    await backend.run((store) => deleteProject(store, dana, { projectId }, start));

    // Reads hide the soft-deleted project.
    expect((await refusal(backend.run((store) => ops.getProject(store, dana, { projectId }))))?.code).toBe("not-found");
    expect((await backend.run((store) => listWorkspace(store, dana))).projects).toEqual([]);
    expect((await backend.run((store) => ops.listMyProjects(store, dana, page))).page).toEqual([]);
    expect((await backend.run((store) => listManageableProjects(store, dana))).projects).toEqual([]);
    expect(await backend.run((store) => findProjectsForOrigin(store, dana, { origin: "https://hidden.acme.com" }))).toEqual({ status: "none" });
    expect(await backend.run((store) => findProjectsForSite(store, dana, { origin: "https://www.hidden.acme.com" }))).toMatchObject({ status: "none" });
    expect((await refusal(backend.run((store) => ops.listThreads(store, dana, { projectId }, page))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => ops.getThread(store, dana, { threadId }, page))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => ops.getThreadPage(store, dana, { key: pageKey }, page))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => ops.authorizedCapture(store, dana, { threadId }))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => ops.authorizedPageCapture(store, dana, { key: pageKey }))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => listProjectSites(store, dana, { projectId }))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => getProjectActivity(store, dana, { projectId }))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => getProjectSetup(store, dana, { projectId }))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => getDeveloperSetup(store, dana, { sendId }))))?.code).toBe("not-found");

    // Writes reject operations against the soft-deleted project.
    expect((await refusal(backend.run((store) => ops.createThread(store, dana, { projectId, anchor, body: "Nope", tags: [], capture: failed }))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => ops.reply(store, dana, { threadId, body: "Nope", revision: null }))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => ops.setStatus(store, dana, { threadId, status: "resolved" }))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => ops.setReviewUrl(store, dana, { projectId, reviewUrl: "https://other.acme.com" }))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => ops.setReviewAccess(store, dana, { projectId, reviewAccess: "organization" }))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => addProjectAddress(store, dana, { projectId, address: "https://qa.acme.com" }))))?.code).toBe("not-found");
    expect((await refusal(backend.run((store) => ops.authorizeUpload(store, dana, { projectId }))))?.code).toBe("not-found");

    // Connected beacon is a no-op for soft-deleted projects.
    await backend.run((store) => reportConnected(store, { projectId, origin: "https://hidden.acme.com" }, start + 5_000));
    const raw = await backend.run((store) => store.projects.get(projectId));
    expect(raw?.connectedAt).toBeUndefined();

    // Idempotent createProject does not return the soft-deleted project.
    const recreated = await create(backend, dana, "Hidden app", { idempotencyKey: "create-key-12345678" });
    expect(recreated).not.toBe(projectId);
  });

  test(`${name}: soft delete cancels pending deliveries and replyEmailJobs immediately`, async () => {
    const backend = fresh();
    const start = Date.UTC(2026, 11, 1, 12);
    setSystemTime(new Date(start));
    const projectId = await create(backend, dana, "Chatty app", { reviewAccess: "anyone" });
    // Lee comments first so Lee is a participant Dana can mention, and Dana is a follower Lee can trigger a reply email for.
    const threadId = await backend.run((store) =>
      ops.createThread(store, lee, { projectId, anchor, body: "Lee starts", tags: [], capture: failed }),
    );
    const leeId = (await backend.run((store) => store.users.byToken(lee.tokenIdentifier)))!._id;
    await backend.run((store) =>
      ops.reply(store, dana, {
        threadId,
        body: "Paging @Lee",
        revision: null,
        mentions: [{ userId: leeId, label: "Lee" }],
      }),
    );

    // Before deletion: both a replyEmailJob and a pending mention delivery exist.
    expect(await backend.run((store) => store.replyEmailJobs.next())).not.toBeNull();
    const dueBefore = await backend.run((store) => store.deliveries.due(start + 10 * 60_000, 10));
    expect(dueBefore.length).toBeGreaterThan(0);

    // Soft delete cancels all pending deliveries and removes replyEmailJobs immediately.
    await backend.run((store) => deleteProject(store, dana, { projectId }, start + 1000));
    expect(await backend.run((store) => store.replyEmailJobs.next())).toBeNull();
    expect(await backend.run((store) => advanceReplyEmails(store, start + 2000))).toBe(false);
    expect(await backend.run((store) => claimDue(store, start + 10 * 60_000, 10, "worker-1"))).toEqual([]);
    for (const row of dueBefore) {
      const updated = await backend.run((store) => store.deliveries.get(row._id));
      expect(updated?.status).toBe("skipped");
      expect(updated?.reason).toBe(PROJECT_DELETED_DELIVERY_REASON);
      expect(updated?.finishedAt).toBe(start + 1000);
    }

    // Defense in depth: a delivery already in "sending" state is blocked by deliveryAllowed and beginDelivery.
    const inFlightId = await backend.run((store) =>
      store.deliveries.insert({
        recipientId: leeId,
        projectId,
        threadId,
        status: "sending",
        attempts: 1,
        dueAt: start,
        claimToken: "held-token",
        leaseUntil: start + 120_000,
        createdAt: start,
      }),
    );
    expect(await backend.run((store) => deliveryAllowed(store, { id: inFlightId, claimToken: "held-token" }))).toBe(false);
    expect(
      await backend.run((store) =>
        beginDelivery(store, { id: inFlightId, claimToken: "held-token", preferenceUrl: async () => "https://critiqs.example/prefs" }),
      ),
    ).toEqual({ kind: "skip", reason: "This project was deleted." });
  });

  test(`${name}: builds admin notification emails naming actor, project, and 30-day restore window`, async () => {
    const backend = fresh();
    const start = Date.UTC(2026, 11, 7, 15, 0, 0);
    setSystemTime(new Date(start));
    const projectId = await create(backend, dana, "Checkout flow");
    const orgId = (await backend.run((store) => ops.getProject(store, dana, { projectId }))).organization!.id;
    await join(backend, kim, orgId, "admin");
    await join(backend, lee, orgId, "member");

    const deleted = await backend.run((store) => deleteProject(store, kim, { projectId }, start));
    const emails = await backend.run((store) =>
      projectDeletionEmails(store, { projectId, deletedAt: deleted.deletedAt, website: "https://critiqs.app" }),
    );
    // Only admins (Dana and Kim), never regular member Lee.
    expect(emails.map((m) => m.to).sort()).toEqual(["dana@example.com", "kim@example.com"]);
    for (const email of emails) {
      expect(email.subject).toBe("Checkout flow was deleted from Dana's organization");
      expect(email.text).toContain("Kim (kim@example.com) deleted the project Checkout flow from Dana's organization on Dec 7, 2026 (UTC).");
      expect(email.text).toContain("It's kept until Jan 6, 2027 (UTC).");
      expect(email.text).toContain("Recently deleted on the Projects page:\nhttps://critiqs.app/projects");
      expect(email.text).toContain("After Jan 6, 2027 (UTC), the project and its comments, captures, and mockups are deleted for good.");
      expect(email.text).toContain("You get this email as an admin of Dana's organization.");
      expect(email.html).toContain("Checkout flow");
      expect(email.html).toContain("https://critiqs.app/projects");
      expect(email.idempotencyKey).toContain(`critiqs-project-deleted:${projectId}:${start}:`);
    }

    // When the deleter is removed from the organization, listDeletedProjects falls back to deletedByName: null.
    const kimId = (await backend.run((store) => store.users.byToken(kim.tokenIdentifier)))!._id;
    await backend.run(async (store) => {
      const m = await store.memberships.find(orgId, kimId);
      if (m !== null) await store.memberships.delete(m._id);
    });
    const afterRemoval = await backend.run((store) => listDeletedProjects(store, dana, start + 500));
    expect(afterRemoval.projects[0]?.deletedByName).toBeNull();

    // Once restored (or with a stale deletedAt), no deletion emails are produced (D7).
    expect(await backend.run((store) => projectDeletionEmails(store, { projectId, deletedAt: start - 1 }))).toEqual([]);
    await backend.run((store) => restoreProject(store, dana, { projectId }, start + 1000));
    expect(await backend.run((store) => projectDeletionEmails(store, { projectId, deletedAt: start }))).toEqual([]);
  });

  test(`${name}: in-flight AI credits settle after soft delete while new reservations and ticket webhooks are blocked`, async () => {
    const start = Date.UTC(2026, 11, 7, 15, 0, 0);
    setSystemTime(new Date(start));
    const backend = fresh().withPlans({
      free: { ...DEFAULT_PLANS.plus!, name: "free" },
    });
    const projectId = await create(backend, dana, "In-flight AI");
    const orgId = (await backend.run((store) => ops.getProject(store, dana, { projectId }))).organization!.id;

    // Reserve credits before the project is soft-deleted (simulating a model call in flight).
    const reserved = await backend.run((store) => reserveCredits(store, { payer: "project", ownerId: projectId }, 5, start));
    expect(reserved.ok).toBe(true);
    const holdId = reserved.ok ? reserved.hold : null;
    expect(holdId).not.toBeNull();

    // Soft-delete the project while the AI request is still running.
    await backend.run((store) => deleteProject(store, dana, { projectId }, start + 1000));

    // Settling the in-flight request still charges the organization and releases the hold.
    await backend.run((store) => settleCredits(store, holdId, { payer: "project", ownerId: projectId, credits: 3 }, start + 2000));
    const heldAfter = await backend.run((store) => store.creditHolds.held(`aiCredits:${orgId}`, start + 2000));
    expect(heldAfter).toBe(0);
    const usedAfter = await backend.run((store) => store.usage.find(usageKey("aiCredits", "month", orgId, utcDay(start + 2000))));
    expect(usedAfter?.count).toBe(3);

    // New AI credit reservations on the deleted project are rejected.
    await expect(backend.run((store) => reserveCredits(store, { payer: "project", ownerId: projectId }, 1, start + 3000))).rejects.toThrow("does not exist");

    // Ticket webhooks and Resolve-when-done ignore soft-deleted projects.
    await backend.run((store) => restoreProject(store, dana, { projectId }, start + 4000));
    const threadId = await backend.run((store) =>
      ops.createThread(store, dana, { projectId, anchor, body: "Fix button", tags: [], capture: failed }),
    );
    const danaId = (await backend.run((store) => store.users.byToken(dana.tokenIdentifier)))!._id;
    const hasTickets = await backend.run(async (store) => {
      if (store.tickets === undefined) return false;
      await store.tickets.settings.insert({ projectId, resolveWhenDone: true, templates: [], defaults: [], updatedAt: start + 4000, updatedBy: danaId });
      await store.tickets.links.insert({
        threadId,
        projectId,
        tracker: "linear",
        externalId: "lin-1",
        key: "ENG-1",
        url: "https://linear.app/acme/issue/ENG-1",
        title: "Fix button",
        state: "linked",
        linkedBy: danaId,
        linkedAt: start + 4000,
        createdFromCritiqs: false,
        status: { label: "In Progress", category: "started" },
        statusAsOf: start + 4000,
        statusCheckedAt: start + 4000,
      });
      return true;
    });
    if (hasTickets) {
      await backend.run((store) => deleteProject(store, dana, { projectId }, start + 5000));
      const webhook = await backend.run((store) =>
        applyTicketStatus(
          store,
          { tracker: "linear", site: null, externalId: "lin-1", status: { label: "Done", category: "done" }, asOf: start + 6000, deleted: false },
          start + 6000,
        ),
      );
      expect(webhook).toEqual({ updated: 0, resolved: [] });
      expect(await backend.run((store) => resolveWhenDone(store, threadId, start + 6000))).toBe(false);
      const threadAfter = await backend.run((store) => store.threads.get(threadId));
      expect(threadAfter?.status).toBe("open");
    }
  });
}
