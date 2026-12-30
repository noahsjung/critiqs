import { expect, test } from "bun:test";
import { PROJECT_RESTORE_WINDOW_MS } from "@critiqs/core";
import * as notify from "../src/notify.ts";
import * as ops from "../src/operations.ts";
import * as organizations from "../src/organizations.ts";
import * as addresses from "../src/project-addresses.ts";
import { deleteProject, listDeletedProjects, restoreProject } from "../src/project-deletion.ts";
import { listProjectSites } from "../src/sites.ts";
import type { Identity } from "../src/store.ts";
import { listWorkspace } from "../src/workspace.ts";
import { anchor, type ContractBackend, reviewer } from "./contract.ts";

const failed = { status: "failed" as const, failureReason: "Blocked" };

async function outcome(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "allowed";
  } catch (error) {
    const code = (error as { code?: string }).code ?? "error";
    return `${code}: ${(error as Error).message}`;
  }
}

/**
 * Behavioral contract for Admin-Managed Project-Level Access & Invitations,
 * run against every storage backend (Convex, SQLite, Postgres).
 */
export function defineProjectAccessContract(name: string, fresh: () => ContractBackend) {
  const dana = reviewer("Dana"); // Org Admin
  const morgan = reviewer("Morgan"); // Second Org Admin
  const lee = reviewer("Lee"); // Org Member (all projects)
  const pat = reviewer("Pat"); // Org Member (specific projects)
  const riley = reviewer("Riley"); // External / invited user
  const sam = reviewer("Sam"); // Outside user

  const signIn = (backend: ContractBackend, who: Identity) => backend.run((store) => ops.syncReviewer(store, who));
  const idOf = async (backend: ContractBackend, who: Identity) =>
    (await backend.run((store) => ops.requireUser(store, who)))._id;

  /** Sets up an org owned by Dana (admin), with Morgan (admin), Lee (member: all), and Pat (member: specific). */
  async function setupOrg(backend: ContractBackend) {
    const seedProjectId = await backend.run((store) => ops.createProject(store, dana, { name: "Seed", reviewAccess: "organization" }));
    const organizationId = (await backend.run((store) => ops.getProject(store, dana, { projectId: seedProjectId }))).organization!.id;
    const now = Date.now();
    await backend.run((store) => organizations.inviteMember(store, dana, { organizationId, email: "morgan@example.com", role: "admin" }, now));
    await backend.run((store) => organizations.inviteMember(store, dana, { organizationId, email: "lee@example.com", role: "member", projectScope: "all" }, now));
    await backend.run((store) => organizations.inviteMember(store, dana, { organizationId, email: "pat@example.com", role: "member", projectScope: "specific" }, now));
    await signIn(backend, morgan);
    await signIn(backend, lee);
    await signIn(backend, pat);
    await signIn(backend, sam);
    const ids = {
      dana: await idOf(backend, dana),
      morgan: await idOf(backend, morgan),
      lee: await idOf(backend, lee),
      pat: await idOf(backend, pat),
      sam: await idOf(backend, sam),
    };
    return { organizationId, seedProjectId, ids };
  }

  const week = 7 * 24 * 60 * 60 * 1000;

  test(`${name}: a project invitation works until exactly seven days, including for an existing account`, async () => {
    const backend = fresh();
    const { organizationId, ids, seedProjectId: projectId } = await setupOrg(backend);
    const now = Date.now();
    const samUser = await backend.run((s) => ops.requireUser(s, sam));
    const invite = await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email: sam.email! }, now));
    if (invite.status !== "invited") throw new Error(invite.status);
    const deadline = now + week;
    const claim = (time: number) => backend.run((s) => organizations.claimProjectInviteEmail(s, invite, time));
    expect(await claim(deadline - 1)).not.toBeNull();
    expect(await claim(deadline)).toBeNull();
    const accept = (time: number) => backend.run((s) => organizations.acceptPendingInvites(s, samUser, time));
    await accept(deadline);
    await accept(deadline + 1);
    expect(await backend.run((s) => s.memberships.find(organizationId, ids.sam))).toBeNull();
    expect(await backend.run((s) => s.projectMemberships.find(projectId, ids.sam))).toBeNull();

    const resend = (actor: Identity, time: number) => backend.run((s) => organizations.resendProjectInvite(s, actor, { inviteId: invite.inviteId }, time));
    await resend(morgan, deadline + 1);
    const refreshed = await backend.run((s) => s.projectInvites.get(invite.inviteId));
    expect(refreshed).toMatchObject({ invitedBy: ids.dana, createdAt: now, expiresAt: deadline + 1 + week });
    expect(await claim(deadline + 1)).not.toBeNull();
    await accept(deadline + week);
    expect(await backend.run((s) => s.projectMemberships.find(projectId, ids.sam))).not.toBeNull();
    await expect(resend(dana, deadline + week)).rejects.toMatchObject({ code: "not-found" });
  });

  test(`${name}: expired paired invite neither links nor grants the private project, but preserves the organization role`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const reviewUrl = "https://vault.example/private";
    const projectId = await backend.run((s) => ops.createProject(s, dana, { organizationId, name: "Vault", reviewAccess: "invited", reviewUrl }));
    const email = sam.email!;
    const sent = Date.now() - week;
    const invite = await backend.run((s) => organizations.inviteMember(s, dana, {
      organizationId, email, role: "member", projectScope: "specific", projectIds: [projectId],
    }, sent));
    if (invite.status !== "invited") throw new Error(invite.status);
    for (const offset of [-1, 0, 1]) {
      const message = await backend.run((s) => organizations.claimInviteEmail(s, { inviteId: invite.inviteId, projectId }, sent + week + offset));
      expect(message!.text.includes(reviewUrl)).toBe(offset < 0);
      expect(message!.html!.includes(reviewUrl)).toBe(offset < 0);
    }
    await signIn(backend, sam);
    expect(await backend.run((s) => s.memberships.find(organizationId, ids.sam))).toMatchObject({ role: "member", projectScope: "specific" });
    await expect(backend.run((s) => ops.getProject(s, sam, { projectId }))).rejects.toMatchObject({ code: "forbidden" });
    const pending = await backend.run((s) => s.projectInvites.findPending(projectId, email));
    await backend.run((s) => organizations.resendProjectInvite(s, dana, { inviteId: pending!._id }, Date.now()));
    await signIn(backend, sam);
    expect((await backend.run((s) => ops.getProject(s, sam, { projectId })))._id).toBe(projectId);
    expect((await backend.run((s) => s.memberships.find(organizationId, ids.sam)))?.projectScope).toBe("specific");
  });

  test(`${name}: a non-admin creator cannot distinguish a pending project invite from a withdrawn one`, async () => {
    const backend = fresh();
    const { organizationId } = await setupOrg(backend);
    const projectId = await backend.run((s) => ops.createProject(s, lee, { organizationId, name: "Vault" }));
    const now = Date.now();
    const result = await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email: riley.email! }, now));
    if (result.status !== "invited") throw new Error(result.status);
    const args = { inviteId: result.inviteId };
    const resend = (actor: Identity) => outcome(backend.run((s) => organizations.resendProjectInvite(s, actor, args, now + week)));
    const denied = await resend(lee);
    expect(denied).toStartWith("not-found:");
    expect((await backend.run((s) => s.projectInvites.get(result.inviteId)))?.expiresAt).toBe(now + week);
    await backend.run((s) => organizations.withdrawProjectInvite(s, dana, args));
    expect(await resend(lee)).toBe(denied);
    expect(await resend(dana)).toBe(denied);
  });

  test(`${name}: expired invitations cannot hide a live invitation in either admin view or at sign-in`, async () => {
    const backend = fresh();
    const { organizationId, seedProjectId: projectId, ids } = await setupOrg(backend);
    const now = Date.now();
    const email = sam.email!;
    await backend.run(async (s) => {
      for (let i = 0; i < 201; i++) {
        const expired = { organizationId, invitedBy: ids.dana, createdAt: now - week - i };
        await s.projectInvites.insert({ ...expired, projectId, email: `old${i}@example.com` });
        if (i < 101) {
          const other = await s.projects.insert({ organizationId, name: `Other ${i}`, createdBy: ids.dana, createdAt: now, tags: [] });
          await s.projectInvites.insert({ ...expired, projectId: other, email });
        }
      }
    });
    await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email }, now));
    const project = await backend.run((s) => organizations.getProjectAccess(s, dana, { projectId }));
    const org = await backend.run((s) => organizations.getOrganization(s, dana, { organizationId }));
    for (const list of [project.pendingInvites, org.projectInvites!]) {
      expect(list.length).toBeLessThanOrEqual(200);
      expect(list.find((row) => row.email === email)).toMatchObject({ expiresAt: now + week });
    }
    await signIn(backend, sam);
    expect(await backend.run((s) => s.projectMemberships.find(projectId, ids.sam))).not.toBeNull();
    expect(await backend.run((s) => s.projectMemberships.forUserInOrganization(ids.sam, organizationId, 2))).toHaveLength(1);
  });

  test(`${name}: simultaneous resends supersede old mail without extending the exact deadline`, async () => {
    const backend = fresh();
    const { seedProjectId: projectId } = await setupOrg(backend);
    const now = Date.now();
    const result = await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email: riley.email! }, now));
    if (result.status !== "invited") throw new Error(result.status);
    const args = { inviteId: result.inviteId };
    const claim = (generation: number) => backend.run((s) => organizations.claimProjectInviteEmail(s, { ...args, generation }, now));
    const resend = () => backend.run((s) => organizations.resendProjectInvite(s, dana, args, now));
    const original = await claim(0);
    const first = await resend();
    const next = await resend();
    expect(await claim(0)).toBeNull();
    expect(await claim(first.generation)).toBeNull();
    const latest = await claim(next.generation);
    expect(latest).not.toBeNull();
    expect(latest!.idempotencyKey).not.toBe(original!.idempotencyKey);
    expect((await backend.run((s) => s.projectInvites.get(args.inviteId)))?.expiresAt).toBe(now + week);
  });

  test(`${name}: resend shares the organization, inbox and deployment budgets and skips deleted projects`, async () => {
    const backend = fresh();
    const { organizationId, seedProjectId: projectId } = await setupOrg(backend);
    const now = Date.UTC(2026, 1, 1);
    const email = riley.email!;
    const result = await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email }, now));
    if (result.status !== "invited") throw new Error(result.status);
    const args = { inviteId: result.inviteId };
    const resend = (time: number) => backend.run((s) => organizations.resendProjectInvite(s, dana, args, time));
    const claim = (time: number) => backend.run((s) => organizations.claimProjectInviteEmail(s, args, time));
    const fill = ([key, count]: [string, number]) => backend.run((s) => s.usage.insert({ key, count }));
    const tomorrow = now + 86400000;
    await fill(organizations.inviteLimit(organizationId, tomorrow));
    await expect(resend(tomorrow)).rejects.toMatchObject({ code: "limit" });
    expect((await backend.run((s) => s.projectInvites.get(args.inviteId)))?.expiresAt).toBe(now + week);
    const later = now + week;
    await fill(organizations.inviteEmailLimits(email, later).hour);
    await resend(later);
    expect(await claim(later)).toBeNull();
    const mail = await claim(later + 3600000);
    expect(mail!.text).toContain("15 Feb 2026, 00:00 UTC");
    expect(mail!.html).toContain("15 Feb 2026, 00:00 UTC");
    const nextDay = later + 86400000;
    await fill(organizations.inviteEmailLimits(organizations.inboxOf(email), nextDay).inbox);
    await resend(nextDay);
    expect(await claim(nextDay)).toBeNull();
    const suppressed = nextDay + 86400000;
    await backend.run((s) => s.emailSuppressions.add(organizations.inboxOf(email), suppressed));
    await resend(suppressed);
    expect(await claim(suppressed)).toBeNull();
    await backend.run((s) => deleteProject(s, dana, { projectId }, suppressed));
    await expect(resend(suppressed + 1)).rejects.toMatchObject({ code: "not-found" });
  });

  test(`${name}: selecting an already invited project gives the recipient a full week without replacing the invitation`, async () => {
    const backend = fresh();
    const { organizationId, seedProjectId: projectId, ids } = await setupOrg(backend);
    const now = Date.now();
    const email = sam.email!;
    const createdAt = now - week + 1;
    const old = await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email }, createdAt));
    if (old.status !== "invited") throw new Error(old.status);
    await backend.run((s) => organizations.inviteMember(s, morgan, {
      organizationId, email, role: "member", projectScope: "specific", projectIds: [projectId],
    }, now));
    expect(await backend.run((s) => s.projectInvites.findPending(projectId, email))).toMatchObject({
      _id: old.inviteId, createdAt, invitedBy: ids.dana, expiresAt: now + week,
    });
  });

  test(`${name}: inviting an expired address again works directly and with selected projects`, async () => {
    const backend = fresh();
    const { organizationId, seedProjectId: projectId } = await setupOrg(backend);
    const now = Date.now();
    for (const who of [sam, riley]) {
      const email = who.email!;
      const old = await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email }, now - week));
      if (old.status !== "invited") throw new Error(old.status);
      const result = who === sam
        ? await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email }, now))
        : await backend.run((s) => organizations.inviteMember(s, dana, { organizationId, email, role: "member", projectScope: "specific", projectIds: [projectId] }, now));
      expect(result.status).toBe("invited");
      expect((await backend.run((s) => s.projectInvites.findPending(projectId, email)))?.expiresAt).toBe(now + week);
      await signIn(backend, who);
      expect((await backend.run((s) => ops.getProject(s, who, { projectId })))._id).toBe(projectId);
      expect(await backend.run((s) => s.projectInvites.findPending(projectId, email))).toBeNull();
    }
  });

  for (const grant of ["by ID", "by email", "existing grant"] as const) {
    test(`${name}: revocation survives two syncs after restore and direct access (${grant})`, async () => {
      const backend = fresh();
      const { organizationId, ids } = await setupOrg(backend);
      const projectId = await backend.run((s) => ops.createProject(s, dana, { organizationId, name: "Vault", reviewAccess: "invited" }));
      const now = Date.now();
      const email = "riley@example.com";
      await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email }, now));
      await backend.run((s) => organizations.inviteMember(s, dana, { organizationId, email, role: "member", projectScope: "specific" }, now));
      await backend.run((s) => deleteProject(s, dana, { projectId }, now));
      await signIn(backend, riley);
      const userId = await idOf(backend, riley);
      await backend.run((s) => restoreProject(s, dana, { projectId }, now + 1));
      if (grant === "by ID") {
        await backend.run((s) => organizations.addProjectMember(s, dana, { projectId, userId }, now));
      } else if (grant === "by email") {
        await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email }, now));
      } else {
        // A grant made before the fix can coexist with a pending invite.
        await backend.run((s) => s.projectMemberships.insert({ organizationId, projectId, userId, addedBy: ids.dana, createdAt: now }));
      }
      const access = () => outcome(backend.run((s) => ops.getProject(s, riley, { projectId })));
      expect(await access()).toBe("allowed");
      const pending = await backend.run((s) => s.projectInvites.findPending(projectId, email));
      await backend.run((s) => organizations.removeProjectMember(s, dana, { projectId, userId }));
      const results = [await access()];
      for (let i = 0; i < 2; i++) {
        await signIn(backend, riley);
        results.push(await access());
      }
      expect(results).toEqual(Array(3).fill(`forbidden: ${organizations.INVITED_ONLY}`));
      if (grant !== "existing grant") expect(pending).toBeNull();
    });
  }

  test(`${name}: organization email links an invite-only project only for a recipient with access`, async () => {
    const backend = fresh();
    const { organizationId } = await setupOrg(backend);
    const reviewUrl = "https://private.example/review";
    const projectId = await backend.run((s) => ops.createProject(s, dana, { organizationId, name: "Vault", reviewAccess: "invited", reviewUrl }));
    for (const [who, allowed] of [[sam, true], [riley, false]] as const) {
      const result = await backend.run((s) => organizations.inviteMember(s, dana, {
        organizationId, email: who.email!, role: "member",
        ...(allowed ? { projectScope: "specific", projectIds: [projectId] } : { projectScope: "all" }),
      }, Date.now()));
      if (result.status !== "invited") throw new Error(result.status);
      const mail = await backend.run((s) => organizations.claimInviteEmail(s, { inviteId: result.inviteId, projectId }, Date.now()));
      await signIn(backend, who);
      expect(await outcome(backend.run((s) => ops.getProject(s, who, { projectId })))).toBe(allowed ? "allowed" : `forbidden: ${organizations.INVITED_ONLY}`);
      expect([mail!.text.includes(reviewUrl), mail!.html!.includes(reviewUrl)]).toEqual([allowed, allowed]);
    }
  });

  test(`${name}: 100 deleted projects cannot block a later active invitation`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const now = Date.now();
    const email = "riley@example.com";
    await backend.run(async (s) => {
      for (let i = 0; i < 100; i++) {
        const projectId = await s.projects.insert({
          organizationId, name: `Deleted ${i}`, reviewAccess: "invited", createdBy: ids.dana, createdAt: now, tags: [],
          deletedAt: now, deletedBy: ids.dana, purgeAfter: now + PROJECT_RESTORE_WINDOW_MS,
        });
        await s.projectInvites.insert({ organizationId, projectId, invitedBy: ids.dana, email, createdAt: now });
      }
    });
    const projectId = await backend.run((s) => ops.createProject(s, dana, { organizationId, name: "Active", reviewAccess: "invited" }));
    await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email }, now));
    await signIn(backend, riley);
    await signIn(backend, riley);
    expect(await outcome(backend.run((s) => ops.getProject(s, riley, { projectId })))).toBe("allowed");
  });

  test(`${name}: admin sees effective membership beyond 500 grants in reverse project order`, async () => {
    const backend = fresh();
    const { organizationId, seedProjectId, ids } = await setupOrg(backend);
    const userId = ids.pat;
    const reversed = await backend.run(async (s) => {
      const projects = [seedProjectId];
      for (let i = 1; i <= 500; i++) {
        projects.push(await s.projects.insert({ organizationId, name: `Vault ${i}`, tags: [], reviewAccess: "invited", createdBy: ids.dana, createdAt: i }));
      }
      return projects.reverse();
    });
    await backend.run(async (s) => {
      for (const projectId of reversed) await s.projectMemberships.insert({ organizationId, projectId, userId, addedBy: ids.dana, createdAt: Date.now() });
    });
    const view = await backend.run((s) => organizations.getMemberProjects(s, dana, { organizationId, userId }));
    for (const projectId of [seedProjectId, reversed[0]!]) {
      expect(await outcome(backend.run((s) => ops.getProject(s, pat, { projectId })))).toBe("allowed");
      expect(view.projects.find((p) => p.projectId === projectId)).toMatchObject({ explicit: true, hasAccess: true, reason: "invited" });
    }
    expect(view.projects).toHaveLength(501);
  });

  test(`${name}: a project invitation respects an admin invitation past the first 100 and removal survives both syncs`, async () => {
    const backend = fresh();
    const { organizationId, seedProjectId, ids } = await setupOrg(backend);
    const email = riley.email!;
    const now = Date.now();
    await backend.run(async (s) => {
      for (let i = 0; i < 100; i++) {
        const other = await s.organizations.insert({ name: `Other ${i}`, createdBy: ids.dana, createdAt: now });
        await s.invites.insert({ organizationId: other, invitedBy: ids.dana, role: "member", email, createdAt: now });
      }
    });
    await backend.run((s) => organizations.inviteMember(s, dana, { organizationId, email, role: "admin" }, now));
    await backend.run((s) => organizations.inviteToProject(s, dana, { projectId: seedProjectId, email }, now));
    await signIn(backend, riley);
    const userId = await idOf(backend, riley);
    const role = async () => (await backend.run((s) => s.memberships.find(organizationId, userId)))?.role ?? null;
    const results = [await role()];
    await backend.run((s) => organizations.removeMember(s, dana, { organizationId, userId }));
    for (let i = 0; i < 2; i++) {
      await signIn(backend, riley);
      results.push(await role());
    }
    expect(results).toEqual(["admin", null, null]);
  });

  test(`${name}: organization removal cancels a leftover admin invitation for an existing member`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const inviteId = await backend.run((s) => s.invites.insert({ organizationId, invitedBy: ids.dana, email: pat.email!, role: "admin", createdAt: Date.now() }));
    const mail = await backend.run((s) => organizations.claimInviteEmail(s, { inviteId }, Date.now()));
    await backend.run((s) => organizations.removeMember(s, dana, { organizationId, userId: ids.pat }));
    await signIn(backend, pat);
    expect([mail === null, await backend.run((s) => s.memberships.find(organizationId, ids.pat))]).toEqual([true, null]);
  });

  test(`${name}: existing members beyond 500 appear in project access and cannot receive a misleading admin link`, async () => {
    const backend = fresh();
    const { organizationId } = await setupOrg(backend);
    const now = Date.now();
    const reviewUrl = "https://private.example/review";
    const projectId = await backend.run((s) => ops.createProject(s, dana, { organizationId, name: "Vault", reviewAccess: "invited", reviewUrl }));
    for (let start = 0; start < 505; start += 100) {
      await backend.run(async (s) => {
        for (let i = start; i < Math.min(start + 100, 505); i++) {
          const { tokenIdentifier, email } = reviewer(`Peer${i}`);
          const userId = await s.users.insert({ name: `Peer${i}`, tokenIdentifier, email, imageUrl: null });
          await s.memberships.insert({ organizationId, userId, role: "member", projectScope: "specific", createdAt: now });
        }
      });
    }
    const peer = await backend.run(async (s) => {
      const members = await s.memberships.forOrganization(organizationId, 509);
      const people = await s.users.getMany(members.slice(500).map((m) => m.userId));
      return [...people.values()].find((u) => u.name.startsWith("Peer"))!;
    });
    const who = reviewer(peer.name);
    const userId = peer._id;
    const email = peer.email!;
    await backend.run((s) => organizations.addProjectMember(s, dana, { projectId, userId }));
    const view = await backend.run((s) => organizations.getProjectAccess(s, dana, { projectId }));
    await backend.run((s) => organizations.removeProjectMember(s, dana, { projectId, userId }));
    const result = await backend.run((s) => organizations.inviteMember(s, dana, { organizationId, email, role: "admin" }, now));
    const mail = result.status === "invited" ? await backend.run((s) => organizations.claimInviteEmail(s, { inviteId: result.inviteId, projectId }, now)) : null;
    await signIn(backend, who);
    const access = await outcome(backend.run((s) => ops.getProject(s, who, { projectId })));
    expect([view.explicitMembers.some((m) => m.userId === userId), result.status, mail?.text.includes(reviewUrl) ?? false, access])
      .toEqual([true, "member", false, `forbidden: ${organizations.INVITED_ONLY}`]);
    expect(await backend.run((s) => organizations.inviteToProject(s, dana, { projectId, email }, now))).toEqual({ status: "added" });
  });

  test(`${name}: project picker filters revoked and other creators' projects before its limit`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    await backend.run(async (s) => {
      for (let i = 0; i < 201; i++) {
        await s.projects.insert({ organizationId, name: `Removed ${i}`, createdBy: ids.lee, reviewAccess: "invited", tags: [], createdAt: i });
        await s.projects.insert({ organizationId, name: `Other ${i}`, createdBy: ids.dana, reviewAccess: "organization", tags: [], createdAt: i });
      }
    });
    const projectId = await backend.run((s) => s.projects.insert({ organizationId, name: "Kept", createdBy: ids.lee, reviewAccess: "organization", tags: [], createdAt: Date.now() }));
    const picker = await backend.run((s) => addresses.listManageableProjects(s, lee));
    expect([picker.projects.map((p) => p._id), picker.complete]).toEqual([[projectId], true]);
  });

  test(`${name}: deleted projects cannot hide active invitations in the organization list`, async () => {
    const backend = fresh();
    const { organizationId, seedProjectId, ids } = await setupOrg(backend);
    const now = Date.now();
    await backend.run(async (s) => {
      for (let group = 0; group < 2; group++) {
        const projectId = await s.projects.insert({
          organizationId, name: `Deleted ${group}`, reviewAccess: "invited", createdBy: ids.dana, createdAt: now, tags: [],
          deletedAt: now, deletedBy: ids.dana, purgeAfter: now + PROJECT_RESTORE_WINDOW_MS,
        });
        for (let i = 0; i < 100; i++) {
          await s.projectInvites.insert({ organizationId, projectId, invitedBy: ids.dana, email: `peer${i}@example.com`, createdAt: now });
        }
      }
    });
    await backend.run((s) => organizations.inviteToProject(s, dana, { projectId: seedProjectId, email: riley.email! }, now));
    const org = await backend.run((s) => organizations.getOrganization(s, dana, { organizationId }));
    expect(org.projectInvites?.map((i) => i.email)).toEqual([riley.email!]);
  });

  test(`${name}: a restricted creator cannot see legacy project addresses in workspace or owner lists`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const projectId = await backend.run(async (s) => {
      await s.users.patch(ids.pat, { homeOrganizationId: organizationId });
      return s.projects.insert({ createdBy: ids.pat, name: "Legacy", reviewUrl: "https://private.example/legacy", reviewAccess: "organization", tags: [], createdAt: 1 });
    });
    expect(await outcome(backend.run((s) => ops.getProject(s, pat, { projectId })))).toStartWith("forbidden:");
    expect(await backend.run((s) => listWorkspace(s, pat))).toEqual({ projects: [], complete: true });
    expect(await backend.run((s) => addresses.listManageableProjects(s, pat))).toEqual({ projects: [], complete: true });
  });

  test(`${name}: switching a legacy project to invited preserves its current non-admin creator`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const projectId = await backend.run(async (s) => {
      await s.users.patch(ids.lee, { homeOrganizationId: organizationId });
      return s.projects.insert({ createdBy: ids.lee, name: "Legacy", reviewAccess: "organization", tags: [], createdAt: 1 });
    });
    await backend.run((s) => ops.setReviewAccess(s, lee, { projectId, reviewAccess: "invited" }));
    expect((await backend.run((s) => ops.getProject(s, lee, { projectId }))).isOwner).toBe(true);
    expect(await backend.run((s) => s.projectMemberships.find(projectId, ids.lee))).toMatchObject({ organizationId });
    await backend.run((s) => organizations.removeProjectMember(s, dana, { projectId, userId: ids.lee }));
    expect(await outcome(backend.run((s) => ops.getProject(s, lee, { projectId })))).toStartWith("forbidden:");
  });

  test(`${name}: restore list filters 201 newer revoked projects before the limit`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const now = Date.now();
    const projectId = await backend.run(async (s) => {
      const deleted = { organizationId, createdBy: ids.lee, deletedBy: ids.dana, reviewAccess: "invited" as const, tags: [], createdAt: 1 };
      const kept = await s.projects.insert({ ...deleted, name: "Kept", deletedAt: now - 500, purgeAfter: now - 500 + PROJECT_RESTORE_WINDOW_MS });
      await s.projectMemberships.insert({ organizationId, userId: ids.lee, projectId: kept, addedBy: ids.dana, createdAt: 2 });
      for (let i = 0; i < 201; i++) {
        await s.projects.insert({ ...deleted, name: `Removed ${i}`, deletedAt: now - i, purgeAfter: now - i + PROJECT_RESTORE_WINDOW_MS });
      }
      return kept;
    });
    const list = await backend.run((s) => listDeletedProjects(s, lee, now));
    expect((await backend.run((s) => restoreProject(s, lee, { projectId }, now))).isOwner).toBe(true);
    expect([list.projects.map((p) => p._id), list.complete]).toEqual([[projectId], true]);
  });

  test(`${name}: organization counts a member's active projects beyond 5000 grants`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const members = await backend.run(async (s) => {
      for (let i = 0; i < 52; i++) {
        const name = `Peer${i}`;
        const { tokenIdentifier, email } = reviewer(name);
        const userId = await s.users.insert({ name, tokenIdentifier, email, imageUrl: null });
        await s.memberships.insert({ organizationId, userId, role: "member", createdAt: 1 });
      }
      return s.memberships.forOrganization(organizationId, 56);
    });
    const target = members.slice(51).find((m) => m.role === "member")!;
    const projects = await backend.run(async (s) => {
      const result = [];
      for (let i = 0; i < 100; i++) {
        result.push(await s.projects.insert({ organizationId, name: `Vault ${i}`, createdBy: ids.dana, tags: [], createdAt: i }));
      }
      return result;
    });
    for (const { userId } of members.slice(0, 51)) {
      await backend.run(async (s) => {
        for (const projectId of projects) await s.projectMemberships.insert({ organizationId, userId, projectId, addedBy: ids.dana, createdAt: 2 });
      });
    }
    await backend.run((s) => organizations.addProjectMember(s, dana, { projectId: projects[0]!, userId: target.userId }));
    const org = await backend.run((s) => organizations.getOrganization(s, dana, { organizationId }));
    expect(org.members.find((m) => m.userId === target.userId)?.projectCount).toBe(1);
  }, 60_000);

  test(`${name}: full access truth table across Admin / all-Member / specific-Member / Outside × organization / invited / anyone`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const now = Date.now();

    const orgProject = await backend.run((store) =>
      ops.createProject(store, dana, { name: "Org Project", organizationId, reviewAccess: "organization", reviewUrl: "https://org.example" }),
    );
    const invitedProject = await backend.run((store) =>
      ops.createProject(store, dana, { name: "Invited Project", organizationId, reviewAccess: "invited", reviewUrl: "https://inv.example" }),
    );
    const anyoneProject = await backend.run((store) =>
      ops.createProject(store, dana, { name: "Anyone Project", organizationId, reviewAccess: "anyone", reviewUrl: "https://any.example" }),
    );
    // Add explicit project memberships for a second specific member ("Quinn") and for Lee on an extra invited project to test explicit rows.
    const quinn = reviewer("Quinn");
    await backend.run((store) => organizations.inviteMember(store, dana, { organizationId, email: "quinn@example.com", role: "member", projectScope: "specific" }, now));
    await signIn(backend, quinn);
    const quinnId = await idOf(backend, quinn);
    for (const pid of [orgProject, invitedProject, anyoneProject]) {
      await backend.run((store) => organizations.addProjectMember(store, dana, { projectId: pid, userId: quinnId }, now));
    }

    // Matrix of [label, who, userId, projectId, expectedInTeam, expectedCanReview, expectedError?]
    const cases: [string, Identity, string, string, boolean, boolean, string?][] = [
      // Admin without explicit row (Morgan) -> always inProjectTeam & canReview
      ["admin × organization", morgan, ids.morgan, orgProject, true, true],
      ["admin × invited", morgan, ids.morgan, invitedProject, true, true],
      ["admin × anyone", morgan, ids.morgan, anyoneProject, true, true],
      // `all` Member without explicit row (Lee)
      ["all-member × organization", lee, ids.lee, orgProject, true, true],
      ["all-member × invited", lee, ids.lee, invitedProject, false, false, `forbidden: ${organizations.INVITED_ONLY}`],
      ["all-member × anyone", lee, ids.lee, anyoneProject, true, true],
      // `specific` Member WITHOUT explicit row (Pat)
      ["specific-uninvited × organization", pat, ids.pat, orgProject, false, false, `forbidden: ${organizations.ORGANIZATION_ONLY}`],
      ["specific-uninvited × invited", pat, ids.pat, invitedProject, false, false, `forbidden: ${organizations.INVITED_ONLY}`],
      ["specific-uninvited × anyone", pat, ids.pat, anyoneProject, false, true],
      // `specific` Member WITH explicit row (Quinn)
      ["specific-explicit × organization", quinn, quinnId, orgProject, true, true],
      ["specific-explicit × invited", quinn, quinnId, invitedProject, true, true],
      ["specific-explicit × anyone", quinn, quinnId, anyoneProject, true, true],
      // Outside User (Sam)
      ["outsider × organization", sam, ids.sam, orgProject, false, false, `forbidden: ${organizations.ORGANIZATION_ONLY}`],
      ["outsider × invited", sam, ids.sam, invitedProject, false, false, `forbidden: ${organizations.INVITED_ONLY}`],
      ["outsider × anyone", sam, ids.sam, anyoneProject, false, true],
    ];

    for (const [label, who, userId, projectId, expectedTeam, expectedReview, expectedRefusal] of cases) {
      const actual = await backend.run(async (store) => {
        const project = (await store.projects.get(projectId))!;
        return {
          inTeam: await organizations.inProjectTeam(store, project, userId),
          canReview: await organizations.canReview(store, project, userId),
          mayLinks: await organizations.mayGetReviewLinks(store, project, userId),
        };
      });
      expect([label, actual.inTeam, actual.canReview, actual.mayLinks]).toEqual([label, expectedTeam, expectedReview, expectedTeam]);
      if (expectedReview) {
        const info = await backend.run((store) => ops.getProject(store, who, { projectId }));
        // Organization metadata is exposed ONLY when inProjectTeam is true.
        expect([label, info.organization !== undefined]).toEqual([label, expectedTeam]);
      } else {
        expect([label, await outcome(backend.run((store) => ops.getProject(store, who, { projectId })))]).toEqual([label, expectedRefusal!]);
      }
    }
  });

  test(`${name}: Decision 1A — specific-scope org member cannot create projects in that org, but can in their own personal home org`, async () => {
    const backend = fresh();
    const { organizationId } = await setupOrg(backend);

    // Pat (specific member) is blocked from creating a project in Dana's org.
    expect(
      await outcome(backend.run((store) => ops.createProject(store, pat, { name: "Blocked", organizationId }))),
    ).toBe("forbidden: Members with specific project access cannot create new projects in this organization. Ask an organization admin for access.");

    // Lee (all-projects member) CAN create a project in Dana's org, and gets an auto-inserted projectMemberships row.
    const leeProject = await backend.run((store) => ops.createProject(store, lee, { name: "Lee App", organizationId }));
    const leeId = await idOf(backend, lee);
    expect(await backend.run((store) => store.projectMemberships.find(leeProject, leeId))).not.toBeNull();

    // Pat CAN still create a project in their own personal home organization (omitting organizationId).
    const patHomeProject = await backend.run((store) => ops.createProject(store, pat, { name: "Pat Personal" }));
    const patInfo = await backend.run((store) => ops.getProject(store, pat, { projectId: patHomeProject }));
    expect(patInfo.organization?.id).not.toBe(organizationId);
    expect(patInfo.organization?.role).toBe("admin");
    expect(patInfo.isOwner).toBe(true);
  });

  test(`${name}: Decision 2B — split control between Org Admin and non-admin project creator`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const now = Date.now();

    // Lee (non-admin, all-projects) creates an invited-only project.
    const leeProject = await backend.run((store) =>
      ops.createProject(store, lee, { name: "Lee Invited", organizationId, reviewAccess: "invited" }),
    );
    // Lee has auto-inserted projectMembership, so Lee can access & manage it.
    const leeAccess = await backend.run((store) => organizations.getProjectAccess(store, lee, { projectId: leeProject }));
    expect(leeAccess.canManageAccess).toBe(true);
    expect(leeAccess.canInviteExternal).toBe(false);
    expect(leeAccess.actingAsOrgAdmin).toBe(false);
    // Non-admin manager does NOT see other members' emails.
    expect(leeAccess.explicitMembers.every((m) => m.email === null)).toBe(true);
    expect(leeAccess.orgMembers.every((m) => m.email === null)).toBe(true);

    // Lee (non-admin creator) CAN add an existing org member (Pat) by userId or by email.
    expect(await backend.run((store) => organizations.addProjectMember(store, lee, { projectId: leeProject, userId: ids.pat }, now))).toEqual({
      status: "added",
    });
    expect(await backend.run((store) => organizations.addProjectMember(store, lee, { projectId: leeProject, userId: ids.pat }, now))).toEqual({
      status: "already-member",
    });
    // Adding an outside user (Sam) by userId is rejected.
    expect(
      await outcome(backend.run((store) => organizations.addProjectMember(store, lee, { projectId: leeProject, userId: ids.sam }, now))),
    ).toBe("not-found: That person isn't in this organization.");

    // Lee (non-admin creator) CANNOT use inviteToProject by email — returns identical error for existing member and non-member emails (no email probing).
    const nonAdminInviteError = "forbidden: Only organization admins can invite people to a project by email.";
    expect(
      await outcome(backend.run((store) => organizations.inviteToProject(store, lee, { projectId: leeProject, email: "pat@example.com" }, now))),
    ).toBe(nonAdminInviteError);
    expect(
      await outcome(backend.run((store) => organizations.inviteToProject(store, lee, { projectId: leeProject, email: "riley@example.com" }, now))),
    ).toBe(nonAdminInviteError);

    // Lee CANNOT remove themselves on an invited project (would self-lockout).
    expect(
      await outcome(backend.run((store) => organizations.removeProjectMember(store, lee, { projectId: leeProject, userId: ids.lee }))),
    ).toBe("invalid: You can't remove yourself from a project you'd lose access to. Ask an organization admin to remove you.");

    // Lee CAN remove another member (Pat) without removing Pat from the org.
    expect(await backend.run((store) => organizations.removeProjectMember(store, lee, { projectId: leeProject, userId: ids.pat }))).toEqual({
      status: "removed",
    });
    expect(await backend.run((store) => store.memberships.find(organizationId, ids.pat))).not.toBeNull();

    // Dana (Org Admin, without an explicit row on Lee's project) sees actingAsOrgAdmin: true, canInviteExternal: true, and emails.
    const danaAccess = await backend.run((store) => organizations.getProjectAccess(store, dana, { projectId: leeProject }));
    expect(danaAccess.canManageAccess).toBe(true);
    expect(danaAccess.canInviteExternal).toBe(true);
    expect(danaAccess.actingAsOrgAdmin).toBe(true);
    expect(danaAccess.explicitMembers.find((m) => m.userId === ids.lee)?.email).toBe("lee@example.com");

    // Org Admin CAN invite an existing org member by email (adds directly) and a brand-new external email.
    expect(await backend.run((store) => organizations.inviteToProject(store, dana, { projectId: leeProject, email: "pat@example.com" }, now))).toEqual({
      status: "added",
    });
    expect(await backend.run((store) => organizations.inviteToProject(store, dana, { projectId: leeProject, email: "pat@example.com" }, now))).toEqual({
      status: "already-member",
    });
    const invited = await backend.run((store) => organizations.inviteToProject(store, dana, { projectId: leeProject, email: "riley@example.com" }, now));
    expect(invited).toEqual({ status: "invited", inviteId: expect.any(String) });

    // Non-admin project creator CANNOT see pending invite emails or withdraw an admin's pending external project invite.
    const leeAccessWithInvite = await backend.run((store) => organizations.getProjectAccess(store, lee, { projectId: leeProject }));
    expect(leeAccessWithInvite.pendingInvites).toEqual([]);
    const danaAccessWithInvite = await backend.run((store) => organizations.getProjectAccess(store, dana, { projectId: leeProject }));
    expect(danaAccessWithInvite.pendingInvites.map((i) => i.email)).toEqual(["riley@example.com"]);
    const pendingInviteId = invited.status === "invited" ? invited.inviteId : "";
    expect(
      await outcome(backend.run((store) => organizations.withdrawProjectInvite(store, lee, { inviteId: pendingInviteId }))),
    ).toBe("not-found: This invite was already accepted or withdrawn.");

    // Org Admin CAN remove the non-admin creator (Lee), revoking Lee's access and management rights on that invited project.
    expect(await backend.run((store) => organizations.removeProjectMember(store, dana, { projectId: leeProject, userId: ids.lee }))).toEqual({
      status: "removed",
    });
    expect(await outcome(backend.run((store) => ops.getProject(store, lee, { projectId: leeProject })))).toBe(
      `forbidden: ${organizations.INVITED_ONLY}`,
    );
  });

  test(`${name}: switching reviewAccess to "invited" preserves non-admin creator access even if explicit row was absent`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const leeProject = await backend.run((store) => ops.createProject(store, lee, { name: "Legacy Style", organizationId, reviewAccess: "organization" }));
    // Simulate a legacy project created before projectMemberships existed by removing Lee's explicit row while still on "organization".
    await backend.run((store) => organizations.removeProjectMember(store, dana, { projectId: leeProject, userId: ids.lee }));
    expect(await backend.run((store) => store.projectMemberships.find(leeProject, ids.lee))).toBeNull();

    // Lee switches reviewAccess to "invited": creator row is auto-ensured so Lee is not locked out.
    await backend.run((store) => ops.setReviewAccess(store, lee, { projectId: leeProject, reviewAccess: "invited" }));
    expect(await backend.run((store) => store.projectMemberships.find(leeProject, ids.lee))).not.toBeNull();
    const info = await backend.run((store) => ops.getProject(store, lee, { projectId: leeProject }));
    expect(info.isOwner).toBe(true);
    expect(info.reviewAccess).toBe("invited");

    // Regression: if an admin explicitly removes Lee's access (removes row + switches Lee to "specific"),
    // subsequently setting reviewAccess to "invited" MUST NOT re-add Lee or restore manage rights.
    await backend.run((store) => ops.setReviewAccess(store, dana, { projectId: leeProject, reviewAccess: "organization" }));
    await backend.run((store) => organizations.removeProjectMember(store, dana, { projectId: leeProject, userId: ids.lee }));
    await backend.run((store) => organizations.setMemberProjectScope(store, dana, { organizationId, userId: ids.lee, projectScope: "specific" }));
    expect(await outcome(backend.run((store) => ops.getProject(store, lee, { projectId: leeProject })))).toBe(
      `forbidden: ${organizations.ORGANIZATION_ONLY}`,
    );
    await backend.run((store) => ops.setReviewAccess(store, dana, { projectId: leeProject, reviewAccess: "invited" }));
    expect(await backend.run((store) => store.projectMemberships.find(leeProject, ids.lee))).toBeNull();
    expect(await outcome(backend.run((store) => ops.getProject(store, lee, { projectId: leeProject })))).toBe(
      `forbidden: ${organizations.INVITED_ONLY}`,
    );
  });

  test(`${name}: Decision 3A & 4A — binary reviewer access, and switching all -> specific preserves explicit rows only`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const now = Date.now();
    const projA = await backend.run((store) => ops.createProject(store, dana, { name: "Proj A", organizationId, reviewAccess: "organization" }));
    const projB = await backend.run((store) => ops.createProject(store, dana, { name: "Proj B", organizationId, reviewAccess: "organization" }));

    // Explicitly add Lee to Proj A ONLY (while Lee still has "all" scope).
    await backend.run((store) => organizations.addProjectMember(store, dana, { projectId: projA, userId: ids.lee }, now));
    // Before switch, Lee can see both Proj A and Proj B.
    expect(await outcome(backend.run((store) => ops.getProject(store, lee, { projectId: projA })))).toBe("allowed");
    expect(await outcome(backend.run((store) => ops.getProject(store, lee, { projectId: projB })))).toBe("allowed");

    // Decision 4A: Switch Lee from "all" -> "specific" keeps ONLY existing explicit rows (Proj A), NOT Proj B!
    await backend.run((store) => organizations.setMemberProjectScope(store, dana, { organizationId, userId: ids.lee, projectScope: "specific" }));
    expect(await outcome(backend.run((store) => ops.getProject(store, lee, { projectId: projA })))).toBe("allowed");
    expect(await outcome(backend.run((store) => ops.getProject(store, lee, { projectId: projB })))).toBe(
      `forbidden: ${organizations.ORGANIZATION_ONLY}`,
    );

    // Decision 3A: Lee (explicit reviewer on Proj A) can comment, reply, resolve/reopen, but CANNOT change project settings.
    const threadId = await backend.run((store) =>
      ops.createThread(store, lee, { projectId: projA, anchor, body: "Looks good", tags: [], capture: failed }),
    );
    await backend.run((store) => ops.setStatus(store, lee, { threadId, status: "resolved" }));
    await backend.run((store) => ops.setStatus(store, lee, { threadId, status: "open" }));
    expect(await outcome(backend.run((store) => ops.setReviewAccess(store, lee, { projectId: projA, reviewAccess: "anyone" })))).toBe(
      "forbidden: Only the project's owners can change who can review it.",
    );
    expect(
      await outcome(backend.run((store) => organizations.addProjectMember(store, lee, { projectId: projA, userId: ids.pat }, now))),
    ).toBe("forbidden: Only the project's owners can add members to it.");
  });

  test(`${name}: specific member on an "anyone" org project can review via link, but cannot see it in workspace, sites, review links, project-addresses, or access list`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const openProj = await backend.run((store) =>
      ops.createProject(store, dana, { name: "Public Beta", organizationId, reviewAccess: "anyone", reviewUrl: "https://beta.acme.example" }),
    );
    await backend.run((store) => addresses.setProjectAddresses(store, dana, { projectId: openProj, addresses: ["https://beta.acme.example"] }));

    // Pat (specific, NOT explicitly added) CAN review via projectId link.
    const info = await backend.run((store) => ops.getProject(store, pat, { projectId: openProj }));
    expect(info.isOwner).toBe(false);
    expect(info.organization).toBeUndefined(); // Never leaks org details to uninvited specific member.
    const threadId = await backend.run((store) =>
      ops.createThread(store, pat, { projectId: openProj, anchor, body: "Link feedback", tags: [], capture: failed }),
    );
    expect(threadId).toBeTruthy();

    // CANNOT see it in workspace.
    const ws = await backend.run((store) => listWorkspace(store, pat));
    expect(ws.projects.map((p) => p._id)).not.toContain(openProj);

    // CANNOT fetch sites or review links.
    expect(await backend.run((store) => listProjectSites(store, pat, { projectId: openProj }))).toBeNull();
    expect(
      await backend.run(async (store) => organizations.mayGetReviewLinks(store, (await store.projects.get(openProj))!, ids.pat)),
    ).toBe(false);

    // CANNOT auto-attach via project-addresses lookup.
    expect(await backend.run((store) => addresses.findProjectsForOrigin(store, pat, { origin: "https://beta.acme.example" }))).toEqual({
      status: "none",
    });

    // CANNOT view project access details.
    expect(await outcome(backend.run((store) => organizations.getProjectAccess(store, pat, { projectId: openProj })))).toBe(
      "forbidden: Only members of this project's team can see who has access.",
    );

    // Once explicitly added, Pat immediately sees it in workspace, sites, lookup, and access list!
    await backend.run((store) => organizations.addProjectMember(store, dana, { projectId: openProj, userId: ids.pat }, Date.now()));
    expect((await backend.run((store) => listWorkspace(store, pat))).projects.map((p) => p._id)).toContain(openProj);
    expect(await backend.run((store) => listProjectSites(store, pat, { projectId: openProj }))).not.toBeNull();
    expect((await backend.run((store) => addresses.findProjectsForOrigin(store, pat, { origin: "https://beta.acme.example" }))).status).toBe("found");
  });

  test(`${name}: revoking project access immediately stops @mentions and skips pending mention & reply emails`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const now = Date.now();
    const projectId = await backend.run((store) =>
      ops.createProject(store, dana, { name: "Secret Launch", organizationId, reviewAccess: "invited" }),
    );
    await backend.run((store) => organizations.addProjectMember(store, dana, { projectId, userId: ids.pat }, now));

    // Pat participates in a thread; Dana mentions Pat (queues mention delivery) and replies (queues reply delivery).
    const threadId = await backend.run((store) =>
      ops.createThread(store, pat, { projectId, anchor, body: "Initial review", tags: [], capture: failed }),
    );
    expect((await backend.run((store) => ops.listParticipants(store, dana, { projectId, query: "Pat", threadId }))).map((p) => p._id)).toEqual([ids.pat]);

    await backend.run((store) =>
      ops.reply(store, dana, {
        threadId,
        body: "Hey @Pat check this",
        revision: null,
        mentions: [{ userId: ids.pat, label: "Pat" }],
      }),
    );
    // Advance reply email job so reply notification is also queued into a delivery.
    while (await backend.run((store) => notify.advanceReplyEmails(store, Date.now()))) {}

    // Revoke Pat's project access before deliveries are sent.
    await backend.run((store) => organizations.removeProjectMember(store, dana, { projectId, userId: ids.pat }));

    // Immediately disappears from @mention suggestions and named lookup, and mentioning Pat fails.
    expect(await backend.run((store) => ops.listParticipants(store, dana, { projectId, query: "Pat", threadId }))).toEqual([]);
    expect((await backend.run((store) => ops.listParticipantsNamed(store, dana, { projectId, name: "Pat" }))).people).toEqual([]);
    expect(
      await outcome(
        backend.run((store) =>
          ops.reply(store, dana, {
            threadId,
            body: "Still trying @Pat",
            revision: null,
            mentions: [{ userId: ids.pat, label: "Pat" }],
          }),
        ),
      ),
    ).toContain("invalid:");

    // Pending mention & reply deliveries for Pat are skipped when claimed/begun.
    const claimToken = "worker-1";
    const dueIds = await backend.run((store) => notify.claimDue(store, Date.now() + notify.GATHER_MS + 1_000, 10, claimToken));
    expect(dueIds.length).toBeGreaterThan(0);
    for (const id of dueIds) {
      const start = await backend.run((store) =>
        notify.beginDelivery(store, { id, claimToken, preferenceUrl: async () => "https://critiqs.example/prefs" }),
      );
      expect(start).toEqual({ kind: "skip", reason: "The reviewer can no longer review this project." });
      expect(await backend.run((store) => notify.deliveryAllowed(store, { id, claimToken }))).toBe(false);
    }
  });

  test(`${name}: multi-project external invites, selective withdraw, project-specific email copy, and sign-in acceptance`, async () => {
    const backend = fresh();
    const { organizationId } = await setupOrg(backend);
    const now = Date.now();
    const projA = await backend.run((store) =>
      ops.createProject(store, dana, { name: "Alpha", organizationId, reviewAccess: "invited", reviewUrl: "https://alpha.example" }),
    );
    const projB = await backend.run((store) =>
      ops.createProject(store, dana, { name: "Beta", organizationId, reviewAccess: "organization", reviewUrl: "https://beta.example" }),
    );
    const projC = await backend.run((store) =>
      ops.createProject(store, dana, { name: "Gamma", organizationId, reviewAccess: "organization" }),
    );

    // Invite external Riley to Alpha and Beta.
    const invA = await backend.run((store) => organizations.inviteToProject(store, dana, { projectId: projA, email: "  RILEY@Example.com " }, now));
    const invB = await backend.run((store) => organizations.inviteToProject(store, dana, { projectId: projB, email: "riley@example.com" }, now));
    expect(invA).toEqual({ status: "invited", inviteId: expect.any(String) });
    expect(invB).toEqual({ status: "invited", inviteId: expect.any(String) });
    // Duplicate pending invite for Alpha returns "pending".
    expect(await backend.run((store) => organizations.inviteToProject(store, dana, { projectId: projA, email: "riley@example.com" }, now))).toEqual({
      status: "pending",
    });

    // Project-specific invite email references Alpha only, never promises access to all org projects.
    const inviteAId = invA.status === "invited" ? invA.inviteId : "";
    const inviteBId = invB.status === "invited" ? invB.inviteId : "";
    const emailA = await backend.run((store) => organizations.claimProjectInviteEmail(store, { inviteId: inviteAId }, now));
    expect(emailA).not.toBeNull();
    expect(emailA!.subject).toContain("Alpha");
    expect(emailA!.text).toContain("Alpha");
    expect(emailA!.text).toContain("https://alpha.example");
    expect(emailA!.text).not.toContain("Beta");

    // Org details exposes both pending project invites to admins, empty to members.
    const orgAsAdmin = await backend.run((store) => organizations.getOrganization(store, dana, { organizationId }));
    expect(orgAsAdmin.projectInvites?.map((i) => [i.projectName, i.email]).sort()).toEqual([
      ["Alpha", "riley@example.com"],
      ["Beta", "riley@example.com"],
    ]);
    const orgAsMember = await backend.run((store) => organizations.getOrganization(store, lee, { organizationId }));
    expect(orgAsMember.projectInvites).toEqual([]);

    // Withdraw Alpha's invite only -> Beta's invite stays intact.
    await backend.run((store) => organizations.withdrawProjectInvite(store, dana, { inviteId: inviteAId }));
    expect(await backend.run((store) => organizations.claimProjectInviteEmail(store, { inviteId: inviteAId }, now))).toBeNull();
    expect((await backend.run((store) => organizations.getProjectAccess(store, dana, { projectId: projA }))).pendingInvites).toEqual([]);
    expect((await backend.run((store) => organizations.getProjectAccess(store, dana, { projectId: projB }))).pendingInvites.map((i) => i._id)).toEqual([
      inviteBId,
    ]);

    // Re-invite Riley to Alpha as well, then Riley signs in: creates specific org membership + explicit rows for BOTH Alpha & Beta (not Gamma!).
    await backend.run((store) => organizations.inviteToProject(store, dana, { projectId: projA, email: "riley@example.com" }, now));
    await signIn(backend, riley);
    const rileyId = await idOf(backend, riley);
    const membership = await backend.run((store) => store.memberships.find(organizationId, rileyId));
    expect(membership?.role).toBe("member");
    expect(membership?.projectScope).toBe("specific");

    expect(await outcome(backend.run((store) => ops.getProject(store, riley, { projectId: projA })))).toBe("allowed");
    expect(await outcome(backend.run((store) => ops.getProject(store, riley, { projectId: projB })))).toBe("allowed");
    expect(await outcome(backend.run((store) => ops.getProject(store, riley, { projectId: projC })))).toBe(
      `forbidden: ${organizations.ORGANIZATION_ONLY}`,
    );
    expect((await backend.run((store) => listWorkspace(store, riley))).projects.map((p) => p._id).sort()).toEqual([projA, projB].sort());
  });

  test(`${name}: extended organizations:invite with projectScope: "specific" and projectIds validates projects and inserts atomically`, async () => {
    const backend = fresh();
    const { organizationId } = await setupOrg(backend);
    const now = Date.now();
    const projA = await backend.run((store) => ops.createProject(store, dana, { name: "Proj A", organizationId }));
    const projB = await backend.run((store) => ops.createProject(store, dana, { name: "Proj B", organizationId }));
    const deletedProj = await backend.run((store) => ops.createProject(store, dana, { name: "Deleted Proj", organizationId }));
    await backend.run((store) => deleteProject(store, dana, { projectId: deletedProj }, now));
    const otherOrgProj = await backend.run((store) => ops.createProject(store, sam, { name: "Sam Other" }));

    // Rejects projectIds when role is "admin" or projectScope is "all"/omitted (never silently drops them).
    const specificRequiredError = 'invalid: Selected projects can only be specified when inviting a member with "specific" project access.';
    expect(
      await outcome(
        backend.run((store) =>
          organizations.inviteMember(store, dana, { organizationId, email: "riley@example.com", role: "member", projectScope: "all", projectIds: [projA] }, now),
        ),
      ),
    ).toBe(specificRequiredError);
    expect(
      await outcome(
        backend.run((store) =>
          organizations.inviteMember(store, dana, { organizationId, email: "riley@example.com", role: "admin", projectScope: "specific", projectIds: [projA] }, now),
        ),
      ),
    ).toBe(specificRequiredError);

    // Rejects deleted project or another org's project without creating any invite.
    expect(
      await outcome(
        backend.run((store) =>
          organizations.inviteMember(store, dana, { organizationId, email: "riley@example.com", role: "member", projectScope: "specific", projectIds: [projA, deletedProj] }, now),
        ),
      ),
    ).toBe("invalid: One or more selected projects do not belong to this organization.");
    expect(
      await outcome(
        backend.run((store) =>
          organizations.inviteMember(store, dana, { organizationId, email: "riley@example.com", role: "member", projectScope: "specific", projectIds: [otherOrgProj] }, now),
        ),
      ),
    ).toBe("invalid: One or more selected projects do not belong to this organization.");
    expect(await backend.run((store) => store.invites.findPending(organizationId, "riley@example.com"))).toBeNull();

    // Valid specific-scope org invite with projectIds inserts org invite + projectInvites atomically.
    const invited = await backend.run((store) =>
      organizations.inviteMember(store, dana, { organizationId, email: "riley@example.com", role: "member", projectScope: "specific", projectIds: [projA] }, now),
    );
    expect(invited).toEqual({ status: "invited", inviteId: expect.any(String) });
    const orgDetails = await backend.run((store) => organizations.getOrganization(store, dana, { organizationId }));
    expect(orgDetails.invites[0]?.projectScope).toBe("specific");

    await signIn(backend, riley);
    expect(await outcome(backend.run((store) => ops.getProject(store, riley, { projectId: projA })))).toBe("allowed");
    expect(await outcome(backend.run((store) => ops.getProject(store, riley, { projectId: projB })))).toBe(
      `forbidden: ${organizations.ORGANIZATION_ONLY}`,
    );

    // Revoking a specific-scope org invite ALSO deletes its pending projectInvites so the person does NOT join on sign-in.
    const revokedUser = reviewer("Casey");
    const toRevoke = await backend.run((store) =>
      organizations.inviteMember(store, dana, { organizationId, email: "casey@example.com", role: "member", projectScope: "specific", projectIds: [projA] }, now),
    );
    expect(toRevoke).toEqual({ status: "invited", inviteId: expect.any(String) });
    expect(await backend.run((store) => store.projectInvites.findPending(projA, "casey@example.com"))).not.toBeNull();
    await backend.run((store) => organizations.revokeInvite(store, dana, { inviteId: toRevoke.status === "invited" ? toRevoke.inviteId : "" }));
    expect(await backend.run((store) => store.projectInvites.findPending(projA, "casey@example.com"))).toBeNull();
    await signIn(backend, revokedUser);
    const caseyId = await idOf(backend, revokedUser);
    expect(await backend.run((store) => store.memberships.find(organizationId, caseyId))).toBeNull();
    expect(await outcome(backend.run((store) => ops.getProject(store, revokedUser, { projectId: projA })))).toBe(
      `forbidden: ${organizations.ORGANIZATION_ONLY}`,
    );

    // Role "admin" always normalizes projectScope to "all".
    const alex = reviewer("Alex");
    await backend.run((store) =>
      organizations.inviteMember(store, dana, { organizationId, email: "alex@example.com", role: "admin", projectScope: "specific" }, now),
    );
    await signIn(backend, alex);
    const alexId = await idOf(backend, alex);
    const alexMembership = await backend.run((store) => store.memberships.find(organizationId, alexId));
    expect(alexMembership?.role).toBe("admin");
    expect(alexMembership?.projectScope).toBe("all");
  });

  test(`${name}: removing an org member atomically deletes all their projectMemberships`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const now = Date.now();
    const projA = await backend.run((store) => ops.createProject(store, dana, { name: "Proj A", organizationId, reviewAccess: "invited" }));
    const projB = await backend.run((store) => ops.createProject(store, dana, { name: "Proj B", organizationId, reviewAccess: "invited" }));
    await backend.run((store) => organizations.addProjectMember(store, dana, { projectId: projA, userId: ids.pat }, now));
    await backend.run((store) => organizations.addProjectMember(store, dana, { projectId: projB, userId: ids.pat }, now));
    // Also plant a pending projectInvite for Pat's address to confirm removeMember cleans up pending project invites too.
    await backend.run((store) =>
      store.projectInvites.insert({ organizationId, projectId: projA, email: "pat@example.com", invitedBy: ids.dana, createdAt: now }),
    );
    expect((await backend.run((store) => store.projectMemberships.forUserInOrganization(ids.pat, organizationId, 10))).length).toBe(2);

    await backend.run((store) => organizations.removeMember(store, dana, { organizationId, userId: ids.pat }));
    expect(await backend.run((store) => store.memberships.find(organizationId, ids.pat))).toBeNull();
    expect(await backend.run((store) => store.projectMemberships.forUserInOrganization(ids.pat, organizationId, 10))).toEqual([]);
    expect(await backend.run((store) => store.projectInvites.findPending(projA, "pat@example.com"))).toBeNull();

    // Signing in after removal does NOT resurrect org membership from stale project invites.
    await signIn(backend, pat);
    expect(await backend.run((store) => store.memberships.find(organizationId, ids.pat))).toBeNull();

    // Re-inviting Pat as specific member later does NOT resurrect old project memberships.
    await backend.run((store) => organizations.inviteMember(store, dana, { organizationId, email: "pat@example.com", role: "member", projectScope: "specific" }, now));
    await signIn(backend, pat);
    expect(await outcome(backend.run((store) => ops.getProject(store, pat, { projectId: projA })))).toBe(`forbidden: ${organizations.INVITED_ONLY}`);
    expect(await outcome(backend.run((store) => ops.getProject(store, pat, { projectId: projB })))).toBe(`forbidden: ${organizations.INVITED_ONLY}`);
  });

  test(`${name}: soft-delete preserves projectMemberships on restore, and acceptInvites skips soft-deleted projects`, async () => {
    const backend = fresh();
    const { organizationId, ids } = await setupOrg(backend);
    const now = Date.now();
    const proj = await backend.run((store) => ops.createProject(store, dana, { name: "Restorable", organizationId, reviewAccess: "invited" }));
    await backend.run((store) => organizations.addProjectMember(store, dana, { projectId: proj, userId: ids.pat }, now));
    await backend.run((store) => organizations.inviteToProject(store, dana, { projectId: proj, email: "riley@example.com" }, now));

    // Soft-delete the project.
    await backend.run((store) => deleteProject(store, dana, { projectId: proj }, now));
    expect(await backend.run((store) => store.projectMemberships.find(proj, ids.pat))).not.toBeNull();
    // inProjectTeam returns false while deleted.
    expect(
      await backend.run(async (store) => organizations.inProjectTeam(store, (await store.projects.get(proj))!, ids.dana)),
    ).toBe(false);

    // Riley signs in while project is soft-deleted -> invite is skipped, NO org membership created.
    await signIn(backend, riley);
    const rileyId = await idOf(backend, riley);
    expect(await backend.run((store) => store.memberships.find(organizationId, rileyId))).toBeNull();

    // Restore project -> Pat's explicit membership still grants access, and Riley's next sign-in now accepts the invite!
    await backend.run((store) => restoreProject(store, dana, { projectId: proj }, now + PROJECT_RESTORE_WINDOW_MS - 1_000));
    expect(await outcome(backend.run((store) => ops.getProject(store, pat, { projectId: proj })))).toBe("allowed");
    await signIn(backend, riley);
    expect(await backend.run((store) => store.memberships.find(organizationId, rileyId))).not.toBeNull();
    expect(await outcome(backend.run((store) => ops.getProject(store, riley, { projectId: proj })))).toBe("allowed");
  });

  test(`${name}: admin lockout safety and organizations:memberProjects + projects:access views`, async () => {
    const backend = fresh();
    const { organizationId, seedProjectId, ids } = await setupOrg(backend);
    const now = Date.now();
    const invitedProj = await backend.run((store) => ops.createProject(store, dana, { name: "Invited Only", organizationId, reviewAccess: "invited" }));
    await backend.run((store) => organizations.addProjectMember(store, dana, { projectId: invitedProj, userId: ids.pat }, now));

    // Cannot switch ANY admin to "specific".
    expect(
      await outcome(backend.run((store) => organizations.setMemberProjectScope(store, dana, { organizationId, userId: ids.morgan, projectScope: "specific" }))),
    ).toBe("invalid: Organization admins always have access to all projects.");

    // Demoting Morgan (admin -> member) defaults projectScope to "all".
    await backend.run((store) => organizations.setMemberRole(store, dana, { organizationId, userId: ids.morgan, role: "member" }));
    const morganMembership = await backend.run((store) => store.memberships.find(organizationId, ids.morgan));
    expect(morganMembership?.role).toBe("member");
    expect(morganMembership?.projectScope).toBe("all");

    // Dana is now the LAST Org Admin: cannot be demoted, switched to "specific", or removed.
    expect(
      await outcome(backend.run((store) => organizations.setMemberRole(store, dana, { organizationId, userId: ids.dana, role: "member" }))),
    ).toContain("at least one admin");
    expect(
      await outcome(backend.run((store) => organizations.setMemberProjectScope(store, dana, { organizationId, userId: ids.dana, projectScope: "specific" }))),
    ).toBe("invalid: Organization admins always have access to all projects.");
    expect(
      await outcome(backend.run((store) => organizations.removeMember(store, dana, { organizationId, userId: ids.dana }))),
    ).toContain("at least one admin");

    // organizations:memberProjects (admin-only) accurately reports effective reasons.
    expect(
      await outcome(backend.run((store) => organizations.getMemberProjects(store, lee, { organizationId, userId: ids.pat }))),
    ).toContain("Only an organization's admins");

    const patView = await backend.run((store) => organizations.getMemberProjects(store, dana, { organizationId, userId: ids.pat }));
    expect(patView.role).toBe("member");
    expect(patView.projectScope).toBe("specific");
    expect(patView.projects).toEqual([
      { projectId: invitedProj, name: "Invited Only", reviewAccess: "invited", hasAccess: true, explicit: true, reason: "invited" },
      { projectId: seedProjectId, name: "Seed", reviewAccess: "organization", hasAccess: false, explicit: false, reason: "none" },
    ]);

    const leeView = await backend.run((store) => organizations.getMemberProjects(store, dana, { organizationId, userId: ids.lee }));
    expect(leeView.projects).toEqual([
      { projectId: invitedProj, name: "Invited Only", reviewAccess: "invited", hasAccess: false, explicit: false, reason: "none" },
      { projectId: seedProjectId, name: "Seed", reviewAccess: "organization", hasAccess: true, explicit: false, reason: "all-projects" },
    ]);

    const danaView = await backend.run((store) => organizations.getMemberProjects(store, dana, { organizationId, userId: ids.dana }));
    expect(danaView.projects.every((p) => p.hasAccess && p.reason === "admin")).toBe(true);

    // projects:access implicitSummary has exact non-overlapping counts (0 allProjectsMemberCount on "invited").
    const invitedDetails = await backend.run((store) => organizations.getProjectAccess(store, dana, { projectId: invitedProj }));
    expect(invitedDetails.explicitMembers.map((m) => [m.name, m.effectiveReason])).toEqual([
      ["Dana", "admin"],
      ["Pat", "invited"],
    ]);
    expect(invitedDetails.implicitSummary).toEqual({ adminCount: 0, allProjectsMemberCount: 0 });
    expect(invitedDetails.orgMembers.map((m) => [m.name, m.hasAccess])).toEqual([
      ["Lee", false],
      ["Morgan", false],
    ]);

    // On Seed ("organization"), Lee & Morgan have implicit all-projects access, Pat does not.
    const seedDetails = await backend.run((store) => organizations.getProjectAccess(store, dana, { projectId: seedProjectId }));
    expect(seedDetails.implicitSummary).toEqual({ adminCount: 0, allProjectsMemberCount: 2 });
    expect(seedDetails.orgMembers.map((m) => [m.name, m.hasAccess])).toEqual([
      ["Lee", true],
      ["Morgan", true],
      ["Pat", false],
    ]);

    // getOrganization reports admin-only projectCount and every member's projectScope; non-admins see only their own projectScope.
    const orgAdmin = await backend.run((store) => organizations.getOrganization(store, dana, { organizationId }));
    expect(orgAdmin.members.find((m) => m.userId === ids.pat)?.projectCount).toBe(1);
    expect(orgAdmin.members.find((m) => m.userId === ids.pat)?.projectScope).toBe("specific");
    expect(orgAdmin.members.find((m) => m.userId === ids.dana)?.projectCount).toBe(2);
    const orgMember = await backend.run((store) => organizations.getOrganization(store, lee, { organizationId }));
    expect(orgMember.members.every((m) => m.projectCount === undefined)).toBe(true);
    expect(orgMember.members.find((m) => m.userId === ids.lee)?.projectScope).toBe("all");
    expect(orgMember.members.filter((m) => m.userId !== ids.lee).every((m) => m.projectScope === undefined)).toBe(true);
  });
}
