import { afterEach, expect, spyOn, test } from "bun:test";
import { GATHER_MS, GROUPING_LEASE_MS, LEASE_MS } from "@critiqs/server";
import { convexTest } from "convex-test";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import crons from "../convex/crons";
import schema from "../convex/schema";
import { anchor, reviewer, setup } from "./harness";

const convexDir = new URL("../convex/", import.meta.url).pathname;
const modules = Object.fromEntries(
  Array.from(new Bun.Glob("**/*.{ts,js}").scanSync(convexDir))
    .filter((file) => !file.endsWith(".d.ts"))
    .map((file) => [`../convex/${file}`, () => import(`${convexDir}${file}`)]),
);

const realNow = Date.now;
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.RESEND_API_KEY;
  delete process.env.CRITIQS_EMAIL_FROM;
  delete process.env.CONVEX_SITE_URL;
  delete process.env.CRITIQS_AI_PROVIDER;
  delete process.env.CRITIQS_AI_MODEL;
  delete process.env.CRITIQS_AI_API_KEY;
});

/** Runs `dispatch:run`, records every scheduled function name, and cancels pending jobs so tests stay deterministic. */
async function dispatchAndInspect(t: ReturnType<typeof setup>): Promise<string[]> {
  await t.mutation(internal.dispatch.run, {});
  const names = await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    for (const job of jobs) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
    return jobs.map((job) => job.name).sort();
  });
  await t.finishInProgressScheduledFunctions();
  return names;
}

/** Inserts minimal valid parent rows (organization, user, project, thread, message, webhook) without invoking actions. */
async function seedParents(t: ReturnType<typeof setup>, now: number) {
  return await t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {
      tokenIdentifier: "https://auth.example|dana",
      name: "Dana",
      email: "dana@example.com",
      imageUrl: null,
    });
    const organizationId = await ctx.db.insert("organizations", {
      name: "Dana's organization",
      plan: "plus",
      createdBy: userId,
      createdAt: now,
    });
    const projectId = await ctx.db.insert("projects", {
      name: "Pilot",
      tags: [],
      organizationId,
      reviewAccess: "anyone",
      createdBy: userId,
      createdAt: now,
    });
    const threadId = await ctx.db.insert("threads", {
      projectId,
      status: "open",
      anchor,
      tags: [],
      capture: { status: "failed", failureReason: "Blocked" },
      createdBy: userId,
      createdAt: now,
      lastMessageAt: now,
      messageCount: 1,
    });
    const messageId = await ctx.db.insert("messages", {
      threadId,
      projectId,
      authorId: userId,
      body: "Look",
      createdAt: now,
      editedAt: null,
      revision: null,
    });
    const webhookId = await ctx.db.insert("webhooks", {
      projectId,
      name: "Agent hook",
      url: "https://hook.example.com/events",
      secretId: "sec_1",
      secret: { ciphertext: "ct", iv: "iv", hint: "whsec_...1234" },
      secretRotatedAt: now,
      enabled: true,
      triggers: { mode: "all", commentCreated: true, replyCreated: true, anyAgent: false, agentHandles: [], tags: [] },
      createdBy: userId,
      createdAt: now,
      updatedAt: now,
    });
    return { userId, organizationId, projectId, threadId, messageId, webhookId };
  });
}

test("crons.ts schedules dispatch:run every minute instead of the background workers, leaving clean-up intact", () => {
  const entries = Object.values(crons.crons as Record<string, { name: string; schedule: { type: string; minutes?: number } }>);
  const minuteNames = entries
    .filter((entry) => entry.schedule.type === "interval" && entry.schedule.minutes === 1)
    .map((entry) => entry.name)
    .sort();
  expect(minuteNames).toEqual(["dispatch:run"]);

  const allNames = entries.map((entry) => entry.name);
  expect(allNames).not.toContain("notificationEmails:deliver");
  expect(allNames).not.toContain("notificationEmails:deliverPlanAlerts");
  expect(allNames).not.toContain("ai:groupTags");
  expect(allNames).not.toContain("webhookDelivery:deliver");
  expect(allNames).not.toContain("billing:reportUsage");
  expect(allNames).toContain("billing:reconcile");
  expect(allNames).toContain("billing:cleanUp");
  expect(allNames).toContain("notifications:cleanUp");
  expect(allNames).toContain("captures:cleanUp");
  expect(allNames).toContain("uploads:cleanUp");
  expect(allNames).toContain("grouping:cleanUpRateLimits");
  expect(allNames).toContain("webhooks:cleanUp");
});

