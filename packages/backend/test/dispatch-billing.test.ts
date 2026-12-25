import { afterEach, expect, spyOn, test } from "bun:test";
import { internal } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { usageKey } from "../convex/billing";
import { convexStore } from "../convex/lib/store";
import { autumnStub } from "./autumn-stub";
import { anchor, setup } from "./harness";

const realNow = Date.now;
const realFetch = globalThis.fetch;
const HOUR_MS = 60 * 60_000;

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of ["CRITIQS_BILLING", "AUTUMN_SECRET_KEY", "AUTUMN_API_URL"]) delete process.env[name];
});

type T = ReturnType<typeof setup>;

function switchBilling(on: boolean) {
  if (!on) return void delete process.env.CRITIQS_BILLING;
  process.env.CRITIQS_BILLING = "autumn";
  process.env.AUTUMN_SECRET_KEY = "am_sk_test_stub";
  process.env.AUTUMN_API_URL = "https://autumn.test";
}

/** Runs the minute's check, and the usage check it starts; returns the workers they started, canceled before they do anything. */
async function started(t: T): Promise<string[]> {
  const cancelPending = async (which: (name: string) => boolean) => {
    return await t.run(async (ctx) => {
      const jobs = (await ctx.db.system.query("_scheduled_functions").collect()).filter((job) => job.state.kind === "pending" && which(job.name));
      for (const job of jobs) await ctx.scheduler.cancel(job._id);
      return jobs.map((job) => job.name);
    });
  };
  await t.mutation(internal.dispatch.run, {});
  const checks = await cancelPending((name) => name === "dispatch:usage");
  // A usage check that fails undoes only itself.
  if (checks.length > 0) await t.mutation(internal.dispatch.usage, {}).catch(() => {});
  const workers = await cancelPending(() => true);
  await t.finishInProgressScheduledFunctions();
  return workers.sort();
}

/** An organization paying for Plus. */
async function payer(t: T): Promise<Id<"organizations">> {
  return await t.run(async (ctx) => {
    const createdBy = await ctx.db.insert("users", { tokenIdentifier: "https://auth.example|dana", name: "Dana", email: "dana@example.com", imageUrl: null });
    const organizationId = await ctx.db.insert("organizations", { name: "Dana's organization", plan: "plus", createdBy, createdAt: realNow() });
    const state = { plan: "plus" as const, pastDue: false, currentPeriodEnd: null, cancelAtPeriodEnd: false, scheduledPlan: null, storageUnits: 0, storageRenewing: 0 };
    await ctx.db.insert("billingAccounts", { organizationId, state });
    return organizationId;
  });
}

/** A usage report waiting since a minute ago, with `changes`. */
async function report(t: T, organizationId: Id<"organizations">, changes: Partial<Doc<"billingUsage">> = {}) {
  const at = Date.now() - 60_000;
  return await t.run((ctx) => ctx.db.insert("billingUsage", { organizationId, credits: 5, createdAt: at, status: "pending", attempts: 0, dueAt: at, ...changes }));
}

const usage = (t: T) => t.run((ctx) => ctx.db.query("billingUsage").collect());

test("with billing off, a check never looks at usage reports or starts the billing worker, even when some are waiting", async () => {
  // Any document read, and any lookup past the eight the other queues make, fails the check.
  const t = setup({ limits: { documentsRead: 0, bytesRead: 0, databaseQueries: 8 } });
  const organizationId = await payer(t);
  await report(t, organizationId);
  await report(t, organizationId, { status: "sending", attempts: 1, claimToken: "lost", leaseUntil: realNow() - 1_000 });
  expect(await started(t)).toEqual([]);
  // A key alone doesn't turn billing on.
  process.env.AUTUMN_SECRET_KEY = "am_sk_test_stub";
  expect(await started(t)).toEqual([]);
  // One call, not a check of its own for billing.
  await t.mutation(internal.dispatch.run, {});
  expect(await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect())).toEqual([]);
});

