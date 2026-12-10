import { afterAll, describe, expect, test } from "bun:test";
import {
  verifyWebhookSignature,
  WEBHOOK_HEADER_DELIVERY,
  WEBHOOK_HEADER_EVENT,
  WEBHOOK_HEADER_SIGNATURE,
  WEBHOOK_HEADER_TIMESTAMP,
  type WebhookPayload,
} from "@critiqs/core";
import { decryptSecret, decryptToken, decryptWebhookSecret, encryptWebhookSecret, webhookSecretBinding } from "../src/ai/secrets.ts";
import { createCritiqsHandler } from "../src/http/index.ts";
import type { PublicWeb } from "../src/public-web.ts";
import type { MailMessage } from "../src/signin.ts";
import { sendWebhookDelivery } from "../src/webhooks/send.ts";
import { anchor } from "./contract.ts";
import { signIn, SITE } from "./http-browser.ts";

describe("webhook secret encryption isolation", () => {
  const operatorKey = "operator-encryption-key-with-plenty-of-entropy-1234";

  test("AES-256-GCM isolates webhook secrets from AI keys, tracker tokens, and other projects", async () => {
    const binding = webhookSecretBinding("p_1", "sec_1");
    const encrypted = await encryptWebhookSecret(operatorKey, binding, "whsec_super_secret_value");
    expect(encrypted.hint).toBe("alue");
    expect(await decryptWebhookSecret(operatorKey, binding, encrypted)).toBe("whsec_super_secret_value");

    // Cannot decrypt with wrong project or secretId binding.
    expect(await decryptWebhookSecret(operatorKey, webhookSecretBinding("p_2", "sec_1"), encrypted)).toBeNull();
    expect(await decryptWebhookSecret(operatorKey, webhookSecretBinding("p_1", "sec_2"), encrypted)).toBeNull();
    // Cannot decrypt across purposes (AI key or tracker token).
    expect(await decryptSecret(operatorKey, binding, encrypted)).toBeNull();
    expect(await decryptToken(operatorKey, binding, encrypted)).toBeNull();
  });
});

