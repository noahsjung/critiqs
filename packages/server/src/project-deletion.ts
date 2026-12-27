import {
  type DeletedProject,
  type DeletedProjects,
  MAX_WORKSPACE_PROJECTS,
  PROJECT_RESTORE_WINDOW_DAYS,
  PROJECT_RESTORE_WINDOW_MS,
  type ProjectInfo,
} from "@critiqs/core";
import { fail } from "./errors.ts";
import { releaseTotalUsage, usageKey, useTotalQuota } from "./limits.ts";
import { currentReviewer, projectInfo, requireUser } from "./operations.ts";
import { effectiveProjectScope, legacyProjects, projectAccess, projectOrganization, projectQuota, projectRole, shorten } from "./organizations.ts";
import { MAX_MEMBERSHIPS_LISTED } from "./project-addresses.ts";
import type { ServerStore } from "./server-store.ts";
import { escapeHtml, type MailMessage, normalizeEmail } from "./signin.ts";
import type { Identity, ProjectRecord, Store } from "./store.ts";

// Soft deletion, 30-day restore, and admin notification emails for projects.

/** Most organization admins notified when a project is deleted. */
const MAX_ADMINS = 50;

/** Reason recorded on deliveries cancelled because their project was soft-deleted. */
export const PROJECT_DELETED_DELIVERY_REASON = "This project was deleted.";

export type DeleteProjectResult = {
  /** `deleted` when this call soft-deleted the project; `already-deleted` on an idempotent retry. */
  status: "deleted" | "already-deleted";
  projectId: string;
  deletedAt: number;
  purgeAfter: number;
};

/**
 * Soft-deletes a project immediately, keeping it restorable for 30 days
 * (`purgeAfter = deletedAt + PROJECT_RESTORE_WINDOW_MS`). Only the project's
 * owners (organization admins, or its creator while still a member) may delete
 * it. Frees the organization's `projects:<orgId>:total` quota slot immediately
 * and cancels pending mention/reply emails for the project. Idempotent if the
 * project is already soft-deleted (never double-decrements quota or sends a
 * second deletion event).
 */
export async function deleteProject(
  store: Store,
  identity: Identity | null,
  args: { projectId: string },
  now = Date.now(),
): Promise<DeleteProjectResult> {
  const user = await requireUser(store, identity);
  const id = store.normalizeId("projects", args.projectId);
  const project = id === null ? null : await store.projects.get(id);
  if (project === null) fail("not-found", "This project does not exist.");
  if ((await projectAccess(store, project, user._id)) !== "manage") {
    fail("forbidden", "Only the project's owners can delete it.");
  }
  if (project.deletedAt !== undefined) {
    return {
      status: "already-deleted",
      projectId: project._id,
      deletedAt: project.deletedAt,
      purgeAfter: project.purgeAfter ?? project.deletedAt + PROJECT_RESTORE_WINDOW_MS,
    };
  }
  const deletedAt = now;
  const purgeAfter = now + PROJECT_RESTORE_WINDOW_MS;
  await store.projects.patch(project._id, { deletion: { deletedAt, deletedBy: user._id, purgeAfter } });
  const { accountId } = await projectQuota(store, project);
  await releaseTotalUsage(store, { metric: "projects", accountId });
  await store.deliveries.cancelForProject(project._id, now, PROJECT_DELETED_DELIVERY_REASON);
  await store.webhookDeliveries.cancelForProject(project._id, now, PROJECT_DELETED_DELIVERY_REASON);
  await store.replyEmailJobs.deleteForProject(project._id);
  return { status: "deleted", projectId: project._id, deletedAt, purgeAfter };
}

/**
 * Restores a soft-deleted project before its `purgeAfter` deadline. Only the
 * project's owners (organization admins, or its creator while still a member)
 * may restore it. Checks and consumes the organization's active-project quota
 * so delete -> create -> restore cannot bypass the plan's project limit.
 */
export async function restoreProject(
  store: Store,
  identity: Identity | null,
  args: { projectId: string },
  now = Date.now(),
): Promise<ProjectInfo> {
  const user = await requireUser(store, identity);
  const id = store.normalizeId("projects", args.projectId);
  const project = id === null ? null : await store.projects.get(id);
  if (project === null) fail("not-found", "This project does not exist.");
  if ((await projectAccess(store, project, user._id)) !== "manage") {
    fail("forbidden", "Only the project's owners can restore it.");
  }
  if (project.deletedAt === undefined) {
    fail("invalid", "This project is not deleted.");
  }
  const purgeAfter = project.purgeAfter ?? project.deletedAt + PROJECT_RESTORE_WINDOW_MS;
  if (now >= purgeAfter) {
    fail("unavailable", `This project's ${PROJECT_RESTORE_WINDOW_DAYS}-day restore window has ended and it can no longer be restored.`);
  }
  const { plan, accountId } = await projectQuota(store, project);
  await useTotalQuota(store, { plan, metric: "projects", accountId });
  await store.projects.patch(project._id, { deletion: null });
  return await projectInfo(
    store,
    { ...project, deletedAt: undefined, deletedBy: undefined, purgeAfter: undefined },
    user._id,
  );
}