test("with billing on and nothing due, a check reads no documents and starts nothing", async () => {
  switchBilling(true);
  const idle = async (t: T) => {
    const organizationId = await payer(t);
    const future = realNow() + 10 * 60_000;
    await report(t, organizationId, { status: "sent", attempts: 1, finishedAt: realNow() });
    await report(t, organizationId, { status: "failed", attempts: 1, finishedAt: realNow() });
    await report(t, organizationId, { attempts: 1, dueAt: future });
    await report(t, organizationId, { status: "sending", attempts: 1, claimToken: "active", leaseUntil: future });
    return t;
  };
  expect(await started(await idle(setup()))).toEqual([]);

  const t = await idle(setup({ limits: { documentsRead: 0, bytesRead: 0 } }));
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    await t.mutation(internal.dispatch.usage, {});
    await t.mutation(internal.dispatch.run, {});
    await t.finishAllScheduledFunctions(() => {});
    expect(errors).not.toHaveBeenCalled();
  } finally {
    errors.mockRestore();
  }
});

test("a due retry, an abandoned claim, and a retry now too old each start the billing worker, which keeps each report's key", async () => {
  const cases: { changes: () => Partial<Doc<"billingUsage">>; ends: "sent" | "failed" }[] = [
    { changes: () => ({ attempts: 1, reason: "Autumn balances.track answered 503." }), ends: "sent" },
    { changes: () => ({ status: "sending", attempts: 1, claimToken: "lost", leaseUntil: realNow() - 1_000 }), ends: "sent" },
    { changes: () => ({ attempts: 3, createdAt: realNow() - 21 * HOUR_MS }), ends: "failed" },
  ];
  for (const { changes, ends } of cases) {
    switchBilling(true);
    const t = setup();
    const organizationId = await payer(t);
    const stub = await stubFor(organizationId);
    globalThis.fetch = stub.fetch as typeof fetch;
    const id = await report(t, organizationId, changes());
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      await t.mutation(internal.dispatch.run, {});
      await t.finishAllScheduledFunctions(() => {});
    } finally {
      errors.mockRestore();
    }
    expect((await usage(t)).map((row) => row.status)).toEqual([ends]);
    expect(stub.tracked.map((one) => one.key)).toEqual(ends === "sent" ? [usageKey(id)] : []);
  }
});

test("a report due while the billing worker starts up doesn't wait for another check, and isn't sent early", async () => {
  switchBilling(true);
  for (const due of [
    (at: number) => ({ attempts: 1, dueAt: at }),
    (at: number) => ({ status: "sending" as const, attempts: 1, claimToken: "lost", leaseUntil: at }),
  ]) {
    const t = setup();
    const organizationId = await payer(t);
    const id = await report(t, organizationId, due(realNow() + 30_000));
    expect(await started(t)).toEqual([]);
    await t.run((ctx) => ctx.db.patch(id, due(realNow() + 5_000)));
    expect(await started(t)).toEqual(["billing:reportUsage"]);
    expect(await t.mutation(internal.billing.claimUsage, { claimToken: "early", limit: 100 })).toEqual([]);
  }
});

test("the billing worker never starts twice while its last run waits to start, and a damaged record of that run holds nothing up", async () => {
  switchBilling(true);
  const damaged: ((userId: string, fileId: string) => string[])[] = [
    () => [],
    () => [""],
    () => ["not-an-id"],
    (userId) => [userId],
    (_userId, fileId) => [fileId],
    () => ["not-an-id", "not-an-id"],
  ];
  for (const values of damaged) {
    const t = setup();
    const organizationId = await payer(t);
    await report(t, organizationId);
    await t.run(async (ctx) => {
      const fileId = await ctx.storage.store(new Blob(["x"]));
      const userId = (await ctx.db.query("users").first())!._id;
      for (const value of values(userId, fileId)) await ctx.db.insert("settings", { key: "last-run:billing-usage", value });
    });
    await t.run(async (ctx) => {
      await ctx.runMutation(internal.dispatch.usage, {});
      await ctx.runMutation(internal.dispatch.usage, {});
    });
    // The first check started a worker; the second and this one find it still waiting to start.
    expect(await started(t)).toEqual(["billing:reportUsage"]);
    // That run was canceled with its report still due, so the next check starts another.
    expect(await started(t)).toEqual(["billing:reportUsage"]);
  }
});

