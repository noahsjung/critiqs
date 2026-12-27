import { afterEach, expect, test } from "bun:test";
import { api, internal } from "../convex/_generated/api";
import { reviewer, setup } from "./harness";

const realFetch = globalThis.fetch;
const dana = reviewer("Dana");
const lee = reviewer("Lee");
const riley = reviewer("Riley");

afterEach(() => {
  globalThis.fetch = realFetch;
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
});

test("Convex project-level access functions, split control, member scope, and project invite emails work end-to-end", async () => {
  process.env.RESEND_API_KEY = "re_key";
  process.env.CRITIQS_EMAIL_FROM = "Critiqs <sign-in@example.com>";
  const sent: { to: string[]; subject: string; text: string; key: string | null }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith("https://api.resend.com/")) return realFetch(input as Request, init);
    const body = JSON.parse(await new Response(init?.body).text());
    sent.push({ to: body.to, subject: body.subject, text: body.text, key: new Headers(init?.headers).get("Idempotency-Key") });
    return Response.json({ id: "email" });
  }) as typeof fetch;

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

  // Invite Lee with projectScope: "specific" and projectIds: [projectA].
  expect(
    await danaClient.mutation(api.organizations.invite, {
      organizationId,
      email: "lee@example.com",
      role: "member",
      projectScope: "specific",
      projectIds: [projectA],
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
  expect(sent).toEqual([
    {
      to: ["riley@example.com"],
      subject: "Dana invited you to Alpha on Critiqs",
      text: expect.stringContaining("Alpha"),
      key: expect.stringMatching(/^critiqs-project-invite:/),
    },
  ]);
  expect(sent[0]!.text).toContain("https://alpha.example/app");
  expect(sent[0]!.text).not.toContain("Beta");

  // Pending project invite shows in projects:access and organizations:get; withdrawInvite works cleanly.
  const accessBefore = await danaClient.query(api.projects.access, { projectId: projectA });
  expect(accessBefore.pendingInvites).toHaveLength(1);
  const inviteId = accessBefore.pendingInvites[0]!._id;
  await danaClient.mutation(api.projects.withdrawInvite, { inviteId });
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
  const projectId = await danaClient.mutation(api.projects.create, { name: "Legacy Project", reviewAccess: "organization" });

  // Simulate a pre-existing project with no projectMemberships row for its creator.
  await t.run(async (ctx) => {
    const rows = await ctx.db
      .query("projectMemberships")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
    for (const row of rows) await ctx.db.delete(row._id);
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
  const access = () => creator.query(api.projects.get, { projectId }).then((project) => project.isOwner, () => false);
  const results: unknown[] = [await access()];
  for (let i = 0; i < 2; i++) results.push(await t.mutation(internal.projects.backfillCreatorMemberships, {}), await access());
  expect(results).toEqual([false, { added: 0 }, false, { added: 0 }, false]);
  await expect(creator.query(api.projects.get, { projectId })).rejects.toThrow("invited");
});
