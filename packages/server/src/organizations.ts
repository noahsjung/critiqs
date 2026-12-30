import type {
  MemberProjectsView,
  OrganizationDetails,
  OrganizationMember,
  OrganizationProjectInvite,
  OrganizationRole,
  OrganizationSummary,
  OrganizationUsage,
  ProjectAccessDetails,
  ProjectAccessReason,
  ProjectExplicitMember,
  ProjectInfo,
  ProjectOrgMemberOption,
  ProjectPendingInvite,
  ProjectScope,
} from "@critiqs/core";
import { inboxOf, isValidOverageCapNumber, MAX_OVERAGE_CAP, OVERAGE_CAP_INVALID_MESSAGE, PROJECT_SCOPES } from "@critiqs/core";
import { fail } from "./errors.ts";
import {
  ALSO_PER_PROJECT,
  addUsage,
  countWithinAll,
  DEFAULT_PLAN,
  ORGANIZATION_METRICS,
  type OrganizationPlan,
  PERIODS,
  type PlanHolder,
  planExists,
  planFor,
  usageDay,
  usageKey,
  upgradeOf,
  usageSummary,
  utcDay,
} from "./limits.ts";
import { readableTime } from "./mention-email.ts";
import { isLocalReviewAddress } from "./notify.ts";
import { currentReviewer, requireProject, requireUser } from "./operations.ts";
import { PROJECT_INVITE_TTL_MS, projectInviteExpiresAt } from "./project-invite-expiry.ts";
import { escapeHtml, type MailMessage, normalizeEmail } from "./signin.ts";
import type { Identity, InviteRecord, MembershipRecord, OrganizationRecord, OverageCapChoice, ProjectInviteRecord, ProjectMembershipRecord, ProjectRecord, Store, ThreadRecord, UserRecord } from "./store.ts";

// Organizations own projects and the Critiqs Cloud plan.

/** Whose plan covers something, and the ID its organization-wide usage counts under. */
interface Account extends PlanHolder {
  id: string;
}

/** A person's home organization; see `standIn` for someone the backfill hasn't reached yet. */
async function homeOf(store: Store, userId: string): Promise<{ account: Account; organization: OrganizationRecord | null }> {
  const user = await store.users.get(userId);
  const organization = await storedHome(store, user);
  return organization === null ? standIn(userId, user) : { account: accountOf(organization), organization };
}

async function storedHome(store: Store, user: UserRecord | null): Promise<OrganizationRecord | null> {
  return user?.homeOrganizationId === undefined ? null : await store.organizations.get(user.homeOrganizationId);
}

async function isMember(store: Store, organization: OrganizationRecord, userId: string): Promise<boolean> {
  return (await store.memberships.find(organization._id, userId)) !== null;
}

/**
 * Someone who set up projects before organizations, until the backfill
 * (`organizations:backfill` on Convex; SQLite backfills while migrating)
 * gives them a home organization, stands in for it: they are its admin
 * (`roleIn`), their own plan applies, and organization-wide usage counts
 * under their ID, as before. Delete this, and the `organization: null` cases,
 * once Critiqs Cloud is backfilled.
 */
function standIn(userId: string, user: UserRecord | null): { account: Account; organization: null } {
  return { account: { id: userId, ...(user?.plan === undefined ? {} : { plan: user.plan }) }, organization: null };
}

function accountOf({ _id, plan, overageCap, extraStorageUnits }: OrganizationRecord): Account {
  return { id: _id, plan, overageCap, extraStorageUnits };
}

/** Whether a project has been soft-deleted. */
export function isProjectDeleted(project: Pick<ProjectRecord, "deletedAt">): boolean {
  return project.deletedAt !== undefined;
}

export async function projectOrganization(store: Store, project: ProjectRecord): Promise<{ account: Account; organization: OrganizationRecord | null }> {
  const organization = project.organizationId === undefined ? null : await store.organizations.get(project.organizationId);
  return organization !== null ? { account: accountOf(organization), organization } : await homeOf(store, project.createdBy);
}

/** Before adoption a project inherits its creator's home, just as it does on a direct read. */
export async function legacyProjects(store: Store, user: UserRecord, deleted: boolean, limit: number): Promise<ProjectRecord[]> {
  const home = await storedHome(store, user);
  if (home === null) return store.projects.createdIn(user._id, null, { scope: "admin", deleted, limit });
  const member = await store.memberships.find(home._id, user._id);
  if (member === null) return [];
  const scope = member.role === "admin" ? "admin" : effectiveProjectScope(member);
  return store.projects.createdIn(user._id, null, { scope, deleted, limit });
}

/** Effective project scope for an organization membership; admins always have `"all"`. */
export function effectiveProjectScope(membership: Pick<MembershipRecord, "role" | "projectScope">): ProjectScope {
  return membership.role === "admin" ? "all" : (membership.projectScope ?? "all");
}

function hasImplicitAccess(project: ProjectRecord, member: Pick<MembershipRecord, "role" | "projectScope">): boolean {
  return member.role === "admin" || (effectiveProjectScope(member) === "all" && project.reviewAccess !== "invited");
}

/**
 * Whether `userId` belongs to `project`'s team, ignoring `project.deletedAt`
 * (used by `projectRole` so owners can still see and restore soft-deleted projects).
 */
async function inProjectTeamUnchecked(
  store: Store,
  project: ProjectRecord,
  organization: OrganizationRecord | null,
  membership: MembershipRecord | null,
  userId: string,
): Promise<boolean> {
  if (organization === null) return userId === project.createdBy;
  if (membership === null) return false;
  return hasImplicitAccess(project, membership) || (await store.projectMemberships.find(project._id, userId)) !== null;
}

/** Whether a person may manage a project: change its settings, organize its tags, see its usage. */
export type ProjectAccess = "manage" | null;

/**
 * What a person may do with a project, and its organization when they are part
 * of the project's team. Admins of the project's organization manage it, and so
 * does its creator while still in the project team. Uninvited `specific` members
 * on an `"anyone"` project receive `organization: null` so team details never leak.
 */
export async function projectRole(
  store: Store,
  project: ProjectRecord,
  userId: string | null,
): Promise<{ access: ProjectAccess; organization: NonNullable<ProjectInfo["organization"]> | null }> {
  if (userId === null) return { access: null, organization: null };
  const { organization } = await projectOrganization(store, project);
  const membership = organization === null ? null : await store.memberships.find(organization._id, userId);
  const role: OrganizationRole | null = organization === null ? (userId === project.createdBy ? "admin" : null) : (membership?.role ?? null);
  const inTeam = await inProjectTeamUnchecked(store, project, organization, membership, userId);
  return {
    access: role === "admin" || (project.createdBy === userId && inTeam) ? "manage" : null,
    organization: organization === null || role === null || !inTeam ? null : { id: organization._id, name: organization.name, role },
  };
}

export async function projectAccess(store: Store, project: ProjectRecord, userId: string | null): Promise<ProjectAccess> {
  return (await projectRole(store, project, userId)).access;
}

/** Why someone outside a project's team is refused when the project is limited to its organization. */
export const ORGANIZATION_ONLY = "This project is limited to members of its organization. Ask one of its admins to invite you.";
/** Why someone outside a project's explicit invite list is refused when the project is limited to invited people. */
export const INVITED_ONLY = "This project is limited to people invited to it. Ask an organization admin to add you.";