/**
 * Restorable soft-deleted projects the signed-in person may restore: every
 * soft-deleted project in organizations they are an admin of, and those they
 * created while still a member (plus pre-organization projects they created),
 * whose restore window has not yet expired. Newest deleted first.
 */
export async function listDeletedProjects(
  store: Store,
  identity: Identity | null,
  now = Date.now(),
): Promise<DeletedProjects> {
  if (identity === null) return { projects: [], complete: true };
  const { user } = await currentReviewer(store, identity);
  if (user === null) return { projects: [], complete: true };

  const found = new Map<string, ProjectRecord>();
  const room = () => MAX_WORKSPACE_PROJECTS + 1 - found.size;
  const memberships = await store.memberships.forUser(user._id, MAX_MEMBERSHIPS_LISTED + 1);
  let complete = memberships.length <= MAX_MEMBERSHIPS_LISTED;

  for (const membership of memberships.slice(0, MAX_MEMBERSHIPS_LISTED)) {
    if (room() <= 0) break;
    const rows =
      membership.role === "admin"
        ? await store.projects.deletedInOrganization(membership.organizationId, room())
        : await store.projects.createdIn(user._id, membership.organizationId, { scope: effectiveProjectScope(membership), deleted: true, limit: room() });
    for (const project of rows) {
      if (isRestorable(project, now)) found.set(project._id, project);
    }
  }
  if (room() > 0) {
    for (const project of await legacyProjects(store, user, true, room())) {
      if (isRestorable(project, now)) found.set(project._id, project);
    }
  }
  if (found.size > MAX_WORKSPACE_PROJECTS) complete = false;

  const entries = await Promise.all(
    [...found.values()].map(async (project): Promise<DeletedProject | null> => {
      const { access, organization } = await projectRole(store, project, user._id);
      if (access !== "manage" || project.deletedAt === undefined) return null;
      const purgeAfter = project.purgeAfter ?? project.deletedAt + PROJECT_RESTORE_WINDOW_MS;
      if (now >= purgeAfter) return null;
      const deletedBy = project.deletedBy ?? project.createdBy;
      const stillInOrg = organization === null || (await store.memberships.find(organization.id, deletedBy)) !== null;
      const deleter = stillInOrg ? await store.users.get(deletedBy) : null;
      return {
        _id: project._id,
        name: project.name,
        reviewUrl: project.reviewUrl ?? null,
        ...(organization === null ? {} : { organization }),
        deletedAt: project.deletedAt,
        deletedBy,
        deletedByName: deleter?.name ?? null,
        purgeAfter,
      };
    }),
  );

  const projects = entries
    .filter((entry): entry is DeletedProject => entry !== null)
    .sort((a, b) => b.deletedAt - a.deletedAt || (a._id < b._id ? -1 : 1))
    .slice(0, MAX_WORKSPACE_PROJECTS);

  return { projects, complete };
}

function isRestorable(project: ProjectRecord, now: number): boolean {
  if (project.deletedAt === undefined) return false;
  const purgeAfter = project.purgeAfter ?? project.deletedAt + PROJECT_RESTORE_WINDOW_MS;
  return now < purgeAfter;
}

/** Whether a project is soft-deleted and past its `purgeAfter` deadline (eligible for permanent erasure). */
export function isProjectPurgeEligible(project: Pick<ProjectRecord, "deletedAt" | "purgeAfter">, now: number): boolean {
  return project.deletedAt !== undefined && project.purgeAfter !== undefined && project.purgeAfter <= now;
}

/**
 * Releases the organization's `captureBytes:<accountId>:total` storage quota
 * for a permanently purged project and deletes its per-project total row
 * (`captureBytes:<projectId>:total`). Historical monthly/daily counters are
 * left untouched. Safe to run in the same transaction that deletes the project
 * row, making quota release atomic and idempotent.
 */
export async function releaseProjectCaptureBytes(store: Store, project: ProjectRecord): Promise<void> {
  const projectKey = usageKey("captureBytes", "total", project._id, "");
  const projectCounter = await store.usage.find(projectKey);
  if (projectCounter === null) return;
  if (projectCounter.count > 0) {
    const { account } = await projectOrganization(store, project);
    await releaseTotalUsage(store, { metric: "captureBytes", accountId: account.id, amount: projectCounter.count });
  }
  await store.usage.delete(projectCounter._id);
}

/**
 * Permanently erases all expired soft-deleted projects (`deletedAt != null &&
 * purgeAfter <= now`) on a self-hosted SQL store, running one bounded
 * transaction per batch until no expired project data remains.
 */
