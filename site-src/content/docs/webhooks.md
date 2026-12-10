---
title: Outgoing agent webhooks
description: Send signed HTTP POST webhooks to your bots and coding agents when comments, replies, tags, or @agent mentions happen.
section: Agents
order: 5
---

Outgoing agent webhooks push Critiqs feedback to your own bots, automation pipelines, and coding agents as soon as reviewers post comments or replies. They work on both **Critiqs Cloud** and **self-hosted servers** (`critiqs-react/server` on SQLite or Postgres).

## Set up `@agent` handles and webhooks

Only a project's owners (its creator or organization admins) can create, edit, rotate, test, or delete webhooks and `@agent` handles.

1. Open your project's settings in Critiqs (**Tags and AI** -> **Webhooks**, or **Agent webhooks** in the Browse-mode Project panel).
2. Under **Agents**, add one or more `@agent` handles (for example `@claude` or `@design-bot`) with a display name.
   - Reviewers can type `@` in any comment or reply to pick a configured agent, clearly badged as **Agent**.
   - Mentioning an `@agent` never sends mention or reply emails to bots and never alters human `@mentions`.
3. Under **Webhooks**, click **Add webhook**, enter a name and endpoint URL, and choose your trigger rules:
   - **Events:** new comments (`comment.created`), replies (`reply.created`), or both.
   - **Deliver for:** all enabled comments and replies, or only events matching selected project tags and/or `@agent` mentions (specific handles or any `@agent`).
4. Copy the `whsec_...` signing secret shown once on creation. Use **Send test event** to verify your endpoint immediately and inspect the result under **Recent deliveries**.

## Verify webhook signatures

Every outgoing webhook request includes these headers:

| Header | Description |
| --- | --- |
| `X-Critiqs-Event` | `comment.created`, `reply.created`, or `webhook.test` |
| `X-Critiqs-Delivery` | Unique delivery ID, stable across retries (use as an idempotency key) |
| `X-Critiqs-Timestamp` | Unix timestamp in seconds when the payload was signed |
| `X-Critiqs-Signature` | `v1=<hex>` HMAC-SHA256 of `${timestamp}.${rawBody}` using your signing secret |

Always verify the signature against the **raw request body** before parsing JSON, and reject stale timestamps (for example older than 5 minutes):

```ts
import crypto from "node:crypto";

export function verifyCritiqsWebhook(
  secret: string,
  timestamp: string,
  rawBody: string,
  signatureHeader: string,
  toleranceSeconds = 300,
): boolean {
  const ts = Number(timestamp);
  if (!Number.isSafeInteger(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > toleranceSeconds) {
    return false;
  }
  if (!signatureHeader.startsWith("v1=")) return false;
  const provided = Buffer.from(signatureHeader.slice(3), "hex");
  const expected = crypto.createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest();
  return provided.length === expected.length && crypto.timingSafeEqual(provided, expected);
}
```

If you need to rotate a secret, open the webhook in settings and click **Rotate secret**. The previous secret stops working immediately and the new secret is displayed once.

## Event payload schema

All webhook payloads use `version: 1`:

```json
{
  "version": 1,
  "event": "comment.created",
  "deliveryId": "D_...",
  "timestamp": "2026-12-10T15:00:00.000Z",
  "project": {
    "id": "...",
    "name": "Acme Checkout",
    "slug": "acme-checkout",
    "reviewUrl": "https://proto.example.com"
  },
  "thread": {
    "id": "...",
    "url": "https://critiqs.app/t#...",
    "status": "open",
    "pageUrl": "https://proto.example.com/checkout",
    "screen": "/checkout",
    "anchor": {
      "purposeId": "checkout.submit",
      "tagName": "button",
      "role": "button",
      "label": "Pay now",
      "path": "main:1/button:1",
      "scope": "shared",
      "recordKey": null,
      "viewState": {},
      "revision": "v1.2.0",
      "persona": null
    },
    "tags": ["Bug"],
    "tickets": [],
    "screenshotUrl": "https://.../capture?threadId=..."
  },
  "comment": {
    "id": "...",
    "body": "@claude fix the button spacing #bug",
    "createdAt": "2026-12-10T15:00:00.000Z",
    "author": {
      "id": "...",
      "name": "Dana"
    },
    "via": null,
    "hashtags": ["bug"],
    "mentionedAgents": [
      { "handle": "claude", "name": "Claude Code" }
    ],
    "mentionedPeople": []
  }
}
```

For `webhook.test` deliveries, `thread` is `null` and `comment` contains a sample test message. Replies posted by an agent set `comment.via` to `"agent"`, so bots can ignore their own replies and avoid webhook loops.

## Retries and security

- **Retries:** Queued `comment.created` and `reply.created` deliveries retry up to 6 times with backoff (`30s`, `2m`, `10m`, `30m`, `2h`) on `429`, `5xx`, timeouts, or network errors. `4xx` responses (other than `429`) and `3xx` redirects fail immediately without retrying.
- **No redirects:** Critiqs never follows `3xx` redirects on outgoing webhooks.
- **Critiqs Cloud:** Requires public `https://` endpoints on port `443` or `8443`. Loopback, RFC 1918 private ranges, link-local and cloud metadata addresses (`169.254.169.254`), private/non-global IPv6 ranges, and DNS rebinding are blocked, with a 10-second timeout, 4 KiB response read cap, and a 10/minute per-project rate limit on test sends. Signing secrets are encrypted at rest with AES-256-GCM.
- **Self-hosted servers:** Allow `http://localhost`, `127.0.0.1`, and LAN/private addresses by default so local bots and agents can receive webhooks directly (while still blocking cloud metadata link-local addresses, signing every request with HMAC-SHA256, enforcing bounded timeouts and response limits, and encrypting signing secrets at rest). Operators who want public-HTTPS-only rules on self-hosted can pass `webhooks: { allowLocalUrls: false }` to `createCritiqsHandler`.
