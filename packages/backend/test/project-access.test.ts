import { afterEach, expect, test } from "bun:test";
import { api, internal } from "../convex/_generated/api";
import { convexStore } from "../convex/lib/store";
import { reviewer, setup } from "./harness";
import { mockResendFetch } from "./resend-harness";

let restoreResend: (() => void) | null = null;
const dana = reviewer("Dana");
const lee = reviewer("Lee");
const riley = reviewer("Riley");

afterEach(() => {
  restoreResend?.();
  restoreResend = null;
  delete process.env.RESEND_API_KEY;
  delete process.env.CRITIQS_EMAIL_FROM;
  delete process.env.CRITIQS_AUTH_ISSUER;
});

test("Convex /critiqs/config advertises projectAccess: true", async () => {
  process.env.CRITIQS_AUTH_ISSUER = "https://auth.example";
  const t = setup();
  const response = await t.fetch("/critiqs/config");
  expect(response.status).toBe(200);
  const config = await response.json();
  expect(config.reviewAccess).toBe(true);
  expect(config.projectAccess).toBe(true);
  expect(config.projectInviteResend).toBe(true);
});

test("Convex project-level access functions, split control, member scope, and project invite emails work end-to-end", async () => {
  const { sent, restore } = mockResendFetch();
  restoreResend = restore;
  const t = setup();
  const danaClient = t.withIdentity(dana);
  const leeClient = t.withIdentity(lee);
  const rileyClient = t.withIdentity(riley);

  const projectA = await danaClient.mutation(api.projects.create, {
    name: "Alpha",
    reviewUrl: "https://alpha.example/app",
    reviewAccess: "invited",
  });
  const [org] = await danaClient.query(api.organizations.mine, {});
  const organizationId = org!.id;
  const projectB = await danaClient.mutation(api.projects.create, {
    name: "Beta",
    organizationId,
    reviewAccess: "organization",
  });

  // Repeated IDs count as one selected project.
  expect(
    await danaClient.mutation(api.organizations.invite, {
      organizationId,
      email: "lee@example.com",
      role: "member",
      projectScope: "specific",
      projectIds: Array(101).fill(projectA),
    }),
  ).toEqual({ status: "invited", email: "pending" });
  await t.finishAllScheduledFunctions(() => undefined);

  await leeClient.mutation(api.users.sync, {});
  const orgDetails = await danaClient.query(api.organizations.get, { organizationId });
  const leeMember = orgDetails.members.find((m) => m.email === "lee@example.com")!;
  expect(leeMember.projectScope).toBe("specific");
  expect(leeMember.projectCount).toBe(1);

  // Lee can access Alpha, refused on Beta, and blocked from creating projects in org (Decision 1A).
  expect((await leeClient.query(api.projects.get, { projectId: projectA })).name).toBe("Alpha");
  await expect(leeClient.query(api.projects.get, { projectId: projectB })).rejects.toThrow("limited to members of its organization");
  await expect(leeClient.mutation(api.projects.create, { name: "Blocked", organizationId })).rejects.toThrow(
    "Members with specific project access cannot create new projects",
  );

  // Admin checks memberProjects and project access.
  const memberProjects = await danaClient.query(api.organizations.memberProjects, { organizationId, userId: leeMember.userId });
  expect(memberProjects.projects).toEqual([
    { projectId: projectA, name: "Alpha", reviewAccess: "invited", hasAccess: true, explicit: true, reason: "invited" },
    { projectId: projectB, name: "Beta", reviewAccess: "organization", hasAccess: false, explicit: false, reason: "none" },
  ]);

  // Admin invites external Riley to Alpha -> sends project-specific invite email.
  sent.length = 0;
  expect(await danaClient.mutation(api.projects.invite, { projectId: projectA, email: "riley@example.com" })).toEqual({
    status: "invited",
    email: "pending",
  });
  await t.finishAllScheduledFunctions(() => undefined);
  expect(sent.map(({ body, idempotencyKey }) => ({ to: body.to, subject: body.subject, text: body.text, key: idempotencyKey }))).toEqual([
    {
      to: ["riley@example.com"],
      subject: "Dana invited you to Alpha on Critiqs",
      text: expect.stringContaining("Alpha"),
      key: expect.stringMatching(/^critiqs-project-invite:/),
    },
  ]);
  expect(sent[0]!.body.text).toContain("https://alpha.example/app");
  expect(sent[0]!.body.text).not.toContain("Beta");

  // Pending project invite shows in projects:access and organizations:get; withdrawInvite works cleanly.
  const accessBefore = await danaClient.query(api.projects.access, { projectId: projectA });
  expect(accessBefore.pendingInvites).toHaveLength(1);
  const inviteId = accessBefore.pendingInvites[0]!._id;
  await danaClient.mutation(api.projects.withdrawInvite, { inviteId });
  await expect(danaClient.mutation(api.projects.resendInvite, { inviteId })).rejects.toThrow("already accepted or withdrawn");
  expect((await danaClient.query(api.projects.access, { projectId: projectA })).pendingInvites).toEqual([]);

  // Re-invite Riley and let Riley sign in -> joins as specific member with access to Alpha only.
  await danaClient.mutation(api.projects.invite, { projectId: projectA, email: "riley@example.com" });
  await t.finishAllScheduledFunctions(() => undefined);
  await rileyClient.mutation(api.users.sync, {});
  expect((await rileyClient.query(api.projects.get, { projectId: projectA })).name).toBe("Alpha");
  await expect(rileyClient.query(api.projects.get, { projectId: projectB })).rejects.toThrow("limited to members of its organization");

  // Admin adds/removes Lee on Beta and toggles scope to "all" -> Lee can now see Beta.
  expect(await danaClient.mutation(api.projects.addMember, { projectId: projectB, userId: leeMember.userId })).toEqual({ status: "added" });
  expect((await leeClient.query(api.projects.get, { projectId: projectB })).name).toBe("Beta");
  expect(await danaClient.mutation(api.projects.removeMember, { projectId: projectB, userId: leeMember.userId })).toEqual({ status: "removed" });
  await expect(leeClient.query(api.projects.get, { projectId: projectB })).rejects.toThrow("limited to members of its organization");

  await danaClient.mutation(api.organizations.setMemberProjectScope, { organizationId, userId: leeMember.userId, projectScope: "all" });
  expect((await leeClient.query(api.projects.get, { projectId: projectB })).name).toBe("Beta");
});

