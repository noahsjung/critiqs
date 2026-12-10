---
"critiqs": minor
"critiqs-react": minor
"critiqs-rails": minor
"critiqs-django": minor
"critiqs-flask": minor
---

Add outgoing agent webhooks and configurable project `@agent` handles across Critiqs Cloud (Convex) and self-hosted servers (`critiqs/server` SQLite and Postgres). Project owners can configure named `@agent` handles, set up outgoing webhooks filtered by comments, replies, tags, or `@agent` mentions, view and rotate `whsec_` signing secrets (shown once, encrypted at rest with AES-256-GCM), send test events, and inspect recent delivery logs. Reviewers can mention configured `@agent` handles directly in comments and replies with an **Agent** badge without triggering human email notifications. Critiqs Cloud enforces public HTTPS-only destinations with DNS-rebinding and redirect blocking; self-hosted servers allow `localhost` and LAN targets for local bots.
