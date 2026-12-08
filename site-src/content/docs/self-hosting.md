---
title: Self-hosting Critiqs
description: Self-host Critiqs with SQLite, Postgres, or your own Convex deployment, and see how self-hosted projects differ from Critiqs Cloud.
section: Guides
order: 2
---

Critiqs is open source under the MIT license. Instead of using Critiqs Cloud, you can run Critiqs's server on your own database (SQLite or Postgres) or deploy Critiqs's Convex functions to your own Convex account.

Self-hosted deployments have no Critiqs Cloud plans or plan limits.

## Where your projects live (Critiqs Cloud vs. Self-hosted)

| Hosting option | Where projects live | Where you manage them |
| --- | --- | --- |
| **Critiqs Cloud** | On Critiqs's hosted service | In [critiqs.app/projects](https://critiqs.app/projects) and in your app's Critiqs sidebar |
| **Self-hosted (SQLite / Postgres)** | In your own SQLite file or Postgres database | Directly inside your app's Critiqs sidebar — they do **not** appear on `critiqs.app/projects` |
| **Self-hosted (your own Convex)** | In your team's own Convex deployment | Inside your app's Critiqs sidebar (not on `critiqs.app/projects`) |

- **Critiqs Cloud:** Projects live in `critiqs.app/projects`. Critiqs operates the database, sign-in emails, and notifications with no keys to configure.
- **Self-hosted (SQLite / Postgres):** Projects live in your own database and are managed directly inside your app's Critiqs sidebar — they do not appear on `critiqs.app/projects`. No Critiqs service is involved.

## Self-hosting inside your app (SQLite or Postgres)

You can embed Critiqs's server directly inside your own Node.js or Bun app and store feedback and screenshots in a local **SQLite** file or a shared **Postgres** database.

- **Use SQLite** for local development or a single long-running server with a disk that survives restarts. SQLite requires **Node.js 22.13 or later**, or **Bun**. Static hosts and serverless platforms without persistent disk cannot keep a SQLite file.
- **Use Postgres** when multiple server instances share one database, or when hosting on a platform with a managed Postgres database. Under Bun, Critiqs uses Bun's built-in Postgres client. Under Node.js, install the `pg` package (`npm install pg`).

### Set up in one pass

1. Install your framework's Critiqs package (for example, `npm install critiqs-react`).
2. Run `init` once for SQLite or Postgres (or run `npx critiqs init` interactively and pick a self-hosted option):

   ```sh
   # SQLite (single server or local development)
   npx critiqs init --self-hosted
   # Equivalent shorthand:
   npx critiqs init --sqlite

   # Postgres (shared database across multiple servers)
   npx critiqs init --self-hosted=postgres
   # Equivalent shorthand:
   npx critiqs init --postgres
   ```

   `init` finishes everything in **one pass**:
   - Generates a valid self-hosted project ID (`p_` followed by 32 hex characters), or uses the ID you pass with `--project <p_...>`.
   - Wires `<Critiqs backend="/critiqs" ... />` (or `/api/critiqs` for Next.js Pages Router) and sets the project ID in your app's `.env` file or code.
   - Scaffolds your `/critiqs` server route (for Next.js App Router, Next.js Pages Router, SvelteKit, Nuxt, or Astro) or a ready-to-mount `critiqs.server.ts` module for Express, Node.js, or Bun servers. Existing handler files are never overwritten.

3. Configure your database (Postgres only):
   - For **SQLite**, Critiqs defaults to `./critiqs.sqlite` (or `CRITIQS_DATABASE_URL` if set). Keep `critiqs.sqlite*` out of Git.
   - For **Postgres**, set `CRITIQS_DATABASE_URL` (or `DATABASE_URL`) to your `postgres://` connection URL, and install `pg` if running on Node.js. Critiqs stores its tables in a `critiqs` schema.

4. Start your app, open it in a browser, sign in from the Critiqs toolbar, and comment right away — no second `npx critiqs init` run is needed.

### How first-start project auto-bootstrap works