test("idle deployment (empty and populated-but-idle) schedules nothing and reads zero documents", async () => {
  // Strictly enforce 0 documents read and 0 bytes read in every transaction.
  const empty = convexTest({ schema, modules, transactionLimits: { documentsRead: 0, bytesRead: 0 } });
  expect(await dispatchAndInspect(empty)).toEqual([]);

  const populated = convexTest({ schema, modules, transactionLimits: { documentsRead: 0, bytesRead: 0 } });
  const now = realNow();
  const future = now + 10 * 60_000;
  // Inserts write documents without reading any, so transactionLimits stays strict.
  const { userId, organizationId, projectId, threadId, messageId, webhookId } = await seedParents(populated, now);
  await populated.run(async (ctx) => {
    for (const status of ["sent", "skipped", "failed"] as const) {
      await ctx.db.insert("deliveries", {
        recipientId: userId,
        projectId,
        threadId,
        status,
        attempts: 1,
        dueAt: now - 60_000,
        createdAt: now - 60_000,
        finishedAt: now - 1_000,
      });
      await ctx.db.insert("planAlerts", {
        organizationId,
        kind: "included",
        month: "2026-12",
        plan: "plus",
        planLabel: "Plus",
        included: 2_000,
        status,
        attempts: 1,
        dueAt: now - 60_000,
        createdAt: now - 60_000,
        finishedAt: now - 1_000,
      });
    }
    await ctx.db.insert("deliveries", {
      recipientId: userId,
      projectId,
      threadId,
      status: "pending",
      attempts: 0,
      dueAt: future,
      createdAt: now,
    });
    await ctx.db.insert("deliveries", {
      recipientId: userId,
      projectId,
      threadId,
      status: "sending",
      attempts: 1,
      dueAt: now - 60_000,
      claimToken: "active",
      leaseUntil: future,
      createdAt: now - 60_000,
    });
    await ctx.db.insert("planAlerts", {
      organizationId,
      kind: "paused",
      month: "2026-12",
      plan: "plus",
      planLabel: "Plus",
      included: 2_000,
      status: "pending",
      attempts: 0,
      dueAt: future,
      createdAt: now,
    });
    await ctx.db.insert("planAlerts", {
      organizationId,
      kind: "included",
      month: "2026-11",
      plan: "plus",
      planLabel: "Plus",
      included: 2_000,
      status: "sending",
      attempts: 1,
      dueAt: now - 60_000,
      claimToken: "active",
      leaseUntil: future,
      createdAt: now - 60_000,
    });
    for (const grouping of ["starter", "ai", "human", "none"] as const) {
      await ctx.db.insert("projectTags", {
        projectId,
        key: `tag-${grouping}`,
        label: `tag-${grouping}`,
        firstUsedAt: now,
        lastUsedAt: now,
        groupIds: [],
        grouping,
        epoch: 1,
        attempts: 0,
        nextAttemptAt: 0,
      });
    }
    await ctx.db.insert("projectTags", {
      projectId,
      key: "tag-future",
      label: "tag-future",
      firstUsedAt: now,
      lastUsedAt: now,
      groupIds: [],
      grouping: "pending",
      epoch: 1,
      attempts: 0,
      nextAttemptAt: future,
    });
    for (const status of ["delivered", "failed"] as const) {
      await ctx.db.insert("webhookDeliveries", {
        projectId,
        webhookId,
        event: "comment.created",
        threadId,
        messageId,
        status,
        attempts: 1,
        maxAttempts: 6,
        dueAt: now - 60_000,
        payloadJson: "{}",
        createdAt: now - 60_000,
        finishedAt: now - 1_000,
      });
    }
    await ctx.db.insert("webhookDeliveries", {
      projectId,
      webhookId,
      event: "comment.created",
      threadId,
      messageId,
      status: "pending",
      attempts: 0,
      maxAttempts: 6,
      dueAt: future,
      payloadJson: "{}",
      createdAt: now,
    });
    await ctx.db.insert("webhookDeliveries", {
      projectId,
      webhookId,
      event: "comment.created",
      threadId,
      messageId,
      status: "sending",
      attempts: 1,
      maxAttempts: 6,
      dueAt: now - 60_000,
      claimToken: "active",
      leaseUntil: future,
      payloadJson: "{}",
      createdAt: now - 60_000,
    });
  });

  // Still reads 0 documents and schedules 0 actions.
  expect(await dispatchAndInspect(populated)).toEqual([]);
});

