import { describe, expect, test } from "bun:test";
import {
  buildTestWebhookPayload,
  buildWebhookEventPayload,
  cleanAgentName,
  cleanWebhookName,
  extractAgentMentions,
  matchesWebhookTriggers,
  normalizeAgentHandle,
  normalizeWebhookTriggers,
  projectSlug,
  signWebhookPayload,
  validateWebhookUrl,
  verifyWebhookSignature,
  type Anchor,
  type WebhookTriggers,
} from "../src/index.ts";

describe("agent handle and name validation", () => {
  test("normalizes valid handles and rejects malformed ones", () => {
    expect(normalizeAgentHandle("@Claude")).toBe("claude");
    expect(normalizeAgentHandle("  design-bot_2  ")).toBe("design-bot_2");
    expect(normalizeAgentHandle("ai")).toBe("ai");
    expect(normalizeAgentHandle("a")).toBeNull();
    expect(normalizeAgentHandle("-bot")).toBeNull();
    expect(normalizeAgentHandle("bot-")).toBeNull();
    expect(normalizeAgentHandle("has space")).toBeNull();
    expect(normalizeAgentHandle("@@double")).toBeNull();
    expect(normalizeAgentHandle("a".repeat(41))).toBeNull();
  });

  test("validates agent and webhook names", () => {
    expect(cleanAgentName("  Claude Code  ")).toBe("Claude Code");
    expect(cleanAgentName("")).toBeNull();
    expect(cleanAgentName("line1\nline2")).toBeNull();
    expect(cleanWebhookName("Design triage bot")).toBe("Design triage bot");
    expect(cleanWebhookName("x".repeat(81))).toBeNull();
  });
});

describe("webhook URL validation", () => {
  test("cloud mode requires public https URLs and rejects private/local hosts", () => {
    expect(validateWebhookUrl("https://hooks.example.com/critiqs", { allowLocalUrls: false })).toEqual({
      ok: true,
      url: "https://hooks.example.com/critiqs",
    });
    expect(validateWebhookUrl("https://hooks.example.com:8443/critiqs", { allowLocalUrls: false })).toEqual({
      ok: true,
      url: "https://hooks.example.com:8443/critiqs",
    });
    expect(validateWebhookUrl("https://hooks.example.com:22/critiqs", { allowLocalUrls: false }).ok).toBe(false);
    expect(validateWebhookUrl("https://hooks.example.com:8080/critiqs", { allowLocalUrls: false }).ok).toBe(false);
    expect(validateWebhookUrl("http://hooks.example.com/critiqs", { allowLocalUrls: false }).ok).toBe(false);
    expect(validateWebhookUrl("https://localhost:3000/hook", { allowLocalUrls: false }).ok).toBe(false);
    expect(validateWebhookUrl("https://127.0.0.1/hook", { allowLocalUrls: false }).ok).toBe(false);
    expect(validateWebhookUrl("https://169.254.169.254/latest/meta-data", { allowLocalUrls: false }).ok).toBe(false);
    expect(validateWebhookUrl("https://10.0.0.5/hook", { allowLocalUrls: false }).ok).toBe(false);
    expect(validateWebhookUrl("https://[::1]/hook", { allowLocalUrls: false }).ok).toBe(false);
    expect(validateWebhookUrl("https://[::7f00:1]/hook", { allowLocalUrls: false }).ok).toBe(false);
    expect(validateWebhookUrl("https://[64:ff9b::7f00:1]/hook", { allowLocalUrls: false }).ok).toBe(false);
    expect(validateWebhookUrl("https://[2002:7f00:1::]/hook", { allowLocalUrls: false }).ok).toBe(false);
    expect(validateWebhookUrl("https://user:pass@hooks.example.com/hook", { allowLocalUrls: false }).ok).toBe(false);
  });

  test("self-hosted mode allows localhost, loopback, and LAN HTTP URLs while blocking cloud metadata", () => {
    expect(validateWebhookUrl("http://localhost:3001/webhook", { allowLocalUrls: true })).toEqual({
      ok: true,
      url: "http://localhost:3001/webhook",
    });
    expect(validateWebhookUrl("http://127.0.0.1:4567/hook", { allowLocalUrls: true })).toEqual({
      ok: true,
      url: "http://127.0.0.1:4567/hook",
    });
    expect(validateWebhookUrl("http://192.168.1.42:8080/bot", { allowLocalUrls: true })).toEqual({
      ok: true,
      url: "http://192.168.1.42:8080/bot",
    });
    expect(validateWebhookUrl("http://169.254.169.254/latest/meta-data", { allowLocalUrls: true }).ok).toBe(false);
    expect(validateWebhookUrl("http://[fe80::1]/hook", { allowLocalUrls: true }).ok).toBe(false);
    expect(validateWebhookUrl("http://metadata.google.internal/computeMetadata/v1/", { allowLocalUrls: true }).ok).toBe(false);
    expect(validateWebhookUrl("ftp://127.0.0.1/hook", { allowLocalUrls: true }).ok).toBe(false);
    expect(validateWebhookUrl("http://user:pass@localhost:3001/hook", { allowLocalUrls: true }).ok).toBe(false);
  });
});