The scaffolded handler passes `project: { id, name }` to `createCritiqsHandler`:

```ts
import { createCritiqsHandler } from "critiqs-react/server";

const projectId = process.env.NEXT_PUBLIC_CRITIQS_PROJECT_ID || "p_0123456789abcdef0123456789abcdef";

const critiqs = await createCritiqsHandler({
  database: process.env.CRITIQS_DATABASE_URL || "critiqs.sqlite",
  basePath: "/critiqs",
  // Configure email (RESEND_API_KEY + CRITIQS_EMAIL_FROM) or pass identify for your app's own sign-in.
  project: { id: projectId, name: "my-app" },
});
```

- **Idempotent on every start:** On first start, Critiqs creates the project in your database if it does not already exist. Restarts, concurrent server startups across multiple Postgres instances, and re-runs never create duplicate projects, never overwrite an existing project's name or settings, and never recreate a project you deleted.
- **Safe default access, instant first-user commenting:** Just like Critiqs Cloud, auto-bootstrapped projects default to **Your organization only** (`reviewAccess: "organization"`). The **first verified reviewer who signs in** automatically claims ownership of the project and becomes admin of its organization, so they can comment right away and invite teammates — or switch to **Anyone signed in with the link** — from **Who has access** in your app's Critiqs sidebar. On a public deployment, sign in yourself right after starting the app before sharing the link so you claim ownership first.
- **Optional starting settings:** You can also pass `reviewUrl` or `reviewAccess: "anyone"` inside `project` on first creation; once created, manage settings in your app's Critiqs sidebar.
- **Environment overrides:** The generated server handler reads your framework's project ID environment variable at runtime and falls back to the generated ID so plain Node and dev servers work immediately. If a deployment uses a different project ID, set the variable in both your app's build settings and your server's runtime environment.

### Connect an already-running self-hosted server

If you already mounted `createCritiqsHandler` in your server, point `init` at its running URL:

```sh
npx critiqs init --backend http://localhost:3000/critiqs
```

Pass `--project p_<32 hex digits>` to wire a specific project ID. You can verify any running self-hosted server at any time with:

```sh
npx critiqs doctor --backend http://localhost:3000/critiqs
```

### Sign-in, email, and AI on SQLite / Postgres

- **Local development sign-in:** `developmentSignIn: true` shows 6-digit sign-in codes directly in the sign-in popup for loopback connections (`127.0.0.1` / `::1`) verified from the server socket (never from the `Host` header), with no email service needed. Frameworks whose route handlers do not expose the client socket address (such as Next.js App Router) use `email` or `identify` instead.
- **Email-code sign-in and mention emails:** Pass `email: { resendApiKey, from }` (reading `RESEND_API_KEY` and `CRITIQS_EMAIL_FROM` from your server environment).
- **Your app's own sign-in:** Pass `identify: (request) => ({ id, name, email })` (or `null` when signed out) to use your app's existing session with no email service required.
- **Optional AI:** Pass `ai: { provider, model, apiKey, encryptionKey }` to `createCritiqsHandler` from your server environment to enable automatic tag grouping and natural-language search.

---

## Self-hosting on your own Convex

Instead of running an embedded SQLite or Postgres server inside your app, you can deploy Critiqs's Convex backend functions to your own Convex deployment so comments, captures, and mockups stay in your own Convex account.

### Prerequisites

- Node.js 20 or later
- An app with its framework's Critiqs package installed (see [Install Critiqs](/docs/install))
- Either:
  - A Convex Cloud project and its **production deploy key** (`CONVEX_DEPLOY_KEY`, starting with `prod:`), from your Convex project settings, or
  - A self-hosted Convex backend with `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY`
- Optional: a Resend API key and verified sending domain if you want mention, reply, and invite emails

### 1. Deploy and connect your app

1. Install your framework's Critiqs package if you have not already, such as:

   ```sh
   npm install critiqs-react
   ```

