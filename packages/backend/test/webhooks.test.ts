import { afterEach, beforeEach, expect, test } from "bun:test";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { anchor, reviewer, setup } from "./harness";

const prevEncryptionKey = process.env.CRITIQS_AI_ENCRYPTION_KEY;
const prevIssuer = process.env.CRITIQS_AUTH_ISSUER;

beforeEach(() => {
  process.env.CRITIQS_AI_ENCRYPTION_KEY = "convex-test-webhook-encryption-key-32-bytes-min";
  process.env.CRITIQS_AUTH_ISSUER = "https://auth.critiqs.test";
});

afterEach(() => {
  if (prevEncryptionKey === undefined) delete process.env.CRITIQS_AI_ENCRYPTION_KEY;
  else process.env.CRITIQS_AI_ENCRYPTION_KEY = prevEncryptionKey;
  if (prevIssuer === undefined) delete process.env.CRITIQS_AUTH_ISSUER;
  else process.env.CRITIQS_AUTH_ISSUER = prevIssuer;
});

test("Convex /critiqs/config advertises webhooks with allowLocalUrls: false", async () => {
  const t = setup();
  const res = await t.fetch("/critiqs/config");
  expect(res.status).toBe(200);
  const body = (await res.json()) as { webhooks?: { allowLocalUrls: boolean } };
  expect(body.webhooks).toEqual({ allowLocalUrls: false });
});

test("Convex webhooks enforce HTTPS-only public hosts, owner auth, encrypted secrets, and test SSRF block", async () => {
  const t = setup();
  const owner = t.withIdentity(reviewer("Dana"));
  const guest = t.withIdentity(reviewer("Alex"));
  await guest.mutation(api.users.sync, {});
  const projectId = await owner.mutation(api.projects.create, { name: "Cloud App", reviewAccess: "anyone" });

  // Owner configures @claude agent.
  const agent = await owner.mutation(api.webhooks.createAgent, { projectId, handle: "@claude", name: "Claude Code" });
  expect(agent.handle).toBe("claude");
  expect(await guest.query(api.webhooks.listAgents, { projectId })).toHaveLength(1);
  await expect(guest.mutation(api.webhooks.createAgent, { projectId, handle: "evil", name: "Evil" })).rejects.toThrow("Only the project's owners");

  // Cloud rejects HTTP and loopback/private/metadata URLs at create time.
  const triggers = {
    commentCreated: true,
    replyCreated: true,
    mode: "filtered" as const,
    tags: [],
    anyAgent: false,
    agentHandles: ["claude"],
  };
  for (const badUrl of [
    "http://hooks.example.com/hook",
    "https://localhost:3001/hook",
    "https://127.0.0.1/hook",
    "https://169.254.169.254/latest/meta-data",
    "https://10.0.0.1/hook",
    "https://[::1]/hook",
  ]) {
    await expect(owner.mutation(api.webhooks.create, { projectId, name: "Bad", url: badUrl, triggers })).rejects.toThrow();
  }

  // Non-owner cannot list or create webhooks.
  await expect(guest.query(api.webhooks.list, { projectId })).rejects.toThrow("Only the project's owners");
  await expect(
    guest.mutation(api.webhooks.create, { projectId, name: "Nope", url: "https://hooks.example.com/hook", triggers }),
  ).rejects.toThrow("Only the project's owners");

  // Valid HTTPS webhook stores encrypted secret (never plaintext in DB or list query).
  const created = await owner.mutation(api.webhooks.create, {
    projectId,
    name: "Claude Bot",
    url: "https://hooks.example.com/critiqs",
    triggers,
  });
  expect(created.secret.startsWith("whsec_")).toBe(true);
  const rawDoc = await t.run((ctx) => ctx.db.get(created.webhook._id as Id<"webhooks">));
  expect(rawDoc?.secret.ciphertext).toBeDefined();
  expect(rawDoc?.secret.ciphertext).not.toContain(created.secret);
  expect(JSON.stringify(rawDoc)).not.toContain(created.secret);

  const listed = await owner.query(api.webhooks.list, { projectId });
  expect(listed).toHaveLength(1);
  expect(listed[0]!.secretHint).toBe(created.secret.slice(-4));

  // Rotate secret changes secretHint and ciphertext.
  const rotated = await owner.mutation(api.webhooks.rotateSecret, {
    projectId,
    webhookId: created.webhook._id as Id<"webhooks">,
  });
  expect(rotated.secret).not.toBe(created.secret);
  expect(rotated.webhook.secretHint).toBe(rotated.secret.slice(-4));

  // Posting a comment mentioning @claude records agentMentions and enqueues a delivery.
  const threadId = await owner.mutation(api.threads.create, {
    projectId,
    anchor,
    body: "Hey @claude fix this layout",
    tags: [],
    capture: { status: "failed", failureReason: "test" },
  });
  const detail = await owner.query(api.threads.get, { threadId, paginationOpts: { numItems: 20, cursor: null } });
  expect(detail.page[0]!.agentMentions).toEqual([{ _id: agent._id, handle: "claude", name: "Claude Code" }]);
  expect(detail.page[0]!.mentions).toEqual([]);

  const deliveries = await owner.query(api.webhooks.deliveries, {
    projectId,
    webhookId: created.webhook._id as Id<"webhooks">,
  });
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0]!.event).toBe("comment.created");

  // Non-owner cannot trigger sendTest.
  await expect(
    guest.action(api.webhookDelivery.sendTest, {
      projectId,
      webhookId: created.webhook._id as Id<"webhooks">,
    }),
  ).rejects.toThrow("Only the project's owners");

  // Hard project purge cleans up projectAgents, webhooks, and webhookDeliveries.
  await t.run(async (ctx) => {
    await ctx.db.patch(projectId, { deletedAt: Date.now() - 40 * 86_400_000, purgeAfter: Date.now() - 1000 });
  });
  await t.action(internal.projectPurge.run, {});
  const remaining = await t.run(async (ctx) => ({
    agents: await ctx.db.query("projectAgents").collect(),
    hooks: await ctx.db.query("webhooks").collect(),
    deliveries: await ctx.db.query("webhookDeliveries").collect(),
  }));
  expect(remaining).toEqual({ agents: [], hooks: [], deliveries: [] });
});