describe("cloud SSRF, DNS-rebinding, redirect, and cap enforcement", () => {
  const secret = "whsec_cloud_security_secret_123456";
  const body = JSON.stringify({ version: 1, event: "webhook.test", deliveryId: "D_1" });

  test("rejects HTTP, credentials, loopback, RFC1918, metadata, IPv6 private, and mixed-private DNS", async () => {
    const blockedUrls = [
      "http://hooks.example.com/webhook",
      "https://user:pass@hooks.example.com/webhook",
      "https://127.0.0.1/webhook",
      "https://10.0.0.1/webhook",
      "https://172.16.0.1/webhook",
      "https://192.168.1.1/webhook",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/webhook",
      "https://[fc00::1]/webhook",
      "https://[fe80::1]/webhook",
      "https://[::ffff:169.254.169.254]/webhook",
    ];
    let fetchCalled = false;
    const publicWeb: PublicWeb = {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchPinned: async () => {
        fetchCalled = true;
        throw new Error("should not connect");
      },
    };
    for (const url of blockedUrls) {
      const result = await sendWebhookDelivery({
        url,
        event: "webhook.test",
        deliveryId: "D_1",
        rawBody: body,
        secret,
        network: { mode: "cloud", publicWeb },
      });
      expect(result.ok).toBe(false);
      expect(result.retryable).toBe(false);
    }
    expect(fetchCalled).toBe(false);

    // DNS returning one public + one private IP (DNS rebinding / split-horizon) must be blocked.
    const mixedDns: PublicWeb = {
      resolve: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ],
      fetchPinned: async () => {
        fetchCalled = true;
        throw new Error("should not connect");
      },
    };
    const mixedResult = await sendWebhookDelivery({
      url: "https://rebind.example.com/hook",
      event: "webhook.test",
      deliveryId: "D_1",
      rawBody: body,
      secret,
      network: { mode: "cloud", publicWeb: mixedDns },
    });
    expect(mixedResult.ok).toBe(false);
    expect(mixedResult.retryable).toBe(false);
    expect(fetchCalled).toBe(false);
  });

  test("pins resolved public IP, signs payload, caps response reads, and never follows redirects", async () => {
    let seenAddress = "";
    let seenHeaders: Readonly<Record<string, string>> = {};
    let seenBody: Uint8Array | string | undefined;

    const okWeb: PublicWeb = {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchPinned: async (req) => {
        seenAddress = req.address.address;
        seenHeaders = req.headers;
        seenBody = req.body;
        const huge = new Uint8Array(64 * 1024).fill(65); // 64 KiB of 'A'
        return {
          status: 200,
          headers: { "content-type": "text/plain" },
          body: (async function* () {
            yield huge;
          })(),
        };
      },
    };
    const okResult = await sendWebhookDelivery({
      url: "https://hooks.example.com/agent",
      event: "comment.created",
      deliveryId: "D_ok",
      rawBody: body,
      secret,
      network: { mode: "cloud", publicWeb: okWeb },
      nowMs: 1_765_378_800_000,
    });
    expect(okResult.ok).toBe(true);
    expect(okResult.httpStatus).toBe(200);
    expect(seenAddress).toBe("93.184.216.34");
    expect(seenBody).toBe(body);
    expect(okResult.responseSnippet!.length).toBeLessThanOrEqual(512);
    expect(
      await verifyWebhookSignature(
        secret,
        seenHeaders[WEBHOOK_HEADER_TIMESTAMP]!,
        body,
        seenHeaders[WEBHOOK_HEADER_SIGNATURE]!,
        { nowSeconds: 1_765_378_800 },
      ),
    ).toBe(true);

    // 302 redirect pointing to cloud metadata MUST NOT be followed.
    let callCount = 0;
    const redirectWeb: PublicWeb = {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchPinned: async () => {
        callCount++;
        return {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data" },
          body: (async function* () {})(),
        };
      },
    };
    const redirectResult = await sendWebhookDelivery({
      url: "https://hooks.example.com/redirect",
      event: "webhook.test",
      deliveryId: "D_redir",
      rawBody: body,
      secret,
      network: { mode: "cloud", publicWeb: redirectWeb },
    });
    expect(callCount).toBe(1);
    expect(redirectResult.ok).toBe(false);
    expect(redirectResult.retryable).toBe(false);
    expect(redirectResult.httpStatus).toBe(302);
    expect(redirectResult.error).toContain("redirect");

    // A 200 response whose body stream drops mid-read still counts as delivered (no duplicate retry).
    const droppedAfter200: PublicWeb = {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchPinned: async () => ({
        status: 200,
        headers: { "content-type": "text/plain" },
        body: (async function* () {
          yield new TextEncoder().encode("ok");
          throw new Error("socket hang up");
        })(),
      }),
    };
    const droppedResult = await sendWebhookDelivery({
      url: "https://hooks.example.com/drop-after-200",
      event: "webhook.test",
      deliveryId: "D_drop",
      rawBody: body,
      secret,
      network: { mode: "cloud", publicWeb: droppedAfter200 },
    });
    expect(droppedResult.ok).toBe(true);
    expect(droppedResult.httpStatus).toBe(200);
    expect(droppedResult.responseSnippet).toBe("ok");
  });
});

