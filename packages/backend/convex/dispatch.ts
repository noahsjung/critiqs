import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { convexStore } from "./lib/store";

// Every-minute dispatcher for the four Node-runtime background workers.
// Runs in Convex's default runtime with indexed limit-1 lookups so an idle
// deployment starts no Node actions; each queue keeps its own action, claim,
// lease, retry, and timing.

/** Checks the four minute-cadence queues and schedules an existing worker only when work or an expired lease is due. */
export const run = internalMutation({
  args: {},
  handler: async (ctx) => {
    const store = convexStore(ctx);
    const now = Date.now();
    const [replyJob, deliveries, planAlerts, tags, webhooks] = await Promise.all([
      store.replyEmailJobs.next(),
      store.deliveries.due(now, 1),
      store.planAlerts.due(now, 1),
      store.tags.due(now, 1),
      store.webhookDeliveries.due(now, 1),
    ]);
    if (replyJob !== null || deliveries.length > 0) {
      await ctx.scheduler.runAfter(0, internal.notificationEmails.deliver, {});
    }
    if (planAlerts.length > 0) {
      await ctx.scheduler.runAfter(0, internal.notificationEmails.deliverPlanAlerts, {});
    }
    if (tags.length > 0) {
      await ctx.scheduler.runAfter(0, internal.ai.groupTags, {});
    }
    if (webhooks.length > 0) {
      await ctx.scheduler.runAfter(0, internal.webhookDelivery.deliver, {});
    }
  },
});