test("mail and webhooks are checked apart from billing, so neither holds up the other", async () => {
  switchBilling(true);
  const t = setup();
  const organizationId = await payer(t);
  const now = realNow();
  await report(t, organizationId);
  await t.run(async (ctx) => {
    const createdBy = (await ctx.db.query("users").first())!._id;
    const projectId = await ctx.db.insert("projects", { name: "Pilot", tags: [], organizationId, reviewAccess: "anyone", createdBy, createdAt: now });
    const capture = { status: "failed" as const, failureReason: "Blocked" };
    const threadId = await ctx.db.insert("threads", { projectId, status: "open", anchor, tags: [], capture, createdBy, createdAt: now, lastMessageAt: now, messageCount: 1 });
    const messageId = await ctx.db.insert("messages", { threadId, projectId, authorId: createdBy, body: "Look", createdAt: now, editedAt: null, revision: null });
    const webhookId = await ctx.db.insert("webhooks", {
      projectId,
      name: "Agent hook",
      url: "https://hook.example.com/events",
      secretId: "sec_1",
      secret: { ciphertext: "ct", iv: "iv", hint: "whsec_...1234" },
      secretRotatedAt: now,
      enabled: true,
      triggers: { mode: "all", commentCreated: true, replyCreated: true, anyAgent: false, agentHandles: [], tags: [] },
      createdBy,
      createdAt: now,
      updatedAt: now,
    });
    const waiting = { status: "pending" as const, attempts: 0, dueAt: now, createdAt: now };
    await ctx.db.insert("deliveries", { recipientId: createdBy, projectId, threadId, ...waiting });
    await ctx.db.insert("planAlerts", { organizationId, kind: "included", month: "2026-12", plan: "plus", planLabel: "Plus", included: 2_000, ...waiting });
    await ctx.db.insert("projectTags", { projectId, key: "layout", label: "layout", firstUsedAt: now, lastUsedAt: now, groupIds: [], grouping: "pending", epoch: 1, attempts: 0, nextAttemptAt: now });
    await ctx.db.insert("webhookDeliveries", { projectId, webhookId, event: "comment.created", threadId, messageId, maxAttempts: 6, payloadJson: "{}", ...waiting });
  });
  const mail = ["ai:groupTags", "notificationEmails:deliver", "notificationEmails:deliverPlanAlerts", "webhookDelivery:deliver"];
  const billing = "billing:reportUsage";
  expect(await started(t)).toEqual([...mail, billing].sort());

  /** Runs `body` with every lookup in the tables that `unreadable` picks failing. */
  const without = async <R>(unreadable: (table: string) => boolean, body: () => Promise<R>): Promise<R> => {
    const convex = (globalThis as any).Convex;
    (globalThis as any).Convex = {
      get asyncSyscall() {
        return convex.asyncSyscall;
      },
      get jsSyscall() {
        return convex.jsSyscall;
      },
      syscall: (op: string, args: string) => {
        const table = op === "1.0/queryStream" ? /"indexName":"(\w+)\./.exec(args)?.[1] : undefined;
        if (table !== undefined && unreadable(table)) throw new Error(`${table} can't be read`);
        return convex.syscall(op, args);
      },
    };
    try {
      return await body();
    } finally {
      (globalThis as any).Convex = convex;
    }
  };
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    // Had the minute's check read usage itself, it would have logged that it couldn't, and new usage could make it run again.
    expect(await without((table) => table === "billingUsage", () => started(t))).toEqual(mail);
    expect(errors).not.toHaveBeenCalled();
    expect(await without((table) => table === "deliveries", () => started(t))).toEqual([billing]);
    expect(errors.mock.calls.flat()).toContain("deliveries can't be read");
  } finally {
    errors.mockRestore();
  }
});

/** Autumn's stand-in with this organization as a customer on Free. */
async function stubFor(organizationId: string) {
  const stub = autumnStub();
  const headers = { Authorization: "Bearer am_sk_test_stub", "x-api-version": "2.6.0" };
  await stub.fetch("https://autumn.test/v1/customers.get_or_create", { method: "POST", headers, body: JSON.stringify({ customer_id: organizationId }) });
  return stub;
}

