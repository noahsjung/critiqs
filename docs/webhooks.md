# Outgoing Agent Webhooks

Outgoing agent webhooks let a project's owners connect bots and coding agents to Critiqs feedback in real time. Reviewers can also mention configured `@agent` handles directly in comments and replies without affecting human `@mentions` or email notifications.

## Project `@agent` handles

Project owners configure named `@agent` handles in Project Settings (**Tags and AI** -> **Webhooks** -> **Agents**, or **Agent webhooks** in the Browse-mode Project panel):

- Handles are lowercase (`2–40` characters matching `^[a-z0-9][a-z0-9_-]{0,38}[a-z0-9]$`), stored without a leading `@`, and unique per project (up to 25 per project).
- Display names are 1–60 characters.
- Reviewers who can review the project see configured `@agent` handles in the `@` mention autocomplete menu, badged with **Agent**.
- Choosing or typing `@<handle>` extracts structured `agentMentions` on the message (`messages.agentMentions` in Convex; `messages.agent_mentions` in SQLite/Postgres).
- Agent mentions are stored separately from human `mentions`, never add agents to `users`, `participants`, or `threadFollowers`, and never trigger mention or reply emails. Any span claimed by a human mention label is skipped during agent extraction.

## Trigger filters

Each project can configure up to 10 outgoing webhooks. Per webhook, owners configure:

- **Events:** `commentCreated` (`comment.created`) and/or `replyCreated` (`reply.created`). At least one must be enabled.
- **Mode:**
  - `all`: delivers every enabled comment/reply event in the project.
  - `filtered`: delivers when the event matches any configured tag (normalized via `tagKey`) OR any configured `@agent` filter (`anyAgent: true` or specific `agentHandles`).
- **Enabled:** toggleable at any time; paused webhooks do not enqueue new deliveries and cancel in-flight queued deliveries.

## Delivery headers and HMAC-SHA256 signing

Every delivery is an HTTP `POST` with `Content-Type: application/json; charset=utf-8`:

| Header | Value |
| --- | --- |
| `X-Critiqs-Event` | `comment.created`, `reply.created`, or `webhook.test` |
| `X-Critiqs-Delivery` | Unique delivery ID (stable across retries; use as an idempotency key) |
| `X-Critiqs-Timestamp` | Unix timestamp in seconds when the request was signed |
| `X-Critiqs-Signature` | `v1=<hex>` HMAC-SHA256 of `${timestamp}.${rawBody}` using the webhook signing secret |

Signing secrets start with `whsec_` (256 bits of cryptographic randomness). They are displayed **once** on creation and rotation, stored encrypted at rest with AES-256-GCM (HKDF-derived key under purpose `"critiqs-agent-webhooks"`, AAD-bound to `webhook:project:<projectId>:secret:<secretId>`), and never returned by list/read queries (only the 4-character `secretHint`).

Use `verifyWebhookSignature` from `@critiqs/core` (constant-time byte comparison with a default 5-minute replay window) or compute `HMAC-SHA256(secret, "${timestamp}.${rawBody}")` in any runtime.

## Payload schema (`version: 1`)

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
    "tickets": [
      {
        "tracker": "linear",
        "key": "ENG-42",
        "title": "Fix checkout button",
        "url": "https://linear.app/acme/ENG-42",
        "status": "In Progress"
      }
    ],
    "screenshotUrl": "https://.../capture?threadId=..."
  },
  "comment": {
    "id": "...",
    "body": "@claude please fix the button alignment #bug",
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

For `webhook.test`, `thread` is `null` and `comment` contains a synthetic test message authored by the project owner who triggered the test. For replies written by an agent (`via: "agent"`), bots can inspect `comment.via` to avoid self-trigger loops.

## Retries and delivery history

- Queued deliveries (`comment.created`, `reply.created`) run with up to **6 attempts** and backoff `[30s, 2m, 10m, 30m, 2h]`.
- `2xx` marks a delivery `delivered`.
- `429`, `5xx`, and network/timeout errors retry until `maxAttempts`.
- `3xx` redirects are **never followed** and fail immediately.
- Non-`429` `4xx` responses and SSRF policy blocks fail immediately.
- Project owners can inspect recent deliveries (status, HTTP status code, attempts, duration, error snippet) per webhook and click **Send test event** to test synchronously (`maxAttempts: 1`, rate-limited to 10 test sends per project per minute).
- Finished deliveries older than 30 days are cleaned up automatically.

## Hosting parity and security

| Behavior | Critiqs Cloud (Convex) | Self-Hosted (`packages/server` SQLite & Postgres) |
| --- | --- | --- |
| Allowed URLs | Public `https://` on port `443` or `8443` only | `https://` and `http://`, including `localhost`, `127.0.0.1`, and LAN hosts by default (`webhooks: { allowLocalUrls: false }` switches to Cloud public-HTTPS-only rules) |
| SSRF / DNS rebinding | Pinned `node:https` sockets via `nodeNetwork` + `resolvePublicAddress` (blocks loopback, RFC1918, link-local, `169.254.169.254`, IPv6 ULA/loopback/link-local/mapped/NAT64/6to4, mixed-private DNS) | Local/LAN allowed intentionally for local bots; link-local cloud metadata (`169.254.0.0/16`, `fe80::/10`, `metadata.google.internal`), credentials, and non-HTTP(S) schemes remain blocked |
| Redirects | Not followed (3xx fails) | Not followed (3xx fails) |
| Timeouts & body caps | 10s timeout, 4 KiB max response read, 512-char sanitized snippet | 10s timeout, 4 KiB max response read, 512-char sanitized snippet |
| Secret encryption at rest | AES-256-GCM under `CRITIQS_AI_ENCRYPTION_KEY` | AES-256-GCM under `ai.encryptionKey` or persisted server secret |
| Authorization | Project owners (`projectAccess === "manage"`) for all webhook/agent CRUD, test sends, and delivery logs; reviewers with project access may read `@agent` handles for autocomplete | Identical |
| Schema / Migrations | New Convex tables `projectAgents`, `webhooks`, `webhookDeliveries` and optional `messages.agentMentions`; requires Convex backend deploy | SQLite migration `28`, Postgres migration `4` |
