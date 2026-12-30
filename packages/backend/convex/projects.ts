import { shortenProjectName } from "@critiqs/core";
import {
  addProjectAddress,
  addProjectMember,
  claimProjectInviteEmail as claimProjectInviteEmailOf,
  deleteProject,
  findProjectsForOrigin,
  findProjectsForSite,
  getProjectAccess,
  getProjectActivity,
  getProjectAddressEntries,
  getProjectAddresses,
  getProjectAddressNotes,
  inviteToProject,
  listDeletedProjects,
  listManageableProjects,
  listProjectSites,
  listWorkspace,
  operations,
  projectDeletionEmails,
  recordProjectOpened,
  removeProjectAddress,
  removeProjectMember,
  resendProjectInvite,
  resetProjectThumbnail,
  restoreProject,
  setProjectAddresses,
  setProjectThumbnail,
  updateProjectAddress,
  withdrawProjectInvite,
} from "@critiqs/server";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { checkAttachment, markAttached } from "./captures";
import { emailConfigured } from "./lib/email";
import { convexStore, identityOf, run } from "./lib/store";
import { threadPageWebsite } from "./notifications";
import { linkedOrigins, refusedHosts, revokeProjectReviewResources } from "./reviewLinks";
import { captureFileValidator, projectAnswersArgs } from "./lib/validators";

export { DEFAULT_TAGS } from "@critiqs/server";

/**
 * Project setup: any signed-in reviewer can create a project, noting where its
 * prototype is reviewed, in an organization they belong to (their home one
 * unless `organizationId` names another). Onboarding also sends its answers
 * about the project and the stack; what it's for picks the starting tags.
 * With `idempotencyKey`, a retry by the same person within a day returns the
 * project the first call created.
 */
export const create = mutation({
  args: {
    name: v.string(),
    reviewUrl: v.optional(v.union(v.string(), v.null())),
    organizationId: v.optional(v.string()),
    onboarding: v.optional(projectAnswersArgs),
    stack: v.optional(v.string()),
    idempotencyKey: v.optional(v.string()),
    reviewAccess: v.optional(v.union(v.literal("anyone"), v.literal("organization"), v.literal("invited"))),
    startupVisibility: v.optional(v.union(v.literal("remember"), v.literal("visible"), v.literal("hidden"))),
  },
  handler: async (ctx, args) =>
    run(async () => (await operations.createProject(convexStore(ctx), await identityOf(ctx), args)) as Id<"projects">),
});

/**
 * Cuts project names from before the length limit to fit it, so reads of
 * many projects stay within Convex's read limit. A page per run; it schedules
 * the next. Safe to run
 * again. Run once after deploying with `npx convex run projects:shortenLongNames`.
 */
export const shortenLongNames = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor = null }) => {
    // Patching reads a project again, so a page reads at most a quarter of the limit, plus one project.
    const result = await ctx.db.query("projects").paginate({ numItems: 100, cursor, maximumBytesRead: 4 * 1024 * 1024 });
    let changed = 0;
    for (const project of result.page) {
      const name = shortenProjectName(project.name);
      if (name === project.name) continue;
      await ctx.db.patch(project._id, { name });
      changed++;
    }
    if (!result.isDone) await ctx.scheduler.runAfter(0, internal.projects.shortenLongNames, { cursor: result.continueCursor });
    return { changed };
  },
});

/** Projects the reviewer created, so setup can reconnect an existing project. */
export const listMine = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) =>
    run(async () => operations.listMyProjects(convexStore(ctx), await identityOf(ctx), paginationOpts)),
});

export const get = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => run(async () => operations.getProject(convexStore(ctx), await identityOf(ctx), args)),
});

/** The prototype address mention emails link to. Only those who manage the project may change it. */
export const setReviewUrl = mutation({
  args: { projectId: v.id("projects"), reviewUrl: v.string() },
  handler: async (ctx, args) => run(async () => operations.setReviewUrl(convexStore(ctx), await identityOf(ctx), args)),
});

/** Who can review the project: anyone who signs in, members of its organization, or invited people only. Only those who manage the project may change it. */
export const setReviewAccess = mutation({
  args: { projectId: v.id("projects"), reviewAccess: v.union(v.literal("anyone"), v.literal("organization"), v.literal("invited")) },
  handler: async (ctx, args) => run(async () => operations.setReviewAccess(convexStore(ctx), await identityOf(ctx), args)),
});

/** Default Critiqs startup visibility on this project. Only those who manage the project may change it. */
export const setStartupVisibility = mutation({
  args: { projectId: v.id("projects"), startupVisibility: v.union(v.literal("remember"), v.literal("visible"), v.literal("hidden")) },
  handler: async (ctx, args) => run(async () => operations.setStartupVisibility(convexStore(ctx), await identityOf(ctx), args)),
});