/** What starts the minute's billing run: `dispatch`, or as before it, a cron that runs the worker itself and skips a minute while its last run is still going. */
type Minute = "dispatch" | "cron";

/**
 * A deployment with billing on, a mocked clock, and a billing service that
 * takes `seconds` to answer each request. `pass` lets time go by in steps of
 * five seconds, with the minute's billing run at each full minute.
 */
async function billingFor(minute: Minute, seconds: () => number) {
  switchBilling(true);
  const t = setup();
  const organizationId = await payer(t);
  const stub = await stubFor(organizationId);
  stub.requests.length = 0;
  let elapsed = 0;
  let cronRuns = 0;
  const start = realNow();
  const clock = spyOn(Date, "now").mockImplementation(() => start + elapsed);
  const waiting: { until: number; answer: () => void }[] = [];
  /** Every request, as [seconds since the start, which report]. */
  const requests: [number, string][] = [];
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    requests.push([elapsed / 1_000, new Headers(init.headers).get("idempotency-key")!]);
    const until = elapsed + seconds() * 1_000;
    if (until > elapsed) await new Promise<void>((answer) => waiting.push({ until, answer }));
    return await stub.fetch(input, init);
  }) as typeof fetch;
  /** Waits until every run is either finished or waiting for an answer. */
  const settle = async () => {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 1));
      const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
      const going = jobs.filter((job) => job.state.kind === "pending" || job.state.kind === "inProgress").length;
      if (going + cronRuns === waiting.length) return;
    }
  };
  return {
    t,
    stub,
    organizationId,
    requests,
    pass: async (secondsPassing: number) => {
      const end = elapsed + secondsPassing * 1_000;
      while (elapsed < end) {
        elapsed += 5_000;
        for (const one of waiting.filter(({ until }) => until <= elapsed)) {
          waiting.splice(waiting.indexOf(one), 1);
          one.answer();
        }
        await settle();
        if (elapsed % 60_000 !== 0) continue;
        if (minute === "dispatch") await t.mutation(internal.dispatch.run, {});
        else if (cronRuns === 0) {
          cronRuns++;
          void t.action(internal.billing.reportUsage, {}).catch(() => {}).finally(() => cronRuns--);
        }
        await settle();
      }
    },
    /** Usage as Critiqs records it, which also starts a report at once. */
    use: async (credits: number) => {
      await t.run(async (ctx) => {
        await convexStore(ctx).billedCredits!.add({ organizationId, credits, now: Date.now() });
      });
      await settle();
    },
    /** What a person billed would see, and how it got there; keys named by the credits they report. */
    outcome: async () => {
      const rows = await usage(t);
      const name = (key: string | null) => String(rows.find((row) => usageKey(row._id) === key)?.credits);
      // Whole seconds: convex-test's own clock can add a millisecond.
      const second = (at: number) => Math.round((at - start) / 1_000);
      return {
        requests: requests.map(([at, key]) => `${at}s ${name(key)}`),
        billed: stub.tracked.map((one) => `${name(one.key)}: ${one.value} used at ${second(one.timestamp)}s`).sort(),
        rows: rows.map((row) => ({ credits: row.credits, status: row.status, attempts: row.attempts, dueIn: second(row.dueAt) })),
      };
    },
    [Symbol.dispose]: () => clock.mockRestore(),
  };
}

/** Plays `story` with each way of starting the minute's run, checks they end the same, and returns that outcome. */
async function sameAsCron(seconds: () => number, story: (billing: Awaited<ReturnType<typeof billingFor>>) => Promise<void>) {
  const outcomes = [];
  for (const minute of ["cron", "dispatch"] as const) {
    using billing = await billingFor(minute, seconds);
    await story(billing);
    outcomes.push(await billing.outcome());
  }
  expect(outcomes[1]).toEqual(outcomes[0]!);
  return outcomes[1]!;
}