/**
 * Whether a person is on the project's team:
 * - `false` if the project is soft-deleted
 * - `true` for organization admins (or creator of a pre-organization project)
 * - `true` for organization members with an explicit `projectMemberships` row
 * - `true` for organization members with `projectScope === "all"` (or absent) when `reviewAccess !== "invited"`
 * - `false` otherwise
 */
export async function inProjectTeam(store: Store, project: ProjectRecord, userId: string): Promise<boolean> {
  if (isProjectDeleted(project)) return false;
  const { organization } = await projectOrganization(store, project);
  const membership = organization === null ? null : await store.memberships.find(organization._id, userId);
  return await inProjectTeamUnchecked(store, project, organization, membership, userId);
}

/**
 * Whether a person may review a project: read its feedback, add to it, and
 * download its captures and page copies. Every project-scoped operation
 * checks this through `requireProject`.
 */
export async function canReview(store: Store, project: ProjectRecord, userId: string | null): Promise<boolean> {
  if (isProjectDeleted(project)) return false;
  if ((project.reviewAccess ?? "anyone") === "anyone") return true;
  return userId !== null && (await inProjectTeam(store, project, userId));
}

/**
 * Whether a person may be given the project's review links and its sites: its
 * owners (`projectAccess`) and its project team (`inProjectTeam`). Anyone else
 * who may review it, in a project open to anyone (including uninvited `specific`
 * members), would get a key the owners never gave them.
 */
export async function mayGetReviewLinks(store: Store, project: ProjectRecord, userId: string): Promise<boolean> {
  return (await projectAccess(store, project, userId)) === "manage" || (await inProjectTeam(store, project, userId));
}

/** `inProjectTeam` for many people: the project's organization is read once. */
export async function projectTeam(store: Store, project: ProjectRecord): Promise<(userId: string) => Promise<boolean>> {
  if (isProjectDeleted(project)) return async () => false;
  const { organization } = await projectOrganization(store, project);
  return async (userId) => {
    const membership = organization === null ? null : await store.memberships.find(organization._id, userId);
    return await inProjectTeamUnchecked(store, project, organization, membership, userId);
  };
}

/** The plan covering something, and where its organization-wide usage counts. */
export interface Coverage {
  plan: OrganizationPlan | null;
  /** The organization, or the person standing in for one. */
  accountId: string;
  /** The organization itself; null for a stand-in. */
  organizationId: string | null;
}

export async function projectQuota(store: Store, project: ProjectRecord): Promise<Coverage & { projectId: string }> {
  const { account, organization } = await projectOrganization(store, project);
  return { plan: await planFor(store, account), accountId: account.id, organizationId: organization?._id ?? null, projectId: project._id };
}

/**
 * What covers a person's own Critiqs AI: their home organization while they
 * belong to it, otherwise the default plan, counted under the person.
 */
export async function personalQuota(store: Store, userId: string): Promise<Coverage> {
  const { account, organization } = await homeOf(store, userId);
  if (organization === null || (await isMember(store, organization, userId))) {
    return { plan: await planFor(store, account), accountId: account.id, organizationId: organization?._id ?? null };
  }
  return { plan: await planFor(store, null), accountId: userId, organizationId: null };
}

/**
 * "<name>'s organization", within an organization name's limit. Names from a
 * host app's own sign-in, or an email address, can be longer than a display
 * name chosen in Critiqs; those are cut between characters and marked "…".
 */