/** Who has access to the project, for members of its project team. */
export const access = query({
  args: { projectId: v.string() },
  handler: async (ctx, args) => run(async () => getProjectAccess(convexStore(ctx), await identityOf(ctx), args)),
});

/** Adds an existing organization member to the project. Allowed for organization admins and non-admin project creators in the project team. */
export const addMember = mutation({
  args: { projectId: v.string(), userId: v.string() },
  handler: async (ctx, args) => run(async () => addProjectMember(convexStore(ctx), await identityOf(ctx), args, Date.now())),
});

/** Removes an explicit project membership row (never removes from the organization). */
export const removeMember = mutation({
  args: { projectId: v.string(), userId: v.string() },
  handler: async (ctx, args) => run(async () => removeProjectMember(convexStore(ctx), await identityOf(ctx), args)),
});

/**
 * Invites an email address to the project. Organization admins only: existing
 * organization members are added directly, and external email addresses get a
 * pending project invite with a scheduled project-specific email.
 */
export const invite = mutation({
  args: { projectId: v.string(), email: v.string() },
  handler: async (ctx, args) =>
    run(async () => {
      const result = await inviteToProject(convexStore(ctx), await identityOf(ctx), args, Date.now());
      if (result.status !== "invited") return { status: result.status };
      await ctx.scheduler.runAfter(0, internal.organizationEmails.sendProjectInvite, {
        inviteId: result.inviteId as Id<"projectInvites">,
        generation: 0,
      });
      return { status: result.status, email: emailConfigured() ? ("pending" as const) : ("not-sent" as const) };
    }),
});

/** An organization admin can renew an unused invitation, even after it expires. */
export const resendInvite = mutation({
  args: { inviteId: v.string() },
  handler: async (ctx, args) =>
    run(async () => {
      const result = await resendProjectInvite(convexStore(ctx), await identityOf(ctx), args, Date.now());
      await ctx.scheduler.runAfter(0, internal.organizationEmails.sendProjectInvite, {
        inviteId: result.inviteId as Id<"projectInvites">,
        generation: result.generation,
      });
      return { status: result.status, email: emailConfigured() ? ("pending" as const) : ("not-sent" as const) };
    }),
});

/** Withdraws a pending project-level invite without touching other project invites for the same email. */
export const withdrawInvite = mutation({
  args: { inviteId: v.string() },
  handler: async (ctx, args) => run(async () => withdrawProjectInvite(convexStore(ctx), await identityOf(ctx), args)),
});

/** A project invite's email, counted against invite email limits; null once accepted, expired, superseded, withdrawn, or past a limit. */
export const claimProjectInviteEmail = internalMutation({
  args: {
    inviteId: v.id("projectInvites"),
    generation: v.optional(v.number()),
  },
  handler: async (ctx, args) => await claimProjectInviteEmailOf(convexStore(ctx), args, Date.now()),
});

/**
 * Backfills explicit creator `projectMemberships` rows for pre-existing projects
 * whose creator is still a member of the project's organization. Safe to run
 * repeatedly; paginates and reschedules itself until complete.
 *
 * Run once after deploying: `npx convex run projects:backfillCreatorMemberships '{}'`
 */
export const backfillCreatorMemberships = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor = null }) => {
    const result = await ctx.db.query("projects").paginate({ numItems: 100, cursor });
    let added = 0;
    for (const project of result.page) {
      if (project.organizationId === undefined || project.creatorMembershipInitialized) continue;
      await ctx.db.patch(project._id, { creatorMembershipInitialized: true });
      const orgId = project.organizationId;
      const member = await ctx.db
        .query("memberships")
        .withIndex("by_organization_user", (q) => q.eq("organizationId", orgId).eq("userId", project.createdBy))
        .unique();
      if (member === null || (member.role !== "admin" && (member.projectScope === "specific" || project.reviewAccess === "invited"))) continue;
      const existing = await ctx.db
        .query("projectMemberships")
        .withIndex("by_project_user", (q) => q.eq("projectId", project._id).eq("userId", project.createdBy))
        .unique();
      if (existing !== null) continue;
      await convexStore(ctx).projectMemberships.insert({
        organizationId: orgId,
        projectId: project._id,
        userId: project.createdBy,
        addedBy: project.createdBy,
        createdAt: project.createdAt,
      });
      added++;
    }
    if (!result.isDone) {
      await ctx.scheduler.runAfter(0, internal.projects.backfillCreatorMemberships, { cursor: result.continueCursor });
    }
    return { added };
  },
});