test("one due row in each queue schedules only its own target action", async () => {
  const now = realNow();

  // 1. replyEmailJobs -> notificationEmails:deliver
  {
    const t = setup();
    const { userId, projectId, threadId, messageId } = await seedParents(t, now);
    await t.run((ctx) =>
      ctx.db.insert("replyEmailJobs", {
        projectId,
        threadId,
        messageId,
        authorId: userId,
        createdAt: now,
        position: 2,
        stage: "notify",
        cursor: null,
      }),
    );
    expect(await dispatchAndInspect(t)).toEqual(["notificationEmails:deliver"]);
  }

  // 2. deliveries -> notificationEmails:deliver
  {
    const t = setup();
    const { userId, projectId, threadId } = await seedParents(t, now);
    await t.run((ctx) =>
      ctx.db.insert("deliveries", {
        recipientId: userId,
        projectId,
        threadId,
        status: "pending",
        attempts: 0,
        dueAt: now - 1_000,
        createdAt: now - 60_000,
      }),
    );
    expect(await dispatchAndInspect(t)).toEqual(["notificationEmails:deliver"]);
  }

  // 3. replyEmailJobs + due delivery together schedule notificationEmails:deliver only once
  {
    const t = setup();
    const { userId, projectId, threadId, messageId } = await seedParents(t, now);
    await t.run(async (ctx) => {
      await ctx.db.insert("replyEmailJobs", {
        projectId,
        threadId,
        messageId,
        authorId: userId,
        createdAt: now,
        position: 2,
        stage: "notify",
        cursor: null,
      });
      await ctx.db.insert("deliveries", {
        recipientId: userId,
        projectId,
        threadId,
        status: "pending",
        attempts: 0,
        dueAt: now - 1_000,
        createdAt: now - 60_000,
      });
    });
    expect(await dispatchAndInspect(t)).toEqual(["notificationEmails:deliver"]);
  }

  // 4. planAlerts -> notificationEmails:deliverPlanAlerts
  {
    const t = setup();
    const { organizationId } = await seedParents(t, now);
    await t.run((ctx) =>
      ctx.db.insert("planAlerts", {
        organizationId,
        kind: "included",
        month: "2026-12",
        plan: "plus",
        planLabel: "Plus",
        included: 2_000,
        status: "pending",
        attempts: 0,
        dueAt: now - 1_000,
        createdAt: now - 1_000,
      }),
    );
    expect(await dispatchAndInspect(t)).toEqual(["notificationEmails:deliverPlanAlerts"]);
  }

  // 5. projectTags -> ai:groupTags
  {
    const t = setup();
    const { projectId } = await seedParents(t, now);
    await t.run((ctx) =>
      ctx.db.insert("projectTags", {
        projectId,
        key: "layout",
        label: "layout",
        firstUsedAt: now,
        lastUsedAt: now,
        groupIds: [],
        grouping: "pending",
        epoch: 1,
        attempts: 0,
        nextAttemptAt: now - 1_000,
      }),
    );
    expect(await dispatchAndInspect(t)).toEqual(["ai:groupTags"]);
  }

  // 6. webhookDeliveries -> webhookDelivery:deliver
  {
    const t = setup();
    const { projectId, threadId, messageId, webhookId } = await seedParents(t, now);
    await t.run((ctx) =>
      ctx.db.insert("webhookDeliveries", {
        projectId,
        webhookId,
        event: "comment.created",
        threadId,
        messageId,
        status: "pending",
        attempts: 0,
        maxAttempts: 6,
        dueAt: now - 1_000,
        payloadJson: "{}",
        createdAt: now - 1_000,
      }),
    );
    expect(await dispatchAndInspect(t)).toEqual(["webhookDelivery:deliver"]);
  }
});