describe("extractAgentMentions", () => {
  const agents = [
    { _id: "ag_1", handle: "claude", name: "Claude Code" },
    { _id: "ag_2", handle: "design-bot", name: "Design Bot" },
  ];

  test("extracts known agent handles and ignores unknown or email addresses", () => {
    const found = extractAgentMentions("Hey @claude, please check with @design-bot! Not test@claude.com or @unknown.", agents);
    expect(found).toEqual([
      { _id: "ag_1", handle: "claude", name: "Claude Code" },
      { _id: "ag_2", handle: "design-bot", name: "Design Bot" },
    ]);
  });

  test("deduplicates repeated handles and preserves case-insensitive matching", () => {
    const found = extractAgentMentions("@CLAUDE and (@claude) again.", agents);
    expect(found).toEqual([{ _id: "ag_1", handle: "claude", name: "Claude Code" }]);
  });

  test("excludes spans claimed by human mentions", () => {
    const found = extractAgentMentions("Looping in @claude and @design-bot", agents, [{ label: "claude" }]);
    expect(found).toEqual([{ _id: "ag_2", handle: "design-bot", name: "Design Bot" }]);
  });
});

describe("trigger normalization and matching", () => {
  test("validates trigger combinations", () => {
    expect(
      normalizeWebhookTriggers({
        commentCreated: false,
        replyCreated: false,
        mode: "all",
        tags: [],
        anyAgent: false,
        agentHandles: [],
      }).ok,
    ).toBe(false);

    expect(
      normalizeWebhookTriggers({
        commentCreated: true,
        replyCreated: true,
        mode: "filtered",
        tags: [],
        anyAgent: false,
        agentHandles: [],
      }).ok,
    ).toBe(false);

    const normalized = normalizeWebhookTriggers({
      commentCreated: true,
      replyCreated: false,
      mode: "filtered",
      tags: ["Bug", "#bug", "UX copy change"],
      anyAgent: false,
      agentHandles: ["@Claude", "claude"],
    });
    expect(normalized).toEqual({
      ok: true,
      triggers: {
        commentCreated: true,
        replyCreated: false,
        mode: "filtered",
        tags: ["bug", "ux-copy-change"],
        anyAgent: false,
        agentHandles: ["claude"],
      },
    });
  });

  test("matches all comments/replies, tags, specific agents, and any agent", () => {
    const allCommentsOnly: WebhookTriggers = {
      commentCreated: true,
      replyCreated: false,
      mode: "all",
      tags: [],
      anyAgent: false,
      agentHandles: [],
    };
    expect(matchesWebhookTriggers(allCommentsOnly, { event: "comment.created", tags: [], mentionedAgentHandles: [] })).toBe(true);
    expect(matchesWebhookTriggers(allCommentsOnly, { event: "reply.created", tags: [], mentionedAgentHandles: [] })).toBe(false);

    const tagAndAgent: WebhookTriggers = {
      commentCreated: true,
      replyCreated: true,
      mode: "filtered",
      tags: ["bug"],
      anyAgent: false,
      agentHandles: ["claude"],
    };
    expect(matchesWebhookTriggers(tagAndAgent, { event: "comment.created", tags: ["Bug"], mentionedAgentHandles: [] })).toBe(true);
    expect(matchesWebhookTriggers(tagAndAgent, { event: "reply.created", tags: [], mentionedAgentHandles: ["claude"] })).toBe(true);
    expect(matchesWebhookTriggers(tagAndAgent, { event: "reply.created", tags: ["Design"], mentionedAgentHandles: ["other"] })).toBe(false);

    const anyAgentTrigger: WebhookTriggers = {
      commentCreated: true,
      replyCreated: true,
      mode: "filtered",
      tags: [],
      anyAgent: true,
      agentHandles: [],
    };
    expect(matchesWebhookTriggers(anyAgentTrigger, { event: "reply.created", tags: [], mentionedAgentHandles: ["design-bot"] })).toBe(true);
    expect(matchesWebhookTriggers(anyAgentTrigger, { event: "reply.created", tags: ["bug"], mentionedAgentHandles: [] })).toBe(false);
  });
});

