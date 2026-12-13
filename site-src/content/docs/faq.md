---
title: Frequently asked questions
description: Short answers to common questions about installing Critiqs, reviewers, Mockup mode, coding agents, pricing, and self-hosting.
section: Reference
order: 2
---

## Which apps and frameworks does Critiqs support?

React 18 or 19 apps (Vite, Next.js App Router and Pages Router, Remix, Create React App, and custom React setups), Vue, Nuxt, Svelte, SvelteKit, Angular, Astro, Solid, Ruby on Rails, Django, and Flask each have a Critiqs package, and any other site can use the script tag. The setup CLI and MCP server require Node.js 20 or later. See [Install Critiqs](/docs/install).

## Will our production users see Critiqs?

No, as long as you keep `requireProjectId` on `<Critiqs />` and leave the project ID environment variable unset in production builds. When the project ID is unset or malformed, Critiqs renders nothing on the page and contacts no server. A well-formed ID that does not exist on the backend contacts the backend to check it, logs a warning in the browser console, and still keeps the UI hidden. See [Best practices](/docs/best-practices).

## Do reviewers need a browser extension, account, or password?

No. Reviewers open your staging or preview link in any browser, click **Sign in** on the toolbar, and sign in with their email address and a one-time six-digit code. Their first sign-in creates their account, and their display name (never their email address) appears on comments. See [Comments](/docs/comments).

## Do reviewers need to join our organization?

Yes, by default for new projects. New projects start set to **Your organization only**, so invite reviewers to your organization as members and they join when they sign in. To let clients or external stakeholders comment without an organization invite, a project owner can change **Who can review** to **Anyone signed in with the link** in Project setup. See [Organizations and roles](/docs/organizations).

## Is the project ID a secret?

No. The project ID is public configuration that identifies which project a build talks to, and it ships in your build's JavaScript. With the default **Who can review** setting for new projects, **Your organization only**, the project ID grants nothing to people outside your organization. If you switch **Who can review** to **Anyone signed in with the link** (or on an existing project with that setting), anyone who has the project ID and signs in can read, export, and add to its feedback and download its captures, so guard access to your staging or preview build itself. See [Projects](/docs/projects#access-and-what-the-project-id-protects) and [Best practices](/docs/best-practices).

## What happens to comments when the UI changes?

If Critiqs can still locate the element (especially with `data-critiqs-id`), the pin follows it. If the element moved behind another tab, changed, or was removed, the thread stays findable in the sidebar with its saved capture, context, and build version, and you can reattach it to a replacement element. See [Threads](/docs/threads) and [Captures](/docs/captures).

## Does Mockup mode edit our source code?

No. Mockup mode freezes a static copy of the current page in a sandboxed iframe, and Critiqs AI only edits that copy's HTML and CSS. Your running app and codebase stay untouched until a developer or coding agent builds the change. See [Mockup mode](/docs/mockup-mode).

## Does Critiqs require AI?

No. Commenting, threads, mentions, tags, manual tag groups, Basic search, and exports never require AI. Your own OpenAI, Anthropic, Google Gemini, OpenRouter, Vercel AI Gateway, or OpenAI-compatible API key powers Mockup mode, natural-language search with insights, and automatic tag grouping. Critiqs AI credits are planned but not available yet. See [AI models and credits](/docs/ai-models-and-credits) and [Your AI](/docs/your-ai).

## How do coding agents read feedback and mockups?

Connect the built-in MCP server (`npx critiqs mcp`) and install the Critiqs agent skill. Your agent can list open threads, inspect captures, read Mockup mode edits, and post replies marked "via coding agent". To push events to a bot or automation pipeline automatically, set up signed [outgoing agent webhooks](/docs/webhooks) filtered by comments, replies, tags, or `@agent` mentions (supported on Critiqs Cloud and self-hosted SQLite/Postgres servers). You can also export selected threads as Markdown or JSON from the sidebar. See [MCP](/docs/mcp), [Outgoing agent webhooks](/docs/webhooks), [Agent skill](/docs/agent-skill), and [Export threads](/docs/export).

## Where is feedback stored, and can we self-host?

Feedback is stored on Critiqs Cloud by default. Teams that keep feedback on their own infrastructure can self-host Critiqs under the MIT license using SQLite or Postgres inside their own Node.js or Bun server, or deploy Critiqs's backend to their own Convex deployment (with optional private Cloudflare R2 storage for captures). See [Self-hosting Critiqs](/docs/self-hosting) and [Backends](/docs/backends).

## How much does Critiqs cost?

Critiqs Cloud is free ($0) with 1 project, 5 reviewers/month, 500 comments/month, and 500 MB of captures. Plus ($10/month beta, regularly $20) and Pro ($50/month beta, regularly $100) are planned but can't be bought yet. Self-hosting on your own Convex is $0 under the MIT license. See [Plans and limits](/docs/plans-and-limits).

## Does Critiqs interfere with our app's CSS or keyboard shortcuts?

Critiqs renders inside its own shadow root with isolated styles, and stops key events typed in its fields from bubbling to your app. Keyboard listeners registered in the capture phase on `window` or `document` can still see keys first. Press `Ctrl + \` or `Cmd + \` to hide all of Critiqs temporarily. See [Shortcuts](/docs/shortcuts) and [Troubleshooting](/docs/troubleshooting).
