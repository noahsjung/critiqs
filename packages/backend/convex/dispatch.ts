import type { SchedulableFunctionReference } from "convex/server";
import { internal } from "./_generated/api";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { dueUsage } from "./billing";
import { billingConfig } from "./lib/billing";
import { convexStore } from "./lib/store";

// Every-minute dispatcher for the four Node-runtime background workers and,
// with billing on, the worker that reports usage. Runs in Convex's default
// runtime with indexed limit-1 lookups so an idle deployment starts no
// actions; each queue keeps its own action, claim, lease, and retry.

/**
 * How far ahead a check looks: longer than a worker takes to start. A run
 * claims its work just after a check, so if it dies, its leases end just after
 * a later check, which would otherwise leave them for another minute. A worker
 * still claims only what is due once it runs.
 */
const STARTUP_MS = 10_000;

/**
 * Starts a worker unless the last run started here is still going, as a cron
 * skips a tick while its last run is. A slow mail service can hold a run past
 * its claims' leases; a second run would then take over emails the first is
 * still sending, use up their attempts, and lose the first one's results.
 */
async function start(ctx: MutationCtx, name: string, worker: SchedulableFunctionReference) {
  const key = `last-run:${name}`;
  const last = await ctx.db
    .query("settings")
    .withIndex("by_key", (q) => q.eq("key", key))
    .first();
  // A run that crashed or reached Convex's time limit has failed, and Convex forgets finished runs after a while: neither
  // holds up the next. Nor does a row an import doubled or damaged, which would otherwise stop every queue for good.
  const runId = last === null ? null : ctx.db.system.normalizeId("_scheduled_functions", last.value);
  const state = runId === null ? undefined : (await ctx.db.system.get(runId))?.state.kind;
  if (state === "pending" || state === "inProgress") return;
  const value = await ctx.scheduler.runAfter(0, worker, {});
  if (last === null) await ctx.db.insert("settings", { key, value });
  else await ctx.db.patch(last._id, { value });
}

/** Checks the four minute-cadence queues and starts a worker only when work or an expired lease is due. */
async function startDue(ctx: MutationCtx) {
  const store = convexStore(ctx);
  const soon = Date.now() + STARTUP_MS;
  const [replyJob, deliveries, planAlerts, tags, webhooks] = await Promise.all([
    store.replyEmailJobs.next(),
    store.deliveries.due(soon, 1),
    store.planAlerts.due(soon, 1),
    store.tags.due(soon, 1),
    store.webhookDeliveries.due(soon, 1),
  ]);
  if (replyJob !== null || deliveries.length > 0) await start(ctx, "mention-emails", internal.notificationEmails.deliver);
  if (planAlerts.length > 0) await start(ctx, "plan-alerts", internal.notificationEmails.deliverPlanAlerts);
  if (tags.length > 0) await start(ctx, "tag-grouping", internal.ai.groupTags);
  if (webhooks.length > 0) await start(ctx, "webhooks", internal.webhookDelivery.deliver);
}

/**
 * The minute's check. With billing on, usage gets a check, and so a
 * transaction, of its own: Convex runs a transaction again when something it
 * read changes before it commits, so if this one read usage, a stream of new
 * usage would hold up mail and webhooks. An error here is logged rather than
 * thrown, which would undo the start of the usage check.
 */
export const run = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (billingConfig() === null) return await startDue(ctx);
    await ctx.scheduler.runAfter(0, internal.dispatch.usage, {});
    try {
      await startDue(ctx);
    } catch (error) {
      console.error("The mail, tag, and webhook queues couldn't be checked:", error instanceof Error ? error.message : String(error));
    }
  },
});

/** New usage is sent as it is recorded, not from here: this finds reports due another try, and those a run took but never finished. */
export const usage = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (billingConfig() === null) return;
    if ((await dueUsage(ctx, Date.now() + STARTUP_MS, 1)).length > 0) await start(ctx, "billing-usage", internal.billing.reportUsage);
  },
});