function homeName(owner: string): string {
  const suffix = "'s organization";
  const room = MAX_ORGANIZATION_NAME - suffix.length;
  if (owner.length <= room) return `${owner}${suffix}`;
  let end = room - 1;
  const last = owner.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${owner.slice(0, end).trimEnd()}…${suffix}`;
}

/**
 * The person's home organization, where their new projects go. Someone with
 * none, or removed from theirs, gets a new one with them as its admin.
 * Someone from before organizations keeps their plan, and the projects they
 * set up stay counted against it. One transaction; running it again changes
 * nothing.
 */
export async function homeOrganization(store: Store, user: UserRecord, now: number): Promise<OrganizationRecord> {
  const existing = await storedHome(store, user);
  if (existing !== null && (await isMember(store, existing, user._id))) return existing;
  const fromBefore = user.homeOrganizationId === undefined;
  const record: Omit<OrganizationRecord, "_id"> = {
    name: homeName(user.name.trim() || user.email || "Critiqs"),
    createdBy: user._id,
    createdAt: now,
    ...(fromBefore && user.plan !== undefined ? { plan: user.plan } : {}),
  };
  const organizationId = await store.organizations.insert(record);
  await store.memberships.insert({ organizationId, userId: user._id, role: "admin", createdAt: now });
  await store.users.patch(user._id, { homeOrganizationId: organizationId });
  if (fromBefore) {
    const day = utcDay(now);
    for (const metric of ORGANIZATION_METRICS) {
      // Images come with each project as it moves in (`adoptProject`).
      if (ALSO_PER_PROJECT.includes(metric)) continue;
      for (const period of PERIODS) {
        const counted = await store.usage.find(usageKey(metric, period, user._id, day));
        if (counted !== null) await addUsage(store, usageKey(metric, period, organizationId, day), counted.count);
      }
    }
  }
  return { _id: organizationId, ...record };
}

/**
 * Moves one project from before organizations into its creator's home
 * organization, creating it if needed. Returns whether anything changed.
 */
export async function adoptProject(store: Store, projectId: string, now: number): Promise<boolean> {
  const project = await store.projects.get(projectId);
  if (project === null || project.organizationId !== undefined) return false;
  const creator = await store.users.get(project.createdBy);
  if (creator === null) return false;
  const organization = (await storedHome(store, creator)) ?? (await homeOrganization(store, creator, now));
  await store.projects.patch(project._id, { organizationId: organization._id });
  // Images count per organization now; the project's stored images come with it.
  const day = utcDay(now);
  const stored = await store.usage.find(usageKey("captureBytes", "total", project._id, day));
  if (stored !== null) await addUsage(store, usageKey("captureBytes", "total", organization._id, day), stored.count);
  return true;
}

/**
 * Sets an organization's stored image bytes to the sum of what its projects
 * (`projectIds`) store: images stored before they counted per organization
 * were counted only per project. Returns whether anything changed; running
 * it again changes nothing.
 */
export async function recountStorage(store: Store, organizationId: string, projectIds: string[], now: number): Promise<boolean> {
  const day = utcDay(now);
  let total = 0;
  for (const projectId of projectIds) total += (await store.usage.find(usageKey("captureBytes", "total", projectId, day)))?.count ?? 0;
  const key = usageKey("captureBytes", "total", organizationId, day);
  const counter = await store.usage.find(key);
  if ((counter?.count ?? 0) === total) return false;
  if (counter === null) await store.usage.insert({ key, count: total });
  else await store.usage.patch(counter._id, { count: total });
  return true;
}

/** Gives a person whose plan was set before organizations a home organization holding it. Returns whether anything changed. */
export async function adoptPlan(store: Store, userId: string, now: number): Promise<boolean> {
  const user = await store.users.get(userId);
  if (user?.plan === undefined || user.homeOrganizationId !== undefined) return false;
  await homeOrganization(store, user, now);
  return true;
}

/**
 * Moves an organization to another plan, such as after an upgrade: named
 * directly, or as the organization of one of its projects. A cap an admin
 * chose on extra credits doesn't carry over: the new plan's default applies.
 * Assigning the plan it already has changes nothing. For operators.
 */
export async function assignPlan(store: Store, args: { organizationId?: string; projectId?: string; plan: string }, now: number): Promise<void> {
  if (!(await planExists(store, args.plan))) throw new Error(`There is no plan named "${args.plan}".`);
  let organizationId = args.organizationId;
  if (args.projectId !== undefined) {
    await adoptProject(store, args.projectId, now);
    const owner = (await store.projects.get(args.projectId))?.organizationId;
    if (owner === undefined) throw new Error("There is no such project.");
    if (organizationId !== undefined && organizationId !== owner) throw new Error("That project belongs to another organization.");
    organizationId = owner;
  }
  if (organizationId === undefined) throw new Error("Name the organization by organizationId or by one of its projects (projectId).");
  const organization = await store.organizations.get(organizationId);
  if (organization === null) throw new Error("There is no such organization.");
  if ((organization.plan ?? DEFAULT_PLAN) === args.plan) return;
  await store.organizations.patch(organizationId, { plan: args.plan, overageCap: "default" });
}

export { MAX_OVERAGE_CAP };

/**
 * Sets how many Critiqs AI credits past the plan's an organization may use
 * each month, billed as extra; null allows any, and `default` goes back to
 * the plan's default. For the organization's admins.
 */
export async function setOverageCap(store: Store, identity: Identity | null, args: { organizationId: string; cap: OverageCapChoice }): Promise<void> {
  // Outsiders have always been refused with `forbidden` here, not told it isn't found.
  const { organization } = await requireAdmin(store, identity, args.organizationId, "forbidden");
  if (typeof args.cap === "number" && !isValidOverageCapNumber(args.cap)) {
    fail("invalid", OVERAGE_CAP_INVALID_MESSAGE);
  }
  await store.organizations.patch(organization._id, { overageCap: args.cap === 0 ? 0 : args.cap });
}

/**
 * What an organization's plan limits for the whole organization, with usage
 * in the periods containing `day`, for its members; null without plans.
 */
export async function getOrganizationUsage(store: Store, identity: Identity | null, args: { organizationId: string; day?: string }): Promise<OrganizationUsage | null> {
  const { user } = await currentReviewer(store, identity);
  const organization = await store.organizations.get(args.organizationId);
  if (organization === null || user === null || !(await isMember(store, organization, user._id))) fail("forbidden", "Only members of the organization can see its usage.");
  const usage = await usageSummary(store, { plan: await planFor(store, organization), accountId: organization._id, projectId: null }, usageDay(args.day, Date.now()));
  if (usage === null) return null;
  const { upgradeUrl: _, ...shown } = usage;
  const ownCredits = (await planFor(store, { ...organization, overageCap: undefined }))?.limits.find((limit) => limit.metric === "aiCredits" && limit.overage !== null);
  const defaultCap = ownCredits?.overage?.cap;
  return typeof defaultCap === "number" ? { ...shown, extraCredits: { defaultCap, usesDefault: organization.overageCap === undefined } } : shown;
}

/** Sets how many storage add-ons an organization has; each raises image storage by its plan's add-on size. For billing and operators. */
export async function setExtraStorage(store: Store, args: { organizationId: string; units: number }): Promise<void> {
  if (!(Number.isInteger(args.units) && args.units >= 0)) throw new Error("Extra storage is a whole number of units, 0 or more.");
  if ((await store.organizations.get(args.organizationId)) === null) throw new Error("There is no such organization.");
  await store.organizations.patch(args.organizationId, { extraStorageUnits: args.units });
}

/** The organizations the signed-in person belongs to, by name. */
export async function listMyOrganizations(store: Store, identity: Identity | null): Promise<OrganizationSummary[]> {
  const { user } = await currentReviewer(store, identity);
  if (user === null) return [];
  const summaries: OrganizationSummary[] = [];
  for (const membership of await store.memberships.forUser(user._id, MAX_ORGANIZATIONS)) {
    const organization = await store.organizations.get(membership.organizationId);
    if (organization === null) continue;
    const plan = await planFor(store, organization);
    summaries.push({
      id: organization._id,
      name: organization.name,
      role: membership.role,
      plan: plan?.label ?? null,
      home: organization._id === user.homeOrganizationId,
    });
  }
  return summaries.sort((a, b) => a.name.localeCompare(b.name));
}

const MAX_ORGANIZATIONS = 100;

/** Members the organization page shows. Never use this display limit for access decisions. */
export const MAX_MEMBERS = 500;
/** Pending invites an organization page shows. */
export const MAX_PENDING_INVITES = 200;
/** Invites one organization may send per UTC day. */
export const MAX_INVITES_PER_DAY = 50;
/** Invite emails one inbox may receive per UTC day, from all organizations. */
export const MAX_INVITE_EMAILS_PER_INBOX = 5;
/** Invite emails one deployment sends per hour. */
export const MAX_INVITE_EMAILS_PER_HOUR = 100;
const MAX_ACCEPTED = 100;
const MAX_ACCEPTED_PROJECT_INVITES = 100;
const MAX_ORG_INVITE_PROJECTS = 100;
export const MAX_ORGANIZATION_NAME = 80;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

const ONLY_ADMINS = "Only an organization's admins can change its name, members, or billing.";
const LAST_ADMIN = "An organization needs at least one admin. Make someone else an admin first.";

const NOT_IN_IT = "This organization doesn't exist, or you aren't in it.";

async function findMembership(store: Store, rawId: string, userId: string): Promise<{ organization: OrganizationRecord; membership: MembershipRecord } | null> {
  const id = store.normalizeId("organizations", rawId);
  const organization = id === null ? null : await store.organizations.get(id);
  const membership = organization === null ? null : await store.memberships.find(organization._id, userId);
  return organization === null || membership === null ? null : { organization, membership };
}

async function requireMembership(store: Store, rawId: string, userId: string): Promise<{ organization: OrganizationRecord; membership: MembershipRecord }> {
  return (await findMembership(store, rawId, userId)) ?? fail("not-found", NOT_IN_IT);
}

/**
 * The signed-in admin of the organization. People outside it are told it
 * isn't found, or, with `outsiders: "forbidden"`, get the same refusal as its
 * members, for calls that have always answered `forbidden`.
 */
async function requireAdmin(store: Store, identity: Identity | null, organizationId: string, outsiders: "not-found" | "forbidden" = "not-found") {
  const user = await requireUser(store, identity);
  const found = await findMembership(store, organizationId, user._id);
  if (found === null && outsiders === "not-found") fail("not-found", NOT_IN_IT);
  if (found === null || found.membership.role !== "admin") fail("forbidden", ONLY_ADMINS);
  return { user, ...found };
}

async function hasAnotherAdmin(store: Store, organizationId: string): Promise<boolean> {
  return (await store.memberships.admins(organizationId, 2)).length > 1;
}

/** An organization's name, members, and, for its admins, pending invites and members' addresses. Only its members see it. */
export async function getOrganization(store: Store, identity: Identity | null, args: { organizationId: string }): Promise<OrganizationDetails> {
  const { user } = await currentReviewer(store, identity);
  if (user === null) fail("not-found", NOT_IN_IT);
  const { organization, membership } = await requireMembership(store, args.organizationId, user._id);
  const admin = membership.role === "admin";
  const projectCache = new Map<string, ProjectRecord | null>();
  const getProjectCached = async (projectId: string): Promise<ProjectRecord | null> => {
    if (!projectCache.has(projectId)) projectCache.set(projectId, await store.projects.get(projectId));
    return projectCache.get(projectId)!;
  };
  const members: OrganizationMember[] = [];
  for (const each of await store.memberships.forOrganization(organization._id, MAX_MEMBERS, admin)) {
    const person = await store.users.get(each.userId);
    if (person === null) continue;
    const you = person._id === user._id;
    members.push({
      userId: person._id,
      name: person.name,
      imageUrl: person.imageUrl,
      email: admin ? person.email : null,
      role: each.role,
      ...(admin || you ? { projectScope: effectiveProjectScope(each) } : {}),
      ...(admin ? { projectCount: each.activeProjectCount ?? 0 } : {}),
      you,
    });
  }
  members.sort((a, b) => a.name.localeCompare(b.name));
  const invites = [];
  const projectInvites: OrganizationProjectInvite[] = [];
  if (admin) {
    const inviterNames = new Map<string, string>();
    const inviterName = async (userId: string) => {
      if (!inviterNames.has(userId)) inviterNames.set(userId, (await store.users.get(userId))?.name ?? "Someone");
      return inviterNames.get(userId)!;
    };
    for (const invite of await store.invites.pendingForOrganization(organization._id, MAX_PENDING_INVITES)) {
      invites.push({
        _id: invite._id,
        email: invite.email,
        role: invite.role,
        projectScope: invite.role === "admin" ? ("all" as const) : (invite.projectScope ?? "all"),
        invitedBy: await inviterName(invite.invitedBy),
        createdAt: invite.createdAt,
      });
    }
    for (const invite of await store.projectInvites.pendingForOrganization(organization._id, MAX_PENDING_INVITES)) {
      const project = await getProjectCached(invite.projectId);
      if (project === null || isProjectDeleted(project) || project.organizationId !== organization._id) continue;
      projectInvites.push({
        _id: invite._id,
        projectId: project._id,
        projectName: project.name,
        email: invite.email,
        invitedBy: await inviterName(invite.invitedBy),
        createdAt: invite.createdAt,
        expiresAt: projectInviteExpiresAt(invite),
      });
    }
  }
  const plan = await planFor(store, organization);
  return {
    id: organization._id,
    name: organization.name,
    role: membership.role,
    plan: plan?.label ?? null,
    members,
    invites,
    projectInvites,
    ...(plan === null ? {} : upgradeOf(store)),
  };
}

export async function renameOrganization(store: Store, identity: Identity | null, args: { organizationId: string; name: string }): Promise<void> {
  const { organization } = await requireAdmin(store, identity, args.organizationId);
  const name = args.name.trim().replace(/\s+/g, " ");
  if (name === "") fail("invalid", "An organization needs a name.");
  if (name.length > MAX_ORGANIZATION_NAME) fail("invalid", `An organization's name can have at most ${MAX_ORGANIZATION_NAME} characters.`);
  if (CONTROL_CHARACTERS.test(name)) fail("invalid", "An organization's name can't contain control characters.");
  if (name !== organization.name) await store.organizations.patch(organization._id, { name });
}