/** Mention suggestions, by name: whom the reviewer may mention in this thread, or without one in a new thread. */
export const participants = query({
  args: { projectId: v.id("projects"), query: v.string(), threadId: v.optional(v.id("threads")) },
  handler: async (ctx, args) => run(async () => operations.listParticipants(convexStore(ctx), await identityOf(ctx), args)),
});

/** Everyone in the project with exactly this name, for mentioning by name (`critiqs_reply`). */
export const participantsNamed = query({
  args: { projectId: v.id("projects"), name: v.string() },
  handler: async (ctx, args) => run(async () => operations.listParticipantsNamed(convexStore(ctx), await identityOf(ctx), args)),
});

/** The project's usage against its Critiqs Cloud plan, for its owner; null without plans. */
export const usage = query({
  // The UTC day comes from the client, so the result changes when the day does.
  args: { projectId: v.id("projects"), day: v.string(), aiCredits: v.optional(v.boolean()) },
  handler: async (ctx, args) => run(async () => operations.getUsage(convexStore(ctx), await identityOf(ctx), args)),
});

/**
 * Replaces the project's address list, which the browser extension's project
 * lookup searches; returns it normalized. Only the project's owners may.
 */
export const setAddresses = mutation({
  args: { projectId: v.id("projects"), addresses: v.array(v.string()) },
  handler: async (ctx, args) => run(async () => setProjectAddresses(convexStore(ctx), await identityOf(ctx), args)),
});

/**
 * Adds one address to the project's list in one transaction, so people adding
 * at the same time keep every address; returns the list. An address already
 * listed changes nothing. Only the project's owners may.
 */
export const addAddress = mutation({
  args: { projectId: v.id("projects"), address: v.string() },
  handler: async (ctx, args) => run(async () => addProjectAddress(convexStore(ctx), await identityOf(ctx), args)),
});

/** Removes one address from the project's list; returns the list. Only the project's owners may. */
export const removeAddress = mutation({
  args: { projectId: v.id("projects"), address: v.string() },
  handler: async (ctx, args) => run(async () => removeProjectAddress(convexStore(ctx), await identityOf(ctx), args)),
});

/**
 * The projects whose address lists the signed-in person may change: those in
 * organizations they're an admin of, and those they created while a member.
 */
export const manageable = query({
  args: {},
  handler: async (ctx) => run(async () => listManageableProjects(convexStore(ctx), await identityOf(ctx))),
});

/**
 * The signed-in person's workspace: their projects across their
 * organizations, newest activity first. Empty when signed out.
 */
export const workspace = query({
  args: {},
  handler: async (ctx) =>
    run(async () => {
      // Convex always sets its site's address; without it, thumbnails are left out rather than given an address that goes nowhere.
      const site = process.env.CONVEX_SITE_URL;
      return listWorkspace(convexStore(ctx), await identityOf(ctx), site ? { thumbnailUrl: thumbnailUrl(site) } : {});
    }),
});

/**
 * A thumbnail's protected address: the capture route, which checks the person
 * may read the project, as it does for a thread's image. `v`, the stored
 * file's `thumbnailVersion`, changes with each new thumbnail, so a page
 * holding the old image loads the new one.
 */
function thumbnailUrl(site: string) {
  return (projectId: string, version: string) => `${site.replace(/\/$/, "")}/capture?thumbnail=${encodeURIComponent(projectId)}&v=${version}`;
}

/**
 * Saves a screenshot the caller just uploaded for this project
 * (`captures:generateUploadUrl`) as its thumbnail: the panel's capture
 * (`source` `auto`, the default) for its owners and its organization's
 * members, at most once an hour and never over a custom one; or an image its
 * owners chose (`custom`), which replaces any. The previous thumbnail's file
 * is deleted (`setProjectThumbnail`). The upload is bound to its uploader and
 * project and attached once, as a thread's image is.
 */
export const setThumbnail = mutation({
  args: { projectId: v.id("projects"), fileId: captureFileValidator, source: v.optional(v.union(v.literal("auto"), v.literal("custom"))) },
  handler: async (ctx, args): Promise<null> =>
    run(async () => {
      const identity = await identityOf(ctx);
      await checkAttachment(ctx, args.fileId, args.projectId, identity);
      await setProjectThumbnail(convexStore(ctx), identity, args);
      await markAttached(ctx, args.fileId);
      return null;
    }),
});

/**
 * Removes the project's custom thumbnail and deletes its file, for its
 * owners; the next automatic capture replaces it (`resetProjectThumbnail`).
 */
export const resetThumbnail = mutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args): Promise<null> =>
    run(async () => {
      await resetProjectThumbnail(convexStore(ctx), await identityOf(ctx), args);
      return null;
    }),
});

/**
 * A project's open threads and how many the signed-in person hasn't read, for
 * anyone who may list its threads. An ID that isn't a project's answers as a
 * project that doesn't exist.
 */