describe("payload building and HMAC-SHA256 signing", () => {
  const anchor: Anchor = {
    screen: "/settings",
    viewState: { tab: "webhooks" },
    scope: "shared",
    target: {
      purposeId: "settings.save",
      recordKey: "proj-1",
      clues: {
        tagName: "button",
        role: "button",
        label: "Save",
        path: "main>form>button:1",
      },
    },
    evidence: {
      url: "https://proto.example.com/settings",
      viewport: { width: 1280, height: 800 },
      marker: { x: 10, y: 20, width: 100, height: 40 },
      capturedAt: 1_765_378_800_000,
      revision: "v1.2.3",
      userAgent: null,
      persona: "Admin",
    },
  };

  test("builds rich comment payload and test payload", () => {
    expect(projectSlug("Acme Checkout (v2)")).toBe("acme-checkout-v2");
    const payload = buildWebhookEventPayload({
      event: "comment.created",
      deliveryId: "wd_123",
      timestampMs: 1_765_378_800_000,
      project: { id: "p_1", name: "Acme Checkout", reviewUrl: "https://proto.example.com" },
      thread: {
        id: "t_1",
        url: "https://critiqs.app/t/abc",
        status: "open",
        anchor,
        tags: ["Bug"],
        tickets: [{ tracker: "linear", key: "ENG-42", title: "Fix button", url: "https://linear.app/acme/ENG-42", status: "In Progress" }],
        screenshotUrl: "https://backend.example.com/capture?threadId=t_1",
      },
      comment: {
        id: "m_1",
        body: "@claude fix #bug on save button",
        createdAt: 1_765_378_800_000,
        author: { id: "u_1", name: "Dana" },
        via: "agent",
        hashtags: ["bug"],
        mentionedAgents: [{ handle: "claude", name: "Claude Code" }],
        mentionedPeople: [{ id: "u_2", name: "Alex", label: "Alex" }],
      },
    });
    expect(payload.version).toBe(1);
    expect(payload.project.slug).toBe("acme-checkout");
    expect(payload.thread?.anchor.purposeId).toBe("settings.save");
    expect(payload.thread?.anchor.label).toBe("Save");
    expect(payload.thread?.anchor.path).toBe("main>form>button:1");
    expect(payload.thread?.tickets[0]?.key).toBe("ENG-42");
    expect(payload.comment?.via).toBe("agent");
    expect(payload.comment?.mentionedAgents).toEqual([{ handle: "claude", name: "Claude Code" }]);

    const testPayload = buildTestWebhookPayload({
      deliveryId: "wd_test",
      timestampMs: 1_765_378_800_000,
      project: { id: "p_1", name: "Acme Checkout", reviewUrl: null },
      actor: { id: "u_1", name: "Dana" },
    });
    expect(testPayload.event).toBe("webhook.test");
    expect(testPayload.thread).toBeNull();
  });

  test("signs and verifies payloads with replay tolerance and tamper rejection", async () => {
    const secret = "whsec_test_secret_1234567890abcdef";
    const ts = 1_765_378_800;
    const rawBody = JSON.stringify({ event: "webhook.test", deliveryId: "wd_1" });
    const signature = await signWebhookPayload(secret, ts, rawBody);

    expect(signature).toMatch(/^v1=[0-9a-f]{64}$/);
    expect(await verifyWebhookSignature(secret, ts, rawBody, signature, { nowSeconds: ts + 10 })).toBe(true);
    expect(await verifyWebhookSignature(secret, String(ts), rawBody, signature, { nowSeconds: ts + 10 })).toBe(true);
    expect(await verifyWebhookSignature(secret, ts, rawBody + " ", signature, { nowSeconds: ts + 10 })).toBe(false);
    expect(await verifyWebhookSignature("whsec_wrong", ts, rawBody, signature, { nowSeconds: ts + 10 })).toBe(false);
    expect(await verifyWebhookSignature(secret, ts, rawBody, signature, { nowSeconds: ts + 400 })).toBe(false);
    expect(await verifyWebhookSignature(secret, ts, rawBody, "v2=" + signature.slice(3), { nowSeconds: ts })).toBe(false);
  });
});