test("an expired lease in each leased queue schedules only its own action and is reclaimed", async () => {
  const now = realNow();

  // 1. deliveries expired lease
  {
    const t = setup();
    const { userId, projectId, threadId } = await seedParents(t, now);
    const id = await t.run((ctx) =>
      ctx.db.insert("deliveries", {
        recipientId: userId,
        projectId,
        threadId,
        status: "sending",
        attempts: 1,
        dueAt: now - 10 * 60_000,
        claimToken: "crashed-worker",
        leaseUntil: now - 1_000,
        createdAt: now - 10 * 60_000,
      }),
    );
    expect(await dispatchAndInspect(t)).toEqual(["notificationEmails:deliver"]);
    const reclaimed = await t.mutation(internal.notifications.claim, { claimToken: "recovery", limit: 5 });
    expect(reclaimed).toEqual([id]);
  }

  // 2. planAlerts expired lease
  {
    const t = setup();
    const { organizationId } = await seedParents(t, now);
    const id = await t.run((ctx) =>
      ctx.db.insert("planAlerts", {
        organizationId,
        kind: "paused",
        month: "2026-12",
        plan: "plus",
        planLabel: "Plus",
        included: 2_000,
        status: "sending",
        attempts: 1,
        dueAt: now - 10 * 60_000,
        claimToken: "crashed-worker",
        leaseUntil: now - 1_000,
        createdAt: now - 10 * 60_000,
      }),
    );
    expect(await dispatchAndInspect(t)).toEqual(["notificationEmails:deliverPlanAlerts"]);
    const reclaimed = await t.mutation(internal.planAlerts.claim, { claimToken: "recovery", limit: 5 });
    expect(reclaimed).toEqual([id]);
  }

  // 3. webhookDeliveries expired lease
  {
    const t = setup();
    const { projectId, threadId, messageId, webhookId } = await seedParents(t, now);
    const id = await t.run((ctx) =>
      ctx.db.insert("webhookDeliveries", {
        projectId,
        webhookId,
        event: "comment.created",
        threadId,
        messageId,
        status: "sending",
        attempts: 1,
        maxAttempts: 6,
        dueAt: now - 10 * 60_000,
        claimToken: "crashed-worker",
        leaseUntil: now - 1_000,
        payloadJson: "{}",
        createdAt: now - 10 * 60_000,
      }),
    );
    expect(await dispatchAndInspect(t)).toEqual(["webhookDelivery:deliver"]);
    const reclaimed = await t.mutation(internal.webhooks.claim, { claimToken: "recovery", limit: 5 });
    expect(reclaimed).toEqual([id]);
  }

  // 4. projectTags expired claimGrouping lease
  {
    process.env.CRITIQS_AI_PROVIDER = "openai";
    process.env.CRITIQS_AI_MODEL = "gpt-5-mini";
    process.env.CRITIQS_AI_API_KEY = "sk-test";
    const t = setup();
    const { projectId } = await seedParents(t, now);
    await t.run((ctx) =>
      ctx.db.insert("projectTags", {
        projectId,
        key: "spacing",
        label: "spacing",
        firstUsedAt: now,
        lastUsedAt: now,
        groupIds: [],
        grouping: "pending",
        epoch: 1,
        attempts: 0,
        nextAttemptAt: now - 1_000,
      }),
    );
    const firstClaim = await t.mutation(internal.grouping.claim, { claimToken: "crashed-worker" });
    expect(firstClaim).not.toBeNull();
    // While the 3-minute lease is active, dispatch schedules nothing.
    expect(await dispatchAndInspect(t)).toEqual([]);

    // Once the lease expires, dispatch schedules ai:groupTags and grouping.claim reclaims the tag.
    const clock = spyOn(Date, "now").mockImplementation(() => realNow() + GROUPING_LEASE_MS + 1_000);
    try {
      expect(await dispatchAndInspect(t)).toEqual(["ai:groupTags"]);
      const secondClaim = await t.mutation(internal.grouping.claim, { claimToken: "recovery" });
      expect(secondClaim?.claimToken).toBe("recovery");
      expect(secondClaim?.tags.map((tag) => tag.key)).toEqual(["spacing"]);
    } finally {
      clock.mockRestore();
    }
  }
});