/** What inviting someone did: a new invite, or nothing because they are already a member or invited. */
export type InviteResult = { status: "invited"; inviteId: string } | { status: "member" } | { status: "pending" };

/**
 * Invites someone by email to join as `role` (and `projectScope`, defaulting to
 * `"all"` for members and always `"all"` for admins). When `projectScope` is
 * `"specific"`, optional `projectIds` are validated against the organization
 * and inserted into `projectInvites` in the same transaction. Admins only.
 * Inviting someone who is already a member, or already invited, changes
 * nothing. They join when they next sign in with that address (`acceptInvites`).
 */
export async function inviteMember(
  store: Store,
  identity: Identity | null,
  args: { organizationId: string; email: string; role: OrganizationRole; projectScope?: ProjectScope; projectIds?: string[] },
  now: number,
): Promise<InviteResult> {
  const { user, organization } = await requireAdmin(store, identity, args.organizationId);
  const email = inviteAddress(args.email);
  if (email === null) fail("invalid", "Enter a valid email address.");
  if (args.projectScope !== undefined && !PROJECT_SCOPES.includes(args.projectScope)) {
    fail("invalid", 'Project access scope must be "all" or "specific".');
  }
  const projectScope: ProjectScope = args.role === "admin" ? "all" : (args.projectScope ?? "all");
  const validatedProjectIds: string[] = [];
  if (args.projectIds !== undefined && args.projectIds.length > 0) {
    if (projectScope !== "specific") {
      fail("invalid", 'Selected projects can only be specified when inviting a member with "specific" project access.');
    }
    const uniqueRaw = [...new Set(args.projectIds)];
    if (uniqueRaw.length > MAX_ORG_INVITE_PROJECTS) {
      fail("invalid", `You can select at most ${MAX_ORG_INVITE_PROJECTS} projects per invite.`);
    }
    for (const rawProjectId of uniqueRaw) {
      const projectId = store.normalizeId("projects", rawProjectId);
      const project = projectId === null ? null : await store.projects.get(projectId);
      if (project === null || isProjectDeleted(project) || project.organizationId !== organization._id) {
        fail("invalid", "One or more selected projects do not belong to this organization.");
      }
      validatedProjectIds.push(project._id);
    }
  }
  if (await hasMemberAt(store, organization._id, email)) return { status: "member" };
  if ((await store.invites.findPending(organization._id, email)) !== null) return { status: "pending" };
  if (!(await countWithinAll(store, [inviteLimit(organization._id, now)]))) fail("limit", `This organization has sent ${MAX_INVITES_PER_DAY} invites today. Try again tomorrow.`);
  const inviteId = await store.invites.insert({
    organizationId: organization._id,
    email,
    role: args.role,
    projectScope,
    invitedBy: user._id,
    createdAt: now,
  });
  for (const projectId of validatedProjectIds) {
    const existing = await store.projectInvites.findPending(projectId, email);
    if (existing !== null) {
      if (existing.organizationId === organization._id && !isProjectInviteExpired(existing, now)) {
        await store.projectInvites.patch(existing._id, { expiresAt: now + PROJECT_INVITE_TTL_MS });
        continue;
      }
      await store.projectInvites.delete(existing._id);
    }
    await store.projectInvites.insert({
      organizationId: organization._id,
      projectId,
      email,
      invitedBy: user._id,
      createdAt: now,
      expiresAt: now + PROJECT_INVITE_TTL_MS,
    });
  }
  return { status: "invited", inviteId };
}

/**
 * A normalized address Critiqs may email an invite or setup steps to; null
 * when it isn't plausible, or ends in a dot, has two dots in a row, or has a
 * dot before the `@`.
 */
export function inviteAddress(raw: string): string | null {
  const email = normalizeEmail(raw);
  return email === null || email.endsWith(".") || email.includes("..") || email.includes(".@") ? null : email;
}

/** Finds the organization member whose normalized email matches `email`, or null. */
async function findMemberAt(store: Store, organizationId: string, email: string): Promise<MembershipRecord | null> {
  const members = await store.memberships.forOrganization(organizationId);
  for (let start = 0; start < members.length; start += 200) {
    const batch = members.slice(start, start + 200);
    const people = await store.users.getMany(batch.map((m) => m.userId));
    for (const member of batch) {
      const address = people.get(member.userId)?.email;
      if (address != null && normalizeEmail(address) === email) return member;
    }
  }
  return null;
}