test("Convex projects:backfillCreatorMemberships idempotently backfills missing creator rows", async () => {
  const t = setup();
  const danaClient = t.withIdentity(dana);
  const seed = await danaClient.mutation(api.projects.create, { name: "Seed" });
  const projectId = await t.run(async (ctx) => {
    const { createdBy, organizationId } = (await ctx.db.get(seed))!;
    return ctx.db.insert("projects", { name: "Legacy Project", tags: [], createdBy, organizationId, createdAt: 1 });
  });

  expect(await t.mutation(internal.projects.backfillCreatorMemberships, {})).toEqual({ added: 1 });
  expect(await t.mutation(internal.projects.backfillCreatorMemberships, {})).toEqual({ added: 0 });
  const rowsAfter = await t.run(async (ctx) =>
    ctx.db
      .query("projectMemberships")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect(),
  );
  expect(rowsAfter).toHaveLength(1);
});

test("Convex creator backfill never reinstates an explicitly revoked non-admin creator", async () => {
  const t = setup({ limits: true });
  const admin = t.withIdentity(dana);
  const creator = t.withIdentity(lee);
  await admin.mutation(api.projects.create, { name: "Seed" });
  const organizationId = (await admin.query(api.organizations.mine, {}))[0]!.id;
  await admin.mutation(api.organizations.invite, { organizationId, email: "lee@example.com", role: "member" });
  await creator.mutation(api.users.sync, {});
  const projectId = await creator.mutation(api.projects.create, { name: "Vault", organizationId, reviewAccess: "invited" });
  const userId = (await admin.query(api.organizations.get, { organizationId })).members.find((m) => m.email === "lee@example.com")!.userId;
  expect((await creator.query(api.projects.get, { projectId })).isOwner).toBe(true);
  await admin.mutation(api.projects.removeMember, { projectId, userId });
  const denied = () => expect(creator.query(api.projects.get, { projectId })).rejects.toThrow("limited to people invited");
  await denied();
  for (let i = 0; i < 2; i++) {
    expect(await t.mutation(internal.projects.backfillCreatorMemberships, {})).toEqual({ added: 0 });
    await denied();
  }
});