export async function purgeExpiredProjects(
  store: ServerStore,
  options: { now?: number; batchSize?: number } = {},
): Promise<{ purgedProjects: number; batches: number }> {
  const now = options.now ?? Date.now();
  let purgedProjects = 0;
  let batches = 0;
  let projectId: string | undefined;
  let prefAfterSeq: number | undefined;
  for (;;) {
    const step = await store.withServer((records) =>
      records.purgeExpiredProjectsStep(now, {
        ...(options.batchSize === undefined ? {} : { batchSize: options.batchSize }),
        ...(projectId === undefined ? {} : { projectId }),
        ...(prefAfterSeq === undefined ? {} : { prefAfterSeq }),
      }),
    );
    batches++;
    purgedProjects += step.purgedProjects;
    if (!step.more) break;
    projectId = step.projectId;
    prefAfterSeq = step.prefAfterSeq;
  }
  return { purgedProjects, batches };
}

/**
 * The notification emails owed to an organization's admins when a project is
 * soft-deleted. Returns an empty list if the project is no longer in that
 * exact deletion event (e.g. already restored or missing).
 */
export async function projectDeletionEmails(
  store: Store,
  args: { projectId: string; deletedAt: number; website?: string | null },
): Promise<MailMessage[]> {
  const project = await store.projects.get(args.projectId);
  if (project === null || project.deletedAt !== args.deletedAt || project.deletedBy === undefined) return [];
  const purgeAfter = project.purgeAfter ?? project.deletedAt + PROJECT_RESTORE_WINDOW_MS;
  const { organization } = await projectOrganization(store, project);
  const deleter = await store.users.get(project.deletedBy);
  const actorName = shorten(deleter?.name ?? "Someone");
  const actorEmail = deleter?.email ? normalizeEmail(deleter.email) : null;
  const projectName = shorten(project.name);
  const organizationName = organization === null ? null : shorten(organization.name);
  const projectsUrl = args.website ? `${args.website.replace(/\/$/, "")}/projects` : null;
  const body = deletionEmailContent({ actorName, actorEmail, projectName, organizationName, deletedAt: project.deletedAt, purgeAfter, projectsUrl });

  const adminUserIds: string[] = [];
  if (organization !== null) {
    for (const admin of await store.memberships.admins(organization._id, MAX_ADMINS)) {
      adminUserIds.push(admin.userId);
    }
  } else {
    adminUserIds.push(project.createdBy);
  }

  const seenEmails = new Set<string>();
  const messages: MailMessage[] = [];
  for (const userId of adminUserIds) {
    const recipient = await store.users.get(userId);
    const email = recipient?.email ? normalizeEmail(recipient.email) : null;
    if (email === null || seenEmails.has(email)) continue;
    seenEmails.add(email);
    messages.push({
      to: email,
      ...body,
      idempotencyKey: `critiqs-project-deleted:${project._id}:${project.deletedAt}:${userId}`,
    });
  }
  return messages;
}

function formatUtcDate(timestamp: number): string {
  const formatted = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(timestamp);
  return `${formatted} (UTC)`;
}

function deletionEmailContent(parts: {
  actorName: string;
  actorEmail: string | null;
  projectName: string;
  organizationName: string | null;
  deletedAt: number;
  purgeAfter: number;
  projectsUrl: string | null;
}): { subject: string; text: string; html: string } {
  const deletedDate = formatUtcDate(parts.deletedAt);
  const restoreByDate = formatUtcDate(parts.purgeAfter);
  const actor = parts.actorEmail === null ? parts.actorName : `${parts.actorName} (${parts.actorEmail})`;
  const subject =
    parts.organizationName === null
      ? `${parts.projectName} was deleted`
      : `${parts.projectName} was deleted from ${parts.organizationName}`;
  const what =
    parts.organizationName === null
      ? `${actor} deleted the project ${parts.projectName} on ${deletedDate}.`
      : `${actor} deleted the project ${parts.projectName} from ${parts.organizationName} on ${deletedDate}.`;
  const whoCanRestore =
    parts.organizationName === null ? "the project's owner" : `an admin of ${parts.organizationName} or the project's creator`;
  const restoreLead = `It's kept until ${restoreByDate}. Until then, ${whoCanRestore} can restore it from Recently deleted on the Projects page`;
  const restoreText = parts.projectsUrl === null ? `${restoreLead}.` : `${restoreLead}:\n${parts.projectsUrl}`;
  const restoreHtml =
    parts.projectsUrl === null
      ? `<p>${escapeHtml(restoreLead)}.</p>`
      : `<p>${escapeHtml(restoreLead)}:<br><a href="${escapeHtml(parts.projectsUrl)}">${escapeHtml(parts.projectsUrl)}</a></p>`;
  const afterText = `After ${restoreByDate}, the project and its comments, captures, and mockups are deleted for good.`;
  const why =
    parts.organizationName === null
      ? "You get this email as the project's owner."
      : `You get this email as an admin of ${parts.organizationName}.`;

  const text = [what, restoreText, afterText, why].join("\n\n");
  const html = `<p>${escapeHtml(what)}</p>${restoreHtml}<p>${escapeHtml(afterText)}</p><p>${escapeHtml(why)}</p>`;
  return { subject, text, html };
}