/** Whether a member of the organization signs in with this normalized address. */
export async function hasMemberAt(store: Store, organizationId: string, email: string): Promise<boolean> {
  return (await findMemberAt(store, organizationId, email)) !== null;
}

/** The counter an organization's new invites count against, per UTC day. */
export function inviteLimit(organizationId: string, now: number): [string, number] {
  return [`invites:${organizationId}:${utcDay(now)}`, MAX_INVITES_PER_DAY];
}

/**
 * The counters every invite or setup email to an inbox counts against: the
 * inbox's per UTC day, and the deployment's per hour.
 */
export function inviteEmailLimits(inbox: string, now: number): { inbox: [string, number]; hour: [string, number] } {
  return {
    inbox: [`inviteEmails:${inbox}:${utcDay(now)}`, MAX_INVITE_EMAILS_PER_INBOX],
    hour: [`inviteEmails:hour:${Math.floor(now / 3_600_000)}`, MAX_INVITE_EMAILS_PER_HOUR],
  };
}

// Core owns the inbox rule, so the website matches addresses as the server counts them.
export { inboxOf };

/** Withdraws an invite no one has accepted yet, along with any pending project invites for that address in the organization. Admins only; to anyone else it doesn't exist. */
export async function revokeInvite(store: Store, identity: Identity | null, args: { inviteId: string }): Promise<void> {
  const user = await requireUser(store, identity);
  const id = store.normalizeId("invites", args.inviteId);
  const invite = id === null ? null : await store.invites.get(id);
  const membership = invite === null || invite.acceptedAt !== undefined ? null : await store.memberships.find(invite.organizationId, user._id);
  if (invite === null || membership?.role !== "admin") fail("not-found", "This invite was already accepted or withdrawn.");
  await store.invites.delete(invite._id);
  await store.projectInvites.deletePendingForOrganizationEmail(invite.organizationId, invite.email);
}

/** Makes a member an admin, or an admin a member (defaulting `projectScope` to `"all"`). Admins only; the last admin stays one. */
export async function setMemberRole(
  store: Store,
  identity: Identity | null,
  args: { organizationId: string; userId: string; role: OrganizationRole },
): Promise<void> {
  const { organization } = await requireAdmin(store, identity, args.organizationId);
  const target = await requireMember(store, organization._id, args.userId);
  if (target.role === args.role) return;
  if (target.role === "admin" && !(await hasAnotherAdmin(store, organization._id))) fail("invalid", LAST_ADMIN);
  await store.memberships.patch(target._id, { role: args.role, projectScope: "all" });
}

/**
 * Switches a non-admin member's project scope between `"all"` and `"specific"`.
 * Admins only; rejected for organization admins (who always have access to all
 * projects). Switching from `"all"` to `"specific"` preserves existing explicit
 * `projectMemberships` rows only.
 */
export async function setMemberProjectScope(
  store: Store,
  identity: Identity | null,
  args: { organizationId: string; userId: string; projectScope: ProjectScope },
): Promise<void> {
  const { organization } = await requireAdmin(store, identity, args.organizationId);
  if (!PROJECT_SCOPES.includes(args.projectScope)) {
    fail("invalid", 'Project access scope must be "all" or "specific".');
  }
  const target = await requireMember(store, organization._id, args.userId);
  if (target.role === "admin") {
    fail("invalid", "Organization admins always have access to all projects.");
  }
  if (effectiveProjectScope(target) === args.projectScope) return;
  await store.memberships.patch(target._id, { projectScope: args.projectScope });
}

/**
 * Removes someone from an organization: an admin removes anyone, and anyone
 * may leave, except its last admin. Atomically deletes all explicit project
 * memberships for `(organizationId, userId)`. Projects they created stay in the
 * organization. Someone whose home it was gets a new one with their next
 * project (`homeOrganization`).
 */
export async function removeMember(store: Store, identity: Identity | null, args: { organizationId: string; userId: string }): Promise<void> {
  const user = await requireUser(store, identity);
  const { organization, membership } = await requireMembership(store, args.organizationId, user._id);
  const target = await requireMember(store, organization._id, args.userId);
  if (target.userId !== user._id && membership.role !== "admin") fail("forbidden", ONLY_ADMINS);
  if (target.role === "admin" && !(await hasAnotherAdmin(store, organization._id))) fail("invalid", LAST_ADMIN);
  await store.memberships.delete(target._id);
  await store.projectMemberships.deleteForUserInOrganization(organization._id, target.userId);
  const removedUser = await store.users.get(target.userId);
  const removedEmail = removedUser?.email ? normalizeEmail(removedUser.email) : null;
  if (removedEmail !== null) {
    const pending = await store.invites.findPending(organization._id, removedEmail);
    if (pending !== null) await store.invites.delete(pending._id);
    await store.projectInvites.deletePendingForOrganizationEmail(organization._id, removedEmail);
  }
}

async function requireMember(store: Store, organizationId: string, rawUserId: string): Promise<MembershipRecord> {
  const userId = store.normalizeId("users", rawUserId);
  const membership = userId === null ? null : await store.memberships.find(organizationId, userId);
  if (membership === null) fail("not-found", "That person isn't in this organization.");
  return membership;
}

/**
 * Joins every organization and project that invited the signed-in person's
 * address and marks those invites accepted. Processes organization invites
 * first, then pending project invites (skipping missing or soft-deleted
 * projects).
 */
export async function acceptPendingInvites(store: Store, user: UserRecord, now: number): Promise<boolean> {
  const email = user.email === null ? null : normalizeEmail(user.email);
  if (email === null) return false;
  const join = async (organizationId: string, invite: InviteRecord | null) => {
    if ((await store.memberships.find(organizationId, user._id)) === null) {
      const role = invite?.role ?? "member";
      const projectScope = invite === null ? "specific" : effectiveProjectScope(invite);
      await store.memberships.insert({ organizationId, userId: user._id, role, projectScope, createdAt: now });
    }
    if (invite !== null) await store.invites.patch(invite._id, { acceptedAt: now });
  };
  const pending = await store.invites.pendingForEmail(email, MAX_ACCEPTED);
  for (const invite of pending) await join(invite.organizationId, invite);
  let changed = pending.length > 0;
  for (const invite of await store.projectInvites.activeForEmail(email, MAX_ACCEPTED_PROJECT_INVITES, now)) {
    if (isProjectInviteExpired(invite, now)) continue;
    // An organization invite beyond the batch still determines the role and scope.
    const organizationInvite = pending.length === MAX_ACCEPTED ? await store.invites.findPending(invite.organizationId, email) : null;
    await join(invite.organizationId, organizationInvite);
    if ((await store.projectMemberships.find(invite.projectId, user._id)) === null) {
      await store.projectMemberships.insert({
        organizationId: invite.organizationId,
        projectId: invite.projectId,
        userId: user._id,
        addedBy: invite.invitedBy,
        createdAt: now,
      });
    }
    await store.projectInvites.patch(invite._id, { acceptedAt: now });
    changed = true;
  }
  return changed;
}

export async function acceptInvites(store: Store, user: UserRecord, now: number): Promise<void> {
  await acceptPendingInvites(store, user, now);
}