test("Convex admin project totals stay within a read budget as grants multiply", async () => {
  const t = setup({ limits: { documentsRead: 100 } });
  const admin = t.withIdentity(dana);
  const seed = await admin.mutation(api.projects.create, { name: "Seed" });
  const { organizationId, createdBy } = await t.run(async (ctx) => (await ctx.db.get(seed))!);
  const org = organizationId!;
  const users = await t.run(async (ctx) => {
    const ids = [];
    for (let i = 0; i < 12; i++) {
      const name = `Member${i}`;
      const userId = await ctx.db.insert("users", { name, tokenIdentifier: name, email: `member${i}@example.com`, imageUrl: null });
      await ctx.db.insert("memberships", { organizationId: org, userId, role: "member", createdAt: i });
      ids.push(userId);
    }
    return ids;
  });
  const projects = [];
  for (let i = 0; i < 12; i++) {
    projects.push(await t.run(async (ctx) => {
      const projectId = await ctx.db.insert("projects", { organizationId: org, createdBy, name: `Project ${i}`, createdAt: i, tags: [] });
      for (const userId of users) {
        await convexStore(ctx).projectMemberships.insert({ organizationId: org, userId, projectId, addedBy: createdBy, createdAt: i });
      }
      return projectId;
    }));
  }
  const count = async () => (await admin.query(api.organizations.get, { organizationId: org })).members.find((m) => m.userId === users[0])!.projectCount;
  expect(await count()).toBe(12);
  await admin.mutation(api.projects.removeMember, { projectId: projects[0]!, userId: users[0]! });
  expect(await count()).toBe(11);
  const other = projects[1]!;
  await admin.mutation(api.projects.remove, { projectId: other });
  expect(await count()).toBe(10);
  await admin.mutation(api.projects.restore, { projectId: other });
  expect(await count()).toBe(11);
});

test("Convex organization removal with 501 projects does not read the other grantees", async () => {
  // A smaller read budget exercises crowded projects without seeding 250,500 rows in every run.
  const t = setup({ limits: { bytesRead: 800 * 1024 } });
  const admin = t.withIdentity(dana);
  const member = t.withIdentity(lee);
  const seed = await admin.mutation(api.projects.create, { name: "Seed" });
  const { organizationId, createdBy } = await t.run(async (ctx) => (await ctx.db.get(seed))!);
  const org = organizationId!;
  await member.mutation(api.users.sync, {});
  const users = await t.run(async (ctx) => {
    const ids = [(await ctx.db.query("users").withIndex("by_token", (q) => q.eq("tokenIdentifier", lee.tokenIdentifier)).unique())!._id];
    for (let i = 1; i < 20; i++) {
      const name = `Other${i}`;
      ids.push(await ctx.db.insert("users", { name, tokenIdentifier: name, email: `other${i}@example.com`, imageUrl: null }));
    }
    for (const userId of ids) await ctx.db.insert("memberships", { organizationId: org, userId, role: "member", projectScope: "specific", createdAt: 1 });
    return ids;
  });
  const create = (i: number) => t.run(async (ctx) => {
    const projectId = await ctx.db.insert("projects", {
      organizationId: org, createdBy, name: `Vault ${i}`, reviewAccess: "invited", createdAt: i, tags: [],
    });
    const store = convexStore(ctx);
    for (const userId of users) await store.projectMemberships.insert({ organizationId: org, projectId, userId, addedBy: createdBy, createdAt: i });
    return projectId;
  });
  const projectId = await create(0);
  for (let i = 1; i <= 500; i++) await create(i);
  expect((await member.query(api.projects.get, { projectId })).name).toBe("Vault 0");
  await admin.mutation(api.organizations.removeMember, { organizationId: org, userId: users[0]! });
  await member.mutation(api.users.sync, {});
  await expect(member.query(api.projects.get, { projectId })).rejects.toThrow("limited to people invited");
  const people = (await admin.query(api.organizations.get, { organizationId: org })).members;
  expect(people.some((person) => person.userId === users[0])).toBe(false);
  expect(people.find((person) => person.userId === users[1])?.projectCount).toBe(501);
}, 60_000);