describe("self-hosted HTTP server end-to-end localhost webhook delivery", () => {
  const received: Array<{
    event: string | null;
    deliveryId: string | null;
    timestamp: string | null;
    signature: string | null;
    rawBody: string;
    payload: WebhookPayload;
  }> = [];

  const receiver = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === "/redirect") {
        return new Response(null, { status: 302, headers: { Location: "/hook" } });
      }
      const rawBody = await req.text();
      received.push({
        event: req.headers.get(WEBHOOK_HEADER_EVENT),
        deliveryId: req.headers.get(WEBHOOK_HEADER_DELIVERY),
        timestamp: req.headers.get(WEBHOOK_HEADER_TIMESTAMP),
        signature: req.headers.get(WEBHOOK_HEADER_SIGNATURE),
        rawBody,
        payload: JSON.parse(rawBody) as WebhookPayload,
      });
      return new Response("accepted", { status: 200 });
    },
  });

  afterAll(() => {
    receiver.stop(true);
  });

  test("delivers signed test, comment, and reply webhooks to http://127.0.0.1 and rejects redirects", async () => {
    const sent: MailMessage[] = [];
    const handler = await createCritiqsHandler({
      database: ":memory:",
      mailer: {
        send: async (message) => {
          sent.push(message);
        },
      },
      addressCheck: false,
    });
    try {
      const owner = await signIn(handler, sent, "owner@example.com", "Owner");
      const outsider = await signIn(handler, sent, "guest@example.com", "Guest");
      const projectId = (await owner.api("createProject", { name: "Local Demo", reviewAccess: "anyone" })).body.value as string;

      // Configure @claude agent.
      const agentRes = await owner.api("createProjectAgent", { projectId, handle: "claude", name: "Claude Code" });
      expect(agentRes.status).toBe(200);

      // Non-owner forbidden from webhook CRUD.
      expect((await outsider.api("webhooks", { projectId })).status).toBe(403);

      // Create webhook targeting local 127.0.0.1 HTTP server.
      const hookUrl = `http://127.0.0.1:${receiver.port}/hook`;
      const created = (
        await owner.api("createWebhook", {
          projectId,
          name: "Local Bot",
          url: hookUrl,
          triggers: { commentCreated: true, replyCreated: true, mode: "filtered", tags: [], anyAgent: false, agentHandles: ["claude"] },
        })
      ).body.value as { webhook: { _id: string; secretHint: string }; secret: string };
      expect(created.secret.startsWith("whsec_")).toBe(true);

      // Send test event synchronously and verify HMAC signature.
      const testDelivery = (await owner.api("sendTestWebhook", { projectId, webhookId: created.webhook._id })).body.value as {
        _id: string;
        status: string;
        httpStatus: number;
      };
      expect(testDelivery.status).toBe("delivered");
      expect(testDelivery.httpStatus).toBe(200);
      expect(received).toHaveLength(1);
      expect(received[0]!.event).toBe("webhook.test");
      expect(received[0]!.deliveryId).toBe(testDelivery._id);
      expect(
        await verifyWebhookSignature(created.secret, received[0]!.timestamp!, received[0]!.rawBody, received[0]!.signature!),
      ).toBe(true);

      // Post comment mentioning @claude -> triggers comment.created webhook delivery!
      const threadId = (
        await owner.api("createThread", {
          projectId,
          anchor,
          body: "@claude please fix the padding #design",
          tags: [],
          capture: { status: "failed", failureReason: "test" },
        })
      ).body.value as string;
      await handler.deliverWebhooks();
      expect(received).toHaveLength(2);
      expect(received[1]!.event).toBe("comment.created");
      expect(received[1]!.payload.thread?.id).toBe(threadId);
      expect(received[1]!.payload.comment?.mentionedAgents).toEqual([{ handle: "claude", name: "Claude Code" }]);
      expect(
        await verifyWebhookSignature(created.secret, received[1]!.timestamp!, received[1]!.rawBody, received[1]!.signature!),
      ).toBe(true);

      // Redirecting endpoint must fail and not be followed.
      const redirHook = (
        await owner.api("createWebhook", {
          projectId,
          name: "Redirector",
          url: `http://127.0.0.1:${receiver.port}/redirect`,
          triggers: { commentCreated: true, replyCreated: true, mode: "all", tags: [], anyAgent: false, agentHandles: [] },
        })
      ).body.value as { webhook: { _id: string } };
      const redirResult = (await owner.api("sendTestWebhook", { projectId, webhookId: redirHook.webhook._id })).body.value as {
        status: string;
        httpStatus: number;
        error: string;
      };
      expect(redirResult.status).toBe("failed");
      expect(redirResult.httpStatus).toBe(302);
      expect(received).toHaveLength(2);

      // Cloud metadata link-local addresses are blocked even on self-hosted servers.
      const metaAttempt = await owner.api("createWebhook", {
        projectId,
        name: "Metadata",
        url: "http://169.254.169.254/latest/meta-data",
        triggers: { commentCreated: true, replyCreated: true, mode: "all", tags: [], anyAgent: false, agentHandles: [] },
      });
      expect(metaAttempt.status).toBe(400);

      // Agent reply carries comment.via === "agent" so bots can avoid self-trigger loops.
      expect((await owner.api("reply", { threadId, body: "@claude automated reply", revision: null, via: "agent" })).status).toBe(200);
      await handler.deliverWebhooks();
      expect(received).toHaveLength(3);
      expect(received[2]!.event).toBe("reply.created");
      expect(received[2]!.payload.comment?.via).toBe("agent");

      // Test sends are rate-limited per project (already ran 2 tests above; 8 more succeed, 11th returns 429).
      for (let i = 0; i < 8; i++) {
        expect((await owner.api("sendTestWebhook", { projectId, webhookId: created.webhook._id })).status).toBe(200);
      }
      expect((await owner.api("sendTestWebhook", { projectId, webhookId: created.webhook._id })).status).toBe(429);
    } finally {
      handler.close();
    }
  });

  test("operators can lock down self-hosted webhooks with allowLocalUrls: false", async () => {
    const sent: MailMessage[] = [];
    const handler = await createCritiqsHandler({
      database: ":memory:",
      mailer: {
        send: async (message) => {
          sent.push(message);
        },
      },
      addressCheck: false,
      webhooks: { allowLocalUrls: false },
    });
    try {
      const configRes = await handler.fetch(new Request(`${SITE}/critiqs/critiqs/config`));
      const config = (await configRes.json()) as { webhooks?: { allowLocalUrls: boolean } };
      expect(config.webhooks).toEqual({ allowLocalUrls: false });

      const owner = await signIn(handler, sent, "strict@example.com", "Strict Owner");
      const projectId = (await owner.api("createProject", { name: "Strict Demo" })).body.value as string;
      const localAttempt = await owner.api("createWebhook", {
        projectId,
        name: "Local",
        url: `http://127.0.0.1:${receiver.port}/hook`,
        triggers: { commentCreated: true, replyCreated: true, mode: "all", tags: [], anyAgent: false, agentHandles: [] },
      });
      expect(localAttempt.status).toBe(400);
    } finally {
      handler.close();
    }
  });

  test("single-pass auto-bootstrapped project supports @agent handles and outgoing webhooks after first sign-in", async () => {
    const sent: MailMessage[] = [];
    const beforeCount = received.length;
    const projectId = "p_11111111111111111111111111111111";
    const handler = await createCritiqsHandler({
      database: ":memory:",
      mailer: {
        send: async (message) => {
          sent.push(message);
        },
      },
      addressCheck: false,
      project: { id: projectId, name: "Single-Pass Bot Demo", reviewAccess: "anyone" },
    });
    try {
      const owner = await signIn(handler, sent, "bootstrap-owner@example.com", "Bootstrap Owner");
      expect((await owner.api("createProjectAgent", { projectId, handle: "claude", name: "Claude Code" })).status).toBe(200);
      const created = (
        await owner.api("createWebhook", {
          projectId,
          name: "Bootstrap Bot",
          url: `http://127.0.0.1:${receiver.port}/hook`,
          triggers: { commentCreated: true, replyCreated: true, mode: "filtered", tags: [], anyAgent: true, agentHandles: [] },
        })
      ).body.value as { webhook: { _id: string }; secret: string };
      expect(created.secret.startsWith("whsec_")).toBe(true);

      const threadRes = await owner.api("createThread", {
        projectId,
        anchor,
        body: "@claude check single-pass setup",
        tags: [],
        capture: { status: "failed", failureReason: "test" },
      });
      expect(threadRes.status).toBe(200);
      await handler.deliverWebhooks();
      expect(received.length).toBe(beforeCount + 1);
      const delivery = received[received.length - 1]!;
      expect(delivery.event).toBe("comment.created");
      expect(delivery.payload.project.id).toBe(projectId);
      expect(delivery.payload.comment?.mentionedAgents).toEqual([{ handle: "claude", name: "Claude Code" }]);
      expect(await verifyWebhookSignature(created.secret, delivery.timestamp!, delivery.rawBody, delivery.signature!)).toBe(true);
    } finally {
      handler.close();
    }
  });
});