test("dispatch schedules and delivers a real due mention email end to end", async () => {
  process.env.RESEND_API_KEY = "re_key";
  process.env.CRITIQS_EMAIL_FROM = "Critiqs <mentions@example.com>";
  process.env.CONVEX_SITE_URL = "https://backend.example.site";

  const sent: { body: { to: string[]; subject: string } }[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).startsWith("https://api.resend.com/")) {
      sent.push({ body: JSON.parse(await new Response(init?.body).text()) });
      return Response.json({ id: "email" });
    }
    return realFetch(input as Request, init);
  }) as typeof fetch;

  const t = setup();
  const dana = t.withIdentity(reviewer("Dana"));
  const lee = t.withIdentity(reviewer("Lee"));
  const projectId = await dana.mutation(api.projects.create, { name: "Pilot review", reviewUrl: "https://proto.example/", reviewAccess: "anyone" });
  await lee.mutation(api.threads.create, { projectId, anchor, body: "Hi", tags: [], capture: { status: "failed", failureReason: "Blocked" } });
  const [leeId] = (await dana.query(api.projects.participants, { projectId, query: "lee" })).map((person) => person._id);
  await dana.mutation(api.threads.create, {
    projectId,
    anchor,
    body: "@Lee please check",
    tags: [],
    capture: { status: "failed", failureReason: "Blocked" },
    mentions: [{ userId: leeId as Id<"users">, label: "Lee" }],
  });

  // Before the gathering pause ends, dispatch schedules nothing.
  expect(await dispatchAndInspect(t)).toEqual([]);
  expect(sent).toHaveLength(0);

  // After GATHER_MS, dispatch schedules notificationEmails:deliver and Resend sends the email.
  const clock = spyOn(Date, "now").mockImplementation(() => realNow() + GATHER_MS + 60_000);
  try {
    await t.mutation(internal.dispatch.run, {});
    await t.finishAllScheduledFunctions(() => {});
  } finally {
    clock.mockRestore();
  }

  expect(sent).toHaveLength(1);
  expect(sent[0]!.body).toMatchObject({
    to: ["lee@example.com"],
    subject: "Dana mentioned you: “@Lee please check” · Pilot review",
  });
  const [delivery] = await t.run((ctx) => ctx.db.query("deliveries").collect());
  expect(delivery).toMatchObject({ status: "sent" });
});

/** Mocks the clock and Resend: each request takes `seconds`, with `dispatch` checking at every minute that passes, and then answers with `answer`. */
function slowMail(t: ReturnType<typeof setup>, seconds: number, answer: () => Response) {
  process.env.RESEND_API_KEY = "re_key";
  process.env.CRITIQS_EMAIL_FROM = "Critiqs <mentions@example.com>";
  process.env.CONVEX_SITE_URL = "https://backend.example.site";
  const mail = { to: [] as string[], elapsed: 0, checks: 0, pass: async (ms: number) => {} };
  const clock = spyOn(Date, "now").mockImplementation(() => realNow() + mail.elapsed);
  mail.pass = async (ms) => {
    mail.elapsed += ms;
    for (; mail.checks < Math.floor(mail.elapsed / 60_000); mail.checks++) {
      await t.mutation(internal.dispatch.run, {});
      // Lets a worker the check started claim what it can before this request ends.
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).startsWith("https://api.resend.com/")) return realFetch(input as Request, init);
    mail.to.push(JSON.parse(await new Response(init?.body).text()).to[0]);
    await mail.pass(seconds * 1_000);
    return answer();
  }) as typeof fetch;
  return { mail, [Symbol.dispose]: () => clock.mockRestore() };
}

const five = ["ana", "bo", "cy", "di", "ed"].map((name) => `${name}@example.com`);

/** Five mention emails due now, one for each of `five`. */
async function fiveMentions(t: ReturnType<typeof setup>) {
  const dana = t.withIdentity(reviewer("Dana"));
  const projectId = await dana.mutation(api.projects.create, { name: "Pilot", reviewUrl: "https://proto.example/", reviewAccess: "anyone" });
  const thread = { projectId, anchor, tags: [], capture: { status: "failed" as const, failureReason: "Blocked" } };
  const mentions = [];
  for (const name of ["Ana", "Bo", "Cy", "Di", "Ed"]) {
    await t.withIdentity(reviewer(name)).mutation(api.threads.create, { ...thread, body: "Hi" });
    const [person] = await dana.query(api.projects.participants, { projectId, query: name.toLowerCase() });
    mentions.push({ userId: person!._id as Id<"users">, label: name });
  }
  await dana.mutation(api.threads.create, { ...thread, body: "@Ana @Bo @Cy @Di @Ed please check", mentions });
}

const startedRuns = (t: ReturnType<typeof setup>) =>
  t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((job) => job.name));