/**
 * The email for a new invite, counted against its inbox's daily limit and the
 * deployment's hourly one right before it is sent. Null once the invite was
 * accepted or withdrawn, past a limit, or when its inbox reported Critiqs's
 * email as unwanted. `projectId`, the project the
 * admin invited from, adds a link to its review address when it belongs to
 * the organization, is available to the invitee and opens beyond one computer.
 */
export async function claimInviteEmail(store: Store, args: { inviteId: string; projectId?: string | null }, now: number): Promise<MailMessage | null> {
  const invite = await store.invites.get(args.inviteId);
  if (invite === null || invite.acceptedAt !== undefined) return null;
  const organization = await store.organizations.get(invite.organizationId);
  if (organization === null || (await hasMemberAt(store, organization._id, invite.email))) return null;
  const inbox = inboxOf(invite.email);
  // Someone who reported Critiqs's email as unwanted gets no more of it.
  if (await store.emailSuppressions.has(inbox)) return null;
  const limits = inviteEmailLimits(inbox, now);
  if (!(await countWithinAll(store, [limits.inbox, limits.hour]))) return null;
  const inviter = (await store.users.get(invite.invitedBy))?.name ?? "Someone";
  const projectId = args.projectId == null ? null : store.normalizeId("projects", args.projectId);
  const project = projectId === null ? null : await store.projects.get(projectId);
  const canLinkProject =
    project !== null &&
    !isProjectDeleted(project) &&
    project.organizationId === organization._id &&
    project.reviewUrl !== undefined &&
    !isLocalReviewAddress(project.reviewUrl) &&
    (hasImplicitAccess(project, invite) || (await hasActiveProjectInvite(store, project._id, organization._id, invite.email, now)));
  const link = canLinkProject ? project.reviewUrl! : null;
  return inviteMessage({ to: invite.email, organization: organization.name, inviter, role: invite.role, link, idempotencyKey: `critiqs-invite:${invite._id}` });
}

function isProjectInviteExpired(invite: ProjectInviteRecord, now: number): boolean {
  return now >= projectInviteExpiresAt(invite);
}

async function hasActiveProjectInvite(
  store: Store,
  projectId: string,
  organizationId: string,
  email: string,
  now: number,
): Promise<boolean> {
  const pending = await store.projectInvites.findPending(projectId, email);
  return pending !== null && pending.organizationId === organizationId && !isProjectInviteExpired(pending, now);
}

/**
 * The email for a project-level invite, counted against its inbox's daily limit
 * and the deployment's hourly limit. Copy references only that project and never
 * promises access to other projects in the organization. Returns null once the
 * invite is accepted, withdrawn, expired, superseded by a newer resend, or past
 * an email limit.
 */
export async function claimProjectInviteEmail(
  store: Store,
  args: { inviteId: string; generation?: number },
  now: number,
): Promise<MailMessage | null> {
  const invite = await store.projectInvites.get(args.inviteId);
  if (invite === null || invite.acceptedAt !== undefined || isProjectInviteExpired(invite, now)) return null;
  const generation = invite.generation ?? 0;
  if (args.generation !== undefined && args.generation !== generation) return null;
  const project = await store.projects.get(invite.projectId);
  if (project === null || isProjectDeleted(project) || project.organizationId !== invite.organizationId) return null;
  const organization = await store.organizations.get(invite.organizationId);
  if (organization === null) return null;
  const inbox = inboxOf(invite.email);
  if (await store.emailSuppressions.has(inbox)) return null;
  const limits = inviteEmailLimits(inbox, now);
  if (!(await countWithinAll(store, [limits.inbox, limits.hour]))) return null;
  const inviter = (await store.users.get(invite.invitedBy))?.name ?? "Someone";
  const link = project.reviewUrl && !isLocalReviewAddress(project.reviewUrl) ? project.reviewUrl : null;
  return projectInviteMessage({
    to: invite.email,
    project: project.name,
    organization: organization.name,
    inviter,
    link,
    expiresAt: projectInviteExpiresAt(invite),
    idempotencyKey: generation === 0 ? `critiqs-project-invite:${invite._id}` : `critiqs-project-invite:${invite._id}:${generation}`,
  });
}

function projectInviteMessage(parts: {
  to: string;
  expiresAt: number;
  project: string;
  organization: string;
  inviter: string;
  link: string | null;
  idempotencyKey: string;
}): MailMessage {
  const project = shorten(parts.project);
  const organization = shorten(parts.organization);
  const inviter = shorten(parts.inviter);
  const join = `To review ${project}, sign in to Critiqs with ${parts.to} before ${readableTime(parts.expiresAt)}.`;
  const ignore = "If you didn't expect this, you can ignore this email.";
  return {
    to: parts.to,
    subject: `${inviter} invited you to ${project} on Critiqs`,
    text: [`${inviter} invited you to review ${project} (${organization}) on Critiqs.`, join, ...(parts.link === null ? [] : [`Open the prototype: ${parts.link}`]), ignore].join("\n\n"),
    html: [
      `<p>${escapeHtml(inviter)} invited you to review <strong>${escapeHtml(project)}</strong> (${escapeHtml(organization)}) on Critiqs.</p>`,
      `<p>${escapeHtml(join)}</p>`,
      ...(parts.link === null ? [] : [`<p><a href="${escapeHtml(parts.link)}">Open the prototype</a></p>`]),
      `<p style="color:#666">${escapeHtml(ignore)}</p>`,
    ].join("\n"),
    idempotencyKey: parts.idempotencyKey,
  };
}

// ---------------------------------------------------------------------------
// Project-level access & invitations