2. Run `init` with `--own-convex`:

   ```sh
   npx critiqs init --own-convex
   ```

   In an interactive terminal, `init` prompts for your Convex production deploy key with hidden input (and offers an optional prompt for a Resend API key and sender address). For non-interactive runs, inject `CONVEX_DEPLOY_KEY` into the process environment from your secret store (for example, `op run` or CI secrets) instead of typing a literal key into your shell history or a repository file.

   For a self-hosted Convex backend, inject `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` through the process environment instead (do not set both `CONVEX_DEPLOY_KEY` and self-hosted variables).

   `init --own-convex` performs these steps:
   - Configures `CRITIQS_AUTH_ISSUER` (and optional Resend variables) on your Convex deployment via standard input, never via command arguments.
   - Deploys Critiqs's bundled Convex functions to your deployment.
   - Signs you in, creates your project, and writes both your backend (`backend="https://<deployment>.convex.cloud"` in React, or your framework package's backend setting) and your project ID into your app.

3. Verify the deployment:

   ```sh
   npx critiqs doctor
   ```

4. Set the project's review address once your staging build is live:

   ```sh
   npx critiqs init --review-url https://staging.example.com
   ```

### Connect additional apps to the same deployment

Once Critiqs is deployed to your Convex backend, connect other apps to it without redeploying:

```sh
npx critiqs init --backend https://<deployment>.convex.cloud
```

For coding agents, pass `--backend https://<deployment>.convex.cloud` to `npx critiqs sign-in` and in MCP tool calls (see [MCP](/docs/mcp)).

### Configure sign-in

By default, `init --own-convex` sets `CRITIQS_AUTH_ISSUER` to Critiqs Cloud's sign-in service. Your feedback, captures, and mockups stay on your Convex deployment, while Critiqs Cloud emails one-time sign-in codes.

To run your own sign-in service on your Convex deployment with no Critiqs Cloud involvement, set these environment variables on your Convex deployment (passing secret values via standard input or the Convex dashboard):

| Variable | Value |
| --- | --- |
| `CRITIQS_AUTH_ISSUER` | Your deployment's `.convex.site` URL (for example `https://<deployment>.convex.site`) |
| `CRITIQS_AUTH_PRIVATE_KEY` | An ES256 private JWK used to sign tokens |
| `RESEND_API_KEY` | Your Resend API key |
| `CRITIQS_EMAIL_FROM` | A sender address on a domain verified in Resend (such as `Critiqs <sign-in@example.com>`) |

If you run a custom sign-in service at another address, set `CRITIQS_SIGN_IN_URL` in your shell before running `npx critiqs init --own-convex`.

### Configure mention and reply emails

To send mention, reply, and organization invite emails from your Convex deployment, target the same deployment (for example with `--prod`, or by setting `CONVEX_DEPLOYMENT` or `CONVEX_DEPLOY_KEY` in the process environment) and set these variables:

```sh
npx convex env set --prod RESEND_API_KEY
npx convex env set --prod CRITIQS_EMAIL_FROM
```

Enter each value at the stdin prompt (for example `Critiqs <critiqs@example.com>` on a domain verified in Resend). Without Resend configured, mentions still post and highlight in threads, and no email is sent.

### Optional: store captures in private Cloudflare R2

By default, captures and screenshots are stored in native Convex file storage. To store image bytes in a private Cloudflare R2 bucket while keeping comments, metadata, and access checks in Convex:

1. Create a private Standard R2 bucket with public access disabled.
2. Create an R2 API token with **Object Read & Write** permission restricted to that bucket.
3. Set these variables on your Convex deployment (never in your host app):

   | Variable | Value |
   | --- | --- |
   | `CRITIQS_CAPTURE_STORAGE` | `r2` (`convex` is the default) |
   | `CRITIQS_R2_ACCOUNT_ID` | Your Cloudflare account ID |
   | `CRITIQS_R2_BUCKET` | Private bucket name, such as `critiqs-captures` |
   | `CRITIQS_R2_ACCESS_KEY_ID` | Bucket-restricted R2 access key ID |
   | `CRITIQS_R2_SECRET_ACCESS_KEY` | Bucket-restricted R2 secret access key |

4. Run `npx critiqs doctor` to confirm screenshot storage is configured, then leave a real comment to verify upload access.

Existing Convex-stored captures remain readable without migration. Incomplete R2 settings fail explicitly instead of silently falling back to Convex storage.

### Optional: enable AI on your deployment

AI is optional; commenting, threads, mentions, tags, and exports work without it. To enable AI features (automatic tag grouping, natural-language search with insights, and Mockup mode) on your Convex deployment:

1. Generate a 32+ character encryption key so project owners and reviewers can save their own provider API keys encrypted with AES-256-GCM (target the same deployment with `--prod`, or with `CONVEX_DEPLOYMENT` or `CONVEX_DEPLOY_KEY`):

   ```sh
   openssl rand -base64 32 | npx convex env set --prod CRITIQS_AI_ENCRYPTION_KEY
   ```

2. Optional: configure a default provider used by projects that have not saved their own:
   - `CRITIQS_AI_PROVIDER`: `openai`, `anthropic`, `google`, `openrouter`, `gateway`, or `compatible`
   - `CRITIQS_AI_MODEL`: model name for that provider
   - `CRITIQS_AI_API_KEY`: provider API key (optional only for `compatible`)
   - `CRITIQS_AI_BASE_URL`: endpoint URL for `compatible`

3. Optional: allow custom OpenAI-compatible endpoints in project and personal AI settings:
   - `CRITIQS_AI_ALLOWED_ENDPOINTS`: comma-separated HTTPS endpoint URLs owners may enter
   - `CRITIQS_AI_LOCAL_ENDPOINTS=enabled`: allow `http://` or private addresses in the allowlist

4. Optional: offer a managed list of models for every project and reviewer on your deployment:
   - `CRITIQS_MANAGED_AI=enabled`
   - `CRITIQS_MANAGED_AI_PROVIDER`: `openai`, `anthropic`, `google`, `openrouter`, `gateway`, or `compatible`
   - `CRITIQS_MANAGED_AI_MODELS`: JSON array of `{"id", "label", "model", "credits"}` (or set a single model with `CRITIQS_MANAGED_AI_MODEL`)
   - `CRITIQS_MANAGED_AI_API_KEY`: provider key (and optional `CRITIQS_MANAGED_AI_BASE_URL` for `compatible`)

### Upgrading your deployment

<!-- GAP: no supported backend-only upgrade command -->

Keep your Convex backend functions in step with your installed Critiqs package version.

Critiqs does not currently include a supported command for a backend-only upgrade. Do not rerun `npx critiqs init --own-convex` on an app that already names a project: `init` refuses when a project is already configured, and passing `--new-project` creates a replacement project instead of upgrading your existing one.

To upgrade the backend while keeping your current project ID, existing data, and `CRITIQS_AUTH_ISSUER`:

1. Update your Critiqs package and read the release notes for any new backend environment variables or one-time migrations.
2. Deploy the package's bundled Convex functions (`node_modules/critiqs/dist/backend/convex`) to the same deployment with the Convex CLI, using `CONVEX_DEPLOY_KEY` (or your self-hosted Convex variables) injected from your secret store or process environment, without overwriting `CRITIQS_AUTH_ISSUER`.
3. Run `npx critiqs doctor` to confirm the deployment reports a matching backend version.

After upgrading an older deployment that already had comments before hashtags were introduced, run the backfill once against the same deployment (for example with `--prod`, or with `CONVEX_DEPLOYMENT` or `CONVEX_DEPLOY_KEY` set):

```sh
npx convex run --prod tags:backfill
```

Project names are limited to 200 characters. After upgrading a deployment whose projects may have longer names, run this once to shorten them: each keeps its start, followed by "… " and a short code computed from the whole name. It changes nothing when every name already fits:

```sh
npx convex run --prod projects:shortenLongNames
```

## Related pages

- [Command line reference](/docs/cli)
- [Backends](/docs/backends)
- [Your AI](/docs/your-ai)
- [Troubleshooting](/docs/troubleshooting)