test("a mail service slow enough to outlast the lease gets each mention email once, from one worker", async () => {
  const t = setup();
  await fiveMentions(t);
  using slow = slowMail(t, 40, () => Response.json({ id: "email" }));
  await slow.mail.pass(GATHER_MS);
  await t.finishAllScheduledFunctions(() => {});

  expect(slow.mail.elapsed - GATHER_MS).toBeGreaterThan(LEASE_MS);
  expect(slow.mail.to.sort()).toEqual(five);
  expect(await startedRuns(t)).toEqual(["notificationEmails:deliver"]);
  const deliveries = await t.run((ctx) => ctx.db.query("deliveries").collect());
  expect(deliveries.map(({ status, attempts }) => ({ status, attempts }))).toEqual(five.map(() => ({ status: "sent", attempts: 1 })));
});

test("a mail service that hangs costs each mention email one attempt a run, and its pause before the retry is kept", async () => {
  const t = setup();
  await fiveMentions(t);
  using slow = slowMail(t, 45, () => new Response(null, { status: 503 }));
  await slow.mail.pass(GATHER_MS);
  await t.finishAllScheduledFunctions(() => {});

  expect(slow.mail.to.sort()).toEqual(five);
  const deliveries = await t.run((ctx) => ctx.db.query("deliveries").collect());
  expect(deliveries.map(({ status, attempts, reason }) => ({ status, attempts, reason }))).toEqual(
    five.map(() => ({ status: "pending", attempts: 1, reason: "The email service refused the message (503)." })),
  );
  expect(deliveries.every((delivery) => delivery.dueAt > Date.now())).toBe(true);

  // Once the pause ends, the next check starts the next run.
  await slow.mail.pass(2 * 60_000);
  await t.finishAllScheduledFunctions(() => {});
  expect(slow.mail.to).toHaveLength(10);
  expect((await t.run((ctx) => ctx.db.query("deliveries").collect())).map((delivery) => delivery.attempts)).toEqual([2, 2, 2, 2, 2]);
});

test("a mail service slow enough to outlast the lease gets each plan alert once, from one worker", async () => {
  const t = setup();
  const now = realNow();
  const { userId, organizationId } = await seedParents(t, now);
  await t.run(async (ctx) => {
    await ctx.db.insert("memberships", { organizationId, userId, role: "admin", createdAt: now });
    for (const month of ["2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]) {
      await ctx.db.insert("planAlerts", {
        organizationId,
        kind: "included",
        month,
        plan: "plus",
        planLabel: "Plus",
        included: 2_000,
        status: "pending",
        attempts: 0,
        dueAt: now,
        createdAt: now,
      });
    }
  });
  using slow = slowMail(t, 40, () => Response.json({ id: "email" }));
  await slow.mail.pass(60_000);
  await t.finishAllScheduledFunctions(() => {});

  expect(slow.mail.elapsed - 60_000).toBeGreaterThan(LEASE_MS);
  expect(slow.mail.to).toHaveLength(5);
  expect(await startedRuns(t)).toEqual(["notificationEmails:deliverPlanAlerts"]);
  const alerts = await t.run((ctx) => ctx.db.query("planAlerts").collect());
  expect(alerts.map(({ status, attempts }) => ({ status, attempts }))).toEqual(alerts.map(() => ({ status: "sent", attempts: 1 })));
});

test("a worker that dies partway holds nothing up: the first check after its lease starts another", async () => {
  const t = setup();
  await fiveMentions(t);
  let dies = true;
  // An answer the worker can't read stops the whole run, as a crash does, with its results unrecorded.
  using slow = slowMail(t, 1, () => (dies ? (undefined as unknown as Response) : Response.json({ id: "email" })));
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    await slow.mail.pass(GATHER_MS);
    await t.finishAllScheduledFunctions(() => {});
  } finally {
    errors.mockRestore();
  }
  dies = false;
  expect(slow.mail.to).toHaveLength(1);

  await slow.mail.pass(LEASE_MS - 60_000);
  await t.finishAllScheduledFunctions(() => {});
  expect(slow.mail.to).toHaveLength(1);

  await slow.mail.pass(2 * 60_000);
  await t.finishAllScheduledFunctions(() => {});
  expect([...new Set(slow.mail.to)].sort()).toEqual(five);
  const deliveries = await t.run((ctx) => ctx.db.query("deliveries").collect());
  expect(deliveries.map(({ status, attempts }) => ({ status, attempts }))).toEqual(five.map(() => ({ status: "sent", attempts: 2 })));
});

