import { isUnread, MAX_ACTIVITY_THREADS, MAX_WORKSPACE_PROJECTS, type ProjectActivity, type Workspace, type WorkspaceProject } from "@critiqs/core";
import { currentReviewer, projectInfo, requireProject, visibleStatus } from "./operations.ts";
import { effectiveProjectScope, inProjectTeam, isProjectDeleted } from "./organizations.ts";
import { MAX_MEMBERSHIPS_LISTED } from "./project-addresses.ts";
import type { Identity, ProjectRecord, Store } from "./store.ts";

// The website's workspace: the projects a signed-in person can review across
// their organizations, and how many comments in each are open and unread. It
// says nothing about review links; the review page finds a project by its
// link's key, never through here.

/**
 * The signed-in person's projects, newest activity first: every project they are
 * on the team for (`inProjectTeam`) across their organizations, and those they
 * created before organizations. Uninvited `specific` members never see `"anyone"`
 * org projects here, and query via `projectMemberships.forUserInOrganization` to
 * avoid truncation. Signed out, or before their first change, it is empty. At
 * most `MAX_WORKSPACE_PROJECTS`; `complete` is false when there may be more.
 * With `thumbnailUrl`, each project carries its thumbnail: that protected
 * address for its image (the backend's own capture route, given the
 * thumbnail's `thumbnailVersion`), when it was saved and where it came from,
 * or null.
 */
export async function listWorkspace(store: Store, identity: Identity | null, options: { thumbnailUrl?: (projectId: string, version: string) => string } = {}): Promise<Workspace> {
  if (identity === null) return { projects: [], complete: true };
  const { user } = await currentReviewer(store, identity);
  if (user === null) return { projects: [], complete: true };
  const found = new Map<string, ProjectRecord>();
  // Reading one more than is returned tells whether there may be more.
  const room = () => MAX_WORKSPACE_PROJECTS + 1 - found.size;
  const memberships = await store.memberships.forUser(user._id, MAX_MEMBERSHIPS_LISTED + 1);
  let complete = memberships.length <= MAX_MEMBERSHIPS_LISTED;
  for (const membership of memberships.slice(0, MAX_MEMBERSHIPS_LISTED)) {
    if (room() <= 0) break;
    if (membership.role !== "admin" && effectiveProjectScope(membership) === "specific") {
      // Query explicit project memberships directly so specific-scope members never scan unrelated org projects or hit MAX_WORKSPACE_PROJECTS truncation.
      const explicit = await store.projectMemberships.forUserInOrganization(user._id, membership.organizationId, MAX_WORKSPACE_PROJECTS + 1);
      if (explicit.length > MAX_WORKSPACE_PROJECTS) complete = false;
      for (const row of explicit) {
        if (room() <= 0) break;
        const project = await store.projects.get(row.projectId);
        if (project !== null && !isProjectDeleted(project) && project.organizationId === membership.organizationId) {
          found.set(project._id, project);
        }
      }
    } else {
      for (const project of await store.projects.inOrganization(membership.organizationId, room())) found.set(project._id, project);
    }
  }
  // Projects they created before organizations, until the backfill moves them into one.
  if (room() > 0) {
    for (const project of await store.projects.createdIn(user._id, null, room())) found.set(project._id, project);
  }
  if (found.size > MAX_WORKSPACE_PROJECTS) complete = false;

  const listed = await Promise.all(
    [...found.values()].map(async (project) => {
      if (!(await inProjectTeam(store, project, user._id))) return null;
      const [latest] = await store.threads.recent(project._id, 1);
      return { project, lastActivityAt: latest?.lastMessageAt ?? null };
    }),
  );
  const kept = listed
    .filter((entry) => entry !== null)
    .sort(newestActivityFirst)
    .slice(0, MAX_WORKSPACE_PROJECTS);
  const { thumbnailUrl } = options;
  const projects = await Promise.all(
    kept.map(async ({ project, lastActivityAt }): Promise<WorkspaceProject> => {
      const listed = { ...(await projectInfo(store, project, user._id)), lastActivityAt };
      if (thumbnailUrl === undefined) return listed;
      const { thumbnail } = project;
      return {
        ...listed,
        thumbnail:
          thumbnail === undefined
            ? null
            : { url: thumbnailUrl(project._id, await thumbnailVersion(thumbnail.fileId)), capturedAt: thumbnail.capturedAt, source: thumbnail.source ?? "auto" },
      };
    }),
  );
  return { projects, complete };
}

/**
 * A tag for a thumbnail's stored file, for its address: it changes whenever
 * the file does, even two saved in the same millisecond, so a page holding the
 * old image loads the new one. A digest, so the address never names the file.
 */
export async function thumbnailVersion(fileId: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`critiqs-thumbnail:${fileId}`)));
  return Array.from(digest.subarray(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Newest activity first; projects without threads last, newest first; then by ID, so the order is stable. */
function newestActivityFirst(
  a: { project: ProjectRecord; lastActivityAt: number | null },
  b: { project: ProjectRecord; lastActivityAt: number | null },
): number {
  if (a.lastActivityAt !== b.lastActivityAt) {
    if (a.lastActivityAt === null) return 1;
    if (b.lastActivityAt === null) return -1;
    return b.lastActivityAt - a.lastActivityAt;
  }
  return b.project.createdAt - a.project.createdAt || (a.project._id < b.project._id ? -1 : 1);
}

/**
 * A project's open threads and how many of them the signed-in person hasn't
 * read, over its `MAX_ACTIVITY_THREADS` most recently active threads, for
 * anyone who may list its threads (`requireProject`, as `listThreads`).
 * Unread is the panel's rule (`isUnread`): before their first change, every
 * open thread is unread to them.
 */
export async function getProjectActivity(store: Store, identity: Identity | null, args: { projectId: string }): Promise<ProjectActivity> {
  const { user } = await currentReviewer(store, identity);
  const project = await requireProject(store, user, args.projectId);
  const threads = await store.threads.recent(project._id, MAX_ACTIVITY_THREADS + 1);
  const open = threads.slice(0, MAX_ACTIVITY_THREADS).filter((thread) => visibleStatus(thread) === "open");
  // Looked up together, not one after another: there can be `MAX_ACTIVITY_THREADS` of them.
  const unread = await Promise.all(
    open.map(async (thread) => isUnread(thread.lastMessageAt, user === null ? null : await store.readStates.find(user._id, thread._id))),
  );
  return { open: open.length, unread: unread.filter(Boolean).length, partial: threads.length > MAX_ACTIVITY_THREADS };
}
