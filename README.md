# Critiqs

**Comment on your live build. Hand threads straight to your coding agent.**

Critiqs is an open-source (MIT) review toolbar and sidebar you embed in your staging, preview, or local web app. Reviewers click any element to pin feedback with an automatic capture and view state, propose visual edits with AI Mockups, and send threads straight to Claude Code, Cursor, or Codex over MCP or signed `@agent` webhooks.

[Website](https://critiqs.app) · [Docs](https://critiqs.app/docs) · [2-Minute Install](https://critiqs.app/docs/install) · [Self-Hosting](https://critiqs.app/docs/self-hosting) · [MCP](https://critiqs.app/docs/mcp) · [Agent Webhooks](https://critiqs.app/docs/webhooks) · [Support](SUPPORT.md)

---

## 2-minute Quickstart

Requires Node.js 20+ for the setup CLI (including Rails, Django, and Flask apps).

### 1. Install your framework's package

```sh
# React / Next.js (see the table below for Vue, Nuxt, Svelte, Angular, Astro, Solid, Rails, Django, Flask, or script tag)
npm install critiqs-react
```

### 2. Run setup

```sh
npx critiqs init
```

`init` detects your framework, mounts Critiqs with `requireProjectId` (so production stays completely untouched when the env var is unset), signs you in with a one-time email code, creates a project on **Critiqs Cloud** (free to start, no API keys needed), and writes the project ID to your local env file.

- **Over SSH or in a container?** Pass `--remote` (or let `init` auto-detect it) to approve from any browser with a short code.
- **Want to self-host instead?** Run `npx critiqs init --sqlite` (Node 22.13+ or Bun), `npx critiqs init --postgres`, or `npx critiqs init --own-convex`. See [Self-hosting Critiqs](https://critiqs.app/docs/self-hosting).
- **Sharing a static build folder?** Run `npx critiqs share dist/` to get a temporary review link with nothing installed.

### 3. Leave your first comment

1. Start (or restart) your dev server and open your app in a browser.
2. Click **Sign in** on the Critiqs toolbar, press `C`, click any element, and post a comment.
3. New projects default to **Your organization only** — invite teammates under **Who has access**, or switch to **Anyone signed in with the link** for external reviewers.
4. When you deploy to staging or previews, set your project ID env var in staging/preview settings, leave it unset in production, and run:

```sh
npx critiqs init --review-url https://staging.example.com
```

### 4. Hand threads to your coding agent (optional)

- **Pull threads via MCP (`npx critiqs mcp`):** Add Critiqs to `.mcp.json` (Claude Code), `.cursor/mcp.json` (Cursor), or `.codex/config.toml` (Codex), then sign your machine in once with `npx critiqs sign-in`. Your agent gets 13 tools to list threads, view captures, read AI Mockup diffs, and post replies marked *via coding agent*. See [MCP docs](https://critiqs.app/docs/mcp) and the [Critiqs Agent Skill](https://critiqs.app/docs/agent-skill).

```json
{
  "mcpServers": {
    "critiqs": {
      "command": "npx",
      "args": ["critiqs", "mcp"]
    }
  }
}
```

- **Push threads via signed webhooks:** Configure [outgoing agent webhooks](https://critiqs.app/docs/webhooks) in project settings to POST signed HMAC-SHA256 payloads to your bots on new comments, replies, tags, or `@agent` mentions (works on both Critiqs Cloud and self-hosted SQLite/Postgres servers).
- **Tickets & exports:** Create or link Linear, GitHub Issues, or Jira Cloud tickets from any thread, or export selected threads as Markdown or JSON.

---

## Why teams use Critiqs

- **Runs in your real app — local, preview, or staging:** Mounts in an isolated shadow root on desktop and mobile with no proxy wrapper or browser extension required. Critiqs works wherever your reviewers can already sign in, and `requireProjectId` ensures zero UI and zero network requests in production.
- **Exact view context & view restore:** Every comment records the anchored element (`data-critiqs-id`), viewport, URL, screenshot capture, and any tab/screen state reported via `getContext` / `restoreContext`, so reviewers and agents jump straight back to the exact state.
- **AI Mockups + Hold to compare:** Freeze the current page into an HTML/CSS copy, ask AI to test wording, spacing, or layout changes without touching live code, and hold to compare before/after. AI features are optional and use your own provider key; commenting never uses AI.
- **Pull + push coding-agent handoff:** Combine pull-based MCP tools (`npx critiqs mcp`), push-based `@agent` webhooks, Markdown/JSON export, and Linear/GitHub Issues/Jira Cloud tickets.
- **Free to start on Cloud, or MIT self-hosted:** Critiqs Cloud is free to start today (Plus and Pro plans are planned, not on sale yet). Self-host under the MIT license with SQLite or Postgres inside your own Node/Bun server, or on your own Convex deployment.

---

## Packages & frameworks

All 11 Critiqs packages are published under the [MIT license](LICENSE) at one shared version across npm, RubyGems, and PyPI ([what is released](docs/releasing.md#what-is-released)). Framework packages build on the shared `critiqs` package.

| Framework | Package | Registry | Install |
| --- | --- | --- | --- |
| React, Next.js | [`critiqs-react`](https://www.npmjs.com/package/critiqs-react) | npm | `npm install critiqs-react` |
| Vue | [`critiqs-vue`](https://www.npmjs.com/package/critiqs-vue) | npm | `npm install critiqs-vue` |
| Nuxt | [`critiqs-nuxt`](https://www.npmjs.com/package/critiqs-nuxt) | npm | `npm install critiqs-nuxt` |
| Svelte, SvelteKit | [`critiqs-svelte`](https://www.npmjs.com/package/critiqs-svelte) | npm | `npm install critiqs-svelte` |
| Angular | [`critiqs-angular`](https://www.npmjs.com/package/critiqs-angular) | npm | `npm install critiqs-angular` |
| Astro | [`critiqs-astro`](https://www.npmjs.com/package/critiqs-astro) | npm | `npm install critiqs-astro` |
| Solid, SolidStart | [`critiqs-solid`](https://www.npmjs.com/package/critiqs-solid) | npm | `npm install critiqs-solid` |
| Ruby on Rails | [`critiqs-rails`](https://rubygems.org/gems/critiqs-rails) | RubyGems | `bundle add critiqs-rails` |
| Django | [`django-critiqs`](https://pypi.org/project/django-critiqs/) | PyPI | `pip install django-critiqs` |
| Flask | [`flask-critiqs`](https://pypi.org/project/flask-critiqs/) | PyPI | `pip install flask-critiqs` |
| Any site (JS / element / script tag) | [`critiqs`](https://www.npmjs.com/package/critiqs) | npm | `npm install critiqs` or [script tag](packages/critiqs/README.md#with-a-script-tag) |

---

## Hosting options

| Option | Storage & auth | Setup command | Best for |
| --- | --- | --- | --- |
| **Critiqs Cloud** (default) | Managed Convex + email sign-in, managed in `critiqs.app/projects` | `npx critiqs init` | Fastest team setup with zero keys to manage |
| **Self-hosted SQLite / Postgres** | Embedded in your own Node/Bun app server (`critiqs/server`), managed in-app | `npx critiqs init --sqlite` or `--postgres` | Keeping feedback inside your own app & database |
| **Self-hosted Convex** | Your own Convex deployment (+ optional private Cloudflare R2 captures) | `npx critiqs init --own-convex` | Running the full Convex backend + MCP on your own account |

See [Self-hosting Critiqs](https://critiqs.app/docs/self-hosting) and [Backends](https://critiqs.app/docs/backends) for full configuration details.

---

## Documentation & support

- **Guides & reference:** [critiqs.app/docs](https://critiqs.app/docs) (source lives in `site-src/content/`).
- **Troubleshooting:** Run `npx critiqs doctor` or read [critiqs.app/docs/troubleshooting](https://critiqs.app/docs/troubleshooting).
- **Support & issues:** See [SUPPORT.md](SUPPORT.md) for bug reports, setup help, and private inquiries.

---

## Contributing & repository layout

Critiqs uses **Bun 1.4.2 or later** for monorepo development (CI pins 1.4.2; older versions rewrite `bun.lock`). See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks, and release notes, and [AGENTS.md](AGENTS.md) for durable repo instructions for people and coding agents.

### Monorepo map

| Path | Contents |
| --- | --- |
| `packages/core` | Framework-independent logic: anchors, target location, read state, sidebar grouping, links, export, and the backend contract. |
| `packages/server` | Critiqs's server rules over a storage interface, with SQLite and Postgres stores and contract tests every backend passes. |
| `packages/backend` | Convex schema, server functions, and Critiqs's sign-in service, shared by Critiqs Cloud and team-owned deployments. |
| `packages/critiqs` | The shared `critiqs` package: `mountCritiqs`, the `<critiqs-app>` element, and the `critiqs` CLI (`init`, `doctor`, `sign-in`, `sign-out`, `mcp`, `share`). |
| `packages/react` | The `<Critiqs />` component (toolbar, sidebar, pins, commenting, setup); its `critiqs` command runs the shared package's. |
| `packages/vue`, `nuxt`, `svelte`, `angular`, `astro`, `solid`, `rails`, `django`, `flask` | The framework packages in the table above. |
| `packages/extension` | Chrome extension prototype (not published). |
| `apps/web` | The Critiqs web app: onboarding (`/start`), Projects (`/projects`), setup and thread pages (`/t/<key>`), review links (`/r/<key>`), and Allow Critiqs. |
| `apps/review-proxy` | Review proxy serving prototypes shared with `critiqs share` in a review link's frame. Deployed, never published. |
| `examples/pilot` | Small React host app for the [pilot scenarios](docs/first-release.md#pilot-scenarios). |
| `site` | The [critiqs.app](https://critiqs.app) static site, deployed by Vercel from `main`. |
| `site-src` | Docs/blog builder (`build-pages.mjs`) and sample app scripts that record landing-page clips ([how to run it](site-src/README.md)). |

### Development checks

```sh
bun install
bun run check                        # typecheck and test every package
bun run check:package                # pack and install the release candidate in isolated React 18 and 19 consumers
bun run check:consumers              # build apps set up by critiqs init across framework packages (needs npm registry)
bun run check:older-packages         # test supported published versions against current Convex and self-hosted backends
bun run measure:setup                # time the developer's setup steps, from install to a saved comment
```

Every pull request adds a release note (`bun run changeset`); a generated release pull request calculates the shared version, and merging it into `main` publishes all 11 packages to npm, RubyGems, and PyPI ([releasing](docs/releasing.md)).

### Run the pilot locally

A local Convex deployment acts as both backend and sign-in service. Its sign-in window shows each code instead of emailing it:

```sh
cd packages/backend
bunx convex dev                      # choose a local deployment; keep it running
bun run setup:local                  # in another terminal: signing key, issuer, development sign-in

cd ../../examples/pilot
echo "VITE_CRITIQS_BACKEND=http://127.0.0.1:3210" > .env.local
bun run dev
```

Until `setup:local` runs, `convex dev` reports that `CRITIQS_AUTH_ISSUER` is not set; it retries once the settings exist. Open the pilot, choose **Set up Critiqs**, sign in, and create a project. To share it with other browsers, add `VITE_CRITIQS_PROJECT_ID=<project ID>` to `examples/pilot/.env.local` and restart the dev server.

<details>
<summary>Backend environment variables (self-hosted sign-in service & private R2 storage)</summary>

A deployment that runs the sign-in service sets `CRITIQS_AUTH_PRIVATE_KEY` (an ES256 private JWK), `CRITIQS_AUTH_ISSUER` (its own `.convex.site` URL), `RESEND_API_KEY`, and `CRITIQS_EMAIL_FROM` (an address on a domain verified in Resend, such as `Critiqs <sign-in@example.com>`). Developer setup emails link to the Critiqs website named by `CRITIQS_WEB_URL` (`https://critiqs.app` when unset). When set, it also enables thread page links (`<website>/t/<key>`) in mention/reply emails and **Copy link**. A self-hosted SQLite/Postgres server sends those links only with its `webUrl` and `publicUrl` options. A team's own deployment that trusts Critiqs Cloud's sign-in sets only `CRITIQS_AUTH_ISSUER` to Critiqs Cloud's sign-in service.

For private R2 screenshot storage, see [R2 setup](docs/technical-direction.md#private-r2-screenshot-storage). R2 credentials stay on the Convex backend; host applications need no storage secrets.

</details>

### Project documents

1. [Product brief](docs/brief.md): purpose, problem, users, and principles.
2. [First release and roadmap](docs/first-release.md): intended behavior, implementation status, and later directions.
3. [Technical direction](docs/technical-direction.md): architecture, stack, and hosting choices.
4. [Glossary](docs/glossary.md): shared product terms.
5. [Releasing](docs/releasing.md): release notes on every pull request and the generated release pull request.
6. [Tags, tag groups, and AI](docs/tags-and-ai.md): hashtags, tag groups, AI search and insights, and shortcuts.
7. [Tickets](docs/tickets.md): creating and linking Linear, GitHub Issues, and Jira Cloud tickets from threads.
8. [Verifying setup](docs/setup-verification.md): automated consumer checks and live checks.

---

## Security & Code of Conduct

- Report security vulnerabilities privately following [SECURITY.md](SECURITY.md) — never in public issues.
- Everyone participating in this repository follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

Critiqs is released under the [MIT license](LICENSE).