test("no worker starts twice while its last run waits to start or is still going", async () => {
  const now = realNow();
  const t = setup();
  const { userId, organizationId, projectId, threadId, messageId, webhookId } = await seedParents(t, now);
  await t.run(async (ctx) => {
    await ctx.db.insert("deliveries", { recipientId: userId, projectId, threadId, status: "pending", attempts: 0, dueAt: now, createdAt: now });
    await ctx.db.insert("planAlerts", {
      organizationId,
      kind: "included",
      month: "2026-12",
      plan: "plus",
      planLabel: "Plus",
      included: 2_000,
      status: "pending",
      attempts: 0,
      dueAt: now,
      createdAt: now,
    });
    await ctx.db.insert("projectTags", {
      projectId,
      key: "layout",
      label: "layout",
      firstUsedAt: now,
      lastUsedAt: now,
      groupIds: [],
      grouping: "pending",
      epoch: 1,
      attempts: 0,
      nextAttemptAt: now,
    });
    await ctx.db.insert("webhookDeliveries", {
      projectId,
      webhookId,
      event: "comment.created",
      threadId,
      messageId,
      status: "pending",
      attempts: 0,
      maxAttempts: 6,
      dueAt: now,
      payloadJson: "{}",
      createdAt: now,
    });
  });
  const all = ["ai:groupTags", "notificationEmails:deliver", "notificationEmails:deliverPlanAlerts", "webhookDelivery:deliver"];
  await t.run(async (ctx) => {
    await ctx.runMutation(internal.dispatch.run, {});
    await ctx.runMutation(internal.dispatch.run, {});
  });
  // The second and third checks start nothing; the runs they found are then canceled before doing any work.
  expect(await dispatchAndInspect(t)).toEqual(all);
  // Every row is still due, and no run is going any more.
  expect(await dispatchAndInspect(t)).toEqual([...all, ...all].sort());
});

test("a damaged or doubled record of the last run holds nothing up, and the guard works again after it", async () => {
  const now = realNow();
  const damaged: ((userId: string, fileId: string) => string[])[] = [
    () => [""],
    () => ["not-an-id"],
    (userId) => [userId],
    (_userId, fileId) => [fileId],
    () => ["not-an-id", "not-an-id"],
  ];
  for (const values of damaged) {
    const t = setup();
    const { userId, projectId, threadId } = await seedParents(t, now);
    await t.run(async (ctx) => {
      await ctx.db.insert("deliveries", { recipientId: userId, projectId, threadId, status: "pending", attempts: 0, dueAt: now, createdAt: now });
      const fileId = await ctx.storage.store(new Blob(["x"]));
      for (const value of values(userId, fileId)) await ctx.db.insert("settings", { key: "last-run:mention-emails", value });
    });
    await t.run(async (ctx) => {
      await ctx.runMutation(internal.dispatch.run, {});
    });
    // The first check started a worker; this one finds it still waiting to start.
    expect(await dispatchAndInspect(t)).toEqual(["notificationEmails:deliver"]);
  }
});

test("a dead worker's lease that ends while its replacement starts up doesn't wait for another check", async () => {
  const now = realNow();
  const t = setup();
  const { userId, projectId, threadId } = await seedParents(t, now);
  const lease = (leaseUntil: number) => ({
    recipientId: userId,
    projectId,
    threadId,
    status: "sending" as const,
    attempts: 1,
    dueAt: now - LEASE_MS,
    claimToken: "crashed-worker",
    leaseUntil,
    createdAt: now - LEASE_MS,
  });
  const id = await t.run((ctx) => ctx.db.insert("deliveries", lease(now + 30_000)));
  expect(await dispatchAndInspect(t)).toEqual([]);
  // Claimed a moment after the check two minutes ago.
  await t.run((ctx) => ctx.db.patch(id, { leaseUntil: now + 2_000 }));
  expect(await dispatchAndInspect(t)).toEqual(["notificationEmails:deliver"]);
  // The worker itself still leaves the claim alone until the lease ends.
  expect(await t.mutation(internal.notifications.claim, { claimToken: "early", limit: 5 })).toEqual([]);
});