/** Who has access to a project (`projects:access`), for members of the project's team. */
export async function getProjectAccess(store: Store, identity: Identity | null, args: { projectId: string }): Promise<ProjectAccessDetails> {
  const { user } = await currentReviewer(store, identity);
  const project = await requireProject(store, user, args.projectId);
  if (user === null || !(await inProjectTeam(store, project, user._id))) {
    fail("forbidden", "Only members of this project's team can see who has access.");
  }
  const { organization } = await projectOrganization(store, project);
  const reviewAccess = project.reviewAccess ?? "anyone";
  const callerMembership = organization === null ? null : await store.memberships.find(organization._id, user._id);
  const isOrgAdmin = organization === null ? user._id === project.createdBy : callerMembership?.role === "admin";
  const canManageAccess = (await projectAccess(store, project, user._id)) === "manage";
  const canInviteExternal = organization !== null && isOrgAdmin;

  const orgMemberships = organization === null ? [] : await store.memberships.forOrganization(organization._id);
  const membershipByUser = new Map(orgMemberships.map((m) => [m.userId, m]));
  const explicitRows = await store.projectMemberships.forProject(project._id);
  const people = await store.users.getMany(canManageAccess && organization !== null
    ? orgMemberships.map((m) => m.userId)
    : explicitRows.map((m) => m.userId));
  const actingAsOrgAdmin = isOrgAdmin && reviewAccess === "invited" && !explicitRows.some((row) => row.userId === user._id);

  const explicitMembers: ProjectExplicitMember[] = [];
  const explicitUserIds = new Set<string>();
  for (const row of explicitRows) {
    const orgMembership = membershipByUser.get(row.userId);
    if (organization !== null && orgMembership === undefined) continue;
    const person = people.get(row.userId);
    if (person === undefined) continue;
    explicitUserIds.add(row.userId);
    const orgRole: OrganizationRole = orgMembership?.role ?? "admin";
    const projectScope: ProjectScope = orgMembership === undefined ? "all" : effectiveProjectScope(orgMembership);
    explicitMembers.push({
      userId: person._id,
      name: person.name,
      imageUrl: person.imageUrl,
      email: isOrgAdmin ? person.email : null,
      orgRole,
      projectScope,
      addedAt: row.createdAt,
      effectiveReason: orgRole === "admin" ? "admin" : "invited",
    });
  }
  explicitMembers.sort((a, b) => a.name.localeCompare(b.name) || (a.userId < b.userId ? -1 : 1));

  let adminCount = 0;
  let allProjectsMemberCount = 0;
  const orgMembers: ProjectOrgMemberOption[] = [];
  for (const m of orgMemberships) {
    if (explicitUserIds.has(m.userId)) continue;
    const scope = effectiveProjectScope(m);
    const hasAccess = hasImplicitAccess(project, m);
    if (m.role === "admin") adminCount++;
    else if (hasAccess) allProjectsMemberCount++;
    if (canManageAccess) {
      const person = people.get(m.userId);
      if (person === undefined) continue;
      orgMembers.push({
        userId: person._id,
        name: person.name,
        imageUrl: person.imageUrl,
        email: isOrgAdmin ? person.email : null,
        orgRole: m.role,
        projectScope: scope,
        hasAccess,
      });
    }
  }
  orgMembers.sort((a, b) => a.name.localeCompare(b.name) || (a.userId < b.userId ? -1 : 1));

  const pendingInvites: ProjectPendingInvite[] = [];
  if (isOrgAdmin && organization !== null) {
    const inviterNames = new Map<string, string>();
    for (const invite of await store.projectInvites.pendingForProject(project._id, MAX_PENDING_INVITES)) {
      if (invite.organizationId !== organization._id) continue;
      if (!inviterNames.has(invite.invitedBy)) inviterNames.set(invite.invitedBy, (await store.users.get(invite.invitedBy))?.name ?? "Someone");
      pendingInvites.push({
        _id: invite._id,
        email: invite.email,
        invitedBy: inviterNames.get(invite.invitedBy)!,
        createdAt: invite.createdAt,
        expiresAt: projectInviteExpiresAt(invite),
      });
    }
  }

  return {
    projectId: project._id,
    reviewAccess,
    organizationId: organization?._id ?? null,
    organizationName: organization?.name ?? null,
    canManageAccess,
    canInviteExternal,
    actingAsOrgAdmin,
    explicitMembers,
    pendingInvites,
    implicitSummary: { adminCount, allProjectsMemberCount },
    orgMembers,
  };
}

/** Admin-only view of one member's effective access across every active project in the organization (`organizations:memberProjects`). */
export async function getMemberProjects(
  store: Store,
  identity: Identity | null,
  args: { organizationId: string; userId: string },
): Promise<MemberProjectsView> {
  const { organization } = await requireAdmin(store, identity, args.organizationId);
  const target = await requireMember(store, organization._id, args.userId);
  const scope = effectiveProjectScope(target);
  const orgProjects = await store.projects.withMembership(organization._id, target.userId, "report");
  const projects = orgProjects
    .map(({ project, explicit }) => {
      const reviewAccess = project.reviewAccess ?? "anyone";
      let reason: ProjectAccessReason;
      if (target.role === "admin") reason = "admin";
      else if (explicit) reason = "invited";
      else if (hasImplicitAccess(project, target)) reason = "all-projects";
      else reason = "none";
      return {
        projectId: project._id,
        name: project.name,
        reviewAccess,
        hasAccess: reason !== "none",
        explicit,
        reason,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || (a.projectId < b.projectId ? -1 : 1));
  return {
    userId: target.userId,
    role: target.role,
    projectScope: scope,
    projects,
  };
}

/** A pending invite would otherwise grant access again on the next sign-in. */
async function clearProjectInvite(store: Store, projectId: string, userId: string): Promise<void> {
  const email = (await store.users.get(userId))?.email;
  const address = email ? normalizeEmail(email) : null;
  if (address === null) return;
  const pending = await store.projectInvites.findPending(projectId, address);
  if (pending !== null) await store.projectInvites.delete(pending._id);
}

async function grantProjectAccess(store: Store, grant: Omit<ProjectMembershipRecord, "_id">): Promise<{ status: "added" | "already-member" }> {
  await clearProjectInvite(store, grant.projectId, grant.userId);
  if ((await store.projectMemberships.find(grant.projectId, grant.userId)) !== null) return { status: "already-member" };
  await store.projectMemberships.insert(grant);
  return { status: "added" };
}

/** Adds an existing organization member to a project (`projects:addMember`). Allowed for organization admins and non-admin project creators in the project team. */
export async function addProjectMember(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; userId: string },
  now = Date.now(),
): Promise<{ status: "added" | "already-member" }> {
  const user = await requireUser(store, identity);
  let project = await requireProject(store, user, args.projectId);
  if ((await projectAccess(store, project, user._id)) !== "manage") {
    fail("forbidden", "Only the project's owners can add members to it.");
  }
  if (project.organizationId === undefined) {
    await adoptProject(store, project._id, now);
    project = (await store.projects.get(project._id)) ?? project;
  }
  const organizationId = project.organizationId;
  if (organizationId === undefined) fail("unavailable", "This project doesn't belong to an organization yet.");
  const target = await requireMember(store, organizationId, args.userId);
  return grantProjectAccess(store, { organizationId, projectId: project._id, userId: target.userId, addedBy: user._id, createdAt: now });
}

/**
 * Removes an explicit project membership row (`projects:removeMember`). Never
 * removes the user from the organization. Prevents a non-admin project creator
 * from removing themselves when doing so would lock them out of their own project.
 */
export async function removeProjectMember(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; userId: string },
): Promise<{ status: "removed" | "not-member" }> {
  const user = await requireUser(store, identity);
  const project = await requireProject(store, user, args.projectId);
  if ((await projectAccess(store, project, user._id)) !== "manage") {
    fail("forbidden", "Only the project's owners can remove members from it.");
  }
  const targetUserId = store.normalizeId("users", args.userId);
  if (targetUserId === null) return { status: "not-member" };
  const existing = await store.projectMemberships.find(project._id, targetUserId);
  if (existing === null) {
    if (project.organizationId !== undefined && (await store.memberships.find(project.organizationId, targetUserId)) !== null) {
      await clearProjectInvite(store, project._id, targetUserId);
    }
    return { status: "not-member" };
  }
  if (targetUserId === user._id && project.organizationId !== undefined) {
    const callerMembership = await store.memberships.find(project.organizationId, user._id);
    if (
      callerMembership !== null &&
      callerMembership.role !== "admin" &&
      ((project.reviewAccess ?? "anyone") === "invited" || effectiveProjectScope(callerMembership) === "specific")
    ) {
      fail("invalid", "You can't remove yourself from a project you'd lose access to. Ask an organization admin to remove you.");
    }
  }
  await clearProjectInvite(store, project._id, targetUserId);
  await store.projectMemberships.delete(existing._id);
  return { status: "removed" };
}

/** What inviting someone to a project did. */
export type ProjectInviteResult =
  | { status: "invited"; inviteId: string }
  | { status: "added" }
  | { status: "already-member" }
  | { status: "pending" };

