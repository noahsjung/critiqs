import {
  claimWebhookDeliveries,
  cleanUpWebhookDeliveries,
  completeWebhookDeliveries,
  createProjectAgent,
  createWebhook,
  deleteProjectAgent,
  deleteWebhook,
  finishTestWebhook,
  listProjectAgents,
  listWebhookDeliveries,
  listWebhooks,
  prepareTestWebhook,
  prepareWebhookDelivery,
  rotateWebhookSecret,
  updateProjectAgent,
  updateWebhook,
} from "@critiqs/server";
import { v } from "convex/values";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { convexStore, identityOf, run } from "./lib/store";
import { webhookTriggersValidator } from "./lib/validators";

const sendResultValidator = v.object({
  ok: v.boolean(),
  retryable: v.boolean(),
  httpStatus: v.union(v.number(), v.null()),
  responseSnippet: v.union(v.string(), v.null()),
  error: v.union(v.string(), v.null()),
  durationMs: v.number(),
});

// ---------------------------------------------------------------------------
// Public project @agent handles
// ---------------------------------------------------------------------------

/** Lists configured `@agent` handles for a project. Available to any reviewer who may review it. */
export const listAgents = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => run(async () => listProjectAgents(convexStore(ctx), await identityOf(ctx), args)),
});

/** Creates a named `@agent` handle on a project. Project owners only. */
export const createAgent = mutation({
  args: { projectId: v.id("projects"), handle: v.string(), name: v.string() },
  handler: async (ctx, args) => run(async () => createProjectAgent(convexStore(ctx), await identityOf(ctx), args, Date.now())),
});

/** Updates a configured `@agent` handle or display name. Project owners only. */
export const updateAgent = mutation({
  args: {
    projectId: v.id("projects"),
    agentId: v.id("projectAgents"),
    handle: v.optional(v.string()),
    name: v.optional(v.string()),
  },
  handler: async (ctx, args) => run(async () => updateProjectAgent(convexStore(ctx), await identityOf(ctx), args, Date.now())),
});

/** Deletes a configured `@agent` handle from a project. Project owners only. */
export const deleteAgent = mutation({
  args: { projectId: v.id("projects"), agentId: v.id("projectAgents") },
  handler: async (ctx, args) => run(async () => deleteProjectAgent(convexStore(ctx), await identityOf(ctx), args)),
});

// ---------------------------------------------------------------------------
// Public outgoing webhook settings (project owners only; secrets never returned on read)
// ---------------------------------------------------------------------------

/** Lists a project's outgoing webhooks (masked secret hints only). Project owners only. */
export const list = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, args) => run(async () => listWebhooks(convexStore(ctx), await identityOf(ctx), args)),
});

/** Lists recent deliveries for one webhook. Project owners only. */
export const deliveries = query({
  args: { projectId: v.id("projects"), webhookId: v.id("webhooks"), limit: v.optional(v.number()) },
  handler: async (ctx, args) => run(async () => listWebhookDeliveries(convexStore(ctx), await identityOf(ctx), args)),
});

/** Creates an outgoing webhook (HTTPS public URLs only on Cloud), returning its signing secret once. */
export const create = mutation({
  args: {
    projectId: v.id("projects"),
    name: v.string(),
    url: v.string(),
    enabled: v.optional(v.boolean()),
    triggers: webhookTriggersValidator,
  },
  handler: async (ctx, args) =>
    run(async () =>
      createWebhook(convexStore(ctx), await identityOf(ctx), args, {
        allowLocalUrls: false,
        encryptionKey: process.env.CRITIQS_AI_ENCRYPTION_KEY,
        now: Date.now(),
      }),
    ),
});

/** Updates an outgoing webhook's name, URL, enabled state, or trigger filters. */
export const update = mutation({
  args: {
    projectId: v.id("projects"),
    webhookId: v.id("webhooks"),
    name: v.optional(v.string()),
    url: v.optional(v.string()),
    enabled: v.optional(v.boolean()),
    triggers: v.optional(webhookTriggersValidator),
  },
  handler: async (ctx, args) =>
    run(async () => updateWebhook(convexStore(ctx), await identityOf(ctx), args, { allowLocalUrls: false, now: Date.now() })),
});

/** Rotates a webhook's signing secret, returning the new secret once. */
export const rotateSecret = mutation({
  args: { projectId: v.id("projects"), webhookId: v.id("webhooks") },
  handler: async (ctx, args) =>
    run(async () =>
      rotateWebhookSecret(convexStore(ctx), await identityOf(ctx), args, {
        encryptionKey: process.env.CRITIQS_AI_ENCRYPTION_KEY,
        now: Date.now(),
      }),
    ),
});

/** Deletes an outgoing webhook and cancels any pending deliveries. */
export const remove = mutation({
  args: { projectId: v.id("projects"), webhookId: v.id("webhooks") },
  handler: async (ctx, args) => run(async () => deleteWebhook(convexStore(ctx), await identityOf(ctx), args, Date.now())),
});

// ---------------------------------------------------------------------------
// Internal worker and test-event helpers (called by Node action `webhookDelivery.ts`)
// ---------------------------------------------------------------------------

export const claim = internalMutation({
  args: { claimToken: v.string(), limit: v.number() },
  handler: async (ctx, args) => await claimWebhookDeliveries(convexStore(ctx), { ...args, now: Date.now() }),
});

export const prepare = internalQuery({
  args: { deliveryId: v.id("webhookDeliveries"), claimToken: v.string() },
  handler: async (ctx, args) => await prepareWebhookDelivery(convexStore(ctx), args),
});

export const complete = internalMutation({
  args: {
    claimToken: v.string(),
    outcomes: v.array(v.object({ deliveryId: v.id("webhookDeliveries"), result: sendResultValidator })),
  },
  handler: async (ctx, args) => await completeWebhookDeliveries(convexStore(ctx), { ...args, now: Date.now() }),
});

export const prepareTest = internalMutation({
  args: { projectId: v.id("projects"), webhookId: v.id("webhooks") },
  handler: async (ctx, args) => run(async () => prepareTestWebhook(convexStore(ctx), await identityOf(ctx), { ...args, now: Date.now() })),
});

export const finishTest = internalMutation({
  args: { deliveryId: v.id("webhookDeliveries"), result: sendResultValidator },
  handler: async (ctx, args) => run(async () => finishTestWebhook(convexStore(ctx), { ...args, now: Date.now() })),
});

export const cleanUp = internalMutation({
  args: {},
  handler: async (ctx) => {
    await cleanUpWebhookDeliveries(convexStore(ctx), Date.now(), 200);
  },
});
