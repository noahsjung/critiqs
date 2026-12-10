import { expect, test } from "bun:test";
import { verifyWebhookSignature, type WebhookPayload } from "@critiqs/core";
import { decryptWebhookSecret, webhookSecretBinding } from "../src/ai/secrets.ts";
import * as ops from "../src/operations.ts";
import { deleteProject } from "../src/project-deletion.ts";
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
} from "../src/webhooks/operations.ts";
import { anchor, type ContractBackend, reviewer } from "./contract.ts";

const TEST_KEY = "test-webhook-encryption-key-at-least-32-bytes-long";
const failedCapture = { status: "failed" as const, failureReason: "test" };

export function defineWebhooksContract(name: string, create: () => ContractBackend) {
  test(`${name}: owners manage @agent handles and webhooks; non-owners cannot`, async () => {
    const backend = create();
    const owner = reviewer("Dana");
    const outsider = reviewer("Alex");
    await backend.run((s) => ops.syncReviewer(s, outsider));
    const projectId = await backend.run((s) => ops.createProject(s, owner, { name: "Checkout", reviewAccess: "anyone" }));

    const claude = await backend.run((s) => createProjectAgent(s, owner, { projectId, handle: "@Claude", name: "Claude Code" }));
    expect(claude.handle).toBe("claude");
    expect(claude.name).toBe("Claude Code");

    // Duplicate handle rejected.
    await expect(backend.run((s) => createProjectAgent(s, owner, { projectId, handle: "claude", name: "Dup" }))).rejects.toThrow(
      "already exists",
    );

    // Non-owner reviewer can read agents for autocomplete, but cannot create/edit/delete agents or read/manage webhooks.
    expect(await backend.run((s) => listProjectAgents(s, outsider, { projectId }))).toHaveLength(1);
    await expect(backend.run((s) => createProjectAgent(s, outsider, { projectId, handle: "rogue", name: "Rogue" }))).rejects.toThrow(
      "Only the project's owners",
    );
    await expect(backend.run((s) => listWebhooks(s, outsider, { projectId }))).rejects.toThrow("Only the project's owners");

    // Create webhook returns secret once, never in listWebhooks.
    const created = await backend.run((s) =>
      createWebhook(
        s,
        owner,
        {
          projectId,
          name: "Agent router",
          url: "https://hooks.example.com/agent",
          triggers: {
            commentCreated: true,
            replyCreated: true,
            mode: "filtered",
            tags: ["Bug"],
            anyAgent: false,
            agentHandles: ["claude"],
          },
        },
        { allowLocalUrls: false, encryptionKey: TEST_KEY },
      ),
    );
    expect(created.secret.startsWith("whsec_")).toBe(true);
    expect(created.webhook.secretHint).toBe(created.secret.slice(-4));
    expect((created.webhook as unknown as Record<string, unknown>).secret).toBeUndefined();

    const listed = await backend.run((s) => listWebhooks(s, owner, { projectId }));
    expect(listed).toHaveLength(1);
    expect(listed[0]!.secretHint).toBe(created.secret.slice(-4));
    expect((listed[0] as unknown as Record<string, unknown>).secret).toBeUndefined();

    // Non-owner cannot rotate, edit, delete, or read deliveries.
    await expect(
      backend.run((s) => rotateWebhookSecret(s, outsider, { projectId, webhookId: created.webhook._id }, { encryptionKey: TEST_KEY })),
    ).rejects.toThrow("Only the project's owners");
    await expect(
      backend.run((s) => listWebhookDeliveries(s, outsider, { projectId, webhookId: created.webhook._id })),
    ).rejects.toThrow("Only the project's owners");

    // Renaming agent keeps webhook handle filter synchronized.
    const renamed = await backend.run((s) =>
      updateProjectAgent(s, owner, { projectId, agentId: claude._id, handle: "claude-code", name: "Claude Code Agent" }),
    );
    expect(renamed.handle).toBe("claude-code");
    const afterRename = await backend.run((s) => listWebhooks(s, owner, { projectId }));
    expect(afterRename[0]!.triggers.agentHandles).toEqual(["claude-code"]);

    // Rotate secret produces a different secret and updates secretHint.
    const rotated = await backend.run((s) =>
      rotateWebhookSecret(s, owner, { projectId, webhookId: created.webhook._id }, { encryptionKey: TEST_KEY }),
    );
    expect(rotated.secret).not.toBe(created.secret);
    expect(rotated.webhook.secretHint).toBe(rotated.secret.slice(-4));

    // Update & delete agent and webhook.
    const updated = await backend.run((s) =>
      updateWebhook(s, owner, { projectId, webhookId: created.webhook._id, enabled: false }, { allowLocalUrls: false }),
    );
    expect(updated.enabled).toBe(false);
    await backend.run((s) => deleteProjectAgent(s, owner, { projectId, agentId: claude._id }));
    expect(await backend.run((s) => listProjectAgents(s, owner, { projectId }))).toHaveLength(0);
    await backend.run((s) => deleteWebhook(s, owner, { projectId, webhookId: created.webhook._id }));
    expect(await backend.run((s) => listWebhooks(s, owner, { projectId }))).toHaveLength(0);
  });

  test(`${name}: comments and replies enqueue matching webhooks, extract @agent mentions without leaking to email`, async () => {
    const backend = create();
    const owner = reviewer("Dana");
    const projectId = await backend.run((s) =>
      ops.createProject(s, owner, { name: "Pilot App", reviewUrl: "https://proto.example.com", reviewAccess: "anyone" }),
    );
    await backend.run((s) => createProjectAgent(s, owner, { projectId, handle: "claude", name: "Claude Code" }));
    await backend.run((s) => createProjectAgent(s, owner, { projectId, handle: "design-bot", name: "Design Bot" }));

    const allHook = await backend.run((s) =>
      createWebhook(
        s,
        owner,
        {
          projectId,
          name: "All comments",
          url: "https://hooks.example.com/all",
          triggers: { commentCreated: true, replyCreated: false, mode: "all", tags: [], anyAgent: false, agentHandles: [] },
        },
        { allowLocalUrls: false, encryptionKey: TEST_KEY },
      ),
    );
    const agentHook = await backend.run((s) =>
      createWebhook(
        s,
        owner,
        {
          projectId,
          name: "Claude only",
          url: "https://hooks.example.com/claude",
          triggers: { commentCreated: true, replyCreated: true, mode: "filtered", tags: [], anyAgent: false, agentHandles: ["claude"] },
        },
        { allowLocalUrls: false, encryptionKey: TEST_KEY },
      ),
    );
    const tagHook = await backend.run((s) =>
      createWebhook(
        s,
        owner,
        {
          projectId,
          name: "Bug tag",
          url: "https://hooks.example.com/bug",
          triggers: { commentCreated: true, replyCreated: true, mode: "filtered", tags: ["Bug"], anyAgent: false, agentHandles: [] },
        },
        { allowLocalUrls: false, encryptionKey: TEST_KEY },
      ),
    );

    const threadId = await backend.run((s) =>
      ops.createThread(
        s,
        owner,
        {
          projectId,
          anchor,
          body: "Hey @claude can you look at this #bug?",
          tags: [],
          capture: failedCapture,
        },
        { website: "https://critiqs.app", captureBaseUrl: "https://api.critiqs.app" },
      ),
    );

    // Verify agent mention stored on message without polluting human mentions or email deliveries.
    const detail = await backend.run((s) => ops.getThread(s, owner, { threadId }, { numItems: 20, cursor: null }));
    expect(detail.page[0]!.mentions).toEqual([]);
    expect(detail.page[0]!.agentMentions).toEqual([{ _id: expect.any(String), handle: "claude", name: "Claude Code" }]);
    const emailDue = await backend.run((s) => s.deliveries.due(Date.now() + 120_000, 10));
    expect(emailDue).toHaveLength(0);

    // All three webhooks matched the initial comment.
    const allDeliveries = await backend.run((s) => listWebhookDeliveries(s, owner, { projectId, webhookId: allHook.webhook._id }));
    const claudeDeliveries = await backend.run((s) => listWebhookDeliveries(s, owner, { projectId, webhookId: agentHook.webhook._id }));
    const bugDeliveries = await backend.run((s) => listWebhookDeliveries(s, owner, { projectId, webhookId: tagHook.webhook._id }));
    expect(allDeliveries).toHaveLength(1);
    expect(claudeDeliveries).toHaveLength(1);
    expect(bugDeliveries).toHaveLength(1);

    // Claim, verify decrypted secret and payload contents, then simulate retry + delivery.
    const claimToken = "claim-1";
    const claimed = await backend.run((s) => claimWebhookDeliveries(s, { claimToken, limit: 10, now: Date.now() + 1000 }));
    expect(claimed).toHaveLength(3);
    const prepared = await backend.run((s) => prepareWebhookDelivery(s, { deliveryId: claudeDeliveries[0]!._id, claimToken }));
    expect(prepared.kind).toBe("ready");
    if (prepared.kind === "ready") {
      const secret = await decryptWebhookSecret(
        TEST_KEY,
        webhookSecretBinding(prepared.webhook.projectId, prepared.webhook.secretId),
        prepared.webhook.secret,
      );
      expect(secret).toBe(agentHook.secret);
      const parsed = JSON.parse(prepared.delivery.payloadJson) as WebhookPayload;
      expect(parsed.event).toBe("comment.created");
      expect(parsed.deliveryId).toBe(prepared.delivery._id);
      expect(parsed.project.slug).toBe("pilot-app");
      expect(parsed.thread?.url).toContain("https://critiqs.app/t#");
      expect(parsed.comment?.mentionedAgents).toEqual([{ handle: "claude", name: "Claude Code" }]);
    }

    // Complete first attempt with retryable 503 -> back to pending with backoff.
    const now = Date.now() + 2000;
    await backend.run((s) =>
      completeWebhookDeliveries(s, {
        claimToken,
        outcomes: [
          {
            deliveryId: claudeDeliveries[0]!._id,
            result: { ok: false, retryable: true, httpStatus: 503, responseSnippet: "unavailable", error: "HTTP 503", durationMs: 40 },
          },
        ],
        now,
      }),
    );
    const afterRetry = await backend.run((s) => listWebhookDeliveries(s, owner, { projectId, webhookId: agentHook.webhook._id }));
    expect(afterRetry[0]!.status).toBe("pending");
    expect(afterRetry[0]!.attempts).toBe(1);
    expect(afterRetry[0]!.dueAt).toBe(now + 30_000);

    // Reply mentioning @design-bot only: allHook (comments only) and agentHook (@claude only) don't match, tagHook (thread has #bug) matches!
    await backend.run((s) =>
      ops.reply(s, owner, { threadId, body: "Handing off to @design-bot", revision: null }),
    );
    expect((await backend.run((s) => listWebhookDeliveries(s, owner, { projectId, webhookId: allHook.webhook._id }))).length).toBe(1);
    expect((await backend.run((s) => listWebhookDeliveries(s, owner, { projectId, webhookId: agentHook.webhook._id }))).length).toBe(1);
    expect((await backend.run((s) => listWebhookDeliveries(s, owner, { projectId, webhookId: tagHook.webhook._id }))).length).toBe(2);

    // Test event lifecycle + cleanup + soft-delete cancellation.
    const preparedTest = await backend.run((s) => prepareTestWebhook(s, owner, { projectId, webhookId: allHook.webhook._id, now }));
    const finishedTest = await backend.run((s) =>
      finishTestWebhook(s, {
        deliveryId: preparedTest.delivery._id,
        result: { ok: true, retryable: false, httpStatus: 200, responseSnippet: "ok", error: null, durationMs: 12 },
        now,
      }),
    );
    expect(finishedTest.status).toBe("delivered");
    expect(finishedTest.httpStatus).toBe(200);
    expect(await verifyWebhookSignature("unused", 1, "{}", "v1=00")).toBe(false);

    // Soft-deleting the project cancels pending webhook deliveries.
    await backend.run((s) => deleteProject(s, owner, { projectId }, now + 5000));
    const cancelled = await backend.run((s) => s.webhookDeliveries.get(claudeDeliveries[0]!._id));
    expect(cancelled?.status).toBe("failed");

    // Cleanup removes finished deliveries older than 30 days.
    const removed = await backend.run((s) => cleanUpWebhookDeliveries(s, now + 35 * 24 * 60 * 60 * 1000, 100));
    expect(removed).toBeGreaterThanOrEqual(1);
  });
}