test("Convex: a legacy invite expires before sign-in, and only an admin can renew it and queue fresh mail", async () => {
  const { sent, restore } = mockResendFetch();
  restoreResend = restore;
  const t = setup({ limits: true });
  const admin = t.withIdentity(dana);
  const guest = t.withIdentity(riley);
  const projectId = await admin.mutation(api.projects.create, { name: "Vault", reviewAccess: "invited", reviewUrl: "https://vault.example/private" });
  const { organizationId, createdBy } = await t.run(async (ctx) => (await ctx.db.get(projectId))!);
  const createdAt = Date.now() - 604800000;
  const inviteId = await t.run((ctx) => ctx.db.insert("projectInvites", {
    organizationId: organizationId!, projectId, invitedBy: createdBy, email: "riley@example.com", createdAt,
  }));
  const list = async () => (await admin.query(api.projects.access, { projectId })).pendingInvites;
  expect((await list())[0]?.expiresAt).toBe(createdAt + 604800000);
  await guest.mutation(api.users.sync, {});
  await expect(guest.query(api.projects.get, { projectId })).rejects.toThrow("limited to people invited");
  await expect(guest.mutation(api.projects.resendInvite, { inviteId })).rejects.toThrow("already accepted or withdrawn");
  expect(await t.mutation(internal.projects.claimProjectInviteEmail, { inviteId })).toBeNull();
  const before = Date.now();
  for (let i = 0; i < 6; i++) {
    expect(await admin.mutation(api.projects.resendInvite, { inviteId })).toEqual({ status: "invited", email: "pending" });
    await t.finishAllScheduledFunctions(() => undefined);
  }
  const [renewed] = await list();
  expect(renewed).toMatchObject({ _id: inviteId, createdAt, invitedBy: "Dana" });
  expect(renewed!.expiresAt!).toBeGreaterThanOrEqual(before + 604800000);
  expect(sent).toHaveLength(5);
  expect(new Set(sent.map((m) => m.idempotencyKey)).size).toBe(5);
  expect(sent[0]!.body.text).toContain("https://vault.example/private");
  await guest.mutation(api.users.sync, {});
  expect((await guest.query(api.projects.get, { projectId })).name).toBe("Vault");
  await expect(admin.mutation(api.projects.resendInvite, { inviteId })).rejects.toThrow("already accepted or withdrawn");
});

test("Convex: expired rows cannot crowd a still-valid legacy invite out of either list or the acceptance batch", async () => {
  const t = setup({ limits: true });
  const admin = t.withIdentity(dana);
  const projectId = await admin.mutation(api.projects.create, { name: "Vault", reviewAccess: "invited" });
  const { organizationId, createdBy } = await t.run(async (ctx) => (await ctx.db.get(projectId))!);
  const now = Date.now();
  const email = "riley@example.com";
  const inviteId = await t.run(async (ctx) => {
    const common = { organizationId: organizationId!, projectId, invitedBy: createdBy };
    for (let i = 0; i < 201; i++) {
      await ctx.db.insert("projectInvites", { ...common, createdAt: now - 604800000, expiresAt: now, email: `old${i}@example.com` });
    }
    return ctx.db.insert("projectInvites", { ...common, email, createdAt: now });
  });
  expect((await admin.query(api.projects.access, { projectId })).pendingInvites[0]?._id).toBe(inviteId);
  expect((await admin.query(api.organizations.get, { organizationId: organizationId! })).projectInvites?.[0]?._id).toBe(inviteId);
  const guest = t.withIdentity(riley);
  await guest.mutation(api.users.sync, {});
  expect((await guest.query(api.projects.get, { projectId })).name).toBe("Vault");
});