export const activity = query({
  args: { projectId: v.string() },
  handler: async (ctx, args) => run(async () => getProjectActivity(convexStore(ctx), await identityOf(ctx), args)),
});

/** The project's address list, for its owners. */
export const addresses = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => run(async () => getProjectAddresses(convexStore(ctx), await identityOf(ctx), args)),
});

/** The addresses in the project's list that match no site now, with what to do, for its owners. */
export const addressNotes = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => run(async () => getProjectAddressNotes(convexStore(ctx), await identityOf(ctx), args)),
});

/** The project's address list as its owners set it up: each address with its name, whether it is hidden, and whether it is a site. */
export const addressEntries = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => run(async () => getProjectAddressEntries(convexStore(ctx), await identityOf(ctx), args, { refusedHosts: refusedHosts() })),
});

/** Names a site on the project's address list and sets whether Open review leaves it out; only its owners may. */
export const updateAddress = mutation({
  args: { projectId: v.id("projects"), address: v.string(), name: v.union(v.string(), v.null()), hidden: v.boolean() },
  handler: async (ctx, args) => run(async () => updateProjectAddress(convexStore(ctx), await identityOf(ctx), args, { refusedHosts: refusedHosts() })),
});

/**
 * The project's sites, where it can be opened in the review page, for its
 * owners and its organization's members; null for anyone else who may review
 * it. `linked` says a review link for the site is served to them
 * (`reviewLinks:forSite`). An ID that isn't a project's answers as a project
 * that doesn't exist.
 */
export const sites = query({
  args: { projectId: v.string() },
  handler: async (ctx, args) =>
    run(async () => {
      const store = convexStore(ctx);
      return await listProjectSites(store, await identityOf(ctx), args, {
        refusedHosts: refusedHosts(),
        linkedOrigins: (project, userId) => linkedOrigins(ctx, store, project, userId),
      });
    }),
});

/**
 * Records that the signed-in person opened the project through an install, so
 * the lookup searches it too. The component calls it once per session and project.
 */
export const recordOpened = mutation({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => run(async () => recordProjectOpened(convexStore(ctx), await identityOf(ctx), args)),
});

/**
 * The browser extension's project lookup: projects whose address lists match
 * the page's origin, among those the signed-in person can reach.
 */
export const findForOrigin = query({
  args: { origin: v.string() },
  handler: async (ctx, args) => run(async () => findProjectsForOrigin(convexStore(ctx), await identityOf(ctx), args)),
});

/**
 * The website's lookup for a pasted link: as `findForOrigin`, with every form
 * of the link's site (`www.` or not, by the server's rule), and those forms.
 */
export const findForSite = query({
  args: { origin: v.string() },
  handler: async (ctx, args) => run(async () => findProjectsForSite(convexStore(ctx), await identityOf(ctx), args)),
});

/**
 * Soft-deletes a project immediately, freeing its organization's project slot,
 * revoking its active review links and shared builds, cancelling pending
 * mention/reply emails, and emailing organization admins. Restorable for 30
 * days before permanent erasure. Only the project's owners may delete it.
 * Idempotent if already deleted.
 */
export const remove = mutation({
  args: { projectId: v.string() },
  handler: async (ctx, args) =>
    run(async () => {
      const now = Date.now();
      const result = await deleteProject(convexStore(ctx), await identityOf(ctx), args, now);
      if (result.status === "deleted") {
        await revokeProjectReviewResources(ctx, result.projectId as Id<"projects">);
        await ctx.scheduler.runAfter(0, internal.organizationEmails.sendProjectDeleted, {
          projectId: result.projectId as Id<"projects">,
          deletedAt: result.deletedAt,
        });
      }
      return { deletedAt: result.deletedAt, purgeAfter: result.purgeAfter };
    }),
});

/**
 * Restores a soft-deleted project before its 30-day restore window expires,
 * enforcing the organization's active project quota. Only the project's owners
 * may restore it.
 */
export const restore = mutation({
  args: { projectId: v.string() },
  handler: async (ctx, args) => run(async () => restoreProject(convexStore(ctx), await identityOf(ctx), args, Date.now())),
});

/** Soft-deleted projects the signed-in person may restore, newest deleted first. */
export const recentlyDeleted = query({
  args: {},
  handler: async (ctx) => run(async () => listDeletedProjects(convexStore(ctx), await identityOf(ctx), Date.now())),
});

/** Notification emails owed to an organization's admins for a specific soft-delete event. */
export const deletionEmails = internalQuery({
  args: { projectId: v.id("projects"), deletedAt: v.number() },
  handler: async (ctx, args) => await projectDeletionEmails(convexStore(ctx), { ...args, website: threadPageWebsite() }),
});
