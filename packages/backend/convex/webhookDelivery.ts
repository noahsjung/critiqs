"use node";

import { Resolver } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import {
  WEBHOOK_BATCH_CONCURRENCY,
  decryptWebhookSecret,
  nodeNetwork,
  sendWebhookDelivery,
  validEncryptionKey,
  webhookSecretBinding,
  type WebhookDeliveryOutcome,
  type WebhookSendResult,
} from "@critiqs/server";
import type { WebhookDeliveryView } from "@critiqs/core";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, internalAction } from "./_generated/server";

// Outgoing agent webhook delivery runs in Convex's Node runtime so every
// request uses node:dns/promises + pinned node:https sockets (`nodeNetwork`),
// enforcing HTTPS-only public destinations and defeating DNS rebinding.

const BATCH = 25;

function cloudNetwork() {
  return { mode: "cloud" as const, publicWeb: nodeNetwork({ http, https, Resolver }) };
}

async function deliverPrepared(args: {
  url: string;
  event: "comment.created" | "reply.created" | "webhook.test";
  deliveryId: string;
  payloadJson: string;
  projectId: string;
  secretId: string;
  secret: { ciphertext: string; iv: string };
}): Promise<WebhookSendResult> {
  const operatorKey = process.env.CRITIQS_AI_ENCRYPTION_KEY;
  if (!validEncryptionKey(operatorKey)) {
    return {
      ok: false,
      retryable: false,
      httpStatus: null,
      responseSnippet: null,
      error: "Webhook secret encryption is not configured on this backend.",
      durationMs: 0,
    };
  }
  const plainSecret = await decryptWebhookSecret(operatorKey, webhookSecretBinding(args.projectId, args.secretId), args.secret);
  if (plainSecret === null) {
    return {
      ok: false,
      retryable: false,
      httpStatus: null,
      responseSnippet: null,
      error: "Could not decrypt webhook signing secret.",
      durationMs: 0,
    };
  }
  return await sendWebhookDelivery({
    url: args.url,
    event: args.event,
    deliveryId: args.deliveryId,
    rawBody: args.payloadJson,
    secret: plainSecret,
    network: cloudNetwork(),
  });
}

/** Sends a synchronous `webhook.test` event to verify an endpoint and records its delivery log. Project owners only. */
export const sendTest = action({
  args: { projectId: v.id("projects"), webhookId: v.id("webhooks") },
  handler: async (ctx, args): Promise<WebhookDeliveryView> => {
    const { delivery, webhook } = await ctx.runMutation(internal.webhooks.prepareTest, args);
    const result = await deliverPrepared({
      url: webhook.url,
      event: delivery.event,
      deliveryId: delivery._id,
      payloadJson: delivery.payloadJson,
      projectId: webhook.projectId,
      secretId: webhook.secretId,
      secret: webhook.secret,
    });
    return await ctx.runMutation(internal.webhooks.finishTest, {
      deliveryId: delivery._id as Id<"webhookDeliveries">,
      result,
    });
  },
});

/** Drains due outgoing webhook deliveries with retries and exponential backoff. */
export const deliver = internalAction({
  args: {},
  handler: async (ctx) => {
    const claimToken = crypto.randomUUID();
    const ids = await ctx.runMutation(internal.webhooks.claim, { claimToken, limit: BATCH });
    if (ids.length === 0) return;

    const outcomes: Array<WebhookDeliveryOutcome & { deliveryId: Id<"webhookDeliveries"> }> = [];
    for (let start = 0; start < ids.length; start += WEBHOOK_BATCH_CONCURRENCY) {
      const chunk = ids.slice(start, start + WEBHOOK_BATCH_CONCURRENCY);
      const chunkOutcomes = await Promise.all(
        chunk.map(async (rawId) => {
          const deliveryId = rawId as Id<"webhookDeliveries">;
          const prepared = await ctx.runQuery(internal.webhooks.prepare, { deliveryId, claimToken });
          if (prepared.kind === "lost") return null;
          if (prepared.kind === "cancel") {
            return {
              deliveryId,
              result: {
                ok: false,
                retryable: false,
                httpStatus: null,
                responseSnippet: null,
                error: prepared.reason,
                durationMs: 0,
              },
            };
          }
          const { delivery, webhook } = prepared;
          const result = await deliverPrepared({
            url: webhook.url,
            event: delivery.event,
            deliveryId: delivery._id,
            payloadJson: delivery.payloadJson,
            projectId: webhook.projectId,
            secretId: webhook.secretId,
            secret: webhook.secret,
          });
          return { deliveryId, result };
        }),
      );
      for (const outcome of chunkOutcomes) {
        if (outcome !== null) outcomes.push(outcome);
      }
    }
    if (outcomes.length > 0) {
      await ctx.runMutation(internal.webhooks.complete, { claimToken, outcomes });
    }
    if (ids.length === BATCH) {
      await ctx.scheduler.runAfter(0, internal.webhookDelivery.deliver, {});
    }
  },
});