test("a billing service slow enough to outlast the lease gets each report once from the minute's run", async () => {
  const { requests, billed, rows } = await sameAsCron(
    () => 40,
    async ({ t, organizationId, pass }) => {
      for (const credits of [1, 2, 3, 4, 5]) await report(t, organizationId, { credits, attempts: 1 });
      await pass(60 + 5 * 40 + 120);
    },
  );
  // 200 seconds of sending, past the two-minute lease, and still one run.
  expect(requests).toEqual(["60s 1", "100s 2", "140s 3", "180s 4", "220s 5"]);
  expect(billed).toHaveLength(5);
  expect(rows.map(({ status, attempts }) => ({ status, attempts }))).toEqual([1, 2, 3, 4, 5].map(() => ({ status: "sent", attempts: 2 })));
});

test("the run that new usage starts at once overlaps the minute's run as before, and each report is billed once", async () => {
  // The run started at once outlasts its lease, so the minute's run takes over what it hasn't recorded.
  const taken = await sameAsCron(
    () => 40,
    async ({ t, organizationId, use, pass }) => {
      await pass(5);
      for (const credits of [1, 2, 3, 4]) await report(t, organizationId, { credits });
      await use(5);
      await pass(10 * 60);
    },
  );
  expect(taken.requests).toEqual(["5s 1", "45s 2", "85s 3", "125s 4", "165s 5", "180s 1", "220s 2", "260s 3", "300s 4", "340s 5"]);
  expect(taken.billed).toHaveLength(5);
  expect(taken.rows.every((row) => row.status === "sent")).toBe(true);

  // Usage recorded while the minute's run is stuck still goes out at once, not after it.
  const during = await sameAsCron(
    () => 40,
    async ({ t, organizationId, use, pass }) => {
      for (const credits of [1, 2]) await report(t, organizationId, { credits, attempts: 1 });
      await pass(75);
      await use(9);
      await pass(5 * 60);
    },
  );
  expect(during.requests).toEqual(["60s 1", "75s 9", "100s 2"]);
  expect(during.billed).toHaveLength(3);
});

test("in an outage every report keeps its growing pauses, and is billed once when the service is back", async () => {
  const { requests, billed, rows } = await sameAsCron(
    () => 10,
    async ({ stub, use, pass }) => {
      stub.fail("balances.track", 503, 4);
      await use(7);
      await pass(30 * 60);
    },
  );
  expect(requests).toHaveLength(5);
  expect(billed).toEqual(["7: 7 used at 0s"]);
  expect(rows).toEqual([expect.objectContaining({ status: "sent", attempts: 5 })]);
});

test("reports a run dies with are sent again after its lease, with the same keys, and billed once", async () => {
  const { requests, billed, rows } = await sameAsCron(
    () => 0,
    async ({ t, stub, organizationId, use, pass }) => {
      let dies = true;
      const answer = globalThis.fetch;
      // Autumn records the report, then an answer the worker can't read stops the run, as a crash does.
      globalThis.fetch = (async (input: string, init: RequestInit) => {
        const response = await answer(input, init);
        return dies ? undefined : response;
      }) as unknown as typeof fetch;
      await pass(5);
      await report(t, organizationId, { credits: 1 });
      const errors = spyOn(console, "error").mockImplementation(() => {});
      await use(2);
      errors.mockRestore();
      dies = false;
      expect(stub.tracked).toHaveLength(1);
      await pass(5 * 60);
    },
  );
  // The lease ends at 125 seconds; the first full minute after that is 180.
  expect(requests).toEqual(["5s 1", "180s 1", "180s 2"]);
  expect(billed).toHaveLength(2);
  expect(rows.map(({ status, attempts }) => ({ status, attempts }))).toEqual([1, 2].map(() => ({ status: "sent", attempts: 2 })));
});

test("billing switched off between checks sends nothing, and switched on again sends what was waiting, once", async () => {
  const { requests, billed, rows } = await sameAsCron(
    () => 0,
    async ({ stub, use, pass, requests }) => {
      stub.fail("balances.track", 503);
      await use(3);
      switchBilling(false);
      await pass(10 * 60);
      expect(requests).toHaveLength(1);
      switchBilling(true);
      await pass(60);
    },
  );
  expect(requests).toEqual(["0s 3", "660s 3"]);
  expect(billed).toEqual(["3: 3 used at 0s"]);
  expect(rows).toEqual([expect.objectContaining({ status: "sent", attempts: 2 })]);
});