/**
 * Invites an email address to a project (`projects:invite`). Organization admins
 * only (non-admin project creators add existing organization members by ID via
 * `projects:addMember` so email addresses are never probed or exposed):
 * - If the email belongs to an existing organization member, adds them directly
 *   to `projectMemberships`.
 * - Otherwise creates a pending `projectInvites` row counted against `MAX_INVITES_PER_DAY`.
 */
export async function inviteToProject(
  store: Store,
  identity: Identity | null,
  args: { projectId: string; email: string },
  now = Date.now(),
): Promise<ProjectInviteResult> {
  const user = await requireUser(store, identity);
  let project = await requireProject(store, user, args.projectId);
  if (project.organizationId === undefined) {
    await adoptProject(store, project._id, now);
    project = (await store.projects.get(project._id)) ?? project;
  }
  const organizationId = project.organizationId;
  if (organizationId === undefined) fail("unavailable", "This project doesn't belong to an organization yet.");
  // Check Org Admin BEFORE looking up the email so non-admins cannot probe whether an email belongs to an org member.
  const callerMembership = await store.memberships.find(organizationId, user._id);
  if (callerMembership?.role !== "admin") {
    fail("forbidden", "Only organization admins can invite people to a project by email.");
  }
  const email = inviteAddress(args.email);
  if (email === null) fail("invalid", "Enter a valid email address.");
  const existingOrgMember = await findMemberAt(store, organizationId, email);
  if (existingOrgMember !== null) {
    return grantProjectAccess(store, { organizationId, projectId: project._id, userId: existingOrgMember.userId, addedBy: user._id, createdAt: now });
  }
  const existing = await store.projectInvites.findPending(project._id, email);
  if (existing !== null && existing.organizationId === organizationId && !isProjectInviteExpired(existing, now)) {
    return { status: "pending" };
  }
  if (!(await countWithinAll(store, [inviteLimit(organizationId, now)]))) {
    fail("limit", `This organization has sent ${MAX_INVITES_PER_DAY} invites today. Try again tomorrow.`);
  }
  if (existing !== null) await store.projectInvites.delete(existing._id);
  const inviteId = await store.projectInvites.insert({
    organizationId,
    projectId: project._id,
    email,
    invitedBy: user._id,
    createdAt: now,
    expiresAt: now + PROJECT_INVITE_TTL_MS,
  });
  return { status: "invited", inviteId };
}

async function requireUnusedProjectInvite(store: Store, identity: Identity | null, inviteId: string): Promise<ProjectInviteRecord> {
  const user = await requireUser(store, identity);
  const id = store.normalizeId("projectInvites", inviteId);
  const invite = id === null ? null : await store.projectInvites.get(id);
  const orgMembership = invite === null || invite.acceptedAt !== undefined ? null : await store.memberships.find(invite.organizationId, user._id);
  if (invite === null || orgMembership?.role !== "admin") fail("not-found", "This invite was already accepted or withdrawn.");
  return invite;
}

/** Renew the same invitation. A new delivery number invalidates earlier queued mail, even for simultaneous resends. */
export async function resendProjectInvite(
  store: Store,
  identity: Identity | null,
  args: { inviteId: string },
  now = Date.now(),
): Promise<{ status: "invited"; inviteId: string; generation: number }> {
  const invite = await requireUnusedProjectInvite(store, identity, args.inviteId);
  const organization = await store.organizations.get(invite.organizationId);
  const project = await store.projects.get(invite.projectId);
  if (organization === null || project === null || isProjectDeleted(project) || project.organizationId !== invite.organizationId) {
    fail("not-found", "This invite was already accepted or withdrawn.");
  }
  if (!(await countWithinAll(store, [inviteLimit(invite.organizationId, now)]))) {
    fail("limit", `This organization has sent ${MAX_INVITES_PER_DAY} invites today. Try again tomorrow.`);
  }
  const generation = (invite.generation ?? 0) + 1;
  await store.projectInvites.patch(invite._id, { expiresAt: now + PROJECT_INVITE_TTL_MS, generation });
  return { status: "invited", inviteId: invite._id, generation };
}

/**
 * Withdraws a single pending project invite (`projects:withdrawInvite`) without
 * affecting other project invites for the same email. Organization admins only;
 * others get `not-found`.
 */
export async function withdrawProjectInvite(
  store: Store,
  identity: Identity | null,
  args: { inviteId: string },
): Promise<void> {
  const invite = await requireUnusedProjectInvite(store, identity, args.inviteId);
  await store.projectInvites.delete(invite._id);
}

/** Longest text a sender controls, such as a name, that Critiqs's emails show. */
export const MAX_NAME_SHOWN = 80;

function inviteMessage(parts: { to: string; organization: string; inviter: string; role: OrganizationRole; link: string | null; idempotencyKey: string }): MailMessage {
  const organization = shorten(parts.organization);
  const inviter = shorten(parts.inviter);
  const as = parts.role === "admin" ? "an admin" : "a member";
  const join = `Sign in to Critiqs with this address (${parts.to}) and you'll join ${organization} automatically.`;
  const ignore = "If you didn't expect this, you can ignore this email.";
  return {
    to: parts.to,
    subject: `${inviter} invited you to ${organization} on Critiqs`,
    text: [`${inviter} invited you to join ${organization} on Critiqs as ${as}.`, join, ...(parts.link === null ? [] : [`Open the prototype: ${parts.link}`]), ignore].join("\n\n"),
    html: [
      `<p>${escapeHtml(inviter)} invited you to join <strong>${escapeHtml(organization)}</strong> on Critiqs as ${as}.</p>`,
      `<p>${escapeHtml(join)}</p>`,
      ...(parts.link === null ? [] : [`<p><a href="${escapeHtml(parts.link)}">Open the prototype</a></p>`]),
      `<p style="color:#666">${escapeHtml(ignore)}</p>`,
    ].join("\n"),
    idempotencyKey: parts.idempotencyKey,
  };
}

/** Text a sender controls as an email shows it: on one line, without control characters, and at most `MAX_NAME_SHOWN` characters. */
export function shorten(text: string): string {
  const clean = text.replace(/\s+/g, " ").replace(new RegExp(CONTROL_CHARACTERS, "g"), "").trim();
  return clean.length > MAX_NAME_SHOWN ? `${clean.slice(0, MAX_NAME_SHOWN - 1)}…` : clean;
}

/**
 * Who may open a thread page: someone signed in who may review its project
 * (`canReview`, so the project's **Who can review** applies first) and who
 * either belongs to the project's organization or is already in the thread:
 * started it, replied in it, or was mentioned in it.
 */
export async function canOpenThreadPage(store: Store, project: ProjectRecord, thread: ThreadRecord, userId: string | null): Promise<boolean> {
  if (userId === null || !(await canReview(store, project, userId))) return false;
  return (await inProjectTeam(store, project, userId)) || (await inThread(store, thread, userId));
}

/**
 * Whether someone started the thread, replied in it, or was mentioned in it,
 * as its followers record: one indexed read, never the discussion, which can
 * be larger than one Convex transaction may read. In a thread from before
 * followers were recorded, the email worker records them once someone shares
 * it (`threadPageKey`) or it is first emailed; until then, earlier people in
 * it are refused.
 */
async function inThread(store: Store, thread: ThreadRecord, userId: string): Promise<boolean> {
  return thread.createdBy === userId || (await store.followers.find(thread._id, userId)) !== null;
}
