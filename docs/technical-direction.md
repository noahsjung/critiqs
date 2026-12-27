# Technical direction

Initial stack choices with a proposed implementation approach. Product behavior
in [first-release scope](first-release.md) takes priority. Product terms are
defined in the [glossary](glossary.md). Choices marked **Proposed, built in the
pilot** are implemented in this repository but not yet agreed. Choices marked
**Proposed** are not built.

## Stack

| Technology | Role and status |
| --- | --- |
| React | Initial package and reviewer interface. The library is separate from the host app. |
| Bun | Selected development runtime and package manager for Critiqs: runs development tools and installs dependencies. |
| TypeScript | Language for the library and the code connecting its parts; used throughout the pilot implementation. |
| Convex | Selected backend for Critiqs Cloud, and for teams that run Critiqs on their own Convex deployment. Stores feedback and capture metadata (and optionally capture files), keeps the sidebar live, and runs scheduled work such as notification email. |
| Cloudflare R2 | Optional private screenshot storage for Convex deployments; Convex keeps access checks and image metadata. |
| Resend | Selected email delivery for Critiqs Cloud: sign-in codes and mention notifications. Self-hosted teams supply their own key. |
| SQLite | Selected backend for embedded self-hosting on one server, inside the host app's own server (`critiqs-react/server`), and for local development. Built after Critiqs Cloud. |
| Postgres | Backend for embedded self-hosting when several servers share one database, beside SQLite: the same server code in `critiqs-react/server`, given a `postgres://` URL. Uses Bun's built-in client under Bun, and the app's `pg` package under Node. Proposed, built in the pilot. |
| AI SDK | Model calls for automatic tag grouping, search, and insights, with explicit provider instances (OpenAI, Anthropic, Google, OpenRouter through the OpenAI-compatible provider, Vercel AI Gateway, OpenAI-compatible). Runs only on servers: Convex Node actions and the self-hosted server. |
| WorkOS AuthKit | No longer used for sign-in. Agreed for later: enterprise sign-in (SSO) such as Okta, on Critiqs Cloud only, when a customer needs it ([Sign-in and organizations](#sign-in-and-organizations)). |
| Autumn | Built, off unless turned on: Critiqs Cloud's billing on Stripe. Holds the plans, prices, checkout, and the `ai_credits` meter. Unused elsewhere. |

**Proposed, built in the pilot (2026-12-03):** Postgres runs alongside
SQLite as the self-hosted database inside the host app's server: SQLite for
local development and a single server, Postgres for several servers sharing
one database. This revises the agreement of 2026-11-23 that Postgres replaces
SQLite. Supported React/browser versions and routing support remain open. The package builds browser ES modules and public
TypeScript declarations, with React and React DOM as peer dependencies.

## Ways to run Critiqs

**Agreed:** Critiqs offers two ways to run it. Both should take as few steps as
possible: install the package and, at most, enter the keys a service needs.

- **Critiqs Cloud** (paid convenience, with a free tier). Critiqs runs the backend,
  sign-in, and email. Teams install the package and set up a project; they
  configure no services. Plans differ by limits (see
  [Plans and limits](#plans-and-limits)).
- **Self-hosted** (open source). Teams run the same Critiqs server code on
  storage they control, with no Critiqs service involved:
  - **Team-owned Convex:** Critiqs's Convex functions deployed to the team's own
    Convex deployment. First release.
  - **Embedded SQLite:** Critiqs's server mounted in the host app's own
    long-running Node or Bun server, storing feedback and captures in a SQLite
    file. Follows Critiqs Cloud.
  - **Embedded Postgres:** the same server, storing feedback and captures in a
    Postgres database that any number of the app's servers share. Proposed,
    built in the pilot.

Embedded SQLite needs a server process and a disk that survives restarts.
Static sites with no server, and serverless hosts with temporary file systems
such as Vercel and Netlify, cannot keep a SQLite file; they use Critiqs Cloud, a
team-owned Convex deployment, or a Postgres database. One SQLite file serves one
server: an app running on several machines would split its feedback and should
use Postgres or Convex instead. A single server can back up its SQLite file
continuously with [Litestream](https://litestream.io), which copies the file's
write-ahead log (Critiqs opens SQLite in WAL mode) to object storage. On
Postgres, each operation runs in a serializable transaction that runs again
when another server's changes conflict with it, and the version clients check
for changes is kept in the database, so every server's clients see the others'
changes. Every copy of a prototype (local, preview, deployed) must reach the
same backend so a project keeps one set of feedback.

**Agreed:** Critiqs's code is released under the MIT license ([LICENSE](../LICENSE)),
so teams can embed and self-host it freely, and `critiqs-react` is published
publicly on npm.

**Agreed (2026-11-23), built:** Critiqs Cloud sells hosting, reliability,
and administration. Its billing code lives in `packages/backend` and ships
publicly, so self-hosters receive it too. It does nothing unless a deployment
sets `CRITIQS_BILLING=autumn` and an Autumn secret key
([Plans and limits](#plans-and-limits)). This replaces the earlier proposal to
keep billing code separate from the open-source packages.

## Library and project services

Keep element location, context matching, thread data, and export logic independent
of React where practical. React supplies the interface and integration with the
host app's navigation and view state. Adapters are the code connecting Critiqs
to sign-in, shared feedback, and captured files. The framework-independent logic
lives in `@critiqs/core`, the server rules in `@critiqs/server`, the Convex
functions and sign-in service in `@critiqs/backend`, and the component and
`critiqs init` command in `critiqs-react` (provisional npm name).

**Proposed, built:** one set of server rules across backends, so Convex and
SQLite behave the same:

- **Shared server logic** (`@critiqs/server`): authorization, validation, and
  later plan limits, mention handling, and which notifications to send.
  Expressed as domain operations, such as listing a project's threads or
  appending a reply, over a small storage interface. Not a general database
  layer. The feedback functions (projects, threads, messages, reactions, read
  state, captures, export) are thin Convex wrappers: Convex checks argument
  shapes, then calls the shared operation. The sign-in rules (address checks,
  codes, digests, limits, names, and the sign-in email) are in the package
  too; the sign-in popup's attempt and session state stays in the Convex
  sign-in service.
- **Backend adapters:** Convex and SQLite implement that interface. Each
  adapter owns its transactions, indexes, file storage, and background jobs. A
  reply, its thread's new timestamp, and the author's read state save together.
  The SQLite adapter works with Bun's or Node's SQLite and serializes operations
  on one database.
- **Client transport (built):** the component talks to a Critiqs client interface rather
  than to Convex directly. The Convex transport keeps live updates; an HTTP
  transport for SQLite checks for changes every few seconds and right after the
  reviewer's own changes. The interface uses Critiqs's own types, not types
  generated by Convex.
- **Contract tests (built):** the same behavioral tests run against the Convex
  and SQLite adapters.
- **Name lengths (built):** a project's name has at most 200 characters,
  counted in UTF-16 code units after trimming, as a browser's `maxlength`
  counts them. 200 matches the onboarding name field. The limit keeps reads
  of many projects inside Convex's 16 MiB read limit: names near 1 MB made 19
  projects too much for one read. A display name chosen in Critiqs's sign-in
  has at most 60 characters. An organization's name has at most 80 when
  renamed, and a home organization created from now on is named within 80
  ("<name>'s organization", its name part cut and marked "…" when too long);
  existing organizations keep their names. A host app's own sign-in in embedded SQLite
  supplies its names unchanged; SQLite has no read limit.
- **Longer names from before the limit (built):** they keep their first 187
  code units, cut between characters, followed by "… " and 11 letters and
  digits computed from the whole name (`shortenProjectName`), so two long
  names that share their start stay different, and a shortened name never
  equals one that fits. SQLite's schema version 18 does this on start,
  finding names by their bytes, since SQLite's `length` stops at a NUL. On
  Convex, run `npx convex run projects:shortenLongNames` once after
  deploying; it pages through projects and can run again safely. Until it
  runs, those projects keep working with their whole names. SQLite reads the
  names a few at a time, in the database's own text encoding. `critiqs init`
  shortens a suggested name the same way and looks for a project by either
  form, so it finds the project before and after the backfill, and refuses a
  `--name` over 200 characters before creating anything. Until the backfill
  runs, very long names also fill setup's pages of projects, so someone with
  over a hundred such projects can reach setup's page limit and be asked to
  try again; the backfill ends this. **Not compatible:**
  an older `critiqs init` whose suggested name is over 200 characters can't
  create its project, and after the backfill can't find it; pass `--name`, or
  connect the project by its ID. This needs the owner's approval.

## Installation

**Agreed:** installing Critiqs is a drop-in. The host app adds the package and one
component; the component brings its own sign-in, backend connection, and styles,
isolated from the host app's (for example in a shadow DOM). It renders the toolbar,
sidebar, and pins above the host app. An unconfigured component shows project setup
in the sidebar. Optional properties, such as the
prototype version or functions to record and restore view state, add context.

**Proposed, built in the pilot:** `<Critiqs projectId backend version getContext
restoreContext />`. `getContext` reports the screen, view state, and demo persona;
without it the screen is the URL path. `restoreContext` receives the thread's
screen, view state, record key, scope, and an abort signal that fires when the
reviewer moves on; it may return `false` to decline, for example to protect
unsaved work, or a promise that settles once slower content has loaded.
Critiqs calls it unless `getContext` already reports the thread's screen and
view state, then waits up to three seconds for `getContext` to report them and
for the target to appear. Keys a thread lacks entirely, because it was saved
before the host reported them, are left to `restoreContext` once it has run;
keys it has, null included, must match. Hosts report each key whenever its part
of the app is shown, with null when nothing is open. Elements the app keeps in the page but hides, such
as inactive tabs, do not count as shown targets, and neither do matching
elements in another view. `backend` names a team's own Convex deployment;
Critiqs Cloud is not published yet, so the pilot passes its local deployment.
Elements marked `data-critiqs-mask` are covered in captures. Automatic captures
fail safely for a directly marked canvas, video or iframe, whose renderer
replacement loses that marker; mark a containing element to cover its region.
Automatic captures
copy each element's standard computed styles, not the custom properties design
systems define, and keep the page responsive while copying it. A capture fails,
and the comment saves with an offer to attach a screenshot, when it runs past
ten seconds, when the copied page can't be drawn, or when `getContext` reports
another screen or view state once copying ends.

**Agreed:** setup binds the project to the prototype through a project ID in the
host app's configuration, copied from setup or written by a `critiqs init` command.
Until the ID is configured, the component keeps the newly created project in browser
storage for the person who set it up.
**Agreed, built:** in Vite and Next.js apps the configuration is the app's
public environment variable (`VITE_CRITIQS_PROJECT_ID`,
`NEXT_PUBLIC_CRITIQS_PROJECT_ID`, or a name with the app's suffix in a
workspace), read by the host integration that `critiqs init` writes; the
package itself never reads framework variables. `requireProjectId` turns the
browser-storage fallback off and keeps Critiqs off the page until a valid ID is
configured, so each deployment and each app chooses its own project. These
values are built into the app, so a build promoted unchanged across
environments passes its runtime configuration to `projectId` instead. Comparable products that install inside the
app (Vercel Toolbar, Liveblocks, Marker.io, BugHerd) also use a project ID; see
competitor research. Only the developer setting up
Critiqs handles the ID; reviewers such as product managers and designers never see
or enter it.

**Agreed, built:** setup is equally simple for people and coding agents. The
CLI, the MCP server, and the agent instructions ship in `critiqs-react`; run the
CLI with `npx critiqs-react` (the package's one command, `critiqs`). The
command line is enough; the MCP server is optional.

**Proposed, built:** the component works in any React 18 or 19 app. Its
browser entry starts with `"use client"`, so frameworks with React Server
Components, such as Next.js's App Router, render it as a client component
while the layout that imports it stays on the server; other apps ignore the
directive. It renders nothing on the server. Real Vite (React 18 and 19) and
Next.js (App Router and Pages Router) builds are checked by
`bun run check:consumers`.

- `critiqs init` uses Critiqs Cloud unless told otherwise, and names the
  project after the app's package unless `--name` is given, so the main path
  asks nothing. When the code has no `<Critiqs />`, it adds the component and
  its import where the app renders: inside a React root's `render` call
  (`createRoot`, `ReactDOM.render`, `hydrateRoot`), inside `<body>` in a
  Next.js root layout, or beside `<Component>` in a Next.js custom App, or
  beside an element named with `--entry <file> --mount <Element>`. It edits
  one file, planned in full before anything is created; it refuses, with a
  preview or the line to add by hand, when there are several roots, when
  Critiqs is already used under another name, or when the name clashes.
  It then signs the developer in, creates the project, and writes its ID.
  Sign-in uses Critiqs's usual sign-in window, opened from a page the command
  serves on this computer; the command's session ends once the project exists.
- Setup is safe to repeat. A project the code already names is kept (unless
  `--new-project`); after sign-in, the developer's own project with the same
  name is reused rather than duplicated, so a retry after an interrupted run
  creates nothing new. `--review-url` sets the review address of a project
  the code names, after sign-in, only for its owner; nothing else changes it.
- Init ends with readiness in stages: the code, the project, trying it
  locally, and reviewers elsewhere, which warns about a missing review address
  or one that only opens on one computer or private network, such as a
  Tailscale (`.ts.net`) address.
- `critiqs init --remote` signs in from another device (below), and is chosen
  automatically over SSH or without a desktop when the sign-in service offers
  it. `--json` prints init's and doctor's results for scripts and agents.
- For the team's own Convex, init deploys Critiqs's functions, which the package
  carries with the shared server rules bundled in, and also writes `backend`.
  It asks only for a production deploy key (`CONVEX_DEPLOY_KEY`), plus a Resend
  key and sender if the team wants mention emails. Keys go to Convex through
  standard input, never command arguments. The deployment trusts Critiqs Cloud's
  sign-in. A self-hosted Convex backend works too, through
  `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY`.
- `critiqs init <projectId>` writes an existing project's ID.
- `critiqs doctor` checks that the setup works, not only that it connects. It
  checks the component and its settings, the backend's and sign-in service's
  versions, the project and its review address, sign-in, and email. It also
  flags mention emails left waiting, which means scheduled sending isn't
  running, and a last email that failed. Each backend reports this at
  `/critiqs/health`, which reveals no feedback and no address, only whether a
  review address exists and whether it is local or private, and nothing about a
  project limited to its organization, which doctor then says it can't check.
  Each check names its
  stage and whether it read configuration or something the backend observed;
  doctor sends no email, uploads no screenshot, and posts no comment, and
  reports optional features that are off, such as AI, as information.
- `critiqs mcp` is an MCP server with the same steps as tools
  (`critiqs_setup_start`, `critiqs_setup_finish`, `critiqs_write_project_id`,
  `critiqs_doctor`), including remote approval and structured results. Keys
  come from its environment, never from tool arguments. `AGENT_SETUP.md` in
  the package tells coding agents each step, using the command line first.

## Hosting and access

**Agreed:** projects use Critiqs Cloud by default; a team may instead self-host.
Connecting a team-owned Convex deployment requires Critiqs's server functions, not
just a service URL.

**Agreed:** anyone can register. New projects default to **Your organization
only**, so only members of the project's organization can see and take part in
its feedback (invited people join when they sign in). Project owners can switch
a project to **Anyone signed in with the link** (which existing projects without
a stored `reviewAccess` keep), where the project ID is not a secret and anyone
who signs in with it can read feedback without opening the prototype, so the
company guards access to the prototype. Project settings and usage are limited
to project owners. Projects belong to organizations, and billing is limited to
an organization's admins
([Sign-in and organizations](#sign-in-and-organizations)). Restricting a
project to a verified company email domain, and enterprise sign-in such as
Okta, come later.

**Built (2026-11-25, default updated 2026-12-07):** who can review. Each project has a review access
setting (`reviewAccess`, labeled **Who can review** in Project setup, with
the choices **Your organization only** and **Anyone signed in with the
link**), which only its owners change (`setReviewAccess`):

| Setting | What the project ID grants someone signed in |
| --- | --- |
| `organization` (the default for new projects) | Nothing, unless they are a member of the project's organization. People with a pending invite join when they sign in, so they get access then. |
| `anyone` (opt-in, and legacy projects without a stored `reviewAccess`) | Everything a reviewer does: reading and exporting threads, search, downloading captures and page copies, mockups and Critiqs AI, listing participants, commenting, replying, reacting, resolving, tagging. |

- **One check.** `requireProject` in `@critiqs/server` checks the setting
  (`canReview`) for every operation on a project, on both the Convex backend
  and the self-hosted server. `requireThread` and `requireMessage` resolve a
  thread or message to its project and pass through it, and Convex's page
  copies, mockups, and captures (served over HTTP) resolve to their project
  the same way, so no direct ID reaches a resource around the check. Someone
  refused gets `forbidden`: "This project is limited to members of its
  organization." A deleted thread is reported deleted only to those who may
  review the project.
- **Emails and mentions.** People who can't review a project aren't suggested
  for mentions and aren't emailed about it, including emails owed before it
  was limited.
- **Reported.** Projects carry `reviewAccess`, and `/critiqs/config` reports
  `reviewAccess: true`. A component from before the setting never shows the
  row; one that meets a backend without it sees no `reviewAccess` and shows
  none either.
- **Stored.** Convex: an optional field, absent meaning `anyone`. SQLite:
  `review_access`, added by migration 14 with default `'anyone'`.
- **Access that ends mid-way.** Work that runs across several transactions
  checks access again where it would hand data on, not only when it starts:
  - The email worker checks that the recipient may still review the project
    while it reads each page of the discussion, before it reads the capture,
    and right before it gives every kind of email (new, prepared, or legacy)
    to the mail service (`deliveryAllowed`). A refused delivery is skipped,
    which discards its prepared email.
  - Search (`authorizeSearch`) and a mockup turn (`recheckMockupTurn`) check
    at provider dispatch: a request carries the check as `beforeSend`, and
    the AI SDK's fetch runs it before each attempt it sends, retries
    included, so the check also follows any wait for a credit hold. A refusal
    sends nothing more, releases the hold, and ends the work
    (`accessCheck`), instead of becoming a notice.
  - A project's connection test, of its saved settings or a draft, checks the
    same way before it sends, and again before it returns any result; it
    records a result only if the person testing still manages the project. A
    project's model list is returned only to someone who still manages it
    (`recheckAiManager`).
  - An upload is checked again where it is saved: in the SQLite transaction
    that stores the image, and when an R2 or Convex upload is finished. A
    refused R2 object stays `uploading` until cleanup deletes it; a refused
    Convex file is deleted at once.
  - A Convex download (`/capture`, `/mockup/snapshot`) checks access before
    it fetches the file and again once storage has answered, right before it
    returns the response, and returns the file only if the thread or copy
    still uses it. Access that ended, or a thread deleted, while storage
    answered returns nothing.
- **Health.** `/critiqs/health` keeps the deployment's own diagnostics
  public, but for a project limited to its organization it reports the
  project (`found`, its review address) only to a member who sends their
  sign-in with the request. Anyone else gets nothing about that project, so
  `critiqs doctor`, which doesn't sign in, says it can't check such a project
  rather than failing. An ID that matches no project still reports `missing`,
  so the absence of `project` does tell someone holding a real ID that it
  exists; nothing else about it is told.

**Built (2026-11-25):** who may change what. Anyone who may review a project
resolves and reopens threads (F3), tags and reattaches them, attaches a
screenshot where capture failed, and reads and changes mockups. Only a
thread's author or the project's owners delete it; only a message's author
edits it, and Critiqs AI's messages can't be edited; only a mockup's creator
or the project's owners delete the mockup; only the project's owners
organize tag groups and change the project's settings. Reactions, read
state, and notification choices are each person's own.

- Only a mockup's creator starts its thread, whoever else may review or
  manage the project; once that thread is deleted, the next is still theirs.
  Someone else starting it would own the proposal and could keep its creator
  from deleting the mockup. The older mockup list (`mockups.list`) still
  shows mockups without a thread.
- Deleting a mockup deletes its threads, so the thread rule applies to each
  of them first: a creator who doesn't manage the project can't delete a
  mockup whose thread someone else started, as threads from before the rule
  above can be, and nothing is removed. The thread's author or the project's
  owners delete that thread first.
- Linking a thread to a mockup checks the thread against the mockup's
  project before anything else, so a thread in another project, deleted,
  limited to its organization, or not there at all, gets the same refusal.
- A thread reports `canDelete` to the person reading it, and the thread
  window offers **Delete thread** only when it is true. Older backends don't
  report it, and the window offers it as before. The window closes only once
  the deletion succeeds, so a refusal shows beside the thread.

**Built (2026-11-25):** thread pages. Each thread can have a page on
Critiqs's website with its capture, discussion, reply box, and **Open in
prototype**, so a shared link works on phones and for people without the
extension. The backend serves it on Convex and the self-hosted server, and
the website (`apps/web`) shows it at `/t/<key>` for Convex.

- **Who may open one.** Someone signed in, with a verified address, who may
  review the project (`canReview`, so **Who can review** applies first) and
  who either belongs to the project's organization or is already in the
  thread: started it, replied in it, or was mentioned in it
  (`canOpenThreadPage`). Who is in a thread comes from its followers, the
  record reply emails keep, in one indexed read: the check never reads the
  discussion, which can be more than one Convex transaction may read. For a
  thread from before that record, sharing it queues the email worker's scan
  of its discussion, a page per step, emailing no one; until it finishes
  (within a minute or so), only whoever started it, and the organization's
  members, get in. In a project limited to its organization, someone in the
  thread who leaves the organization is refused.
- **One answer.** Anyone else, signed in or not, gets `not-found`: "This
  thread doesn't exist, or you can't open it.", the same as for a key that
  opens nothing. A deleted thread is reported deleted only to those who could
  open its page.
- **Its link carries a page key, never the thread ID.** `threadPageLink` in
  `@critiqs/core` builds `<website>/t/<key>` from the website's configured
  address. A key is 128 random bits (22 base64url characters), stored on the
  thread (`pageKey`, unique). A thread ID can't go in a link that may be
  forwarded: in a project anyone may review, an ID alone lets components from
  0.3.x and earlier read the thread and its project ID (`threads:get`), its
  capture, and reply. New threads get a key; an older thread gets one the
  first time someone shares it (`threads:pageKey`, `threadPageKey`), which
  anyone who may review the thread may do, or the first time it is emailed
  (below). The key opens only the page, so it grants nothing the rule above
  doesn't.
- **Where links go.** On a Convex deployment with `CRITIQS_WEB_URL` set,
  mention and reply emails, and **Copy link** in the thread window, link to
  the thread's page there instead of the prototype. `/critiqs/config`
  reports that address as `website`, beside `threadPages`. Without it (a
  team's own deployment unless it sets one, and every self-hosted server,
  whose `webUrl` is only for setup emails), they link to the prototype as
  before.
  - **Emails.** The email's one link, **Open the comment**, opens the page,
    and comments carry no links of their own, since the page shows the whole
    thread. An email whose thread is older than thread pages first makes its
    key, in a step of its own (`makeDeliveryPageKey`, one thread per
    transaction), which queues the scan of who is in the thread as **Share**
    does. The email links to the page only once its recipient can open it
    (`canOpenThreadPage`): the people emailed are in the thread (mentioned, or
    followers, which reply emails need), but in a thread from before people
    in threads were recorded, they get in only once that scan has run (the
    worker runs it, a page of the discussion per step, before each run's
    emails, within minutes), so the email waits for it: it goes back in line
    at once and is tried again a minute later (`deferred`), and waiting uses
    none of its attempts at the mail service. Past an hour from when it was
    first owed, something has stopped the scan, so the email stops waiting.
    Anyone the page still wouldn't let in then, or once the thread's people
    are recorded, gets the prototype's link, as before, rather than a link
    that wouldn't open. An email already prepared is sent unchanged under its key,
    as every retry is, since the mail service may have received it.
  - **Only an origin.** The website serves pages at `/t/<key>` on its own
    origin, so a `CRITIQS_WEB_URL` with a path (such as
    `https://critiqs.example/reviews`) turns no page links on; setup emails
    still use it as before.
  - **Copy link.** The thread window asks for the key (`threads:pageKey`) and
    copies `<website>/t/<key>`. It hands the clipboard the link while it is
    still on its way, so browsers that copy only during the click, such as
    Safari, still copy it. A refused key says why and copies nothing; a
    browser that refuses to copy gets the link shown instead of "copied". **Copy link to message** still opens the prototype
    at that message, since a page shows the whole thread. The Chrome
    extension's panel is the same panel, so it follows.
- **Keeping keys out of logs.** A key opens the page for anyone the page lets
  in, so it shouldn't sit in records many people can read.
  - The website asks for the page's image with the key in a header
    (`X-Critiqs-Thread-Page` on `/capture`), not the address, which request
    logs record; both backends still accept `?threadPage=<key>`. A backend
    from before the header answers it `400 Missing threadId`, and its CORS
    answer doesn't allow the header, so deploy the backend before the
    website.
  - The website's HTML sets `<meta name="referrer" content="strict-origin">`,
    so its own requests, such as for its scripts, carry only its origin, never
    `/t/<key>`.
  - The website app logs no addresses, and `threads:page` and replies pass the
    key as a function argument, which Convex doesn't log.
  - The page's own request, `GET /t/<key>`, still reaches the website's host,
    and no code can keep it out of that host's request log. Where the website
    is hosted on Vercel: send no log drain from the website's project, or
    filter `/t/` paths out of it at the destination; keep its log retention
    at the plan's default; don't turn on Web Analytics or Speed Insights for
    it, which record page paths, unless their `beforeSend` replaces
    `/t/<key>` with `/t`; and let only the people who run it see its logs.
    Keeping the key out of the request entirely would mean a link that holds
    it after `#`, a change to `threadPageLink` that is not made.
- **Reading.** `threads:page` (Convex, paginated like `threads:get`) and the
  self-hosted `threadPage` call return the thread as `threads:get` does, plus
  the project's name, its review address, and the anchor's page and screen
  for **Open in prototype** (`ThreadPageDetail`). The image downloads from
  `/capture` with the key in the `X-Critiqs-Thread-Page` header (or
  `?threadPage=<key>`), checked like the page before storage is read and
  again once it has answered, as `/capture?threadId=` is.
- **Replying.** From the page, replies go through `threads:reply` (`reply`)
  with `threadPage: true`, which applies the page's rule instead of the
  project's, and gives someone signed out the page's one answer; without it,
  the installed component's replies keep the project's rule.
- **Records nothing.** Opening a thread page writes no read state and adds no
  one to the thread or project. It never counts as opening the project for
  the extension's address lookup: no thread page operation may record an
  opened project.
- **Reported.** `/critiqs/config` reports `threadPages: true`. Convex: an
  optional `pageKey` with the `by_page_key` index. SQLite: `page_key`, added
  by migration 15 with a unique index.
- **The website's page** (`apps/web/src/ui/ThreadPage.tsx`). Signed out, it
  asks the person to sign in, with the website's usual sign-in. Signed in, it
  first runs `users:sync`, as the installed panel does, which accepts the
  invitations sent to the person's address, so someone just invited to the
  project's organization gets in; the page's own reads stay read-only. Then
  `not-found`, `forbidden`, and a key of the wrong form (never sent) show one
  page, "This comment isn't available", which says to sign in with another
  address or ask to be added, and never whether the thread exists. A deleted
  thread says so, as the backend tells only those who could open it.
  Otherwise it shows the capture (through `/capture`, key in a header), the
  discussion live, with names, times, mentions, and hashtags as the panel
  draws them (its `MessageBody`, `Avatar`, and time format, imported from
  `packages/react/src` as the rest of `apps/web` is), the thread's tags, its
  resolved state, a reply box (`threadPage: true`), and **Copy link**, which
  copies the page's own address. In the reply box hashtags tag the thread as
  usual, and `@` suggests only the people in the thread (who wrote in it or
  were mentioned in it), whom the page already shows, never everyone in the
  project. Whom someone may mention follows their standing in the project,
  not where they write from: the project's team (its organization; for a
  project from before organizations, its creator) mentions anyone in the
  project who can still review it; someone outside it mentions only the team
  and people already in the thread, from the thread page, the panel, or an
  agent alike. In a new thread they mention the team only. Threads from
  before people in threads were recorded keep the project-wide rule. One
  rule (`mentionRule`) decides both what a sent message may mention and what
  the panel's `@` suggests: the panel asks `participants` for the thread
  being replied in or edited (`threadId`, to backends reporting
  `threadMentions`), so two people outside the team in one thread are offered
  each other. The browser tab's title names
  no project, since browsers keep titles in history. **Resolve**, or
  **Reopen** once resolved, changes the thread's status (`threads:setStatus`)
  as the panel does, for anyone who may review the project; the page shows the
  new status when the live page does, and a refusal says so beside the
  button. A mockup thread links to its mockup's page (**Open its mockup**,
  see [A project's insights](#a-projects-insights)) for the people who get the
  project's sites; anyone else sees no link.
- **Open on <host>** (first **Open in prototype**). It opens the page the thread was left on,
  its saved address (`evidence.url`), with `?critiqs=<threadId>` so installed
  Critiqs opens the thread there (`threadPlace`), in a new tab without a
  referrer, when that is a public `http(s)` address, whatever the review
  address. A thread left on a local or private address shows plain text
  instead, "Left on a local address, <address>", with no link; one left on a
  shared build opens its build link as before. Where Critiqs isn't installed
  on the thread's own site (`prototype.installed` on the thread page's data,
  decided by the backend for that site: an install on another of the
  project's sites says nothing about it) and the browser isn't known to have
  the extension, it first shows the same setup dialog as the Projects page's
  Open site, for anyone who may open the page. Only someone who may
  open the page sees it, and the ID gives a prototype link nothing beyond
  the prototype itself: in a project anyone may review, the prototype
  carries the project ID, which already opens its threads; limited to its
  organization, `requireThread` refuses outsiders. A saved page address that
  can't be read opens nothing, and the page says so. Each thread records how
  it was left (`madeWith`): the panel sends `extension` when its surface is
  the browser extension's (`surface: "extension"`, which the extension passes
  because it draws the panel inside the reviewed page, whose address can't say
  so), and anything else, including every older component, is an install. The page offers the
  browser extension only for a thread left with it, saying whether the
  project is installed now (`connectedAt`). A thread left with an install,
  or from before this was recorded (when the extension wasn't published, so
  every thread came from an install), opens where it was left, however long
  ago the project last loaded. Backends report `threadMadeWith`, and
  components send `madeWith` only to those. The extension reads `?critiqs=`
  on the page once Critiqs is open there (after a click on its icon, or by
  itself on a site whose comments show automatically), as an install does, so
  the page says to click Critiqs on the opened page. The page no longer offers
  a review link for a live address; a comment left on a shared build still
  opens through the build's review link (`reviewLinks:forThreadPage`),
  labelled **Open in prototype**.
- **Where pages are served.** A page link names no deployment, so the website
  at the configured address must reach the backend that holds the thread.
  Critiqs Cloud's website serves Critiqs Cloud's threads. Not decided yet:
  team-owned Convex deployments (their own page host, or a deployment named
  in the link), and the self-hosted server, whose API accepts only its own
  site's requests, so its pages must come from that server itself, with
  `threadPageLink` given that server's address.
- **Still open: thread IDs elsewhere.** In a project anyone may review,
  `threads:get` and the other thread operations still accept a thread ID
  alone, because released components (0.3.x) send nothing else. A thread ID
  in a copied prototype link (`?critiqs=`) or today's email links still
  reaches the thread and its project ID that way. Closing it means those
  operations also require the project ID, which breaks released components
  for reviewers who are neither members nor in the thread; that needs the
  owner's decision and a deprecation policy (proposed, not agreed: see the
  support window under versioning and compatibility).

**Agreed:** reviewers sign in with their email address and a one-time code
Critiqs sends them; there is no password. Registration happens on first sign-in.
A verified email proves control of that address, not a person's name or role.

| Way to run | Sign-in | Email delivery |
| --- | --- | --- |
| Critiqs Cloud | Email code from Critiqs, in Critiqs's sign-in popup | Critiqs's Resend account |
| Team-owned Convex | Email code, or the host app's own sign-in | The team's Resend key |
| Embedded SQLite | Email code, or the host app's own sign-in | The team's Resend key |
| Local development | Email code shown in the sign-in window, only on the developer's own computer | None |

Using the host app's sign-in needs no email service: the host's server tells
Critiqs who the reviewer is. Mention notifications still need a verified email
address and an email key.

**Proposed, built:** sign-in details. The rules (address checks, codes, keyed
digests, send limits, names, and the email itself) live in `@critiqs/server`, so a
self-hosted server can reuse them; the popup's attempt state is in the Convex
sign-in service.

- **Codes, not links.** Six digits from a cryptographic source, entered in the
  popup that requested them, valid for 10 minutes and once. Email security
  scanners can open sign-in links and use them up; a code can be read on another
  device. Links can come later.
- **Abuse limits.** Five wrong guesses per sign-in window, across every code it
  sends; then the window is locked. A window sends at most three codes; an
  address receives at most five codes in 15 minutes across windows; the
  deployment sends at most 300 an hour. Requesting a new code cancels the old one
  without resetting the guess limit. Convex HTTP actions see no trusted client
  address, so there is no per-network-address limit.
- **No account discovery.** The code page reads the same whether or not the
  address has signed in before. A new reviewer chooses a display name only after
  their code matches.
- **Stored safely.** Only a keyed HMAC digest of each code is stored, bound to
  its attempt, address, and send. The key derives from the signing key, so
  deployments need no extra secret.
- **Email.** Sent through Resend with `RESEND_API_KEY` and `CRITIQS_EMAIL_FROM`;
  the message names the site asking. A send that fails is reported in the
  window and shows no code.
- **Stable reviewer IDs.** Each reviewer gets a permanent Critiqs ID, independent of
  the sign-in method, so changing sign-in methods never splits authorship, read
  state, or owned projects. Built: the sign-in service links each verified email
  to one ID, which tokens carry as their subject. Proposed: host-app identities
  link to the same kind of ID.
- **Profile versions (built).** Tokens carry the version of the reviewer's
  profile, which each rename increases. A deployment ignores names from tokens
  with an older version, or with none once it has recorded one, so an older
  session cannot put back a previous name.
- **Display names (built).** Reviewers choose a display name at registration and
  can change it from the account menu. Critiqs does not fall back to showing
  their email address.

**Proposed, built in the pilot:** Critiqs Cloud's sign-in service runs as HTTP
routes on Critiqs's Convex deployment. Because Critiqs runs inside host apps on
domains it does not control, it signs in through its own popup and issues its own
tokens, avoiding the host's domain and third-party cookies.

- **Popup.** A cookie binds each popup to the browser that started it, so a
  forwarded window or a leaked attempt key cannot finish elsewhere. The consent
  page carries its own token. The component accepts tokens only from the popup
  it opened.
- **Consent.** The first sign-in from a new site asks the reviewer to allow it,
  so another site cannot embed the component to obtain their access. Critiqs's
  own panel origins (below) are never asked and record no site grant.
- **Tokens.** After verification and consent, Critiqs issues a 15-minute ES256
  token with the reviewer's verified email and the allowed site. The popup
  posts it only to that site. `CRITIQS_TEST_ACCESS_TOKEN_SECONDS`, for test
  deployments only, shortens that lifetime (30 to 900 seconds) and never
  lengthens it; unset, tokens last 15 minutes.
- **Refresh.** A refresh token, stored hashed, works only from the same site,
  for 30 days from its last use and never more than 90 days after sign-in. Every successful refresh replaces it atomically;
  expired or wrong-site tokens cannot refresh the session. The client
  chooses the replacement (32 random bytes, base64url) and saves it before
  sending it as `nextRefreshToken`; older clients send none and the service
  chooses. The service remembers each replaced token until its session's
  absolute end (90 days after sign-in at most). Sending a replaced token again together with
  the replacement it was switched to, before the replacement is used, repeats
  the refresh without replacing anything (it renews the session like any
  refresh): so a refresh whose answer was lost (the page closed, the network
  dropped, the process stopped) finishes on the next try, as long as the
  session hasn't expired meanwhile (30 days unused). Any other use of a replaced token means
  someone else holds it, and the session ends. Signing out with a replaced
  token ends its session too, and clients sign out both the saved token and a
  saved replacement, so a sign-out that crosses a refresh still ends the
  session. A client cleaning up after a refresh answered late signs out with
  `onlyIfCurrent`, which ends a session only by its current token, so it
  can't end a session another tab has renewed since. The component also builds its Convex client
  with `initialAuthTokenReuse`, so a page load uses a still-valid access token
  instead of refreshing at once. The component serializes same-site refreshes with
  Web Locks, or an atomic IndexedDB claim for each refresh token. A claim
  is taken over after 30 seconds only when the saved replacement is there,
  since sending that saved pair again is safe from any tab; otherwise other
  tabs preserve their stored session for a later retry. An in-flight refresh
  that completes after sign-out revokes its replacement while it is current.
- **Start limits.** Transactional one-minute counters allow 20 popup sign-in
  starts per requesting origin, Critiqs's own included, and 200 starts of any
  kind across the deployment; panel starts count differently (see **Panel
  start limits** below). Rejected starts return HTTP 429 and `Retry-After`,
  create no attempt, and do not trust client-supplied IP headers. Scheduled
  cleanup removes expired counters in bounded batches.
- **Trust.** Every deployment trusts `CRITIQS_AUTH_ISSUER`, the sign-in
  service's address. Critiqs Cloud names itself; team-owned Convex deployments
  either name Critiqs Cloud's issuer or run their own sign-in.
- **Allowed sites.** Sites must use HTTPS unless they run on the reviewer's
  computer. A `chrome-extension://` origin is accepted only for an extension
  ID listed in `CRITIQS_EXTENSION_IDS`.
- **Local development.** With `CRITIQS_DEV_SIGN_IN=enabled` and a local issuer,
  the sign-in window shows the code instead of emailing it. It never runs on a
  shared address.

The component keeps tokens in the host site's local storage, so a script running
on that site can read them. Refresh rotation and sign-in start limits are
covered by local tests. If a browser has neither Web Locks nor IndexedDB,
Critiqs preserves the stored session and declines refresh rather than race
another tab. Browser support is still an open choice.

**Agreed (2026-11-25):** every reviewer who reviews
without installing verifies their email inside Critiqs's panel (email, code,
and a display name on a first sign-in), with no popup. Review links ask at the
first comment; the extension asks when Critiqs first opens on a page. Built
in the extension's card on the page and on the review-link page.

**Built: the browser extension** (`packages/extension`, shipped through the
Chrome Web Store, not a package). It draws Critiqs on the page a reviewer
opens, as an install does, for teams that installed nothing.

- **The interface runs on the page as installed.** A content script mounts the
  package's own panel (`Connect`, with no remote page layer) in a **closed**
  shadow root on the page, on a plain `div` host (a page can define its own
  element named `critiqs-root` and so reach a root attached to it; no page can
  define or upgrade a `div`), so the in-document page layer, Comment mode, the
  comment box and thread window beside the element, the sidebar over the right
  edge and Mockup mode over the page all take the installed code path. It
  passes `surface: "extension"` (threads record `madeWith: "extension"`, and
  the Connected report never fires), `trustedEventsOnly` (keys a page's script
  makes up don't run Critiqs's shortcuts; a capture listener on the root stops
  every made-up event inside it), its own account menu items, and its shadow
  root, which a closed root hides from `host.shadowRoot`.
- **The worker holds the session.** Sign-in (email, code, name), the refresh
  token, renewals, the project lookup (from Chrome's own address for the tab,
  never from the page), and `captureVisibleTab` run in the extension's worker,
  which answers only the top frame of a tab Critiqs is open in, from this
  extension, and, for sign-in alone, that tab's sign-in frame (below). The
  content script gets 15-minute access tokens by message and
  holds the Convex connection itself, so live comments keep coming while
  Chrome stops the worker; a renewal wakes it. The sign-in attempt key stays in
  the worker behind an opaque handle.
- **Sign-in happens in a frame of the extension's own.** The sign-in card is
  `signin.html`, a web-accessible extension page (at the per-session address
  Chrome gives such pages) that the content script frames where the card
  sits; the page can't read it, hear what is typed in it, or reach its window.
  The worker gives each tab's card a one-time nonce in the frame's address,
  accepts the frame's port only from its own `signin.html` framed in that tab,
  pins the frame's document at first contact, and answers sign-in requests
  only from that document; the content script can't ask for sign-in. The
  card's own port hears the moment the frame's document goes, for any
  reason, and the card comes down (**Sign-in interrupted**). IntersectionObserver
  v2 in the frame says when something covers it; then **Sign in in a window**
  signs in in the Critiqs window instead.
- **Keys and tokens are entered in the Critiqs window.** Screens that take a
  credential (Your AI's and Tags and AI's own-key steps, Your trackers' token
  page) are drawn through the panel's `secretScreens` (`secrets.ts`): the
  extension opens them in one popup window of its own, `secrets.html`, which
  isn't web-accessible, and the dialog on the page waits for it. The worker
  keeps which screen the window shows and for which tab, answers the window's
  questions and token requests only from the window it opened, opens a
  project's key only for the project it showed in that tab, and tells the tab
  when the window was saved or closed. Installs draw those screens in their
  dialogs as before. `test/secret-fields.test.ts` fails for a field that takes
  a credential anywhere else.
- **Storage is locked to trusted contexts.** At every start, before anything
  else, the worker closes `chrome.storage` to content scripts
  (`setAccessLevel`). Chrome keeps the lock on disk, across browser restarts
  too. As a second guard, the content script for sites whose comments show
  automatically is registered for one browser session only, and the worker
  registers it again at its first start in the next session, after the lock:
  no Critiqs content script ever runs before the worker has set it.
- **Made-up events.** Inside Critiqs's root, only the person's own events
  reach its controls. With `trustedEventsOnly` the package also ignores
  made-up keys and made-up pointer events on the window (Comment mode's
  picking, closing a menu or the thread window, the Mockup copy). A page can
  still stop any real event before Critiqs hears it, and edit the field that
  has focus (`document.execCommand`); what Critiqs does about that is under
  What the page can reach.
- **What the page can reach.** Critiqs draws inside the reviewed page's own
  document. Treat the page as able to read what Critiqs shows on it
  (comments, names, email addresses), most easily anything the person clicks
  or selects, and to see what the person types or pastes into Critiqs there,
  but not the sign-in or a key or token, which are typed in the extension's
  own frame and window; the privacy page says so. The page's listeners on the window run before Critiqs's and can
  stop any event in the document, so none of the following depends on
  Critiqs hearing an event: it fails closed when one doesn't arrive. All of
  it is hardening against the simple ways to read or write, not a guarantee:
  - The closed root on a plain `div`, which no page can define.
  - Text is unselectable (a `<style>` inside the root, which goes wherever
    the root goes), except the fields being typed in, a note Critiqs leaves
    with text the person hadn't sent, and a message's own text in a thread.
    Critiqs unlocks that one message and makes the selection itself only
    after it sees the person drag across it, double- or triple-click it, or
    click in it and then Shift+click in it (from the click to the
    Shift+click); a Shift+click also extends a selection they hold. It locks
    again as soon as its own timer no longer finds that selection. A press or
    a plain click alone unlocks nothing; Critiqs only notes where the click
    landed. While the person holds a selection, the page can read that
    message.
  - The fields a page can write into (measured in Chrome: text, search,
    email, password and number fields, text areas and the mention field) are
    compared with what the person entered, kept in the content script's own
    world. Date fields, checkboxes, radio buttons, file fields and selects
    pass untouched: a page can't write into them, and the guard never sets
    their value. The record moves on only by an edit the person's trusted
    `beforeinput` announced that came out as announced (checked against the
    record, not the field), by the person's drop when exactly the dropped
    text went in at one place (and, for a drag within the field, the stretch
    it took out), by a trusted input event that leaves the field empty (a
    search field's clear) or as recorded, and by Critiqs's own writes (React
    setting a value; the mention field telling the package's `wroteField`).
    So a page can turn the person's own clear, or another change that isn't
    typing, into an empty field, but never into text of its choosing. Any
    other difference is put back: every 50 ms, from an observer on the root,
    and at every trusted event that reaches the root before Critiqs's own
    handlers, `change` and `submit` included, which never leave the root.
    Chrome's autofill is put back too, since nothing announced what it
    wrote, and Critiqs's fields ask Chrome not to offer it. In the
    extension, email and number fields are text fields with an email or a
    decimal keyboard, under these rules (an email field has no caret to
    check against and trims typed spaces; a number field's value can differ
    from the text it shows while the number is incomplete: `1.` reads as
    `1`), so a number's arrows and spinner don't step it there. The address and the number are
    still checked when they are sent.
  - If the page moves Critiqs's element to another parent or document,
    Critiqs empties its root and leaves; if the page only removes it,
    Critiqs puts it back once. When Critiqs's own timer finds the page was
    stopped (as in the back-forward cache) or hidden, it asks the worker,
    and leaves if the tab no longer counts as one Critiqs is open in.
  - Critiqs isn't printed.

  The page can't reach the extension (`externally_connectable` lists only
  Critiqs Cloud's website, which may ask only whether the extension is here; no
  window message listener; and two web-accessible pages, `allow.html` and
  `signin.html`, behind addresses Chrome changes each session), read the
  session, call Critiqs as the reviewer, or reach
  projects that don't list its site.
- **The icon.** A click adds Critiqs (`activeTab`); another hides or shows it.
  Chrome keeps the click's grant while the tab stays on the site, so Critiqs
  comes back by itself after a reload, unless it was hidden. A page restored
  from the back-forward cache has lost the grant: its Critiqs leaves, unless
  the site shows comments automatically. On pages Chrome
  protects, the icon's popup says Critiqs can't open there. Where a site has
  Critiqs installed, the extension stands aside.
- **Gone:** the side panel and the Mockup tab it opened, which the extension
  had before.

**Proposed, built:** the sign-in service behind that, for Critiqs's own panels
only. The extension's worker and the review-link page use it.

- **Panel origins.** `CRITIQS_WEB_ORIGINS` lists Critiqs's website origins
  (a review link's panel) and `CRITIQS_EXTENSION_IDS` the extension IDs whose
  worker (`chrome-extension://<id>`) may sign in, separated by commas or
  spaces. Each must match exactly: a website origin must be a bare `https:`
  origin, or `http:` on this computer, and an ID 32 letters from a to p.
  Patterns, paths, and other entries are ignored. With neither set, no panel
  can sign in. The extension's development ID belongs only on local and
  development deployments, since its key is in the repository; Critiqs Cloud
  lists the ID the Chrome Web Store assigns.
- **Routes.** `POST /auth/panel/email` with `{ email }` starts an attempt,
  sends a code, and answers with the attempt key; with `{ email, attempt }` it
  sends a new code for the same attempt. `POST /auth/panel/code` with
  `{ attempt, code }` answers with the session's tokens for a returning
  reviewer, or `{ "status": "needs-name" }` for a new one, who then sends
  `POST /auth/panel/name` with `{ attempt, name }` and receives the tokens.
  The tokens are the same as a site's: a 15-minute access token naming the
  panel's origin, a refresh token, and when the session ends. Errors are JSON
  with an `error` code (such as `wrong-code` with `guessesLeft`, `expired`,
  `locked`, or `rate-limited` with `retryAfter`) and a `message` to show.
- **CORS.** Only those exact origins get CORS headers, and requests from any
  other origin, or with none, are refused with 403 before anything happens:
  no attempt, no code, no counter. Nothing uses cookies or credentials.
- **Attempts.** The panel holds an attempt token (32 random bytes) and sends it
  in the request body instead of a cookie, so it works from another site.
  Only digests of it are stored, and the email service sees neither it nor a
  digest that could stand in for it. Each attempt is bound to the token and
  the origin that started it, so it can't be continued from another origin.
  Panel and popup attempts never continue each other.
- **Same rules as the popup.** Codes, digests, the 30-minute attempt, the
  10-minute code, five wrong codes per attempt across its codes, three codes
  per attempt, five codes per address in 15 minutes (counted together with
  popup sign-ins), 300 an hour per deployment, and 200 starts a minute
  across the deployment. Starts count differently (see **Panel start
  limits**). A
  malformed code uses up no try. A
  name is chosen only after the code matches. Request bodies over 4 KB are
  refused before they are read in full.
- **No consent.** The panel origins are Critiqs's own, so they never see the
  allow page and need no site grant; that holds for a popup from those origins
  too. A session started that way, with no grant behind it, renews and renames
  only while its origin is still listed. Removing an origin ends its sessions:
  at their next use, or at the hourly cleanup, whichever comes first, so
  adding the origin back later doesn't revive them. To end them at once, run
  `npx convex run signIn:endPanelSessions '{"origin":"<origin>"}'`. Sessions
  backed by a site grant stay. Every other origin's grant rule is unchanged.
- **Sessions.** `/auth/refresh`, `/auth/profile`, and `/auth/sign-out` accept
  an allowed extension's origin, and, as for every site, only from the origin
  that signed in. `/auth/sign-out` exposes `Critiqs-Session-Ended` to the
  calling page.
- **Email.** The code email names the website's origin, or "pages with
  Critiqs's browser extension", and says to type the code only into the
  Critiqs panel where the reviewer asked for it.
- **Client.** `panelSignIn(signInUrl)` in `@critiqs/core` calls these routes
  and the session routes, with no framework and no stored state: the panel
  keeps the attempt key and the tokens. It is in `@critiqs/core` so that
  `critiqs-react`, the planned `critiqs` package, and the extension can share
  it. A browser hides a refused origin's answer, so the client reports it as a
  network error.
- **Capability.** `/critiqs/config` reports `panelSignIn: true` for the
  deployment's own sign-in service. A deployment's `signInUrl` may name an
  older service, so before offering the form a panel asks the sign-in service
  itself: `POST /auth/panel/status` answers `{ "ready": true }` only to a
  listed origin, and only where codes can be sent (the client's
  `available()`). It is a POST because browsers send `Origin` with every POST,
  even from the sign-in service's own origin.
- **Not in embedded SQLite.** The self-hosted server has its own email-code
  sign-in, which keeps reviewers signed in with a cookie on the prototype's
  own site and refuses API calls from other origins. It issues no tokens, so a
  panel on another origin couldn't use a sign-in there; panels sign in with
  Critiqs Cloud or a Convex deployment.
- **Panel start limits.** Every panel start counts toward the deployment's
  200 a minute, but not toward a per-origin allowance: everyone uses
  Critiqs's website and extension, and a script can claim their origin with a
  forged `Origin` header, so a shared allowance would let anyone lock every
  user out. A panel starts with an email address, so its start is refused
  while that address can't receive another code (five in 15 minutes, counted
  with popup sign-ins), or the deployment can't send one (300 an hour). The
  start reads the same counters its code then uses, so the limits agree, and
  a refused start stores and counts nothing. The check and the send are two
  steps, so another sign-in that takes the address's or the deployment's
  last code between them still leaves an attempt whose code is refused, and
  its start counted. When several limits refuse, `Retry-After` is the
  longest wait; the message names no wait, so the panel shows that one. The popup starts before an
  address is known, so it keeps each origin's 20 a minute, Critiqs's own
  included; Critiqs's website and extension sign in with the panel routes.
  Nothing counts by network address: Convex reports a client IP to functions,
  but documents no guarantee that a client can't set it through forwarding
  headers (the open-source backend takes it from `X-Forwarded-For` first),
  and `X-Forwarded-For` or `X-Real-IP` from the request is ignored. The
  deployment sends at most 300 codes an hour, five a minute on average;
  200 starts a minute leaves room for bursts well above that, and caps the
  attempts a script can store. Someone flooding starts can still use up that
  ceiling for a minute at a time, as before.

**Proposed, built:** approving setup from another device, following RFC 8628's
device flow, as routes beside the sign-in service on the same Convex
deployment. The popup and its tokens are unchanged, so older packages work as
before.

- **Start.** Setup posts to `/auth/device/start` and receives a device secret
  (32 random bytes), a setup code of eight letters from 20 consonants (such as
  `BCDF-GHJK`, about 34 bits), and the `/auth/device` address. It shows the
  code and the address; the secret never appears in any address or output.
  The address it shows and opens is always the sign-in service's own origin
  with the fixed path `/auth/device`, built by the command line; it ignores
  the address in the answer, so a service can't send the person, or the
  computer's browser launcher, anywhere else. The browser opens it with no
  shell: `rundll32 url.dll,FileProtocolHandler` on Windows, `open` on macOS,
  and `xdg-open` elsewhere, each given the address as one argument, and only
  for an `http` or `https` address.
- **Approve.** In any browser, the person opens `/auth/device`, types the
  code, signs in with an email code as usual, and approves or denies on a
  page naming the account and, when the command line says, the backend it is
  for and where that backend serves screenshots and page copies (`backend`
  and `site` on `/auth/device/start`, as origins; older command lines don't
  send them, and older services ignore them). The start answer repeats the
  `backend` and `site` the page will name, and so does the answer that carries
  the tokens, so the command line can tell a service that shows them from an
  older one that doesn't. A cookie binds these pages to that browser, as
  with the sign-in window. An approval is never remembered like an allowed
  site and never starts a session for a site.
- **Receive.** Setup polls `/auth/device/token` with its secret every five
  seconds; early polls are told to slow down. Once approved, the poll that
  receives the answer uses the grant up in the same transaction and gets a
  15-minute access token for the approver, without a refresh token. Denied,
  expired, used, or unknown grants answer with RFC 8628's errors. Requests that
  carry the device secret, a token, or a refresh token follow no redirect: a
  307 or 308 would repeat the body to another address, so the command line
  refuses it and says which address answered with one.
- **Stored safely, limited.** Only hashes of the secret and the code (keyed by
  the signing key) are stored, and grants expire after ten minutes, then are
  removed by the hourly cleanup. A minute's limits apply across the
  deployment: 60 grant starts, and 30 codes that match no waiting grant, so
  codes can't be guessed. Convex HTTP actions see no trusted client address.
- **Capability.** The sign-in service's `/critiqs/config` reports
  `deviceSignIn: true`; setup refuses remote approval clearly, with what to do
  instead, when a service doesn't, and the backend protocol is unchanged.

**Proposed, built:** coding agents read a project's feedback (`critiqs_comments`,
`critiqs_thread`, and `critiqs_screenshot` in `critiqs mcp`) as the person who
signed their computer in once with `critiqs sign-in`, or the `critiqs_sign_in`
tool, instead of approving every session.

- **Kept sign-in.** `critiqs sign-in` starts the same device approval with
  `{ "keepSignedIn": true }`. Its pages say the command line or agent will stay
  signed in and can read and change feedback in every project the person can
  open, and for how long. The poll that receives the approval also starts a
  session owned by the sign-in service's own origin and gets its refresh token,
  so the session lasts as a site's does: 30 days without use, 90 at most, until
  `critiqs sign-out` ends it. Setup's approvals are unchanged and start no
  session. `/critiqs/config` reports `deviceSessions: true`; older services
  are refused before any code is shown. There is no other way to keep a
  computer signed in: the site sign-in window's consent doesn't say the
  access lasts, and a site allowed before isn't asked again. `--browser` only
  opens the approval page on the computer.
- **On the computer.** The refresh token and current access token are kept in
  `sign-in.v2.json` under the user's configuration folder (or
  `CRITIQS_CONFIG_DIR`), readable only by the user, one entry per sign-in
  service; they never reach the agent's conversation. A lock beside the file
  lets one process at a time read and write it, since each renewal replaces
  the refresh token. Node has no advisory file lock without a native module,
  so the lock is a directory, `<file>.lock`, made with `mkdir`, which only one
  process can do; its `owner` file holds a token unique to the holder, who
  touches it every 5 seconds as a heartbeat. A lock whose heartbeat is 30
  seconds old was left by a process that died. Waiters take one over one at a
  time, each holding a second directory (`<file>.lock.break`) while it checks
  the heartbeat again and renames the lock aside before removing it, so a
  lock taken meanwhile, being fresh, is left alone. Before every write the
  holder checks that its token is still in the lock; if another process took
  it over, the holder writes nothing and writes again under a fresh lock;
  requests under the lock time out well before another process may take it
  over. A renewal saves its chosen replacement in the file before sending it,
  as the component does, so a renewal whose answer was lost finishes on the
  next one, and a renewal another process finished with the same replacement
  is kept, with any replacement that process saved since for its next
  renewal. An answer whose access token expired before it arrived is saved
  but not used; the caller is asked to try again. A renewal's new refresh
  token is never dropped: it replaces the sign-in it renewed, or, if that
  sign-in was replaced meanwhile, is kept aside (`recovered`) and ended with
  `onlyIfCurrent` after the lock is released, so it can't end a session
  another process renewed since and no one waits for it; it stays aside for
  signing out to end until the service answers. Earlier versions' locks are files at the
  same name, waited for and taken over the same way; earlier versions can't
  remove a directory, so they wait. A session that ended is removed, and the
  agent is told to sign in again. Signing out cancels a sign-in still waiting
  for approval, ends both the saved token and a saved replacement (together,
  so it holds the lock for one request's time), and
  forgets the computer's sign-in only once the service answers, including a
  sign-in another process renewed to that replacement meanwhile. Sessions kept
  aside are ended after the lock is released, as a renewal's clean-up is. It never
  reports a clean sign-out while a session it couldn't end stays saved
  (counted from the file as it is at the end, so one another process kept
  aside meanwhile counts), or
  while another process changed the sign-in meanwhile: it says what is left
  and fails;
  `/auth/sign-out` adds `Critiqs-Session-Ended`, so a session it didn't find
  is reported (for example one a sign-in from an older version left behind
  after a lost renewal; it ends after 30 days without use). Not the operating system's keychain: Linux machines without a desktop
  have none.
- **Bound to backends.** Each entry records the backends it was approved for,
  each with where it serves screenshots and page copies (its Convex HTTP
  actions, `site`), as origins: scheme, host, and port. The command line and
  MCP server send its tokens to no other address, even a backend whose
  `/critiqs/config` names the same sign-in service, and say how to sign in for
  it instead: the origin on its own, and a command with the origin in single
  quotes (`npx critiqs sign-in --backend '<origin>'`). A later sign-in
  to the same service by the same person adds its backend; by someone else, it
  starts over. A renewal another process made meanwhile is held to the same
  check.
  - **What the approval page names.** The `site` of a Convex Cloud deployment
    (`<name>.convex.cloud`) is its `<name>.convex.site`. Any other backend's
    `site` is the next port on the same host, which may not be what its
    operator runs, so the approval page names it beside the backend. The
    sign-in service must repeat both the backend and the `site`, as the exact
    origins asked for, before a code is shown, and again with the tokens.
    Otherwise nothing is kept, and a session the approval started is ended: a
    service that names other addresses is refused, as is one that names only
    one of the two, or something that isn't an origin, and so is a service
    that confirmed at the start but names nothing with the tokens. An older
    service that names nothing at the start can't show the person what they
    approve, and is refused too, with one exception: Critiqs Cloud's backend
    and site, through Critiqs Cloud's own sign-in service, still work with an
    older service, as long as anything it does name with the tokens matches.
    Setup's remote approval (`init --remote`) is held to the same checks
    before its token is used. `critiqs sign-in` asks the person to check that
    the page names the backend; in Critiqs Cloud's exception, whose page
    doesn't, it asks them to check the page's address instead.
  - **The file's format.** Entries with bindings are saved as `version: 2` in
    `sign-in.v2.json`. Versions of the package that wrote version 1 keep
    reading and writing `sign-in.json` beside it, so they can't write over the
    current sign-ins. The first time a current version runs, under the lock of
    each file, it moves every entry from `sign-in.json`: the one from Critiqs
    Cloud's sign-in service is bound to Critiqs Cloud, and others are bound to
    nothing, kept only so signing out can end them. It then leaves
    `sign-in.json` signed out, empty but valid for older versions, so they ask
    to sign in again instead of sending its tokens to a backend no one
    approved. `sign-in.v2.json` marks the move pending until `sign-in.json` is
    signed out, so a move cut off between the two writes, by a crash or a
    failed write, is done again in full by the next command, which goes on
    only once it succeeds. An older version that signs in again afterwards
    writes a new version 1 sign-in, which the current version leaves to it,
    except a Critiqs Cloud sign-in from Critiqs Cloud's sign-in service when
    `sign-in.v2.json` has none and it was made after the last Critiqs Cloud
    sign-out there (`cloudSignedOutAt`): that one moves, bound to Critiqs
    Cloud, and one already copied by a move cut off before removing it is
    removed. Signing out of Critiqs Cloud also ends and removes an older
    version's Critiqs Cloud sign-in, so the next command can't switch to it. Such
    an older version still sends its own sign-ins wherever it did before;
    only upgrading or removing it (a pinned `npx critiqs-react@<older>`, or an
    MCP server still running from before) closes that.
  - **Transport.** Tokens travel only over HTTPS, or plain http to this
    computer: exactly `localhost`, which Node resolves to a loopback address,
    and the literal loopback addresses `127.0.0.0/8` and `[::1]`. Other names,
    `.localhost` ones included, depend on name resolution and are refused.
    Requests that carry a token follow no redirect.
- **Reading.** The tools call the backend's existing queries (`threads:list`,
  `threads:exportThreads`, `threads:get`, `threads:listReactions`,
  `projects:get`) and `/capture`, a few threads at a time, and filter on the
  computer: by status, tag, screen, and time from the thread list first, then
  by author, time, and text on whole discussions. Messages now carry
  `authorId`, the author's permanent ID in that backend, so a filter can tell
  apart two people with the same name; a name two people share is refused with
  their IDs. Embedded SQLite isn't supported yet: its API accepts only its own
  site's requests.

**Planned, not built:** deployment-specific token audiences, as defense in
depth beside the command line's backend binding. Every Critiqs token now
carries `aud: "critiqs"`, so any deployment trusting an issuer accepts any of
its tokens.

- **Design.** The sign-in service issues `aud: ["critiqs", "<backend origin>"]`
  when the request names a backend: the component's sign-in window and
  refreshes would name the backend it uses, as device approvals already do
  (`backend` on `/auth/device/start`). Each backend also accepts tokens whose
  audience is its own origin, as a second `customJwt` provider in
  `auth.config.ts`.
- **Why not yet.** Backends can't require their own audience while older
  packages, which don't name a backend, still sign people in: their tokens
  carry only `"critiqs"`. Team-owned Convex deployments that trust Critiqs
  Cloud's issuer upgrade on their own schedule. The command line would also
  need one access token per backend instead of one per sign-in service.
- **Rollout.** (1) Check that Convex's `customJwt` accepts an audience list
  containing `applicationID`, against a deployed backend. (2) The sign-in
  service issues the audience list when a backend is named; older backends
  still match `"critiqs"`. (3) Packages name their backend on every token
  request, and the command line keeps tokens per backend. (4) Backends add the
  provider for their own origin and report how many tokens arrive without it.
  (5) After the support window for packages that don't name a backend (see
  [Versioning and compatibility](#versioning-and-compatibility)), backends
  drop the `"critiqs"` provider; team-owned deployments do so when they next
  deploy.

**Built:** embedded SQLite runs on the prototype's own site
(`createCritiqsHandler` from `critiqs-react/server`, mounted at a path such as
`/critiqs`, which the component's `backend` names). There is no consent page. The
sign-in window is the server's own email, code, and name pages, so the component
holds no tokens. Reviewers stay signed in for 90 days with an `HttpOnly`,
`SameSite=Lax` session cookie, which is `Secure` over HTTPS, including behind a
proxy that sets `X-Forwarded-Proto`. Only hashes of session tokens and sign-in
keys are stored. Codes use the same digests and limits as Critiqs Cloud, and a
cookie binds each sign-in to the browser that started it. API calls carry a
custom `X-Critiqs-Request` header and are refused when their `Origin` names
another host. Browsers send custom headers cross-site only after a CORS
preflight, which the server never allows. A host-app identity comes only from
the server-side `identify(request)` callback, which checks the host's own
session; Critiqs never trusts names or emails sent from the browser. Sign-in
codes and mention emails go through the team's Resend key. Without one,
`developmentSignIn` shows codes on screen, only for connections whose address
the host's server reports as this computer; the Host header is never trusted
for this. A new code clears any earlier verification, and five wrong codes end
the sign-in, counted in the same transaction as each guess. Every API call's
arguments are checked against the same shapes Convex validates. Request bodies
are read up to a limit (1 MB for calls, 10 MB for images) and refused beyond
it. Captures must be PNG, JPEG, WebP, or GIF, on every backend, and are served
with a sandboxing content security policy.

The component asks the server whether anything changed every three seconds,
while the page is visible, and reloads what it shows when something did. It
also reloads right after the reviewer's own changes. The answer to a change
names the version the change left (`X-Critiqs-Version`, as `/changes` reports
it), so the next check doesn't reload the same change again. Captures and screenshots are stored in the SQLite file.
Mention emails are sent every minute by the server process. The schema
migrates forward on start (`PRAGMA user_version`), and the server refuses a
database from a newer version.

**Backups:** the database is one file plus its write-ahead log. Back it up while
the server runs with SQLite's online backup, such as
`sqlite3 critiqs.sqlite ".backup critiqs-backup.sqlite"`, rather than copying the
file. Restore by stopping the server and replacing the file.

**Address check on a self-hosted server:** onboarding's check of a
prototype's address fetches whatever address a signed-in person types. It
refuses private and local addresses and ports other than 80 and 443, but it
can't see where the host's own network routes a public address. Run the
server with outbound traffic limited to the public internet, or turn the check
off with `createCritiqsHandler({ addressCheck: false })`, which `/critiqs/config`
reports as `addressCheck: false`. Critiqs Cloud keeps the check on.

**Built: Connected.** Onboarding on the Critiqs website says when Critiqs
loads on the prototype at the project's own address. The component, on the
prototype's own `http:` or `https:` page, posts the project ID as plain text
to `/critiqs/connected` (no preflight), at most once an hour per browser,
before anyone signs in. The backend reads at most 200 bytes of the body. It
counts a report only when the origin the browser sent is the project's
review address or matches its address list, with the same matching the
extension's lookup uses, so anyone who knows a project's ID can claim
nothing but an address its owners listed, and a developer's own computer or
the browser extension, which never reports it, doesn't count. It keeps the latest such load, as
`connectedAt` and that origin (`connectedOrigin`), writing at most once every
ten minutes per project and inserting nothing, so a wrong record is replaced
by the next real load and no table grows. It keeps the origin as the lookup
compares it, so a host written with its final dot is kept without it.
**Built: installs per site.** The same report also records when Critiqs loaded
on each of the project's sites (`installs` on the project, one `{ site, at }`
per site key): the review address's origin or an exact site on the address
list, `www.` and the bare host as one (unless the rest is a public suffix:
`www.github.io` is not `github.io`), with its own ten-minute write limit per
site; a pattern on the list matches for Connected but is no site. Each write
keeps only the project's current sites, so the list never grows past them.
`projects:sites` reports `installed` for a site that loaded within 30 days
(`siteLoads`, `installedOn` in `packages/server/src/installs.ts`), counting
the Connected record's origin too, so a project connected before installs
per site counts as installed on that site for the same 30 days, on both
stores, with no backfill. The first report that writes installs, or replaces
such a project's Connected record, carries that record's load into the list
(`installsOf`), so a load on another site never drops it. The thread page's
data carries the same answer for the thread's own site
(`prototype.installed`). Only an `https:` origin can be a site, so a report
from a local address, a shared build, or plain `http:` reads nothing for
installs; another origin looks for its site's forms on the list by index
(`inProject`), unless it is the review address's or its site loaded within
ten minutes, so a stranger's origin never reads the whole address list. That
bounds what an https origin off the list costs: at most two indexed lookups
per report on top of Connected's own check (at most two more, and none within
its ten minutes), so two per report within that window and four outside it.
Clearing Connected clears the installs too. `connectedAt` and
`connectedOrigin` are written as before for older callers. SQLite schema
version 24 adds the column. A
report that can't count whatever the project (no origin, one that isn't a
web page's, or a body that can't be a project ID) is dropped by the route
itself (`connectionReport`) before anything reads the database; on Convex
that is the HTTP action alone, with no mutation after it. Convex runs an
HTTP action for every request to the route and offers no request filtering
or rate limiting in front of functions; a per-client limit would need a
database write per report, which costs more than it saves. A deployment
that needs more puts its own Cloudflare zone or Vercel firewall in front of
its `.convex.site` address, as Convex's abuse protection guide describes.
Every report gets the same empty answer, so it reveals no project. The project's owners can clear it
(`clearConnected`). A project that already had threads before this version
was installed: SQLite marks it connected at its first thread, on that
thread's page's origin, when it upgrades to schema version 19; on Convex,
run `npx convex run onboarding:backfillConnected` once after deploying.
Setup pages return it as `connected`, with the origin only for the
project's owners and the developer a setup email went to, and `clearable`
for its owners. `/critiqs/config` reports `connections`; the component
reports only where it does. The website shows it live on the setup screen
and the setup page; nothing is emailed, since no notification rule covers
it.

**Built: sending setup steps again.** A project's owners can send a
developer the steps again 24 hours after their last email went out, at most
twice (`DEVELOPER_RESEND_AFTER_MS`, `MAX_DEVELOPER_RESENDS`). They ask for it
with `resend` on `sendDeveloperSetup`; without it an address that got its
email still answers `already-sent`. Each resend is a new email under the next
idempotency key, counted against the person's day, the inbox's day, and the
deployment's hour like any other, and checked against the suppression list.
It doesn't count against the project's three developers, and never invites
again. Too soon or past the resends refuses that address as a `limit`
(`wait`, `resends`). A failed email is still sent again at once and uses no
resend. `developerSends` says when each address can be sent them again
(`resendAt`, null when it can't, and for an inbox that reported Critiqs's
email, which `suppressed` marks), and `/critiqs/config` reports
`developerResends`. An email that sends the steps again says it is a
reminder in its subject and first line; when one fails, its replacement is
still that resend. The website shows Send again on the setup page and in
onboarding once that time comes, and says when before then.
Every email is claimed in the store before it goes to the mail service: an
attempt still waiting for its answer holds the email
(`DEVELOPER_ATTEMPT_CLAIM_MS`), so presses of Send or Send again at once send
one email, even through a host's own mail service that ignores idempotency
keys. An attempt that ends without an answer is recorded as `unknown`, and a
later retry may claim the email again under the same key.

**Proposed, built in the pilot:** Critiqs renders in its own React root inside a
shadow root, so its events, contexts, and styles stay separate from the host
app's. In Comment mode pointer and keyboard events are stopped before the
prototype's own handlers, and keys typed into Critiqs's fields stop at its shadow
root. Keyboard listeners the host registers in the capture phase on `window` or
`document` still see keys before Critiqs can stop them.

Provider secrets stay on the server; browser configuration contains public settings.
Synchronizing multiple stores is outside the first release.

**Proposed, built:** address lists and the project lookup for the planned
browser extension, which has no project ID in the page. A project's owners
see the list in project setup, remove an address, and add an origin or a
pattern, on backends that report `addressEdits` (on a deployment with a
website, setup shows only the addresses that aren't sites, under **More
addresses**, to remove; see [Sites](#sites)); the extension's **Add to a
project** and onboarding's extension way add the page's origin.

- **Address lists.** A project's owners set up to 20 addresses
  (`setProjectAddresses`): origins, or patterns with one `*` in the leftmost
  label, such as `https://*-acme.vercel.app`, never directly in front of a
  top-level name such as `.com`. A pattern whose leftmost label sits over a
  public suffix needs at least four letters or digits of the site's own name
  beside its `*`: `https://*.vercel.app`, `https://*.github.io`,
  `https://*.co.uk`, `https://*a.vercel.app`, and `https://*-app.vercel.app`
  are refused, because each covers many unrelated people's sites, while
  `https://*-acme.vercel.app` and `https://*.acme.com` are fine
  (`addressRefusal`). The backends decide this from the Public Suffix List,
  its ICANN and private sections (`packages/core/src/public-suffixes.ts`,
  refreshed before each release with `bun scripts/update-public-suffixes.ts`),
  plus a short hand-kept supplement of shared hosts the list misses, such as
  `glitch.me` and `koyeb.app`
  (`packages/core/src/public-suffix-supplement.ts`; the update script
  leaves it alone and names any entry the list has since added). Only the
  list's rules of two or more labels are kept, about 110 KB, and only in
  `@critiqs/server`, so the browser bundles don't carry it. A pattern listed
  before this rule stays on the list, where its owners can remove it, but it
  matches nothing: neither the lookup nor Connected counts it, and saving
  the whole list again with it is refused. On backends that report
  `addressNotes`, project setup marks it as matching no site now, with what
  to do (`projectAddressNotes`). Each must use HTTPS, or HTTP on this
  computer or a private network, with no path, parameters, or credentials.
  Case, a default port, a trailing slash, and a host's final dot are
  normalized away, and an address is at most 200 characters as typed and
  once normalized (`parseProjectAddress` in `@critiqs/core`). Lists aren't unique across
  Critiqs, and saving one never says whether another project lists the same
  origin. The list is separate from the review address.
- **Opened projects.** The installed component records, once per page load,
  that the signed-in reviewer opened its project (`recordProjectOpened`).
  Recording again writes nothing unless a day has passed. A review link
  records the same way once its viewer is signed in
  (`reviewLinks:recordOpened`); thread pages never do.
- **Lookup** (`findProjectsForOrigin`). It requires sign-in and searches only
  projects in organizations the person belongs to and projects they opened.
  An exact origin wins over a pattern. It returns one project, several to
  choose from, or none; a match found only by a pattern of a project the
  person merely opened (not one of their organizations') is offered as a
  choice, never shown at once, since its owners, not the person, chose the
  pattern; an origin on this computer, a private network, or a
  local name such as `.local` always returns its matches as choices. A match
  outside the person's scope answers exactly as an origin no project lists.
  The extension, not the backend, remembers which project a person chose for
  such an origin, because the same `localhost` address is a different app on
  each computer.
- **Bounds.** One lookup searches up to 100 organizations and the 100
  projects the person opened most recently, reads up to 50 exact addresses
  per form of the site (one form, or two for the website's
  `projects:findForSite`) and 100 pattern addresses per organization, checks at most 50 matching projects
  in full, and offers up to 20 choices, so it stays within a Convex
  transaction's reads. When a read stops at its limit, a single match is
  offered as a choice rather than shown, since another may be missing.
- **Known limit.** The backend can't tell an install from any other caller,
  so someone who already has a project's ID, such as from a forwarded thread,
  can record it as opened. Today that ID already gives them its feedback and
  review address; recording it also lets them confirm whether that project
  lists an origin they guess. Once projects can limit who reviews them, the
  lookup applies that check too.
- **Changing one address.** `addProjectAddress` and `removeProjectAddress`
  change one address in one transaction, so two people adding at once keep
  both. Adding validates as the whole list does, an address already listed
  changes nothing, and the 20-address cap applies. Owners only, as for the
  whole list.
- **Projects a person can add a site to** (`manageableProjects`). Every
  project in an organization the person is an admin of, and the projects
  they created while still a member: exactly who `projectAccess` lets change
  a list. Admins are included because they already manage every project in
  their organization (its settings, tags, usage, and "Who can review"). At
  most 200 projects by name, with `complete: false` when there may be more.
  A project from before organizations is listed only for its creator until
  the backfill moves it into an organization, though an admin of the
  creator's home organization may already change it.
- **Retried creates.** `createProject` takes an optional `idempotencyKey` (8
  to 100 letters, digits, `-` or `_`; clients use a random UUID). A retry with
  the same key by the same person within a day returns the project the first
  call created, without counting against the plan again; another person's
  identical key is a separate request, and a create without a key behaves as
  before. The day covers lost responses, reopened panels, and pages reloaded
  while a create was pending. Keys past a day are removed as the person
  creates more projects.
- **Interface.** Additive calls under protocol 5; `/critiqs/config` reports
  `addressLists`, and the component records opened projects only where it
  does. It reports `addressEdits` for adding and removing one address and
  the manageable list, and `createKeys` for `idempotencyKey`; clients send
  those only where reported, since an older backend refuses arguments it
  doesn't know.

### Error reporting on the website

**Built (2026-12-06):** the critiqs.app website app (`apps/web`) reports
errors to Sentry (project `critiqs-web`) only when its build names a DSN, so
development, tests and other people's builds report nothing.
`apps/web/src/errors.ts` sends errors only, so nothing leaves the browser
until one happens: no tracing, page-load sessions, client reports, Session
Replay, feedback or screenshots, no console or click breadcrumbs, and no
locale or time zone. Before an event leaves the browser it replaces third-party addresses (anything
outside `critiqs.app` and the app's own origin) with `[address]`, and for
`critiqs.app`, own-origin, and relative addresses replaces review-link and
thread-page keys (`/r/<key>`, `/t/<key>`, `/t#<key>`) with `:key` and setup,
project, mockup and site IDs with `:id` while dropping every query and
fragment (sign-in codes, SSO `code` and `state`). It also drops request
bodies, cookies, headers, `extra` data, and the person's email, name and IP
address (Sentry 11 replaced `sendDefaultPii` with `dataCollection`, which
collects none of these, and the SDK sends `infer_ip: "never"`).

| Variable | Read by | Purpose |
| --- | --- | --- |
| `VITE_SENTRY_DSN` | The browser build | Turns reporting on. Critiqs Cloud's is the public DSN of the `critiqs-web` project. |
| `VITE_SENTRY_ENVIRONMENT` | The browser build | `production` or `preview`; the build's mode when unset. |
| `SENTRY_AUTH_TOKEN` | `vite.config.ts` | A Sentry organization token, set only in the host's build settings and never in the repository. With it, the build makes hidden source maps, uploads them, and deletes them from the output. Without it, the build makes no source maps. |
| `SENTRY_ORG`, `SENTRY_PROJECT` | `vite.config.ts` | Where the source maps go; `noah-jung` and `critiqs-web` when unset. |

The release is the commit Vercel builds (`VERCEL_GIT_COMMIT_SHA`), which names
both the error reports and their source maps. The website's Content-Security-Policy
headers (`site/vercel.json`) allow the ingest host as they are: only the mockup
page sets `connect-src`, and it already allows any `https:` address.

### Product analytics on the website

**Built (2026-12-06):** the critiqs.app website app (`apps/web`) sends
privacy-safe product analytics (page views and clicks) to PostHog only when its
build sets `VITE_POSTHOG_KEY`, so development, tests, and forks send nothing.
`apps/web/src/posthog.ts` keeps state in memory only (`persistence: "memory"`,
no cookies or browser storage), disables session recording, surveys, heatmaps,
dead clicks, performance capture, exception capture, and external script
loading, sets `person_profiles: "identified_only"` without calling `identify`,
sets `mask_all_text: true` (so element text such as reviewer display names,
project names, and customer hostnames is never sent), and ignores form inputs
so input values are never captured. Because `posthog-js`'s legacy `ip: false`
option is a deprecated no-op, IP discarding relies on the `Critiqs` PostHog
project's **Discard client IP data** setting alongside `property_denylist` and
`before_send` stripping `$ip`. Its `before_send` hook reuses `scrubUrl` and
`scrubText` from `apps/web/src/errors.ts` on URLs, paths, referrers, referring
domains, and free-text properties, strips input values and IP properties, and
drops properties (or the whole event when the event name, identity, or page
path is affected) that carry emails or tokens.

| Variable | Read by | Purpose |
| --- | --- | --- |
| `VITE_POSTHOG_KEY` | The browser build | Turns product analytics on. Critiqs Cloud's is the public client key of the `Critiqs` PostHog project, set only in the host's environment settings. |
| `VITE_POSTHOG_HOST` | The browser build | PostHog ingest host; defaults to `https://us.i.posthog.com` when unset. |

## Sign-in and organizations

**Agreed (2026-11-23), built** on Convex and SQLite. Existing Convex projects
move into organizations with `organizations:backfill`.

- **Sign-in stays Critiqs's own** email-code sign-in, described above.
- **Organizations are Critiqs's own records**, built in Convex, with the same
  records in the SQLite store. An organization (`OrganizationRecord`) has a
  name, its creator, and optionally its plan, overage cap, and extra storage
  units. A membership (`MembershipRecord`) gives a person the role `admin` or
  `member`. An invite (`InviteRecord`) holds the normalized email address and
  role until it is accepted.
- **Projects and people.** Each project gains `organizationId`. Each person
  gains `homeOrganizationId`, the organization that pays for their own
  Critiqs AI.
- **One permission check.** `projectAccess(store, project, userId)` returns
  `"manage"` for an admin of the project's organization, or for the project's
  creator while still a member, and `null` otherwise. It replaces every check
  that compares a project's creator with the signed-in person.
- **Invites** go by email. Accepting one uses email-code sign-in.
- **Existing data.** Each person who has projects gets their own
  organization. Their projects move into it, and it takes their current plan.
- **Enterprise SSO** through WorkOS, on Critiqs Cloud only, below. A
  verified company domain beyond what the operator checks is still later.
- **No Clerk.** Critiqs must sign people in on any prototype's domain with
  nothing added to the host app, which its own popup and tokens already do.
  Self-hosted deployments must run with no outside sign-in service. Clerk
  charges for each monthly active user, while Pro allows unlimited reviewers.

### Enterprise SSO (WorkOS)

**Built (2026-12-03), switched off** until a customer needs Okta or another
SAML or OIDC identity provider. Code: `packages/backend/convex/sso.ts`,
`convex/lib/workos.ts`, the SSO steps in `convex/signIn.ts`, and
`/auth/sso/callback` in `convex/http.ts`. It costs nothing while off: without
both credentials below, no WorkOS call is made, no SSO table is read during
sign-in, and `/critiqs/config` doesn't report `sso`.

- **Settings** (Convex environment of the hosted deployment):
  `WORKOS_API_KEY` (secret, never returned by any query or config) and
  `WORKOS_CLIENT_ID`. `WORKOS_API_BASE` overrides `https://api.workos.com`,
  for tests only. With both credentials set, `/critiqs/config` reports
  `sso: true`.
- **Records.** `ssoSettings`, one per organization: the WorkOS organization
  (`org_…`), optionally one connection (`conn_…`), `enabled`, `enforced`, and
  `updatedAt`. `ssoDomains`: each claimed email domain (index `by_domain`),
  owned by one organization across the deployment. Sign-in attempts gain
  `ssoStateHash`, `ssoExpectedDomain`, `ssoOrganizationId`, and `ssoVerified`;
  device grants gain `ssoVerified` and `ssoOrganizationId` when approved.
- **Functions.** Operator only: `sso:configure` and `sso:remove` (internal).
  For the organization's admins: `sso:get`, `sso:setEnabled`, and
  `sso:portalLink`, a one-time WorkOS Admin Portal link (`intent` `sso` or
  `dsync`; `returnUrl` only on Critiqs's website, or loopback on a local
  deployment).
- **Sign-in.** In the popup or a device approval, an address whose exact
  domain an organization claimed, with SSO enabled, goes to WorkOS's
  `/sso/authorize` (by connection when set, else by organization) instead of
  getting a code. The address, attempt key, and cookie never go to WorkOS;
  only a new random state does, stored as a hash. WorkOS returns to
  `/auth/sso/callback`, and the sign-in continues as an email code's would:
  a name for a new reviewer (the identity provider's, when it fits), then the
  site's consent or the device approval. A reviewer who signed in with codes
  keeps their ID, name, projects, and site grants. Panels can't sign in
  through SSO: when a review link's page asks for a code for such an address
  (`sso-required`), its sign-in dialog offers "Sign in with your
  organization", which opens the website's sign-in window and returns to the
  page signed in, keeping the reviewer's place.
- **Security rules**, each covered by `packages/backend/test/workos-sso.test.ts`:
  - Domains are hostnames, matched exactly (a subdomain is listed on its
    own). Wildcards, IP addresses, `localhost`, URLs, and free mail providers
    (`gmail.com`, `googlemail.com`, `outlook.com`, `hotmail.com`, `live.com`,
    `yahoo.com`, `icloud.com`, `me.com`, `proton.me`, `protonmail.com`,
    `aol.com`) are refused, and so is a domain another organization holds.
  - The callback works once and only in the browser that started it: the
    `critiqs_sign_in` cookie must match, and the state is claimed before the
    code is exchanged, so a replayed callback fails before or after consent
    and never reaches WorkOS again.
  - After the exchange, the organization must still have SSO enabled and
    still own the domain, the profile's address must be on exactly the
    domain the person typed (not another domain of the same organization),
    the profile must name the organization's WorkOS organization, and its
    connection when the settings name one. Otherwise nothing is created.
  - Every later step that leads to a session or a device approval checks
    again: choosing a name, allowing a site (also when it was allowed before),
    approving a device, and the command line's poll that redeems the
    approval. A sign-in the identity provider verified goes on only while
    the same organization has SSO enabled for the address's domain; turning
    SSO off, removing the domain, or another organization claiming it ends
    it without a session or token.
  - Nothing from the callback's query is shown on its pages.
  - `enforced` refuses email codes for the organization's domains, in the
    popup and in panels, at every step: sending, checking a code sent
    before enforcement, choosing a name, allowing a site or a device, and the
    command line's poll for a device approved with a code before
    enforcement.
    While WorkOS isn't configured, enforced domains sign in with codes, so
    removing the credentials never locks anyone out.
- **Turning it on for a customer** (the operator):
  1. Once per deployment, set `WORKOS_API_KEY` and `WORKOS_CLIENT_ID`, and
     add `<sign-in service>/auth/sso/callback` as a redirect URI in WorkOS.
  2. In WorkOS, create an organization for the customer with its domains.
     Then claim them in Critiqs, switched off:
     `npx convex run sso:configure '{"organizationId":"…","domains":["acme.com"],"workosOrganizationId":"org_…","enabled":false}'`
     (add `"workosConnectionId":"conn_…"` to accept only one connection).
  3. Send the customer's IT admin a WorkOS Admin Portal link (from the
     WorkOS dashboard, or `sso:portalLink` as an admin of the organization)
     to connect their identity provider. Then switch it on: run
     `sso:configure` again with `"enabled":true`, or an admin calls
     `sso:setEnabled`. Once a person on the domain has signed in through it,
     add `"enforced":true` to stop email codes. To undo, set `enabled` to
     false, or run `sso:remove` to release the domains.

  `sso:configure` replaces all of an organization's settings, and
  `enforced` defaults to false: when reconfiguring an enforced organization
  (to change its domains or connection, say), pass `"enforced":true` again,
  or email codes start working for its domains.

  Neither the website nor the panels show these settings yet.

### Social sign-in (WorkOS)

**Built (2026-12-04), switched off** until the operator lists providers.
"Continue with Google", "Continue with Microsoft", and "Continue with Apple"
on the sign-in window (popup and device approval), through the same WorkOS
credentials as enterprise SSO. Code: `socialProviders` in
`convex/lib/workos.ts`, `beginSocial`, `claimSso`, and `completeSocial` in
`convex/signIn.ts`, and `/auth/social` and `/auth/sso/callback` in
`convex/http.ts`.

- **Settings.** `WORKOS_SOCIAL_PROVIDERS`: a comma-separated list of
  `google`, `microsoft`, and `apple`, in any case; other names are ignored.
  It counts only while `WORKOS_API_KEY` and `WORKOS_CLIENT_ID` are set.
  `/critiqs/config` then reports `socialSignIn`, the providers in that order
  (absent when none), and the sign-in window shows one button for each. In
  WorkOS, turn on each provider's OAuth connection; the redirect URI is the
  same `<sign-in service>/auth/sso/callback`.
- **Sign-in.** A button posts the attempt and provider to `/auth/social`,
  which answers with a same-origin continuation page (`redirectPage`, as
  enterprise SSO's does, since a redirect answering a form post would be
  stopped by `form-action 'self'`) that sends the window to WorkOS's
  `/sso/authorize` with `provider` (`GoogleOAuth`, `MicrosoftOAuth`,
  `AppleOAuth`) and a new random state, stored only as a hash with the
  provider (`socialProvider` on the attempt). It clears any code, enterprise
  SSO sign-in, or social account waiting for a code that the attempt started.
  The callback claims the state once, only with the attempt's cookie, before
  the code is exchanged, as enterprise SSO's does.
- **What counts.** The profile's `connection_type` must be the requested
  provider's, so another provider or an organization's connection can't stand
  in for it, with a valid email address and a non-empty `idp_id` (the
  provider's own ID for the person, trimmed; a missing one, or one longer than
  512 characters, ends the sign-in). WorkOS's standalone `/sso/token` passes on
  whatever address the provider claims, without verifying it: a multi-tenant
  Microsoft account can name any address (`nOAuth`), a Google account can keep
  an address its owner no longer controls, and Apple accounts can carry
  unverified work addresses. So the address alone never signs anyone in.
- **Connecting an account, once.** `socialIdentities` maps
  `(provider, idp_id)` to a reviewer. The first time an account signs in (no
  row yet), the callback records it on the attempt as waiting
  (`pendingSocialProvider`, `pendingSocialSubject`, `pendingSocialEmail`,
  `pendingSocialName`) and sends a 6-digit code to the address it reported,
  through the same code, limits, lockout, and development display as email
  sign-in, on a page that says the code connects the provider and is needed
  only once. Nothing is verified, created, or linked until that code matches
  (`verifyCode`): then the account is connected to that address's reviewer,
  or, for a new reviewer, to the one created with the provider's name or the
  name they choose (`verifiedSocialProvider`, `verifiedSocialSubject` carry it
  to `registerReviewer`). Asking for a code to another address, or switching to
  another provider or enterprise SSO, drops the waiting account. An account
  already connected to a different reviewer is refused, never moved.
- **Returning.** A connected account signs in the reviewer it was connected to
  with no code, keeping their ID, name, organizations, invites, projects, and
  site grants, whatever address the provider reports now; a reported address
  never switches it to another reviewer. A connection whose reviewer no longer
  exists is removed, and the account proves its address again.
- **Enforced SSO wins.** The callback first refuses an address on a domain
  whose organization enforces SSO ("Sign in with your organization"); a
  returning account is refused also when its reviewer's address is on such a
  domain. Every later step (the code, choosing a name, allowing a site,
  approving a device, and the command line's poll) checks again, as for email
  codes. Each rule is covered by `packages/backend/test/workos-social.test.ts`.

## Review links

A review link lets someone review a prototype with nothing installed: the
Critiqs website shows the prototype in a frame served by a review proxy on its
own domain, with the comment panel beside it.

**Built:** the proxy (`apps/review-proxy`), the backend below, and the
review page. Convex stores the links and decides every request the proxy
serves.

- **Links.** A project's owners create a link for a public `https:` address
  (`reviewLinks:createLive`). Its exact origin, and any of up to four other
  origins its pages read from, join the project's address list. The link's
  key (`<website>/r/<key>`, 130 random bits) is stored only as a hash; owners
  copy it again with `reviewLinks:copy`, which derives it from the link's ID
  with a key ring the deployment keeps to itself. Owners list and revoke
  links. A project holds 20 open links, and a person creates 10 a day.
- **Leases.** Opening a link (`reviewLinks:open`) gives the viewer a lease: a
  new random frame host, `v-<label>.<proxy domain>`, stored only as a hash.
  It lasts 10 minutes, the review page renews it every 5 (`renew`), and it
  ends 8 hours after it began. Signed out, a link opens only when the project
  is open to anyone, and the answer names no project until the viewer signs
  in and adopts the lease (`adopt`). Limited to its organization, only its
  members get a lease. A link that won't open answers like a key that doesn't
  exist.
- **Every request is checked again.** The proxy asks
  `POST /internal/review/v1/resolve` what a frame host stands for, with the
  shared secret, and may reuse the answer for at most 5 seconds. The answer
  is a 404 unless the lease is current, the link is active, the viewer may
  still review the project, the exact origin is still in the address list,
  the reputation verdict is clean and less than two days old, no operator
  takedown names the link, project, or origin, and the link is under its
  daily ceiling (50,000 requests or 5 GB, reported by the proxy to
  `/internal/review/v1/usage`). The proxy's side is `convexDirectory` in
  `@critiqs/server/review-directory`.
- **Reputation.** A new link stays `checking` until Google Web Risk answers
  for its addresses (origin and path, never the query); an unsafe verdict
  blocks it for good, and active links are checked again daily. Without a
  key, links are served only when the proxy is on this computer
  (`*.localhost`).
- **Takedowns.** An operator stops a link, a project, or an origin at once:
  `npx convex run reviewLinks:deny '{"origin":"https://x.example","reason":"…"}'`,
  undone with `reviewLinks:undeny`.

Settings on the Convex deployment; `/critiqs/config` reports `reviewLinks`
only when the first three are set and the proxy's domain is its own site,
apart from the website's and the backend's (siblings such as
`proxy.critiqs.app` beside `app.critiqs.app` share a site and are refused):

| Setting | Value |
| --- | --- |
| `CRITIQS_REVIEW_PROXY_URL` | The proxy's domain as an origin, such as `https://critiqs-review.net` (`http://review.localhost:<port>` on one computer) |
| `CRITIQS_PROXY_SECRET` | At least 32 characters, the same value the proxy has |
| `CRITIQS_PROXY_SECRET_PREVIOUS` | Only during a rotation: the secret proxies not yet updated still send. Remove it once every proxy has the new one |
| `CRITIQS_WEB_URL` | The website that serves `/r/<key>` |
| `CRITIQS_WEB_RISK_API_KEY` | Google Web Risk Lookup API key; without it, links aren't served except on a `*.localhost` proxy |

### The review page

`/r/<key>` on the website (`apps/web/src/ui/ReviewPage.tsx`) opens the link and
shows the prototype in a frame on its lease host,
`sandbox="allow-scripts allow-same-origin"`, with Critiqs's panel beside it
(`mountPanel` with its `review` option). Its own bar holds, left to right,
the Critiqs logo, **Projects**, the site (its name and the page's path), the
frame's width (Fit, 1440, 1280, 768, 390), and Share (this page's address,
with the prototype's path after `#`). When the project has more than one
site the person can open, the site's name and its chevron are one button
(`aria-haspopup="menu"`, named by the name it shows) whose menu switches to
another site at the same path (see [Sites](#sites)); with one site the name
is plain text. On a phone the bar stays one row: the width select keeps to
its chosen label and the site's name wraps after its dots, never inside a
word, with the path below it.

- **The panel's toolbar.** The modes, the panel and the account are on the
  panel's own floating toolbar (`Toolbar.tsx`), the same dark pill installed
  Critiqs and the extension show, at the bottom center of the frame's part
  of the window, left of the side panel. The page still owns the mode, the
  panel's place and sign-in (`ReviewSurface`): the toolbar's Browse, Comment
  and Mockup (only while the panel offers it) ask the page
  (`onModeChange`); its sidebar button opens and closes the side panel, as
  the panel's own Close and Escape do (`panel.onOpenChange`), and the frame
  takes the panel's width while it is closed; signed out, its **Sign in**
  signs in inside the page as posting does (`ensureReviewer`, which, asked
  again while it is signing in, waits for the same answer; its dialog is
  modal, the page and toolbar behind it inert, and an answer for a dialog
  no longer showing, such as one cancelled while its code was checked, is
  ignored and keeps no session); signed in,
  its avatar menu has name and email, **Your projects** (the website's
  Projects page, here in the same tab), the panel's items (Project setup once
  the project is read, Change display name, Your AI, Your trackers,
  Organization, Plan and billing, Email notifications, each where the
  backend offers it), Sign out, and the shortcuts. Sign out is the page's
  (`ReviewSurface.signOut`): it signs out of the website's session and opens
  the link again for someone signed out. The bar has no account button while
  the toolbar shows; the panel says when its toolbar is up and when it goes
  (`ReviewSurface.onToolbarShown`). Until it is up, as when the site blocked
  Critiqs and no page layer answers the panel, and while Critiqs is hidden,
  the bar offers the account itself (name, email and Sign out, or **Sign in**
  signed out): at once when the frame says it failed, else after 5 seconds,
  as long as the panel waits for the page layer. The website's other pages
  keep their account button (name, email and Sign out: they have no project
  and no panel). Installed Critiqs and the extension show **Your
  projects** too wherever the deployment has a website, opening it in a new
  tab so the prototype stays open. The bar's own menus, such as the site menu, open
  above the panel, as the review page's own dialogs do, and an open one gets
  Escape before the panel's shortcuts, in Comment mode too (the panel counts
  the review page's open menus and dialogs, in its host's root, as its own),
  giving focus back to its button.
- **Back to Projects.** Signed in, **Projects** with a back arrow follows the
  logo, a link to `/projects` in the same tab; below 960 pixels it is the
  arrow alone, named Projects. Signed out there is no Projects page to go
  back to, so it isn't shown.
- **Hiding Critiqs.** Ctrl or Cmd with `\` hides or shows all of Critiqs (the
  panel and its toolbar) as anywhere else; Ctrl or Cmd + Shift + `\` hides or
  shows only the side panel while keeping the floating toolbar's state. When
  Critiqs is hidden, the panel says so (`ReviewSurface.onHiddenChange`) and the
  frame takes the sidebar's width until it is shown again. On a narrow
  screen the sheet goes down. The bar stays, with the account.

- **Sign-in at the first comment.** Someone signed out picks and writes as
  anyone else does; posting asks for an email code inside the page
  (`panelSignIn`, then `Session.acceptPanelSignIn`, so the website keeps one
  session), adopts the lease to learn the project, and posts the same draft.
  The panel keeps the selection and the text through that first sign-in
  (`ReviewSurface`, `App.tsx`); if the frame showed another page meanwhile, it
  drops the selection, keeps the text, and posts nothing about the old page.
  Existing feedback shows once signed in.
- **The frame is untrusted.** Its page layer shares a window with the
  prototype's scripts, so the panel takes the untrusted message limits, maps
  every address it reports to the prototype's origin and path (never the
  query) and refuses any other origin (`reviewEndpoint`), and sends threads to
  it only as aliases (`p1`, `p2`, …) with one generic name. Tokens, names,
  emails, thread IDs and the project ID never enter the frame. Its own
  messages (`critiqs:review-frame`) only choose what the page says, such as
  the extension banner after a sign-in redirect.
- **A link to another site.** When the prototype links to another site, the
  frame stays on the review proxy and the page says so in a quiet line, not
  an error: "This link goes to iana.org, a different site, so it can't open
  here." with **Open iana.org in a new tab** (`rel="noreferrer noopener"`;
  the frame reports only the other site's origin) and **Back to** the site
  by its name, which takes the frame back to the last page it showed on the
  site (on a shared build, **Back to the prototype**). A sign-in elsewhere
  gets the extension banner instead.
- **Widths.** Opening a thread from the list shows the frame at the width the
  comment was left at, with a way back.
- **Mockup mode.** The panel reports when it offers Mockup mode
  (`onMockupOffered`): the backend stores mockups and the reviewer is signed
  in with the project known, since the page signs people in only to post.
  The toolbar shows **Mockup** only then, and M toggles it; leaving it with
  M, or its being no longer offered (such as after signing out), returns to
  Comment. The page gives the panel the frame as Mockup mode's place
  (`mockups: { kind: "frame" }`): the frame's page copy shows over the frame
  in the page's own document, clipped to what the frame's container shows,
  so the bar, the panel, its toolbar and the live frame beneath (for
  holding O) stay in place. The copy is other people's HTML and is treated as the frame's other
  claims are: its address must be on the lease origin (`reviewEndpoint`),
  its size is within the untrusted limits (10 MB), and it is parsed outside
  the page's window (`parsePageCopy`, so it can't change the page's referrer
  policy; see [Mockup mode](#mockup-mode)) and cleaned (`cleanPageCopy`)
  with its base set to that checked page address, before it is shown or
  stored. It shows in `<iframe sandbox="allow-same-origin">`,
  never with scripts, forms, popups or top navigation, and Mockup mode stops
  clicks and submissions in it. The frame policy needs nothing more: a
  `srcdoc` frame isn't fetched, and a copy that navigated itself could only
  reach the lease hosts `frame-src` names. Mockups made here keep their
  copies' addresses on the lease host, so their images and cross-site
  stylesheets stop loading once the lease ends. Mockup mode's panel opens and
  closes with the side panel; on a narrow screen it is the page's sheet,
  opened from the toolbar's sidebar button.
- **Narrow screens.** Below 960 pixels a sidebar beside the frame would leave
  the prototype too little room, so the frame takes the whole width and the
  panel is a sheet over its lower part: the toolbar's sidebar button opens
  and closes it (named **Comments**, or **Project** in Browse, as the
  panel's own title says), with the toolbar sitting just above it; its own
  Close button closes it, and choosing Comment or opening a thread puts it
  down so the frame can be picked from. The site's name is never cut. On a
  touch screen Comment mode's hint names a tap, not a key.
- **When part of the page can't load.** The proxy's runtime tells the page
  once when something on the prototype couldn't load through the link (a web
  socket, another site the frame's policy refuses, a file the proxy refused
  or the browser couldn't read), and the page shows one line with the
  extension as the way to see it all, with its own Dismiss. Files held back
  only because the viewer's request budget ran out for now get a line saying
  to reload in a minute instead. A copy of Critiqs the prototype itself
  installed stays out of the frame.
- **When the link ends.** The page watches its lease: a link removed, paused
  or closed to the viewer ends the session on the page as soon as it
  happens, while the proxy stops serving it within five seconds.
- **Headers.** Whatever serves the website sends, for `/r/*`, `/sites/*`
  and `/review-links/*`: `Content-Security-Policy: frame-ancestors 'none';
  frame-src <lease hosts>`, `Referrer-Policy: no-referrer` and
  `X-Robots-Tag: noindex, nofollow`. `apps/web/vite.config.ts` sets them for
  `vite` and `vite preview` (with `CRITIQS_REVIEW_FRAMES` such as
  `https://*.critiqs-review.net`), and `site/vercel.json` for the
  website's host, which serves the app on the landing site's origin (see
  `site-src/README.md`) and where `frame-src` names the proxy's domain; a
  test keeps the two the same. The `frame-src` is the only wall that keeps a
  frame on the proxy: a prototype's own scripts can move its frame to a `blob:` document,
  which carries no runtime, or to another site. So before it shows a frame
  the page reads its own headers again and shows no frame, with a line for
  the operator, unless some policy allows frames only from host sources that
  name the lease's origin (`apps/web/src/frame-policy.ts`). The page also
  refuses to show inside another site's frame.
- **Owners** create, copy and remove a project's links on its Sites page,
  `/sites/<project ID>` (see [Sites](#sites)); `/review-links/<project ID>`,
  its first address, opens the same page.

### Shared builds

`critiqs share <folder>` (`packages/critiqs/bin/share.mjs`) shares a static
build with nothing to deploy: the files go to the deployment's own storage,
and a review link of kind `share` serves them through the same proxy, lease
hosts and project review access as a live link. `/critiqs/config` reports
`reviewLinks.builds` wherever the proxy is set up; a build has no address on
the web, so it needs no reputation provider.

- **Who.** The project's owners (the people who may create its review links),
  with the computer's sign-in from `critiqs sign-in`. `--project` names the
  project; otherwise the one the app's code names, or the person's only one.
- **What.** A folder with `index.html` at its top. At most 1,000 files and
  50 MiB, 16 MiB a file (2 MiB a page, 1 MiB a stylesheet), from an
  allow-list of static web types; the server sets each file's type from its
  extension. Refused: source maps, hidden files and folders, anything outside
  the allow-list (scripts for a server or shell, `.env`, keys), names with
  `..`, backslashes or control characters, names that differ only in case,
  and symbolic links, which the command line never follows. Both the command
  line and `reviewBuilds:begin` check every rule
  (`@critiqs/server/review-builds`).
- **Upload.** `begin` returns one upload address per distinct file, with a
  grant only the uploader holds, stored as a hash. `POST /review-build/upload`
  reads exactly the size the manifest gave, keeps the file only when its
  SHA-256 matches, and takes each file once. The same files again within 30
  minutes resume the same upload. `publish` needs every file stored and
  creates the link. A project serves 5 builds at once; a person starts 10 a day.
- **Serving.** For a `share` lease the proxy asks
  `/internal/review/v1/build-file` which file a path is on every request
  (`buildLookup`: the file, then `<path>.html` or `<path>/index.html`, then
  `index.html` for a single-page app's routes with `--spa`, then `404.html`),
  and reads its bytes from `/internal/review/v1/build-blob`, keeping recent
  ones by SHA-256. It never opens a connection to anything else. Pages get the
  runtime shim and page layer and nothing else is changed, so a build must not
  load files from other sites (the frame's policy refuses them).
- **Saved addresses.** Comments on a build keep
  `https://<publicId>.build.invalid/<path>`, which never resolves and never
  contains the link's key or a frame host.
- **Expiry and deletion.** A build is served for 7 days (`--expires`, 1 to
  30). `critiqs share delete <id or link>`, Remove on the Sites page,
  or expiry stop it at once; cleanup then removes its stored files. Its
  comments stay in the project.

### Allow Critiqs

A prototype behind a bot wall or firewall refuses the proxy. Its site's owner
can let one project's review links in. The proxy's user agent
(`Critiqs-Review/1`) and egress addresses are the same for every customer, so
a rule on them alone would let any Critiqs customer's links read the site;
Allow Critiqs is a per-project, per-origin token instead.

- **Token.** `reviewAllow:issue` gives a project's owners a token for one
  exact origin of theirs (which joins the address list): an HMAC under a key
  the deployment keeps to itself over the project, the origin and a version,
  never stored. `rotate` replaces it. The site's rule lets in requests whose
  `Critiqs-Allow` header equals it; it may also require the proxy's egress
  addresses from `<proxy>/.well-known/critiqs-review.json`.
- **Proof.** The site publishes the project's proof line at
  `/.well-known/critiqs-allow.txt`, so a token can't be minted for someone
  else's site and handed to them as theirs.
- **Check again.** `reviewAllow:check` (owners, 20 an hour per project) asks
  the proxy (`POST /__critiqs/probe` with the shared secret) to fetch the
  site's root from its own egress with the token, through every check a
  review link's request passes, and to read the proof file. It answers only
  `public`, `blocked`, `sign-in`, `unreachable`, `unsafe` or `busy`, and
  whether the proof was there. Only `public` with the proof verifies the
  origin; any later check that doesn't, or a rotation, undoes it.
- **Leases.** Once verified, a lease's resolution carries the token for that
  origin (`allow`), and the proxy sends it only on requests to that exact
  origin, on the primary egress, while every redirect stays there. Other
  sites' files never get it, and another project's link to the same site
  never gets this project's token.
- **Where it is offered.** `/critiqs/config` reports
  `reviewLinks.allowCritiqs` where live links are served. Onboarding offers
  it for a prototype its address check found blocked, with **Check again**
  in place; `/allow-critiqs?project=<id>&origin=<origin>` holds the token,
  example rules, the proof file and the check. Cloudflare's free Bot Fight
  Mode can't be skipped by any rule: those sites use the extension or a
  shared build.

### The ways in, on the website

Onboarding offers the ways in through `recommend()` in `@critiqs/core`, with
`availableWays()` built from what the deployment's `/critiqs/config` reports:
installing, sending the steps to a developer, the extension, and sharing a
build where the deployment serves shared builds (even before the prototype has
an address). People review on the live site, so since round 4 it offers no
review link, nor Allow Critiqs, which only lets review links past a wall; the
review link and Allow Critiqs pages still open for links made before. The ways
sit in the one list under the chosen one, where `recommend()` places them: the
ways with a screen of their own as choices to switch to, and sharing a build as
a card in place, once the address check has answered.

### Whether this browser has the extension

**Built (2026-11-30):** the website asks the extension itself, so it can offer
the extension only to people without it. The extension's manifest lists Critiqs
Cloud's website (`https://critiqs.app`) in `externally_connectable.matches`,
exact hosts only and no extension IDs, so other extensions can't message it
and Chrome passes on messages only from pages on those hosts (on any port,
since a pattern without one matches every port). A local build adds the
websites `CRITIQS_WEBSITE` names (exact origins, HTTPS or HTTP on this
computer); the store's build refuses it. The worker answers
`chrome.runtime.onMessageExternal` only for a sender whose `origin` is exactly
one the manifest lists (so not `https://critiqs.app:8443`), and only
`{ type: "critiqs:presence" }` with no other field, with
`{ present: true, version }`: nothing about a session, a person, or sites.

`useExtensionPresence()` in `apps/web/src/extension.ts` returns `"present"`,
`"absent"`, or `"unknown"` while asking. It sends that message with
`chrome.runtime.sendMessage` to the extension `VITE_CRITIQS_EXTENSION_ID` names
(the Chrome Web Store's ID on Critiqs Cloud), or, on a website for another
backend that names none, the development build's ID. Chromium gives a page
`chrome.runtime` only while an installed extension lists it, so its absence,
another browser, Chrome's error, no answer within 1.5 seconds, or any other
answer is `"absent"`. Critiqs Cloud's website asks nothing until its store ID
is set. The page keeps one answer and asks again whenever it comes back into
view, as after installing the extension in another tab. Cloud users get this
once the store's listing is republished with this manifest.

### The workspace

**Built:** the backend half of a signed-in workspace page on the website.
`projects:workspace` lists the projects a person can review in every
organization they belong to, as an admin or a member, and those they created
before organizations. Each comes
as `projects:get` reports it, with `lastActivityAt`: when its most recently
active thread last changed. The newest activity comes first, and projects
with no threads come last. It returns at most 200 projects (`complete` is
false when more may exist); past that, it keeps the first 200 it reads, by
organization and creation order, so the most active ones may be left out. `projects:activity` counts one project's open
threads, and the open threads the person hasn't read, by the panel's rule.
It counts the 100 most recently active threads (`partial` is true when there
are more). It refuses exactly as the thread list does. Neither function
returns review-link keys or anything else about review links. The page opens
a project from a link the person pastes. `/critiqs/config`
reports `workspace` on Convex. The self-hosted server doesn't serve these
functions yet. For a pasted link, `projects:findForSite` (`siteLookup` in
`/critiqs/config`, Convex only) answers as the lookup (`projects:findForOrigin`)
does, under the same rules and bounds, with every form of the link's site
(`acme.com` and `www.acme.com`, never `github.io` for `www.github.io`; see
`siteForms`) listed exactly counting as the origin itself, and returns those
`forms`. A pattern still matches only the pasted origin. The extension's lookup
stays exact.

**Built:** the page, **Projects**, at `/projects` on the website (`/workspace`,
its first address, still opens it; the top bar links to it once signed in). Its
heading carries **Add**, the page's one primary action, which opens a dialog
asking for the prototype's link, as does the empty state. While the dialog is
open the page behind it is inert, so Tab and the pointer stay in it; closing it
gives focus back to Add. **Add project** finds the person's projects for the
link's site, by review address (on any of the site's `forms` from
`projects:findForSite`; exactly the link's origin with an older backend, which
the website then asks `projects:findForOrigin`; origins compared as
`canonicalOrigin` writes them, without a host's final dot) and by address list;
one opens, several ask which (as does one, for an address the lookup says to
ask about, such as `localhost`), and none creates a project in the organization
the person picks (**Create project**). Only a lookup that answers creates
one: when it fails, the person's projects on the link's exact origin still
open, and with none Add says the projects couldn't be checked, so **Add
project** tries again. The page then goes to that project's
setup page (`/setup/<id>`), where Critiqs is installed on the site; no review
link is made. A page of Critiqs's own website, a review link included, is no
prototype and never becomes a project's address. A late answer opens nothing
once the person signed out, the tab already left, or the dialog was closed. The
page, not the dialog, keeps the creates' request keys, so adding the same link
again after closing the dialog mid-create resends that create under its key and
makes one project.
Below it, the projects show their open and unread comments and last activity,
searchable and grouped by organization, as rows or as tiles (a switch of two
icons named **Rows** and **Tiles** in their labels and tooltips, remembered in
the browser's local storage, rows when storage is refused). Each has a
thumbnail, 120 by 75 px in a row and the tile's width in a tile, its top
showing: its saved picture (see [Project thumbnails](#project-thumbnails)), or, before
the first or when it can't be read, its name's first letter on a neutral box. A
project's **Open site** opens its default site live, in a new tab with no
referrer; where the project has more
than one site, a chevron beside it lists every site (see [Sites](#sites)). Every
member of the project's Projects list opens every site; no review link is
involved. The project's name links to its insights page (`/projects/<id>`,
see [A project's insights](#a-projects-insights)), and that link's hit area
covers the row or tile, with Open site, its chevron and More above it. Its **More** menu holds Manage sites and **Change thumbnail…** (see [Project thumbnails](#project-thumbnails)), for owners. Every item of both
menus starts with an icon. On a backend without `workspace` the page lists the
person's own projects (`projects:listMine`), without counts.

**Built:** opening a site asks first where Critiqs may not be
(`apps/web/src/ui/OpenSite.tsx`, used by the Projects page, the thread page and
the Sites page). A site with `installed`, or a browser where
`useExtensionPresence()` (`apps/web/src/extension.ts`) says `present`, opens at
once. Otherwise (`unknown` counts as not present) a dialog, **Comment on
<host>**, says "Critiqs needs to be on the page. Use the extension, or install
Critiqs on the site." with **Get the extension** (the store listing from
`VITE_CRITIQS_EXTENSION_URL`, else the build guide, in a new tab), **Install on
the site** (the project's setup page, for owners only), and **Open site
anyway**. `useExtensionPresence()` asks the extension (see "Whether this
browser has the extension"); on Critiqs Cloud it says `absent` until the store
listing ships that answer and the website's build names the store's ID, so
until then everyone without an install sees the dialog.

### A project's insights

**Built:** the page where people review what was left on a project, at
`/projects/<project ID>` on the website (`apps/web/src/ui/ProjectPage.tsx`,
its rules in `apps/web/src/insights.ts`). Browsing and commenting happen on
the live site (Open site); this page is for reading back. A project's row or
tile on the Projects page opens it.

- **Who.** The people who see the project on the Projects page: its owners
  and its organization's members, the people `projects:sites` answers.
  Everyone else, signed in, and an ID that is no project, get one page, "This
  project isn't available", that never names the project. On a backend
  without `sites`, the project as `projects:get` gives it decides: its owners
  (`isOwner`) and the members of its organization (`organization`, given only
  to them); reading the project is no answer, since anyone signed in may read
  a project anyone may review. Signed out, it asks to sign in. A page that
  fails to load says so with **Try again**, which reads it again.
- **Header.** **‹ Projects**, the project's name, its sites on one line (the
  default and those with Critiqs installed marked), **Open site** as the
  page's one primary action (the Projects page's split button and setup
  dialog), and More with **Manage sites** and **Project setup** for owners.
- **Comments.** `threads:list` newest first (`order: "newest"`), by
  creation, a page of 20 at a time: only the pages shown are subscribed, and
  **Show more** reads the next. Creation never changes, so a reply or a new
  comment while someone pages never moves a comment across a page's cursor:
  none is skipped or listed twice. (Newest activity first would let a reply
  lift an unread comment above the cursor, out of every page.) Mockup threads are left out,
  as in the panel. A summary line counts only rows that show: with a status
  other than **All**, a site or a search, how many show of those read ("1
  shown of 20 loaded", or "of 20" once every comment is read); without,
  how many are read ("20 shown so far") until every comment is, then open
  and resolved counts. Then the last activity and the order ("newest
  first"). **Open** / **Resolved** / **All**,
  a site filter once comments were left on more than one site (each thread's
  `evidence.url` through `siteKeyIn`, so a site's forms the server lists are
  one site, named with `siteLabel` and the owners' names), and a search through each comment's first message, author, page,
  site and tags look through the comments read so far; when none match and
  more remain, the page says **Show more** looks further. A chosen site that
  is no longer offered (its comments went, or only one site is left) stops
  filtering, so no filter is ever in effect without showing. A list that
  fails to load says so with **Try again**; it never shows as empty or
  shorter. When a later page fails, the rows read before it stay and the
  failure with **Try again** takes **Show more**'s place. **Try again**
  keeps the person's place (the chosen status, site and search, and the
  pages shown) and reads only the failed page again: `useFirstPages`
  (`apps/web/src/pages.ts`) leaves that page out for one render so Convex
  subscribes it afresh, while the pages before it stay subscribed. A backend without `insights` lists oldest first only, so the
  website reads it whole and orders it newest created first. Each row shows the comment's
  screenshot (`/capture?threadId=`, read with the person's sign-in; a plain
  box when it has none), first message, author, page path, site, replies,
  last activity and status. Its text opens the thread page: the page asks
  for the thread's page key (`threads:pageKey`, as the panel's **Copy link**
  does) and goes to `/t#<key>`. With no comments it says "No comments yet.
  Open the site and press C to comment."
- **Mockups.** Where `/critiqs/config` reports `mockups`: `mockups:listPage`
  across all screens (scope `{ all: true }`), newest created first (the page
  says "newest first"), a page of 20 at a time with **Show more**, and **Try
  again** when it fails, as for comments. Creation never changes, so a mockup
  changed or made while someone pages is never skipped or repeated; by last
  activity (`listedAt`, which the Mockup panel's screens still use) a change
  would lift a mockup not yet read above the page's cursor.
  Each row shows its title, author, page, site, how many comments its page
  lists (its own threads and the comments added to it, `threadCount +
  linkedThreadCount`) and when it last changed, and opens its mockup's page
  with a full page load. A backend without `insights` has no scope for every
  screen and doesn't say what was added to a mockup: the website reads it whole as
  every screen but one named exactly `"\u0000"` (`scope: { otherThan:
  "\u0000" }`), so on such a backend a mockup whose screen is named exactly
  `"\u0000"` is left out, the rows are ordered by last activity, and the
  row counts only the mockup's own ("1 mockup comment").
- **A mockup's page,** `/projects/<project ID>/mockups/<mockup ID>`
  (`apps/web/src/ui/MockupPage.tsx`), for the same people (a mockup of
  another project answers as none): the page copy closest to the window's
  width with the latest version's changes (`renderSnapshot`, `editsAt`,
  `headVersion` from `packages/react`), **Original** for the copy as taken, a
  width picker when there are several copies, its comments (its mockup
  thread, then the comments added to it for Critiqs AI, both from
  `mockups:get`'s `threads` and `linkedThreads`, so the page reads no other
  comments), and **Open on <host>**: the project's site the copy was taken
  on (else the review address's origin) at its page, with `?critiqs=<its
  thread>`, through the same setup dialog. A copy taken on a shared build
  (`https://<id>.build.invalid`) never opens the project's live site at the
  build's path: it offers **Open the shared build**, the build's review link
  at its page (`reviewLinks:forSite`) for those who may be given it. When the
  backend answers that there is none for them (no link, or a not-found or
  forbidden refusal) a line says only the build's review link opens it; when
  the link can't be read (offline, a backend error) the page says so with
  **Try again**, never that the build ended. On a backend
  without `insights`, the comments added to it are found among the project's
  comments, read whole; while they load or when they fail the page says so
  (with **Try again**), never listing its own as if that were all. The copy
  is read through `/mockup/snapshot` with the
  person's sign-in and drawn at its own width, scaled to the column, scrolling
  inside its frame.
- **Other people's HTML on the website's origin.** The copy shows only in an
  `<iframe sandbox="allow-same-origin">` (set before the copy arrives, never
  `allow-scripts`, `allow-forms`, `allow-popups` or `allow-top-navigation`),
  after `cleanPageCopy`, as in Mockup mode. Its links, buttons and forms do
  nothing: clicks, submissions and drags are stopped once the copy's document
  is in the frame, and until then the frame takes no pointer. The page has
  its own Content-Security-Policy, which a `srcdoc` frame inherits:
  `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'
  http: https:; img-src 'self' http: https: data: blob:; font-src 'self'
  http: https: data:; connect-src 'self' http: https: ws: wss:; base-uri
  'self' http: https:; object-src 'none'; form-action 'none';
  frame-ancestors 'none'`. Images, fonts and styles (and the copy's `base`)
  may come from any web address, as a copy's do; connections from any, since
  the build names the backend; scripts, frames and everything else only from
  the website. `mockupPagePolicy` in `apps/web/vite.config.ts` writes it, the
  dev and preview servers send it on that path alone (`MOCKUP_PATH`, which
  matches every path `routeOf` shows a mockup at), and `site/vercel.json`
  sends the same, checked equal by `test/project-page.test.tsx`. Vite's dev
  server also allows inline scripts there for its React refresh preamble, so
  in development only the sandbox and the cleaning keep the copy's scripts
  from running. Links to a mockup's page are full page loads, so it always
  has its policy. A copy takes the referrer policy of the page showing it,
  the app's `strict-origin` (the frame's `referrerpolicy` attribute doesn't
  cover a `srcdoc` copy), and cleaning removes whatever in the copy sets its
  own, so its requests carry at most the website's origin, never the
  mockup's address. By design, a copy's images, fonts and styles still load
  from the hosts it names, as the page it was taken from did, so whoever
  controls those hosts (the copy's author can choose them) can learn each
  viewer's IP address and when they looked. Checked in Chrome against a copy that
  tries scripts, handlers, `javascript:` links, a form post, `_top` and
  `_blank` links, a meta refresh, frames, plugins and another base: nothing
  ran, navigated, posted or opened, and each layer alone (the policy in an
  unsandboxed `srcdoc` frame, the sandbox under a policy that allows inline
  scripts) refused it.
- **Backend.** No new functions: `threads:list`, `threads:pageKey`,
  `threads:setStatus`, `mockups:listPage`, `mockups:get`,
  `reviewLinks:forSite`, `/capture` and `/mockup/snapshot`, each with its own
  access check. Added for this page, reported as `insights` in
  `/critiqs/config`: `order: "newest"` on `threads:list` (Convex's
  `by_project` index descending, in `_creationTime` order; SQLite's `seq`
  descending; the same in both by the shared contract test, which replies to
  and adds comments between pages; the self-hosted server's `threads` call
  takes the same `order`), `scope: { all: true }` on
  `mockups:listPage` (newest created first: the mockups' `by_project` index
  descending, leaving out those without a thread; a Convex test changes and
  adds mockups between pages), `linkedThreadCount` on mockup summaries and
  `linkedThreads` on `mockups:get` (Convex; SQLite has no mockups). The
  website reads `mockups` and `insights` from `/critiqs/config`, and an older
  backend is never sent an argument it refuses.

### Project thumbnails

**Built:** a picture of each project's landing page for the Projects page.
The panel takes it for an owner or organization member (the people who get
the project's sites, `mayGetReviewLinks`) on the project's primary site at
its review address's path, once the first page it showed there has settled
(1.5 s without a change, or 6 s at most), in a view at least 1024 px wide,
when the project has no thumbnail or one over 24 hours old.

- **Live** (installed Critiqs, or the extension's Critiqs on the page): the panel
  decides itself (`useLiveThumbnail` in `packages/react`). Its project's
  `projects:sites` must list sites for the signed-in person, the primary one
  the page's origin; the page's path must be the review address's; and the
  first page the panel saw (its origin and path, whatever the query) must
  have settled there, judged from the page layer's states, never shown
  another path in between. Then it reads the workspace once
  (`projectThumbnail`, from `projects:workspace`; a project the workspace
  leaves out gets none), and asks for the thumbnail while the page layer's
  viewport is at least 1024 px wide, so a window widened later still gets
  one. A panel that runs Mockup mode alone in a window of its own
  (`mockups.kind` `window`) takes none.
- **Review link's page:** the page decides and the panel takes none of its
  own. The frame's width is the smaller of what the frame last reported and
  the iframe's width as the browser lays it out, measured after each render,
  and the page must not be in the narrow layout, so choosing a phone width
  stops a thumbnail at once, before the frame reports its new width. The
  page then sets `captureThumbnail` on the panel's review surface: the
  approved page (the primary site's origin and the review address's path)
  and `ready()`, which measures the frame again.

Either way the panel takes it once per load, as a comment's screenshot is
taken with no marker: the extension's `captureVisibleTab` where Chrome
allows it, with Critiqs's pins hidden and, since the extension draws Critiqs
on the page Chrome copies, Critiqs's own element unpainted for that moment
(`withoutCritiqs`, opacity 0), else the page layer's `capture`. Nobody asked
for it, so it is taken quietly: a refused screenshot shows nothing (the
extension's is silent for comments too). Captures run one at a time, in the
order asked, so a thumbnail's never starts inside a comment's: the page layer
checks a screenshot against the view it kept when it hid the pins. The
extension waits at most 5 s for Chrome's screenshot, then leaves the capture
to the page layer. Right before the capture the
panel reads the project's thumbnail once more (`projectThumbnail`), so one
saved meanwhile, such as from another tab, stops it while fresh, and so
does a failed read. It is
scaled to at most 1280 by 4096 px as a JPEG of at most 500 KB, uploaded as a
screenshot (`captures:generateUploadUrl` and the upload route, so R2 or
Convex storage as configured), and saved with `projects:setThumbnail`.
Right before the capture, once it is back, and again right before saving,
the page's address must show the approved page (its origin and path; the
query doesn't matter) and the view still suit it; otherwise nothing is
captured or saved, and a file already uploaded is left for upload cleanup.
Showing another address at any moment after the request, even one the page
leaves again at once, stops it too: the page layer reports each new address
as it happens, through the browser's Navigation API (`currententrychange`,
which also reaches the extension's content script), and going back or
forward and a new fragment by their own events. Where a browser lacks the
Navigation API, `pushState` and `replaceState` are noticed only by a check
every 500 ms, so a round trip between two checks can go unseen there; the
page layer never replaces the page's `history` methods.
Nothing is said when any step fails.

`projects:setThumbnail({ projectId, fileId })` takes only an upload its
caller made for that project, attached once, as a thread's image is. It
allows the project's owners and organization members, at most once an hour
per project (`limit` otherwise), an image of at most 500 KB that no thread or
other project uses, and deletes the previous thumbnail's file (R2 files
through the cleanup job). A thumbnail never becomes a thread's image, and
trying says it is already a project's thumbnail. The image's bytes decide
what it is, not the type its upload declared: each store reports a file's
header (`FileInfo.image`, from `readImageHeader` in `packages/server`: a PNG's
IHDR or a JPEG's start of frame within its first 64 KB), and a thumbnail must
be a PNG or JPEG with a readable size of at most 1280 by 4096 px, served as
the type it is. Convex can't read file bytes in a mutation, so both upload
routes record the header while they hold the body (`image` on the `uploads`
reservation for Convex storage, on `captureFiles` for R2); SQLite reads it
from the stored bytes. Files uploaded before routes recorded it can't become
thumbnails, which only ever take a fresh upload anyway.
`projects:workspace` reports each project's `thumbnail` as
`{ url, capturedAt }` or null; the `url` is the capture route
(`/capture?thumbnail=<projectId>&v=<version>`, where `version` is
`thumbnailVersion`, a digest of the stored file's ID, so it changes whenever
the file does, even within a millisecond), which serves the image
only to the project's owners and organization members (`authorizedThumbnail`,
the rule `projects:sites` uses), never to every reviewer of a project open to
anyone, with the same headers as a thread's image, and names no storage key.
The workspace lists only its person's organizations' projects and those
they created, so it reports thumbnails to no one else either. The website reads it with the person's
sign-in, only from its backend's own capture route, and shows it as an
object URL; an image the browser can't decode gives way to the project's
first letter. `/critiqs/config` reports `thumbnails` on Convex; the website
reads and takes thumbnails only then, and so does the panel: its Convex
transport offers `projectThumbnail` and `setThumbnail` only when the
deployment reports `thumbnails` (`Deployment.thumbnails`), and a workspace
whose projects leave the `thumbnail` field out counts as keeping none, so an
older backend is never sent a capture. The self-hosted server stores
thumbnails (SQLite migrations 23 and 25) and shares the rules, but serves neither
the workspace nor `projects:setThumbnail` yet. Thumbnails don't count toward
a plan's screenshot storage.

**Custom thumbnails (built):** a project's owners can replace the picture
with an image of their own. Each saved thumbnail records its `source`, `auto`
(the panel's capture) or `custom`; thumbnails saved before custom ones have
none and count as `auto`. `projects:workspace` reports it with the thumbnail
(`{ url, capturedAt, source }`).

- `projects:setThumbnail({ projectId, fileId, source: "custom" })` is for the
  project's owners only (`projectAccess` `manage`; organization members still
  take automatic ones but don't choose). It takes the same upload and runs
  the same checks on the image's bytes as an automatic one (a PNG or JPEG by
  its header, of the type it is served as, at most 1280 by 4096 px and 500
  KB, fresh, used by nothing else; an SVG, GIF, WebP, or HTML file is refused
  whatever its upload declared, and the upload route refuses SVG outright).
  It skips the hourly rule, replaces any thumbnail at once, and deletes the
  previous file. Its own limit is 10 per project an hour
  (`thumbnail-custom:<projectId>` in `rateLimits`), counted only once an
  image has passed the checks.
- While the thumbnail is custom, an automatic `setThumbnail` is refused
  (`invalid`, "This project's owners chose its thumbnail."), whoever sends it
  and however old the custom one is. The panel never sends one:
  `thumbnailStale` counts a custom thumbnail as fresh, so both
  `useLiveThumbnail` and the read right before the capture stop. An older
  panel that doesn't know `source` may still capture once the custom one is a
  day old; the backend refuses it and the panel drops the failure quietly,
  leaving its upload for upload cleanup.
- `projects:resetThumbnail({ projectId })`, for owners, removes a custom
  thumbnail and deletes its file; the next owner or member who opens the
  landing page takes an automatic one (no hourly wait, since none is saved).
  An automatic thumbnail, or none, is left as it is.
- The image is served as every thumbnail is: through `/capture?thumbnail=`,
  to owners and organization members only, with a capture's headers
  (`nosniff`, `default-src 'none'; sandbox`, `private, no-store`).

On the website, a project row's or tile's More menu offers **Change
thumbnail…** to the project's owners when `/critiqs/config` reports
`customThumbnails` (only alongside `thumbnails`). The dialog shows the
current picture (named "<project>'s thumbnail" for screen readers), one line
of help, **Upload image** (the primary action; it opens the browser's file
picker, which accepts PNG, JPEG, and WebP), and, while the thumbnail is
custom, **Use automatic**. A picked file of another type or over 20 MB is
refused in words before anything is sent; otherwise the browser scales it
with the panel's `scaleThumbnail` (at most 1280 by 4096 px, a JPEG of at most
500 KB; when no quality fits, it draws the picture smaller, keeping its
shape, until one does, so any image the browser can draw gives a thumbnail;
one it can't decode, such as a cut-off PNG or HTML named `.png`, says "This
image couldn't be read. Choose another image." and sends nothing), uploads it through
`captures:generateUploadUrl` and the upload route with the person's sign-in
(`uploadCapture`), and saves it with `source: "custom"`. Either action closes
the dialog once saved and gives focus back to More; a failure shows the
backend's reason (or, for a failed upload, "The image couldn't be uploaded.
Try again.") and keeps the dialog open. While either runs, both buttons stay
focusable but do nothing (`aria-disabled`, and `aria-busy` on the one
running), so focus never drops out of the dialog; after a failure, focus that
left the dialog, as for the browser's file picker, goes back to the button
that started it. Closing the dialog meanwhile doesn't stop the action, but
when it ends it touches nothing, not even a Change thumbnail opened since. The
row's picture changes with the workspace, whose `v` changes with each new
thumbnail.

The backend checks a custom thumbnail's header and size (type, width and
height, bytes), not whether the whole image decodes; it has no image decoder
and adds none. The website always re-encodes the picked image in the
browser, so what it uploads decodes. An owner who uploads a damaged file by
hand, outside the website, can still save it; it then shows as the project's
first letter, for that project only, until they choose another image or Use
automatic.

## Private R2 screenshot storage

**Agreed:** screenshots may live in a private Cloudflare R2 bucket while Convex
continues storing comments, threads, identities, access rules, and image metadata.
The React component and host application need no storage credentials.

**Built, awaiting live bucket verification:** set these on the Convex deployment:

| Setting | Value |
| --- | --- |
| `CRITIQS_CAPTURE_STORAGE` | `r2` (`convex`, the default, retains native file storage) |
| `CRITIQS_R2_ACCOUNT_ID` | Cloudflare account ID |
| `CRITIQS_R2_BUCKET` | Private bucket, such as `critiqs-captures` |
| `CRITIQS_R2_ACCESS_KEY_ID` | R2 S3 access key restricted to that bucket |
| `CRITIQS_R2_SECRET_ACCESS_KEY` | Its secret access key |

Create a private Standard storage bucket with public access disabled. Create an
R2 API token with **Object Read & Write** permission restricted to that bucket.
Use the Convex dashboard, or `bunx convex env set NAME` with its private stdin
input, to set credentials. Do not place these keys in the host app or its Vite
configuration. Deploy matching protocol-4 backend functions and component before
enabling R2. `critiqs doctor` reports whether screenshot storage is configured;
this does not prove the credentials work or the bucket exists.

Uploads pass through Critiqs's authenticated Convex HTTP route, which claims a
one-use reservation bound to its reviewer and project before reading bytes.
It enforces the image MIME allowlist and a 10 MB streamed-body limit, writes a
server-generated object key to R2 with S3 signing, then marks the Convex metadata
ready. Only ready images can be attached. Attachment, plan usage charging, and
the metadata's attached state commit together. Reservations cannot be replayed
to replace saved evidence. A reviewer may have at most 20 unfinished uploads.

Downloads continue through `/capture`, checking the current reviewer's access
to the thread on every request. R2 credentials, object locations, and signed
provider requests remain server-side. No public bucket, R2 browser CORS rule,
Cloudflare Worker, or browser-visible presigned download URL is needed. Proxying
through Convex still consumes Convex action and bandwidth resources.

A scheduled job claims unused uploads after one hour and removes their objects.
Failures retry; deletion tombstones repeat removal for a day to cover uncertain
or delayed writes. Attached images, including those belonging to soft-deleted
threads, are retained. Existing Convex-stored images remain readable without
migration. Each R2 image records its bucket, so changing the bucket for new
uploads does not redirect old images; retain credentials that can read the old
bucket. Switching Cloudflare accounts needs a separate migration.

With R2 selected, incomplete configuration or failed storage requests report an
error and never silently save the image in Convex. As before, failed automatic
capture can still save a comment and allow a screenshot to be supplied later.
Embedded SQLite storage keeps its existing database-file behavior.

## Plans and limits

**Agreed:** Critiqs Cloud has plans, including a free plan, that differ by limits
such as registered reviewers or comments. Their numbers must be easy to change
later. The plans themselves were agreed on 2026-11-23 and are described under
[Free, Plus, and Pro](#free-plus-and-pro) below.

**Built:** plans are configuration, not code (`packages/server/src/limits.ts`).
A plan belongs to an account, the person who sets up projects, and covers every
project it owns. Each limit names what it counts (projects per account; threads,
comments, reviewers, stored image bytes, mention emails, or Critiqs AI credits
per project; a person's own Critiqs AI credits per person), its
period (all time, or the UTC calendar month or day), and its maximum. A metric
may have several limits, such as per day and per month; all of them apply.

Usage is counted for every metric and period whether or not the current plan
limits it, so moving to another plan, or changing a plan's limits, applies to
usage so far. It is counted in the same transaction as the change it limits, so
concurrent or retried requests cannot exceed it, and a refused change counts
nothing. Periods follow the server's clock, not message order. Reaching a limit
refuses the change with a message naming the plan, except mention emails: past
that allowance, mentions still post and highlight, but send no email. A reviewer
counts once per period however much they post. Images are counted when attached
to a thread, since an upload's size is only known then; a project already at its
image limit gets no new uploads. Deleting a thread hides it but keeps its data,
so its usage stays counted.

Plans are off unless a deployment turns them on: Critiqs Cloud sets
`CRITIQS_PLANS=enabled`, so team-owned deployments and self-hosting have no plan
limits or usage counters, only the operational limits in
[Open choices](#open-choices). The built-in plans are Free, Plus, and Pro
([Free, Plus, and Pro](#free-plus-and-pro)). Operators replace or add plans without a
deploy (`npx convex run plans:set`), list them (`plans:list`), and move an
account to another plan, naming it or one of its projects (`plans:assign`).
Project owners see their usage in setup; the panel asks for the current UTC day,
so it moves to a new day or month on its own. Limits on sign-in email stay
separate, so a project at its limit never blocks sign-in. Payment is
described in [Billing with Autumn](#billing-with-autumn).

Critiqs AI requests count in credits, each costing its model's credits (a
search is two requests). When the project pays, they count against the
project owner's plan under `aiRequests`, per project. When a person pays for
their own Critiqs AI, they count against that person's plan under
`personalAiRequests`, per person, and never show in a project's usage; each
person sees their own credits used against their plan in Your AI
(`aiSettings:myUsage`, or `personalAiUsage` on a self-hosted server). The
project's usage lists its credits as "Critiqs AI credits". The
built-in Free plan allows 50 personal credits a day and Team 500
(placeholders); saving personal Critiqs AI on a plan that allows 0 is refused.
A person who saved nothing has Critiqs AI on their own plan, used where each
person pays ([Simpler setup](ai-connections.md#simpler-setup-agreed-2026-11-23)).
Where the deployment sets `CRITIQS_UPGRADE_URL` to an https page, both usage
answers carry it as `upgradeUrl`, and the interface links to it as **Upgrade**.
On deployments that take payment (`billing`), **Upgrade** opens the
organization's **Plan and billing** page instead, and shows only while the
organization has a higher plan to move to (not on Pro).
Own providers count nothing against plans.

### Free, Plus, and Pro

**Agreed (2026-11-23), built.** These replaced the earlier built-in Free and
Team plans, and the credit counting described above. Plan ids are `free` ("Free"), `plus` ("Plus"), and `pro` ("Pro").
An account assigned `team` moves to `plus`. Prices and what customers see are
in [first release](first-release.md#plans-and-payment).

Plans belong to organizations, not people
([Sign-in and organizations](#sign-in-and-organizations)). `planFor(store,
organizationId)` finds an organization's plan. Some metrics count per
organization and others per project:

| Metric | Counted per | Period | Free | Plus | Pro |
| --- | --- | --- | --- | --- | --- |
| `aiCredits` | Organization | Month | 200 | 2,000, then overage | 10,000, then overage |
| `projects` | Organization | All time | 1 | 10 | No limit |
| `captureBytes` | Organization | All time | 500 MB | 10 GB | 100 GB, plus 100 GB per add-on unit |
| `reviewers` | Project | Month | 5 | 25 | No limit |
| `messages` | Project | Month | 500 | 5,000 | No limit |
| `mentionEmails` | Project | Day | 100 | No limit | No limit |

`threads` still counts per project, and none of the three plans limits it.
"No limit" means the plan has no limit entry for that metric. Operational
limits against abuse, such as the sign-in email limits, still apply.

- **`aiCredits`** counts Critiqs AI credits per organization per month. It
  replaces `aiRequests` and `personalAiRequests` for charging. Those names stay
  in the protocol for older clients. When the project pays, credits count
  against the project's organization. When a person pays, they count against
  the person's home organization.
- **Overage.** A limit may carry `overage: { defaultCap }`. Usage may then go
  past the limit's maximum up to the maximum plus the cap, and the part past
  the maximum is billed. An organization's `overageCap` overrides the default:
  absent uses the plan's default, `null` removes the cap. Plus and Pro start
  with a cap equal to their monthly credits; Free has no overage.
- **AI charging.** Before a request, Critiqs holds the most it could cost
  and refuses it when that doesn't fit in what the payer may still spend.
  After it, Critiqs releases the hold and counts the credits the request
  really cost. That count never refuses work already done.
- **Alerts.** Crossing the plan's monthly credits, or the cap, sends one email
  per organization per month to its admins.
- **Storage add-on.** A Pro organization's `extraStorageUnits` adds 100 GB of
  image storage per unit, at $10 a month each.
- **Existing projects.** A Free organization over its project limit keeps its
  projects; only new ones are refused.

### Billing with Autumn

**Agreed (2026-11-23), built.** Tested against a stand-in for Autumn's API;
live payments need Stripe connected in Autumn. Autumn, on Stripe, holds the plans,
their prices, checkout, the billing portal, and the `ai_credits` meter. Critiqs
keeps enforcing every limit itself, in the same transaction as the change, as
it does today. Each number has one owner: limits live in Critiqs's plan
configuration, and prices live in Autumn.

- The billing code lives in `packages/backend` and does nothing unless the
  deployment sets `CRITIQS_BILLING=autumn` and `AUTUMN_SECRET_KEY`. It ships
  publicly, so self-hosters receive it, turned off.
- The Autumn customer id is the Critiqs organization id. Critiqs reports to the
  `ai_credits` meter the exact credits each request cost, as soon as it is
  recorded. A report that fails waits a growing pause; `dispatch.ts` checks
  every minute, only with billing on, for reports due another try and for those
  a run took but never finished. Every try carries the report's own
  `Idempotency-Key`, so Autumn counts it once.
- Autumn's webhook (checked with `AUTUMN_WEBHOOK_SECRET`) tells Critiqs which
  plan an organization has paid for. Critiqs also reconciles plans with Autumn
  on a schedule.
- Critiqs's monthly periods are calendar months in UTC. A paid plan renews
  on its own subscription date in Autumn; nothing aligns the two.

## Threads and identity

Project, thread, and message IDs stay independent of element IDs and URLs.
The server verifies authorship and enforces [F2–F4](first-release.md), including
access to captures. Demo personas are stored only as context, never as the author.
Protected captures need permission checks when served; Convex file URLs alone
do not enforce reviewer access. Captures are therefore served through an HTTP
endpoint that checks the reviewer's token first.

**Proposed, built in the pilot:** reply and message timestamps are strictly
increasing within a thread, and replying marks the thread read only if the author
had already seen every earlier message.

**Proposed deletion:** hide the thread and record who deleted it and when,
without immediately erasing its history. Built: only the thread's author or the
project's owners may delete it. How long deleted data is kept and whether it
can be restored remain open.

For read/unread, store each reviewer's last viewed message and a manual unread
override. Do not mark unseen replies read. This record does not change anyone
else's read state or the thread's status.

Feedback collections reference threads rather than merging their histories.
Exports include discussions, links, tags, version, target, and relevant context;
exclude credentials and unrelated app data. **Proposed, built in the pilot:** a
collection is a selection made in the sidebar and exported at once (up to 200
threads); collections are not saved.

**Built:** project setup, the sidebar's threads, discussion messages, reactions,
and exports use indexed cursor pagination, with at most 40 items per request
and bounded scan/response budgets. The component automatically loads successive
live pages before applying existing filters or displaying a complete discussion.
A live boundary change discards obsolete downstream pages. Only rendered
messages advance personal read state; loading a page alone does not mark it read.
Exports load one selected thread's discussion in bounded pages and publish no
partial collection if a page fails. Deleted threads are omitted in full.
Pagination does not change the pilot's proposed 500-message and 200-thread
limits.

## Mentions and notifications

**Agreed:** reviewers can mention people in a comment, and Critiqs emails the
people mentioned.

**Proposed, built:** the rules are in `@critiqs/server` and run on Convex and
SQLite; Convex sends the emails.

- **Who can be mentioned:** people who have commented in the project. This is a
  list of participants, not a member list, and grants no access.
- **What others see:** suggestions show display names and avatars only, never
  email addresses, and are limited to the current project.
- **Who is notified:** a message stores the reviewers selected from
  suggestions, alongside the text. Critiqs never guesses recipients from typed
  names. The server checks each recipient belongs to the project; edits notify
  only newly added recipients.
- **How recipients are stored:** each mention keeps the reviewer's ID and the
  name as written, so it still reads and works after they rename.
- **Reliable delivery:** the message and the emails it owes save together. Each
  email gathers one reviewer's mentions in one thread for a minute; once a send
  is attempted, its content and its short idempotency key are fixed, retries
  send exactly that email, and later mentions start a new one. A background job
  (checked every minute on Convex by `dispatch.ts`, which starts the email
  worker only when work or an expired lease is due) claims emails under its own
  token, so a stalled job
  can't overwrite another's work; it retries failures after growing pauses and
  gives up after six attempts, counting attempts as it claims. Before every
  attempt, including retries, it checks again that the thread exists, the
  reviewer still wants these emails, at least one message still mentions them,
  and, for a retry, that their address hasn't changed; otherwise the email is
  skipped. Without an email key, owed
  emails are skipped rather than kept waiting. Finished emails are removed after
  30 days. Existing commenters become mentionable through a one-time backfill
  (built into SQLite's migration; `notifications:backfillParticipants` on
  Convex).
- **Reply emails (agreed, built):** a reply also emails everyone else who was
  in its thread when it was written: whoever started it, replied in it, or was
  mentioned in it, with no limit on how many. People it mentions also get
  their mention email, which the email reports instead while the mention
  stands; its author is never told. Each thread records who is in it and how
  many messages it had when they joined (`threadFollowers`); a reply is told
  to people who joined before its number. Message counts, not clock times,
  order these, so an edit and a reply in the same millisecond still order
  correctly. Saving a reply queues a job (`replyEmailJobs`) that the email
  worker, started by the every-minute check before sending, advances a step per
  transaction: a
  page of 100 people, or, for a thread from before reply emails, a page of its
  messages to record anyone not yet recorded at their first message. Each step makes one paginated read, as a Convex transaction allows.
  Reply emails are due a minute after the reply, like mentions, and gather into
  the same email as mentions for that reviewer and thread; a message can be
  owed as both, and each kind is checked on its own when sending and on every
  retry, against the reviewer's choices at that time. Every notice counts
  toward an email's 50; past that, a new email starts. An email reporting a mention reads
  "mentioned you"; one reporting only replies reads "replied in a thread
  you're in". Reply emails are on unless a reviewer turns them off ("Email me
  about new replies in threads I'm in"); muting a project mutes both kinds.
- **Agent replies (agreed, built):** `critiqs_reply` in `critiqs mcp` posts a
  reply as the signed-in reviewer with `via: "agent"`, which the thread window,
  the export, the reading tools, and emails show as "via coding agent". It
  mentions people by author ID, or by display name through
  `projects:participantsNamed`, which finds everyone else with exactly that
  name among up to 1,000 participants, so a shared name is refused rather than
  guessed. It adds each `@Name` to the text, and its reply emails go out like
  any reply. `/critiqs/config` reports
  `agentReplies: true`; the tool refuses older backends before posting.
- **Preferences:** each email offers mute (this project) and unsubscribe (all
  of Critiqs's emails: mentions and replies) links. Each link carries a token signed with a key the
  deployment generates for itself, so it needs no setup; it authorizes only that
  change for that reviewer, and a confirmation page comes first so mail scanners
  that open links change nothing. The account menu's "Email notifications…"
  changes the same choices.
- **Where links go:** a background job has no current page to link to, and a
  comment may have been left on a copy only its author can open, so each
  project has one review address that its owner sets. Every email link is that
  address exactly, with its path (such as a deployment's prefix), its own
  parameters, and its hash route, plus the message's link parameter; the page
  a comment was left on is not used, and its saved evidence is unchanged.
  Opening the link loads that page, and the component then opens the message
  and restores its screen and view from the saved context (see
  [shareable links](#shareable-links)). Each message in the email links to
  itself. Emails contain no sign-in credentials.
- **Setting the review address:** setup offers an optional field, with a button
  to use the current page; it never saves an address on its own. Only the
  project's owner changes it later, in Project setup or with `critiqs init
  --review-url`; commenting and reusing a project never change it. A change
  applies to emails sent afterwards. Addresses must use HTTPS, or HTTP on this
  computer, and are at most 2,000 characters. Setup, `critiqs init`, and
  `/critiqs/health` say when an address opens only on one computer or private
  network: `localhost` and other local names, private and link-local IP
  addresses, and Tailscale (`*.ts.net`, `100.64.0.0/10`, `fd7a:115c:a1e0::/48`).
  This informs without refusing: private deployments are supported. An address
  not recognized as private isn't thereby known to be reachable. Existing
  projects keep their address; upgrading the package and backend changes no
  saved address.
- **What an email shows:** enough to understand the thread before opening it.
  The subject names who mentioned the reviewer and the thread's first comment.
  The email shows the thread's status, tags, and comment count; its saved
  capture or attached screenshot, or why there is none; and every comment of
  the discussion in order, including those that don't mention the reviewer,
  with authors, UTC times, a link to each, and the reviewer's mentions marked.
  Text is escaped. A review address saved before the current limits, too long
  to repeat in every link, drops only its parameters and hash, keeping its
  path; it never links to the site's root outside the app.
- **Preparing and storing an email:** the worker reads the discussion a page
  per transaction, so no step reads more than Convex allows however large the
  messages are, and checks between pages that no message was added or edited;
  if one was, it starts again. It stores the finished request for the mail
  service as a private file and records it on the delivery only if the thread
  is still unchanged; the delivery keeps just that file and the address.
  Every retry sends that file under the same idempotency key, so the request
  is identical even if the capture later becomes unreadable. If storage can't
  be read, the attempt fails and is retried; nothing else is sent under that
  key. The file is removed once the delivery finishes.
- **Size:** an email may be as large as Resend accepts: 40 MB, counting
  every part as the mail service encodes it (Base64 in 76-character lines),
  and the request itself. Every comment always stays in the HTML part; the
  longest thread, 500 comments of 10,000 characters, takes about 28 MB
  encoded. Only when the whole discussion, its plain-text copy, and the
  capture would exceed the limit does the plain-text part say the HTML part
  has the discussion instead of repeating it; if still too large, the email
  says the capture didn't fit beside the discussion. 320 such comments and a
  10 MiB capture fit together. Names the email repeats (project, reviewer,
  authors) are shortened past 200 characters.
- **Worker runtime:** on Convex the worker is a Node action
  (`notificationEmails.ts`), whose 512 MiB of memory holds the largest
  emails; building one measured at most about 170 MiB under Node, beyond the
  default runtime's 64 MiB. An every-minute default-runtime mutation
  (`dispatch.ts`) checks the minute-cadence queues (mention/reply emails, plan
  alerts, tag grouping, outgoing agent webhooks, and, with billing on, usage
  reports) with indexed limit-1 lookups and schedules each queue's action only
  when it has due work or an expired lease. With billing on, it starts a second
  check for usage, whose own transaction keeps a stream of new usage from
  holding up mail and webhooks. It never starts a worker while the last run it
  started is still going, as a cron wouldn't: it keeps each worker's last run in
  `settings` and asks Convex for its state, only when work is due. A slow mail
  service can hold a run past its two-minute leases, and a second run would take
  over emails the first is still sending and use up their attempts. A run that
  crashes or reaches Convex's ten-minute limit counts as over, so the next check
  starts another once its leases end. Checks look ten seconds ahead, since a
  worker takes a moment to start, so a dead run's leases don't wait for one more
  check.
- **Images in email:** captures need a signed-in reviewer to view, and Convex
  storage links open for anyone who has them, so emails never link to a
  capture. The worker reads the image from its own storage and attaches it
  inline (`cid:`), checked to be a PNG, JPEG, WebP, or GIF. If it is missing or
  isn't such an image, the email says so instead of showing a broken image.
  Some webmail clients may not show inline images; real clients are untested
  until Critiqs's sending domain is set up.

Team-owned deployments send notifications with their own Resend key. Sending
them through Critiqs Cloud would need deployment credentials, recipient opt-in,
fixed templates, and quotas to prevent abuse; it is not planned.

## Tags and tag groups

**Agreed:** reviewers tag threads with hashtags written in comments, alongside
the project's tags; related tags gather into shared groups that filters use.
The plan, status, and checks are in [tags, tag groups, and AI](tags-and-ai.md).

**Proposed, built:**

- **Hashtags.** A hashtag starts at the start of the text, after whitespace, or
  after opening punctuation, begins with a letter, and continues with letters,
  numbers, marks, `_`, or `-`, up to 50 characters; trailing `_` and `-` are
  dropped. So `#wording` and `#fff` are tags, while `#123`, `C#`, `&#39;`, and
  `/page#top` are not. Text is stored exactly as written.
  New-comment, reply and edit inputs show the hashtags being typed as padded
  pills inside the input, without a fixed row of preset tag choices. The input
  is an editable box whose content stays plain text: pills wrap the hashtag's
  own characters, so posted text never gains padding characters, and the box
  keeps its own undo and redo because redrawing pills clears a browser's. Existing project tags remain
  available in `#` suggestions and filters.
- **Matching.** Tags match by a key: NFKC, lowercase, spaces and underscores as
  hyphens. `#UX-copy-change` is the preset "UX copy change"; `#UXCopy` is a
  different tag, since words are never split. Each tag shows the first
  spelling seen.
- **Derived on the server.** Every new message, reply, and edit stores its
  hashtags (up to 30 different ones) and updates its thread's counts (up to 200
  different hashtags), in the same transaction, on Convex and SQLite. Text
  beyond either limit is refused with the reason and nothing is saved, so no
  hashtag it shows is silently left out; the composer's preview says so before
  posting. A hashtag an edit stops using frees its place, so at the limit an
  edit can swap one for another. Messages from before tags were derived are
  read when upgrading, keeping their first 30 hashtags and their text as
  written. A thread's tags are its explicit tags, then hashtags its messages
  use. Removing a hashtag from every message removes the tag.
- **Explicit tags.** Explicit tags may be presets or free tags in a tag's
  format, up to 50 per thread. A tag chosen explicitly stays explicit even when
  the text also writes it. Otherwise, tags a thread's text already writes are
  left out of its explicit tags, so a client that sends back the whole tag list,
  as older components do, neither repeats nor drops them; removing a written tag
  means editing the text. That list may hold up to 250 tags, 50 explicit and
  200 written; the 50-tag limit applies to what remains explicit. `ProjectInfo.tags` stays the project's presets.
- **Registry.** Each project records its tags: first spelling, last use, groups,
  and how they were grouped (waiting, automatically, starter, by a person, or
  not). Suggestions list them most recently used first; among tags used at the
  same time or not yet used, presets come first in the project's order.
- **Preset tags.** A project starts with its purpose's starting tags
  (`ProjectInfo.tags`). Only its owner changes them, in Tags and AI, then Tags:
  adding, renaming, reordering, and removing send the whole ordered list
  (`tags:setPresets` on Convex, `setPresetTags` on the self-hosted server) with
  the list the owner edited (`previous`, required), and a list that changed
  meanwhile is refused rather than overwritten. The panel acts on a preset by
  its key, so a rename, move, or removal started before the list changed in
  another window still applies to the preset chosen. A preset follows the explicit-tag rules and must
  also be writable as a hashtag, since `#` suggestions insert it as one: 1 to
  50 characters, starting with a letter, with letters, numbers, spaces, `-`,
  and `_`; no two share a key; up to 50, as many as one thread can carry.
  Threads keep the tags they have: a renamed or removed preset stays on those
  threads as an ordinary tag, still listed and filterable, because hashtags
  are what reviewers wrote and an explicit tag stays in step with the text.
  Rewriting threads would mean editing people's messages, and an unbounded
  rewrite in one transaction. A group can gather the old and new tags.
  Backends report `presetTags` at `/critiqs/config`; the panel offers the
  editor only there, and older components keep reading `ProjectInfo.tags`.
- **Groups.** Only the project's owner creates, renames, merges, and deletes
  groups and sets a tag's groups; a tag may belong to several, for ambiguous
  terms. A person's choice, including "no group", is final: automatic grouping
  never changes it, and every such change starts a new epoch so a grouping run
  already under way can't apply over it. The owner can hand a tag back to
  automatic grouping. Copy & wording is a starter group for `copy`, `wording`,
  `text`, `microcopy`, `ux-copy`, and `ux-copy-change`, applied without AI.
- **Filters.** Choosing a group filters by its tags; the filter summary lists
  the tags each group includes, and a thread with several of them appears once.
- **Automatic grouping.** A background job (started by `dispatch.ts` every
  minute on Convex when tags are due, and every minute in the self-hosted
  server) claims one project's waiting tags under its own token and
  three-minute lease, asks the project's model to place them in existing groups
  or propose new ones, and applies the answer only to tags still waiting, still
  held by that run, unchanged by any person, and under unchanged AI settings.
  Answers naming tags or groups it wasn't given are ignored; at most five new
  groups a run. Failures retry after 1 minute, 5 minutes, 30 minutes, 2 hours,
  and 12 hours, then stop, leaving tags ungrouped. Without AI, waiting tags are
  marked ungrouped and wait again once the owner connects AI. Posting never
  waits for grouping.
- **Existing feedback.** SQLite's schema version 6 reads hashtags from every
  existing message and records every thread's tags. Convex keeps new fields
  optional; run `npx convex run tags:backfill` once after deploying, which pages
  through messages and threads and can run again safely.

## AI connections

**Agreed:** a project connects to AI in exactly one of two ways: Critiqs-managed
AI, or its own provider. A setting can turn AI off for a project; that keeps
basic search and manual grouping. Each person may also connect their own AI,
and the project's owners pick whose connection people's requests use; see
[personal and project AI connections](ai-connections.md).

**Proposed, built:**

- **Critiqs-managed AI** is configured by a deployment's operator for every
  project and person, and is Critiqs Cloud's default once its operator sets it.
  It offers a list of models (`CRITIQS_MANAGED_AI_MODELS`), each with an id,
  a label people see, the provider's model name, which people never see, and
  its cost in credits; the first is the default. Without the list, the single
  `CRITIQS_MANAGED_AI_MODEL` is "Critiqs AI" (`default`), costing 1 credit. A
  list that isn't valid turns Critiqs-managed AI off, and health and
  `critiqs doctor` say why. Each request costs its model's credits; see
  [Plans and limits](#plans-and-limits).
- **Which connection:** `chooseConnection` decides before any key is
  decrypted. Background work (automatic grouping) uses the project's
  connection. A person's search, mockup turn, or other request follows the
  project's **AI usage rule**: `project` uses the project's connection;
  `personal` the person's own, or refuses with error code `setup-ai` ("Set up
  your AI to use this."), where search falls back to basic search with
  `noticeCode: "setup-ai"`; `either` (the default, and what a project with no
  saved rule has) the person's own when it is turned on and ready, otherwise
  the project's. A project whose AI is turned off uses no connection, not
  even people's own, so its feedback reaches no provider. It also decides the
  **payer**: the project for its Critiqs-managed AI, the person for theirs,
  and nobody for an own provider. A request may name one of the chosen
  connection's models (an own provider's picked models, or a Critiqs AI
  model's id, limited to the project's allowed models when the project
  pays); any other is refused. A failed request never falls back to another
  connection.
- **Personal settings** (Your AI) have the same connection fields as a
  project's, one record per person, seen and changed only by that person.
- **Own provider:** OpenAI, Anthropic, Google Gemini, OpenRouter, Vercel AI
  Gateway, or an OpenAI-compatible endpoint, with its models and, where
  allowed, an address. OpenRouter is the OpenAI-compatible connection at
  `https://openrouter.ai/api/v1`, an address Critiqs sets and owners can't
  change, treated as the provider's own. Settings views list the providers a
  backend accepts (`deployment.providers`), so the component never offers
  one an older backend would refuse.
  Each request goes straight to the chosen provider through an explicit AI SDK
  provider instance; settings are never read from the environment, and the
  Gateway is used only when chosen. A failed request reports its error and
  never falls back to managed AI or another provider.
- **Who:** only the project's owner (its creator today; its organization's
  admins too once organizations are built) sees or changes its settings, including
  its usage rule, its Critiqs AI model, and which Critiqs AI models its
  connection may use (all when none are chosen). Every AI request checks
  access before any model call.
- **Keys** entered in Critiqs are encrypted with AES-256-GCM under the
  operator's encryption key, bound to their project (`project:<id>`) or, for a
  person's own key, to that person (`user:<id>`), and only the ciphertext
  and the last four characters are stored. They are decrypted only where model
  calls run and never returned to browsers. Without an encryption key, saving a
  key is refused with the setting to add. Changing the provider or address
  without a new key removes the saved key, so it's never sent elsewhere.
- **Endpoints** an owner enters must use HTTPS, match the operator's list of
  allowed endpoints, carry no credentials, and not name private, loopback, or
  link-local addresses unless the operator allows local endpoints. Requests
  never follow redirects and must stay under the configured address. The
  backend makes these requests: an address on a reviewer's computer, such as
  `localhost`, means the server's own machine, not the browser's.
- **Connection test:** a short structured request through the same path
  grouping and search use, sorting failures into key, model, structured
  output, network, rate limit, or configuration, without the provider's
  response, which can echo keys. Owners, and people for their own settings,
  can test before saving; both kinds share one per-minute limit per person. A
  test of Critiqs-managed AI, saved or draft, costs its model's credits to
  whoever would pay; a test of an own provider doesn't.
- **Model lists:** owners, and people for their own settings, can list the
  models a provider offers their key (`ai:listModels`,
  `ai:listPersonalModels`; `listAiModels`, `listPersonalAiModels` on a
  self-hosted server), saved or as a draft whose typed key is used for that
  request only. The request goes from the backend under the same endpoint
  rules as model calls, with a 15-second timeout and an 8 MB limit; only
  model ids and display names are kept, at most 500. Failures are sorted like
  connection tests, without the provider's response. Ten lists a minute per
  person.
- **Model choice:** `aiSettings:myChoice` (`aiChoice` on a self-hosted
  server) tells the signed-in person which connection the project's rule
  gives them and the models they may name, without keys or addresses. Mockup
  mode offers a model only when there are several, and names it on each
  request. `/critiqs/config` reports `modelLists: true` where these calls
  exist.
- **Bounds:** model requests time out after 30 seconds, answers are schema
  checked and size limited, and prompts quote reviewers' text as data.
- **What reaches the provider:** for grouping, tag names and existing group
  names; for search, the question, the project's tag and group names, and the
  matching threads' comments with their authors' display names, status,
  screen, and tags; for a mockup, the mockup thread's messages, the text of
  existing threads added to it, its current changes, and a description of the
  page copy's elements (tags, classes, text, and some computed styles) with
  masked regions left out. Never email addresses, keys, captures, or other projects.

**Agreed (2026-11-23), built:** credits per token instead of per request.
One credit is one cent of what the customer pays, and a request costs
`ceil(api_cost_usd × 200)` credits, at least 1: twice the provider's price for
the tokens it used, rounded up. Critiqs uses the cost the gateway reports when the
provider returns one. Otherwise it uses the model's prices from
`CRITIQS_MANAGED_AI_MODELS`, in US dollars per million input tokens and per
million output tokens. The reference list prices are Claude Opus 5.5 at $4
and $20, Claude Haiku 5.5 at $0.10 and $0.50, Gemini 4 Neon at $3 and $15, and
GPT-6.2 Sol at $2 and $10. The cost shown beside a model is an estimate.
Credits count under `aiCredits` against the paying organization
([Free, Plus, and Pro](#free-plus-and-pro)).

| Setting (Convex deployment) | Purpose |
| --- | --- |
| `CRITIQS_MANAGED_AI=enabled`, `CRITIQS_MANAGED_AI_PROVIDER`, `CRITIQS_MANAGED_AI_API_KEY`, optional `CRITIQS_MANAGED_AI_BASE_URL` | Critiqs-managed AI, for Critiqs Cloud |
| `CRITIQS_MANAGED_AI_MODELS` | Critiqs-managed AI's models, a JSON list of `{ "id", "label", "model" }`, each with `"credits"` (a whole number from 1 to 1000) or `"price": { "input", "output" }` in US dollars per million tokens (1 to 20 models), first is the default; sharing the provider, key, and address above |
| `CRITIQS_MANAGED_AI_MODEL` | Without `CRITIQS_MANAGED_AI_MODELS`: one model, `default`, labelled "Critiqs AI", costing 1 credit |
| `CRITIQS_UPGRADE_URL` | With plans: the https page where people upgrade, linked as **Upgrade** |
| `CRITIQS_BILLING=autumn` | Turns on Critiqs Cloud billing through Autumn ([Billing with Autumn](#billing-with-autumn)). Without it, billing code does nothing |
| `AUTUMN_SECRET_KEY` | Autumn's secret key, needed with `CRITIQS_BILLING=autumn` |
| `AUTUMN_WEBHOOK_SECRET` | Checks that webhook calls come from Autumn |
| `CRITIQS_AI_PROVIDER`, `CRITIQS_AI_MODEL`, optional `CRITIQS_AI_API_KEY`, `CRITIQS_AI_BASE_URL` | A provider for every project that saves none (team-owned deployments) |
| `CRITIQS_AI_ENCRYPTION_KEY` | At least 32 random characters (`openssl rand -base64 32`); lets owners save their own keys |
| `CRITIQS_AI_ALLOWED_ENDPOINTS` | Comma-separated endpoint addresses owners may enter |
| `CRITIQS_AI_LOCAL_ENDPOINTS=enabled` | Lets listed endpoints use `http://` or private addresses |

The self-hosted server takes the same choices as `createCritiqsHandler({ ai:
{ provider, model, apiKey, baseURL, encryptionKey, allowedEndpoints,
allowLocalEndpoints } })`, read from its own environment; its own `baseURL` may
be a local address such as an Ollama server. It has no Critiqs-managed AI;
people there connect their own keys. `/critiqs/config`, `/critiqs/health`, and
`critiqs doctor` report which AI is available, never a key or address.
`/critiqs/config` reports `personalAi: true` on backends with personal
settings and usage rules: Convex's `aiSettings:getPersonal`,
`aiSettings:removePersonal`, `ai:savePersonalSettings`,
`ai:testPersonalSettings`, and `aiSettings:myUsage`, and the self-hosted
calls `personalAiSettings`, `savePersonalAiSettings`,
`testPersonalAiConnection`, `removePersonalAiSettings`, and
`personalAiUsage`. The component shows no usage where the usage call is
missing. Project settings calls accept `rule`,
`managedModel`, `models`, and `allowedModels`, and `ai:mockupReply` a
`model`; all optional, and left out they keep their saved values, so older
clients keep working.

## Search and insights

**Agreed:** reviewers search a project's feedback in plain language, with
insights that cite the threads they come from. No embeddings.

**Proposed, built:**

- **Interpret.** With AI, the project's model turns the question into words,
  tags, groups, status, dates, and a screen, checked against the project's own
  tags and groups. `#tags` typed in the question always count.
- **Retrieve.** The backend finds messages containing the words (including
  replies) through Convex's search index or SQLite's full-text index, and
  threads with the tags or groups' tags through thread-tag records, within
  fixed budgets, then applies the status, screen, and dates. The sidebar's
  scope applies unless the question names a status or screen. Up to 50 threads
  are shown; more matches are reported as such. Deleted threads and other
  projects never appear.
- **Insights.** The model summarizes up to 24,000 characters of the results in
  up to five findings, each citing threads by label. Citations of threads it
  wasn't given are dropped, as are findings left without one. No counts are
  taken from the model.
- **Before answering,** every result is checked again: the reviewer still has
  access, and each thread exists in the project and isn't deleted.
- **Basic search.** Without AI, or when the model fails, the same retrieval
  runs on the question's own words and `#tags`, labeled "AI unavailable: basic
  search" with the reason. Every result and source opens its thread.
- **Limits:** questions up to 500 characters, 20 searches a minute per reviewer.

## Thread window

**Agreed:** comments follow Figma's layout. The sidebar always lists all threads.
Selecting a thread in the sidebar, or its pin, moves to the target and opens a
small thread window beside the pin, showing the whole discussion and a reply box.

**Proposed, built:**

- **The clicked pin.** A shared thread can show several pins; the window opens
  beside the one selected, and opening it does not scroll to a different one.
- **Unavailable targets.** When a target is hidden, removed, outside the view, or
  on another record, the window opens beside the sidebar with the saved capture
  and context, and never borrows another record's pin.
- **Placement.** The window measures itself, the sidebar, and the toolbar, which
  can sit at the top or bottom, and stays within the visible area with its reply
  box reachable.
- **Restoring views.** Selecting a thread in the sidebar, opening a link, or
  choosing Show in prototype goes to the screen and view state where the thread
  was left, even when a matching element is shown in the current view; a pin
  opens the thread beside that pin without changing views. The window docks
  beside the sidebar until the saved view is shown. A newer selection, closing
  the window, or signing out cancels an earlier restore. After restoring,
  Critiqs checks that the host reports the saved screen and view state and
  locates the target again before attaching the window; otherwise it explains
  what is missing beside the saved context. The open thread keeps its pin
  under any status filter.
- **Interaction.** The window keeps focus inside Critiqs's shadow root, returns
  focus to the pin when closed, and closes with Escape after any open menu.
  Clicking outside closes it but keeps an unsent reply.
- **Read state.** Only a visible window marks messages read.
- **Narrow screens.** On phones the window becomes a panel from the bottom of the
  screen, above the thread list, and stays usable with the on-screen keyboard.

## Sites

**Agreed:** one project can run in several places at once, such as on a
developer's computer, a QA deployment, and production. A project holds the
comments; sites are where you look at them. A comment's site is the origin of
the address it was left at (`siteKeyOf` in `packages/core/src/sites.ts`),
except that every address on one computer or private network (`isPrivateHost`)
is one site, **Local**, whatever its port, and every shared build
(`https://<publicId>.build.invalid`, a new address for each `critiqs share`)
is one site, **Shared builds**. A host written with its final dot is the same
site as without it. The server alone decides which other origins are one site
(`siteOf` in `packages/server/src/site-key.ts`): a leading `www.` (`siteHost`)
is the same site as without it, so `acme.com` and `www.acme.com` are one,
except that `www.` before a public suffix (`isPublicSuffix` in
`packages/core/src/public-suffix.ts`, the list address patterns check) names a
site of its own: `www.github.io` and `github.io` belong to different people.
Clients never carry that list (36 KB compressed): `projects:sites` and
`projects:addressEntries` give each site's `forms`, every origin it covers
(`siteForms`): exactly the origins whose site it is, so no origin is on two
sites' forms (`www.www.acme.com` is a site of its own, as `www.acme.com` is
`acme.com`'s). The comments panel and the website group addresses by
those (`siteKeyIn` in `packages/core/src/sites.ts`). An origin no site
covers, everything for someone who gets no sites, and everything from a
backend before `forms`, is a site of its own exact origin.

**Built:** the comments panel. It reads the page's site from the page
layer's address: the tab's own address with installed Critiqs and the
extension, and the prototype's address on the review page. Threads left on
another site come last in their own group, decided before screen, under
**Other sites**, collapsed behind one button ("3 on other sites"); opened, they
are listed under each site's name, newest activity first: the name its owners
gave it (`projects:sites`, for those who get sites), else its host. Pins, this
view and **Other sites** use one rule for a thread's site (`siteKeyIn` over the
project's sites), so `www.` and the bare host are one site in the panel exactly
where `projects:sites` says so. Opening one
of them, such as from its link, opens the group so its row shows. Filters still apply
to them, and **This screen** leaves them out. Their pins stay off the page
unless the thread is open, since a comment about another site's page can match
an element here that isn't the one it meant. A thread whose saved address can't
be read counts as this site, and a panel that can't read its page's address
groups and pins every thread as before. Search, and the counts in the toolbar
and the workspace, still cover the whole project.

**Built:** which sites a project can be opened at.
`projects:sites` lists them: the review address's origin first, as `primary`,
then each exact origin on the address list that a live review link may serve
(`parseLiveAddress`: `https:` on the default port, a public host, not
Critiqs's own: its proxy, website, and backend, each once configured, even
while review links are off), in list order, once per site (`www.` and the
bare host as one: the review address's form, else the list's first), at most 21.
A site's `name` is the first one given on any of its rows, and the site is
hidden when any of its rows is, so the list's two forms of one site never
disagree. Local and private
addresses, plain `http:`, other ports, and patterns are never sites. Each site
carries `forms`, every origin it covers with its own first (both forms of a
`www.` site, else the origin alone), its owners' `name` (or null, to show the
host) and `linked`: whether
the project has an active review link for that origin still served to the
viewer on either form of the site, and `installed`: whether Critiqs loaded there within 30 days (see
Connected). Only the project's owners and its organization's members get sites,
the same people `reviewLinks:forThreadPage` answers (`mayGetReviewLinks`);
anyone else who may review the project gets null, and someone who may not is
refused like any project read. `reviewLinks:forSite` returns one key per
call: the newest served link for exactly that origin, else for the site's
other form (`www.` or the bare host) on a public `https:` site, never another
shared build's or local address's link, at the given path after
`#` (`shownPathOf`), `/` included so the link's own start never replaces it,
or null. Neither returns a list of keys.

Address-list rows carry an optional `name` (trimmed, at most 60 characters;
empty clears it; no control characters) and `hidden`. Replacing, adding to, or shortening the list
keeps both for addresses that stay. `projects:updateAddress` sets them for a
site already on the list, for owners only; `projects:addressEntries` lists
each address with them, whether it is a site, and, for a site, its `forms`,
so a hidden site's entries group as the server groups them. `projects:addresses` is
unchanged for older callers. A hidden address is left out of `projects:sites`,
even when it is the review address's origin. On a deployment without a
website, such as the self-hosted server, project setup in the panel shows a
Name field and "Hide from Open review" under each site in the address list.
`/critiqs/config` reports `sites` on Convex and on the self-hosted server
(`projectSites`, `projectAddressEntries`, `updateProjectAddress`, schema
version 22), which has no review links, so its sites are never `linked`.

**Built:** opening any site, on the website (`apps/web/src/workspace.ts`
decides it; the Projects page draws it). Since round 4 a site opens live, in a
new tab, for every member of the project's Projects list (`rowSites`): the
primary site, else the first, so a project whose review address is missing,
local, or hidden by its owners still opens one of its sites. With no site, the
review address itself opens only when it can be no site (a local or plain
`http:` address) or the backend lists no sites: a public `https:` review
address missing from `projects:sites` is a site its owners hid, so the row
shows no Open site (owners keep Manage sites), and nothing opens until the
sites load. Where the project has more than one site, the chevron beside the
row's **Open site** lists **Open** each by name, else host, the primary first
and marked "(default)". Each site opens at `siteAddress`, which the Sites
page shares: the review address on its own origin, its path, query and hash
on another of the site's `forms` (`www.` or not), else the site's root, since another
site may not have that page. Opening asks first where Critiqs may not be (see The
workspace). On the review page, still reached by existing review links, the
bar's site name with its chevron is one button (a shared build has none) whose
menu opens the chosen site at the page shown, in the same tab, through its
review link (`siteReviewUrl`); each site is listed once, whatever the backend
sends (`siteKeyIn`: an older backend's two forms stay two sites, each once),
the current one in the form its link is on, under its owners' name, and leads
the list even when its
owners hid it, and an answer that arrives after the page has gone opens
nothing.

**Built:** each project's **Sites** page on the website, at
`/sites/<project ID>` (`/review-links/<project ID>`, its first address,
opens it too; `apps/web/src/sites.ts` decides the rows, `ui/Sites.tsx`
draws them), for its owners, linked as **Manage sites** from each row's
**More** menu on the Projects page. Under a back link to Projects, it lists
one row per site, grouped by the server's `forms` (`www.` and the bare host as
one where it says so; each form its own row on a backend before `forms`): the default (primary)
site first, marked **Default**, then each site on the address list in list
order, including those hidden from Open site, which say so, since
`projects:sites` leaves hidden sites out and `projects:addressEntries` says
which are hidden; then the site of any open live link that is on neither.
Each row shows the site's name (the first given on any of its entries), else
its host, **Installed** where `projects:sites` says so, its address (the
review address itself for the default) in the default's form, and its other
form after "Also" when the list or a link names it. **Open** opens the site
live at `siteAddress`, asking first where Critiqs may not be. It no longer shows review links' status or copies them.
**More** holds **Rename** and **Hide from Open
site** / **Show in Open site** (`projects:updateAddress`), **Make
default**, and **Remove**, the last two only on other sites. Make default
saves the site's root as the review address (`projects:setReviewUrl`): a
path belongs to its own origin, and another site may not have it. It first adds the old default's origin to the
address list when only the review address named it, so it stays a site, and
shows the new default in Open site if it was hidden. Remove asks first,
saying comments left on the site stay, then revokes the site's live links
and takes it off the address list (`projects:removeAddress`). Rename, Hide,
Show and Remove act on the whole site: every entry of it on the list, and
Remove every live link on either form. Naming or hiding a default that isn't
on the list adds it there first. Add site refuses an address whose site is
already on the page, in either form, naming the site. **Add site**,
the page's one primary action, asks for an address and an optional name,
creates the address's review link (`reviewLinks:createLive`, which adds its
origin to the list) and names it. The add keeps one request key until both
are done, so a retry after a lost answer or a failed name returns the link
the first try made. A name that fails after the link exists doesn't fail the
add: the dialog closes and says the site was added without its name, which
Rename can save. Shared builds are folded below, under
**Share a build instead**, with the command and the builds already shared.
Members and anyone else get the review-links query's refusal and never the
project's name or sites; someone signed out is asked to sign in.

**Built:** Sites in project setup (`packages/react/src/ui/Setup.tsx`). A
set-up project's setup holds, top to bottom: the project's status line
("Connected to <project>", with Details for its ID), **Sites**, **Who can
review**, the plan and Your trackers where they apply, and the way back; each
section has at most one short line of text. **Sites** lists the project's
sites (`projects:sites`) by name, else host, the primary one marked
**Default**; someone who gets no sites, and a backend without `sites`, see the
review address's origin alone as the default. Where the deployment has a
website that serves review links, owners get **Manage sites**, which opens the
website's Sites page (`/review-links/<projectId>`) in a new tab, where sites
are named, added, hidden, removed (revoking their review links), and made
the default. Under the sites, owners change the review address in one line
("Mention emails open <address>" with **Change**, the same editor and
private-address warning as the self-hosted section), since a review address
can be what no site is, such as a path or a local address. The address
list's addresses that can't be sites (`ProjectAddressEntry.site` false:
patterns, local and private addresses, plain http, other ports) wait under
**More addresses**, shown only when there are any, each with Remove; hidden
sites stay on the Sites page, so removing one always revokes its links.
Without a website, such as on the self-hosted server, and on a backend
without `sites`, whose Sites page can't name, hide, or make a site the
default, owners still change the review address and the address list (with
each site's Name and "Hide from Open review") in setup. **Who can review** offers **Your organization only**
(members of the organization, named) and **Anyone signed in with the link**,
the same `organization` and `anyone` values, with one line under it: "Members
of <organization> can always review its projects."

## Locating a comment

An anchor records:

- **Screen:** the logical page, such as user details.
- **View state:** the tab, dialog, step, or filters needed to reveal the element.
- **Target:** an ID for its meaning, such as `user-details.department`, a key
  identifying the record where needed, and backup clues such as labels and
  surrounding structure.
- **Scope:** shared across compatible records, or specific to one record.
- **Original evidence:** image with marked location, URL, context, browser view
  size, capture time, and prototype version.

Shared feedback can restore a tab while keeping the current record. Record-specific
feedback may require navigating to its original record, if access allows.

Generated IDs distinguish elements within a captured view; they do not guarantee
continuity after a redesign. Use Critiqs-specific labels on elements (data attributes)
without replacing the app's HTML IDs. **Proposed:** `data-critiqs-id` holds the
purpose ID and `data-critiqs-record` the record key on a containing element. Stable purpose IDs identify important
elements; record keys distinguish repeated ones. Changing a `div` to a button
need not change its purpose. Linking elements to their source code can come later.
Do not depend on undocumented React internals.

## Capturing and restoring context

Start with basic element location and capture. For complex views, the host app
provides functions to record and restore relevant state. Critiqs cannot reliably
infer every app state on its own.

Restore one view at a time using the app's navigation and state functions under
the current reviewer's access. Respect unsaved work, wait for content, reveal rows
that render only when scrolled into view, then locate the target. Pins move with
layout changes. Do not replay arbitrary clicks that might submit forms or change data.

If matching is uncertain, show saved context instead of guessing a nearby element.
Reattachment changes the current target while keeping the original evidence.
Record the prototype version for each message; label missing versions unknown.
Extra captures on replies can be optional.

Automatic images made from the browser's page structure (DOM) may miss styling,
embedded content, or drawn graphics. Actual screen capture requires browser
permission. Choose a capture method in the pilot; show failures and allow
supplied screenshots. Historical
page snapshots come later and do not recreate working React state.

**Proposed, built in the pilot:** capture renders the page from the DOM with
`modern-screenshot`, crops it to the reviewer's visible view, and outlines the
target. Critiqs's own interface is left out: every mounted Critiqs, not only
the one saving the comment, is skipped while the page is copied, so nothing on
screen is hidden or changed. The page is painted over its resolved viewport
background color (`<html>`'s, or `<body>`'s when `<html>` has none and neither
blocks propagation with CSS containment, composited once without double-painting
translucent backgrounds) over the browser's own `Canvas` color so short pages
keep their background below their content. It is saved as a lossless WebP
(`VP8L`, verified lossless in the RIFF container and matched against the canvas
on an 8×8 verification grid within a bounded time budget) when strictly smaller
than PNG, and as PNG otherwise.
Screenshots people attach, and images already saved, are left as they are. The
pilot shows that dimmed backdrops behind dialogs can be missing. Failures save
the comment with the reason and offer an attached screenshot. Uploaded images
must be used by a thread within an hour and only once.

**Proposed:** record only explicitly allowed context and hide sensitive regions
in captures. Historical evidence must respect project access rules.

## Mockup mode

**Proposed, built on Convex:** [Mockup mode](first-release.md#mockup-mode)
changes a frozen copy of the page, never the running prototype. Changing live
elements would fight the host's React, which re-renders over outside changes
and can fail when elements it owns are removed.

- **Page copy.** The component clones the document, leaves out every mounted
  Critiqs, scripts, and `on…` attributes, covers `data-critiqs-mask` regions,
  keeps form values, draws canvases as images, and numbers every element with
  `data-critiqs-node`. It collects the page's stylesheets as CSS text,
  including rules added through the CSS object model and adopted style sheets,
  and keeps cross-origin sheets as links, so the copy reflows at other widths
  as the page would. Layout chosen in scripts doesn't change; a new copy is
  taken at that width instead. Content the app hasn't rendered, such as rows
  outside a virtualized list, isn't in the copy. In code a page copy is a
  `snapshot`.
- **Showing it.** The copy is shown in an `<iframe sandbox="allow-same-origin">`
  covering the page: no script in it runs, and the prototype's own styles can't
  reach it. Every copy is cleaned first (`cleanPageCopy` in `@critiqs/core`),
  whoever made it: scripts, frames, plugins, `base` and `http-equiv` tags,
  links other than stylesheets, event attributes, script addresses, the
  attributes that only act on submitting or navigating (`target`, `action`,
  `formaction`, `ping`), and whatever sets a referrer policy are removed.
  The copy then takes the referrer policy of the page showing it, which
  matters because a `srcdoc` document sends the showing page's address as
  its referrer (the frame's `referrerpolicy` attribute doesn't change that:
  it covers only a request for the frame's own address, and a `srcdoc`
  document makes none). What is cleaned is what the frame shows:
  `cleanPageCopy` returns the HTML to show or store, and some trees don't
  survive being written out and parsed again (nested forms, a `style`
  element inside MathML or SVG, text a change set in a `style` element), so
  text left alone in one parse could be a live `<meta name="referrer">` in
  the frame's (mutation XSS). The HTML is parsed again the way the frame
  parses it and cleaned again until a parse gives the same tree, element
  namespaces and attributes included; a copy that still changes after four
  rounds is shown blank (in Chrome, a page with `<plaintext>` never settles,
  since each round adds its closing tags as text, so such a page's copy is
  blank). It keeps one `base`, its own first `http(s)` one or, for a
  review link's copy, the checked page address. Mockup mode stops clicks,
  submissions and pointer presses in the copy once its own document is in
  the frame and has loaded, or 10 seconds after it arrived if its images are
  slow; until then the frame takes no pointer, so a link in the copy can't
  navigate it.
- **Parsing it.** A copy's HTML is parsed only by `parsePageCopy` in
  `@critiqs/core`, never with the showing page's own `DOMParser`,
  `createHTMLDocument` or `Document.parseHTMLUnsafe`: some Chromium builds
  apply a parsed document's `<meta name="referrer">` to the window whose
  parser made it, even though that document is never shown, overriding the
  page's `Referrer-Policy` header. `parsePageCopy` parses in a blank frame it
  adds and removes at once, so only that frame's policy could change, then
  applies the showing page's own referrer meta tags again. Nothing from the
  parsed document is moved into the page's own documents; it's serialized
  into the copy's frame. Elements parsed into a `<template>` (as
  `sanitizeHtml` does for a change's HTML) are never in a document and
  change nothing either. `bun run --cwd apps/web check:referrer` proves it in
  Chrome: a hostile copy goes through the review frame's endpoint and Mockup
  mode's renderer on a page with the review page's headers, and no request
  that page or the copy makes carries a referrer. Its control parses the
  same copy with the page's own `DOMParser` and must leak; on a Chrome that
  doesn't, the check fails as inconclusive (set `CRITIQS_CHROME` to one that
  does, such as Chrome for Testing 145). The same check shows each mutation
  XSS copy in `packages/core/test/mxss-payloads.ts` (nested forms, `style`
  in SVG and MathML, `noembed`, `noscript`, `noframes`, `xmp`, `template` in
  `select`) on the review page, as stored and through the endpoint, and on
  a host app's page, and each shown copy requests a probe image itself; no
  request may carry the page's path. A second control shows the nested-form
  copy after one parse, uncleaned, and must leak.
- **On a review link's page.** The panel offers Mockup mode there too, with
  the copy over the prototype's frame (`MockupPlace` `frame`); see
  [The review page](#the-review-page).
- **In the browser extension.** Critiqs runs on the reviewed page, so Mockup
  mode covers the page with its copy as installed, holding O included. On a
  page with a strict Content-Security-Policy the copy's refused styles are
  applied through the CSS object model, as for installs.
- **One mockup per thread.** Each mockup thread is its own proposal, so
  starting one first saves the frozen page as a new mockup, named after the
  message, then creates the thread on it. Comments added beforehand go to
  `mockups:create` as `linkedThreadIds`, which checks them with the same rule
  as `mockups:link` (the project's feedback threads, not deleted, at most 20)
  before storing anything and links them in the same step, so a refused link
  leaves no mockup behind and Critiqs AI reads them with the first request.
  The comment picker stops at 20. `threads:create` refuses a second thread on
  a mockup. Mockups made before
  this rule may have several threads; each is listed, and they share the
  mockup's copies and versions. A thread's requests change every copy of its
  mockup.
- **The panel.** Its state is one reducer value: the list, over a fresh
  freeze of the page, or one thread, with the copy and version shown. The
  freeze reads the host's context (screen, view state, persona), the address,
  and the page's record in the same moment as the page, and a new mockup
  saves those details, not the ones at Send, so its copy and details always
  describe one page. A thread on another page waits in the list for the
  reviewer's answer; cancelling after the prototype was asked to go there
  freezes the page again, since the prototype may show the other page now.
  The list reads `mockups:listPage` twice with Convex's `usePaginatedQuery`,
  20 mockups at first and 20 more per **Show more**, each mockup with its
  threads' summaries: this page's mockups (index on `source.screen`), so many
  newer mockups elsewhere never push a page's own out, and every other
  page's (the project's index, leaving that screen out with a filter inside
  `paginate`). A mockup is listed only once its thread exists: `listedAt` is
  set when its thread starts, moves with `updatedAt`, and is cleared when
  the thread is deleted, and both indexes are on `listedAt`, so pages never
  hold mockups without threads. Every message in a mockup thread, Critiqs
  AI's included, moves its mockup's `listedAt` to the message, and the panel
  sorts rows by `listedAt` too, so pages and rows agree. Convex keeps each
  live page's range, splits pages that grow too large, and keeps loaded
  pages as mockups change. Other pages' reads skip this page's mockups
  without a limit, so a screen with many thousands of mockups makes them
  slower, up to Convex's per-query read limit. "This page" ends with its
  **Show more**, and the other pages, still grouped by page, end with one;
  each says Loading… while more load and goes away once Convex says the list
  is exhausted. A page filled exactly to the end doesn't say it's the last,
  so one final **Show more** may add nothing before it goes away. A page that
  fails throws; this page's part and the other pages' part each sit in their
  own error boundary, which shows "Couldn't load … · Try again" and reads
  that part afresh, so one failing leaves the other and the panel in place.
  While a thread is open the list stays mounted, hidden, so going back keeps
  its loaded threads and scroll position; menus and dialogs left open in the
  hidden list don't block keys in the thread.
  `backfillListedAt` lists mockups whose thread came before `listedAt`.
  `mockups:list`, the project's 100 newest mockups and up to 300 of a given
  screen's in one query, stays for coding agents and older components. A
  mockup remembers the page's record when the page showed exactly one
  `data-critiqs-record`, such as a record's details. A thread is on its page only when the screen
  matches and, for a mockup with a record, the page shows that record; only
  then do Hold to compare and Take a copy work. Going to another page, or to
  another record of the same screen, calls the host's `restoreContext` with
  the mockup's screen, view state, and that record (record scope; shared
  scope when there is none), then waits up to three seconds for `getContext`
  to report the screen and view state and for the page to show the record.
  Without `restoreContext`, or when it refuses or the page doesn't appear,
  the thread opens on its own copy and says comparing with the live page
  isn't available. Versions no message carries, such as restores, show in
  the conversation at their time with the same card as Critiqs AI's replies,
  so the latest version is always marked.
- **Changes.** A version stores, for each copy, the whole list of changes from
  the original copy: CSS rules for the mockup's own stylesheet (media queries
  allowed), text, attributes, and inserting, replacing, or removing elements,
  addressed by `data-critiqs-node`. Viewing a version applies its list to the
  copy; restoring copies an earlier list into a new version. Inserted HTML is
  cleaned of scripts, frames, event attributes, and `javascript:` addresses
  before it's stored and again before it's shown.
- **Critiqs AI.** After a message in a mockup thread, the component sends the
  copy's description, focused on the visible part, to a Convex action. It
  checks access, a per-person rate limit, and the AI allowance, asks the
  project's model for a reply and changes (structured output, 120-second
  limit), checks and size-limits the changes, then saves the reply, marked
  `via: "ai"`, and the version together. If the version moved meanwhile, the
  answer is refused rather than dropping someone's change. When the request
  reaches past the visible part, the component asks again for the rest of the
  page, adding a version each time.
- **Uploads.** Files uploaded to the deployment's own Convex storage, page
  copies and (without R2) captures, are reserved first, like R2's
  `captureFiles`: `generateUploadUrl` records who may upload, to which
  project, for which purpose (`uploads`: `capture` or `pageCopy`), and returns
  the deployment's own route (`/capture/upload` or `/mockup/upload`,
  `?uploadId=`), which the component calls with the reviewer's sign-in. The
  route checks the reservation and the file's type before reading it, stores
  it, and records it on the reservation if the uploader may still add to the
  project. A file is attachable only by its uploader, in that project, for
  that purpose, and once across captures and page copies. Files stored before
  reservations have none: their existing captures and copies keep loading,
  but they can't be attached anew. Deleting a mockup deletes a copy's file
  only if no thread's capture or other copy uses it, and a refused request
  deletes only the caller's own unattached page-copy upload.

  Components released before reservations post page copies without the
  reviewer's sign-in, so each address also carries an upload grant
  (`&grant=`): a random secret for that reservation alone, stored only as its
  SHA-256. A request without a sign-in needs the grant; one with a sign-in
  must be the uploader's and carry the grant too. The grant works once and
  within 10 minutes, and the file it stores is attachable only by its
  uploader, so a leaked address lets nobody else attach anything. Returning
  Convex's own storage upload address to older components instead was
  rejected: nothing binds the file it stores to the reservation, so any
  storage ID could later be claimed, and its bytes would escape the limits
  below. A file stored through an address an older backend gave just before
  the deploy has no reservation; attaching it is refused with `reupload`,
  and the component uploads the file again and retries once. Older
  components show the refusal ("Upload the page copy again."), and trying
  again works.

  A person has at most 20 unfinished uploads: reserved or uploading in the
  last 10 minutes, or stored and not yet attached. A project's unfinished
  uploads hold at most 200 MB, the per-file limit times those 20 places: a
  reservation counts the most its purpose allows, and a stored file its size.
  Every 10 minutes, cleanup (`uploads.cleanUp`) removes expired reservations
  and, in one transaction, deletes files nothing attached within an hour with
  their reservations; a file that something uses after all is marked
  attached and kept. A stored file is attachable only within that hour. A
  file whose route stopped between storing it and recording it on its
  reservation has nothing pointing to it, and cleanup doesn't find it.
- **Storage and access.** Page copies are stored as files in the deployment's
  Convex storage and read only through the `/mockup/snapshot` route, which
  checks project access as the capture route does and streams the file as
  text, so a copy of up to 10 MB never passes through a function's return
  value. A mockup holds up to six copies, and their bytes count toward the
  project's image storage. Starting a mockup and adding a copy are actions, so
  a refused upload can be deleted; a refusing mutation would undo its own
  delete. Mockups, versions, and their links to threads are tables. A version
  stores at most 900 KB of changes, under Convex's 1 MiB document limit, and a
  mockup at most 8 MB across its versions, so reading it whole stays within
  one query. Mockup threads are threads with a `mockup` field; the thread
  list, search, export, and coding agents' feedback tools leave them out, so
  older components never show them. Critiqs AI's messages email nobody, add
  nobody to the thread, and can't be edited.
- **Coding agents (proposed, built).** `critiqs_mockups` and `critiqs_mockup`
  in `critiqs mcp` read mockups as the person who signed the computer in,
  through the same `mockups:list`, `mockups:get`, `mockups:threads`, and
  `threads:get` functions and `/mockup/snapshot` route as the component, with
  the same access checks; the list includes each copy's ID and width and
  each mockup's threads with their first messages. For
  each change that names an element, the tool reads the copy's HTML and
  returns that element's start tag, text, and nearest `data-critiqs-id`,
  found by scanning the HTML rather than parsing it with a DOM library, so
  the command line keeps no dependencies. The scan relies on copies being a
  browser's own serialization: double-quoted attributes and an end tag for
  every element that isn't void. It skips comments and the raw text of
  elements such as `style`, and counts a declarative shadow root's text as
  the host's. Elements an earlier change added aren't in the copy and are
  reported as such. The tools refuse backends without `mockups: true`
  before reading anything.
- **Compatibility.** The backend interface only grows, and the protocol stays
  5. `/critiqs/config` reports `mockups: true`; components hide Mockup mode
  without it, so the embedded SQLite server, which doesn't build mockups yet,
  keeps working unchanged.

## Tickets

**Agreed (2026-11-25), partly built.** Reviewers create tickets in Linear, GitHub
Issues, or Jira Cloud from a thread, or link a thread to an existing ticket,
using their own tracker accounts. Behavior and order of work are in
[tickets](tickets.md).

**Built:** the ticket types and ticket text in `@critiqs/core`, the optional
`tickets` part of `Store` on Convex with its contract tests, tracker token
encryption, and Your trackers for Linear on Convex: Linear's adapter checks
whose token it is, Linear sign-in (OAuth with PKCE) runs in a window served by
the backend, refreshes run one at a time, and `/critiqs/config` reports
`tickets`. Also built, for Linear on Convex: creating a ticket from a thread,
linking an existing one, and unlinking, with the rules in
`packages/server/src/tickets/links.ts` and the adapter's search, create, link
back (a URL attachment), comment, status, and capture upload (Linear's signed
upload). Also built, for Linear on Convex: drafting with Critiqs AI, the
project's ticket templates, and labels suggested from tags, with the rules in
`packages/server/src/tickets/drafts.ts` and the adapter's `templates`,
`template`, and `labels`; and status from Linear's webhooks and from the check
when a thread opens, and **Resolve when done**, with the rules in
`packages/server/src/tickets/status.ts`. Also built, on Convex: GitHub
Issues and Jira Cloud, as the second and third implementations of the same
adapter. GitHub (`packages/server/src/tickets/trackers/github.ts`): the GitHub
App's sign-in and pasted fine-grained tokens, repositories as destinations,
issues created and linked, templates and issue forms, labels, status, and
`POST /trackers/github/webhook`; see [tickets](tickets.md#github-issues). Jira
(`packages/server/src/tickets/trackers/jira.ts`, with Markdown to Atlassian
Document Format in `adf.ts`), connected through Atlassian sign-in (OAuth 2.0,
3LO, without PKCE, which Atlassian doesn't offer) or a pasted API token with
the person's email and site, and its sign-in's registered webhooks in
`packages/server/src/tickets/webhooks.ts`; see [tickets](tickets.md#jira-cloud).
All three take the same safe path: calls only through `trackerEndpoint`,
answers only through `checkedAdapter`, ticket text only as `TicketMarkdown`,
and addresses only as `WebAddress`. The storage, token, sign-in, calls to
trackers, webhooks, drafting, and compatibility items below describe them.

**Proposed:** the technical choices.

- **One interface per tracker.** `@critiqs/core` defines the ticket-link type
  and builds the ticket text from the thread's export (`ExportThread`), as
  Markdown, with links on the project's review address when it has one.
  `@critiqs/server` holds each tracker's adapter, since they run only on
  servers: search, create, link, read status, and read a webhook. Jira's
  adapter converts the text to Atlassian Document Format.
- **Storage.** Three new records behind the shared `Store` interface, with
  matching contract tests: a person's tracker accounts, a thread's ticket links
  (tracker, ticket ID, key, URL, title, last known status and when, who linked
  it, and whether Critiqs created it), and a project's ticket settings
  (templates turned on, default destinations, **Resolve when done**). They are
  an optional part of `Store`, so the SQLite store needn't implement them
  before Postgres replaces it. Convex first; Postgres with the Postgres store.
- **Tokens.** Stored only encrypted, as AI provider keys are
  (`packages/server/src/ai/secrets.ts`), under the same operator key but with
  their own derivation and a binding to the person and tracker, so a token
  can't move to anyone else. Connecting a tracker needs that operator key to be
  set, as saving an AI key does. Linear, Jira, and GitHub Apps replace the
  refresh token on each use, so refreshes for one person and tracker run one at
  a time.
- **Sign-in to trackers.** OAuth pages served by the backend open in a window,
  as Critiqs sign-in does. Only the interface that starts a sign-in gets its
  one-time binding secret, and it posts the secret into the window, never in
  an address. The backend then keeps it in a cookie for that sign-in alone and
  finishes the sign-in only in that browser, so a forwarded link can't save
  someone else's tracker account under the person who started. That still
  doesn't prove who finishes: Critiqs keeps no session in the window, and
  anything the component holds can be copied, so a site could start a sign-in
  on its own Critiqs account and lead a visitor through the tracker's consent.
  So a sign-in is saved only when the tracker account's email equals the
  starting Critiqs account's verified email, compared as Critiqs sign-in
  compares addresses (trimmed and lowercased). Otherwise its tokens are
  dropped, and the window names the tracker account used, never the Critiqs
  account's address. Pasted tokens need no such check. Critiqs Cloud registers one Linear app, one
  Atlassian app, and one GitHub App. On GitHub, creating and searching use the
  app's user access token, so the issue is the person's and they reach only
  repositories both they and the app can. Self-hosted operators may register
  their own apps; without them, people paste personal tokens.
- **Calls to trackers.** On Convex they run in actions, never mutations. A
  pending link is saved before the tracker is called, so a retry knows a
  creation was started. When the outcome is unknown, such as a timeout or a
  server stopping before it saved the ticket's ID, Critiqs must find out
  whether the ticket exists before trying again; whether by the tracker's own
  duplicate protection or by searching for the thread's link is open. Built
  for Linear: each creation is named by the Create dialog's submission ID, a
  UUID v4 the dialog sends with each of its tries. Linear takes it as the new
  issue's ID, and the link keeps it once linked, so a retry of a submission
  that already finished returns its link. A submission belongs to one person,
  thread, and tracker account, and a person has at most one unfinished
  creation per thread and account: the draft names it, the dialog submits
  under its ID instead of a new one, and a new submission is refused while it
  is unfinished. One attempt
  at a time holds a creation, under a 60-second lease taken in a mutation;
  another attempt meanwhile is told it is still being created and doesn't
  call Linear. The holder's requests stop 10 seconds before the lease ends and
  never start after, and only the holder finishes or releases the creation.
  The adapter reads a write's own answer before its errors, so a write Linear
  says it made is never a refusal, and an issue made with errors in the answer
  is an unknown outcome. It tells a refusal Linear answered with (input it
  turned down, sign-in, rate limit, or `success: false`), which removes the
  creation and shows Linear's reason, from an unknown outcome (no answer, a
  server error), which leaves it idle. Only the creator's own requests
  recover a creation, with their own token and the tracker account and link
  back recorded when they submitted it, and another connected account is
  refused. Every call to a tracker names the tracker account its first step
  checked, and the token is read only for that account, in the transaction
  that reads it; a person who connected another account meanwhile is told
  their connection changed, and the tracker isn't called. Whether the person
  may create tickets from the thread is checked before anything calls Linear.
  The submission's next try, a retry or the reopened dialog, looks the issue
  up by its ID, archived issues included: found, it is linked, even past the
  thread's 20 tickets, with its link back added again (Linear keeps one
  attachment per address), or dropped into the thread's link to that issue if
  it has one; not found, it is created under the same ID, which Linear won't
  take twice. A creation idle for 10 minutes is parked: it stops counting
  toward the thread's 20 tickets but keeps its ID until its creator finishes
  it. A lookup Linear refuses for the creator's token parks it at once, with a
  message to connect Linear again. A thread
  holds at most 40 ticket links of any kind, which is also how many of its
  tickets are read, so all of them show. A link back Linear doesn't add when
  the ticket is created is saved as missing, and its creator can add it again
  (`tickets:addLinkBack`), with the recorded address and title. Linking holds
  the thread's place for the ticket in a mutation before anything is written
  to Linear: a pending link to that ticket, one per ticket, counted toward the
  20 as a creation is, so two links can't both write to Linear for the last
  place. It then adds the link back and saves the link; a refusal frees the
  place, and a link back with no answer keeps it, idle then parked, until the
  ticket is linked again. Only the call that saved the link adds the optional
  summary comment, so a repeated or retried link comments at most once. A self-hosted server, which may run on
  a serverless host with no background work, makes the call within the
  request, with the same handling.
- **Webhooks.** New HTTP routes on Convex and the self-hosted server, each
  checking that a call came from the tracker (a signature, or a secret in the
  registered address, as each tracker allows) before using it. Convex renews
  Jira's registered webhooks on a schedule before they expire; a self-hosted
  server without background work renews them when tickets are used. Built for
  Jira on Convex: linking or creating a ticket with a Jira sign-in schedules
  `trackerWebhooks:follow`, which keeps one webhook per person and site
  (`trackerWebhooks` table) whose filter is `project IN (…)` of the projects
  of their linked tickets there that they may still review (each link keeps
  its `webhookScope`), worked out again at each registration and renewal; a
  daily cron renews webhooks a week before they expire, registering one again
  when its projects changed and removing one that follows none. `POST
  /trackers/jira/webhook` checks the bearer token (HS256 under the app's
  client secret, a required `exp` at most an hour ahead, `iat` when present)
  before reading the body. The token doesn't cover the body, so the delivery
  only queues a check (`statusCheckQueued`) of each link to the issue on the
  one site its address names, whose current webhook matched (found by site
  and webhook ID); the check reads the status with the linker's token. Where no
  webhook can arrive, opening a thread checks its tickets' status, at most once
  every few minutes. Built for Linear on Convex: `POST
  /trackers/linear/webhook` reads the raw body, checks `Linear-Signature` (hex
  HMAC-SHA256 under `CRITIQS_LINEAR_WEBHOOK_SECRET`, compared in constant
  time), then that the signed `webhookTimestamp` is within a minute of now,
  before using anything in it; it answers 401 otherwise, 404 when the secret
  isn't set, and 200 for events it ignores, so Linear doesn't retry them.
  Issue create, update, and remove events save the issue's status, mapped as
  the adapter maps Linear's state types (a removed issue is **Deleted**,
  canceled), on every link to it in the delivery's workspace, in one
  mutation. Each link keeps the tracker's time its status is as of (the
  issue's `updatedAt`), and an update older than that changes nothing, so
  replays and Linear's retries (1 minute, 1 hour, 6 hours) are safe. The
  check when a thread opens is `ticketStatus:checkStatus`: for links whose
  status is over 5 minutes old and whose last check started over 5 minutes
  ago, it records the start and schedules one action per link. The action
  reads the link's linker and the tracker account recorded on the link
  (`accountId`, saved when it was linked or created) and uses only that
  account's token; a person disconnected or connected as another account
  marks the status stale without calling Linear, as does Linear refusing the
  token or not finding the issue for them. Passing failures change nothing.
  **Resolve when done** runs in the same mutation that saves a status: when
  the update made a link done or canceled and every linked ticket of its open
  thread now is, and the project has it on, the thread is resolved with
  `statusChangedByTickets` set instead of a person, and thread answers say
  `resolvedByTickets`. A person's later status change clears it.
- **Drafting and templates.** A project's ticket settings record whether its
  templates are on (`templatesOn`, absent meaning off) and which it offers,
  by tracker, destination, and template ID; only its owners read or change
  them. Templates are read from the tracker for each draft (Linear's
  `templateSearch`, team issue templates, their Markdown `content`), never
  copied. The Create dialog asks `tickets:options` for a destination's
  offered templates and the labels matching the thread's tags (at most five,
  never two of one single-select Linear label group, so the suggestion as it
  is always creates);
  `tickets:draft` fills the chosen template without AI; `ai:draftTicket` asks
  Critiqs AI, as a mockup turn does: one mutation checks the person, the
  template, the per-minute limit, and the AI usage rule's connection, then
  the action reads the thread's export and the template, asks the model
  through `askPaid` for a structured `{ title, sections }`, plain text only:
  each section `{ heading, text, items, numbered }`, its heading one of the
  outline's names (the schema's `enum`). The outline is the template's
  top-level headings, read by `markdownBlocks` (a port of commonmark.js's
  block parser in `@critiqs/core`), or Critiqs's standard sections. The
  answer is parsed at that boundary into `PlainText` pieces matched to the
  outline by exact name, and `aiTicketText` writes the Markdown: the
  outline's headings, the pieces with ASCII punctuation escaped, and the
  thread's link. `ticketBody` sends the person's text unchanged, adding a
  closing fence only when `markdownBlocks` finds it ends inside a top-level
  code fence. The
  model reads only the messages (authors, times, text), tags, screen, target,
  and scope, never the page's address, view state, or the thread's link, which
  can carry a prototype's sign-in token; the template's name and text and the
  thread go inside the prompt's data block. Any failure there returns the
  draft filled without AI with a notice, so creating never depends on AI.
  Creating checks that a named template is one the project offers in that
  destination before the tracker is asked to create it (a retry first looks
  for the issue an earlier try made, whatever the project offers now), and
  sends it to Linear as `templateId` with the chosen `labelIds`.
- **Compatibility.** The backend reports `tickets` in `/critiqs/config`, with
  which trackers it offers and whether each uses sign-in or a pasted token,
  `threadTickets: true` where threads can create and link tickets;
  `drafting: true` where the Create dialog drafts with AI and templates and
  owners choose templates; and `ticketStatus: true` where opening a thread
  checks its tickets' status and projects have **Resolve when done**. Older
  backends leave these out: the component sends a template or labels only to
  a backend that reports `drafting`, and calls `ticketStatus:*` only with
  `ticketStatus`. The component shows Your
  trackers only with `tickets`, and **Create ticket…** and **Link ticket…**
  only with `threadTickets`, through an optional `tickets` part of its
  transport, as Mockup mode does with `mockups`. Linked tickets show wherever
  thread answers carry them. A tracker connected through an app that is
  installed per organization (GitHub) also reports `installUrl`, its install
  page, which the component shows only when it is an `https:` or `http:`
  address.

Settings for tickets on a Convex deployment (built: Linear and GitHub Issues):

| Setting (Convex deployment) | Purpose |
| --- | --- |
| `CRITIQS_AI_ENCRYPTION_KEY` | Encrypts tracker tokens too, under its own derived key. Without it, `/critiqs/config` reports no `tickets` and Your trackers isn't offered |
| `CRITIQS_LINEAR_CLIENT_ID`, `CRITIQS_LINEAR_CLIENT_SECRET` | The operator's Linear OAuth app, both or neither. Its callback address is `<deployment site>/trackers/linear/callback`. Without them, people paste a Linear API key |
| `CRITIQS_LINEAR_WEBHOOK_SECRET` | The signing secret of the operator's Linear app's webhook. In the app's settings, turn on webhooks with the address `<deployment site>/trackers/linear/webhook` and the Issues events, then copy its signing secret here. Linear then sends each workspace's issue changes once someone there connects through Linear sign-in; tickets linked with pasted API keys get webhooks only from such a workspace. Without it, the webhook route refuses every call and status comes from the check when a thread opens |
| `CRITIQS_LINEAR_API_URL`, `CRITIQS_LINEAR_APP_URL` | Tests only: Linear's API and sign-in addresses, pointed at a local stand-in. Never set them on a real deployment |
| `CRITIQS_GITHUB_CLIENT_ID`, `CRITIQS_GITHUB_CLIENT_SECRET`, `CRITIQS_GITHUB_APP_SLUG` | The operator's GitHub App, all three or none: its client ID and a client secret, and its public name as in `https://github.com/apps/<slug>`. Its callback URL is `<deployment site>/trackers/github/callback`, with **Expire user authorization tokens** left on. Repository permissions: Issues read and write, Contents read-only, Metadata read-only; account permission: Email addresses read-only. Without them, people paste a fine-grained personal access token |
| `CRITIQS_GITHUB_WEBHOOK_SECRET` | The secret of the GitHub App's webhook: in the app's settings, set the webhook URL to `<deployment site>/trackers/github/webhook`, set this secret, and subscribe to **Issues**. Without the app, an organization's or repository's webhook with the same address, secret, and Issues events works too, on a deployment one team runs: whoever holds the secret can change any GitHub ticket's status on the deployment, so on one several teams share, such as Critiqs Cloud, it stays in the operator's app and is never given to a team. Without it, the webhook route refuses every call and status comes from the check when a thread opens |
| `CRITIQS_GITHUB_API_URL`, `CRITIQS_GITHUB_APP_URL` | Tests only: GitHub's API and sign-in addresses, pointed at a local stand-in. Never set them on a real deployment |
| `CRITIQS_JIRA_CLIENT_ID`, `CRITIQS_JIRA_CLIENT_SECRET` | The operator's Atlassian OAuth 2.0 (3LO) app, both or neither: scopes `read:jira-work`, `write:jira-work`, `read:jira-user`, `manage:jira-webhook`, and `read:me`; callback `<deployment site>/trackers/jira/callback`; shared, so its webhooks reach people other than its owner. The client secret also checks the webhooks people's sign-ins register, sent to `<deployment site>/trackers/jira/webhook`. Without them, Jira is omitted from `/critiqs/config` (pasted Jira API tokens are disabled); see [tickets](tickets.md#jira-cloud) |
| `CRITIQS_JIRA_API_URL`, `CRITIQS_JIRA_AUTH_URL`, `CRITIQS_JIRA_SITES_URL` | Tests only: Atlassian's API gateway, sign-in, and Jira sites' addresses, pointed at a local stand-in. Never set them on a real deployment |

## Shareable links

Links identify the thread or reply, rather than packing app state or
credentials. Preserve the app's existing URL parameters and routing. After sign-in,
open the requested message and use stored context to restore its view.

**Proposed, built in the pilot:** a link copied in the prototype is the
thread's saved page on the current prototype's origin, with one added
parameter: `?critiqs=<thread>` or `?critiqs=<thread>.<message>`. Email links
use the project's review address instead (see
[mentions and notifications](#mentions-and-notifications)). The component
removes the parameter after opening the message; a reviewer who isn't signed
in signs in first.

If an old route disappears, route mapping or a link through the app's root must
keep the thread reachable. A true short-link service and runnable historical
versions are optional later work.

## Open choices

The pilot implements a proposal for each of these; each still needs agreement:

- **Capture method:** DOM rendering, cropped to the visible view (above).
- **Default scope:** record-specific when the element belongs to a record, so
  feedback is never shown on another record. The composer offers "This record"
  and "All records".
- **Unread:** edits, reactions, and status changes do not make a thread unread.
- **Element IDs:** `data-critiqs-id` and `data-critiqs-record`. A selection uses the
  nearest element with a purpose ID.
- **Toolbar:** draggable sideways and collapsible. It moves to the top when it
  would cover the target. `C` toggles Comment mode; `V` returns to Browse mode,
  cancelling reattachment and keeping a new comment's text for `C`; Escape
  closes what is innermost. Ctrl or Cmd + Shift + `\` toggles only the side
  panel while keeping the floating toolbar's visibility state. Ctrl or Cmd with
  `\` (without Shift) hides or shows all of Critiqs (toolbar and side panel),
  even while typing; hidden, Critiqs stays mounted but
  handles no page input, takes no focus, and marks nothing read, and the hidden
  state isn't kept across reloads. The account menu lists these shortcuts.
- **Storage limits:** images up to 10 MB, 500 messages per thread, and 200
  threads per export.

Agreed since the pilot: Critiqs Cloud's plans and their limits
([Free, Plus, and Pro](#free-plus-and-pro)).

Still open: how long deleted data is kept and whether it can be restored, who
may delete individual replies, supported routers, which provider and model Critiqs-managed
AI uses, and sidebar details against the Figma reference.

## Rename and deployment compatibility

The unreleased package now uses Critiqs throughout: `critiqs-react`, `<Critiqs />`,
the `critiqs` command, `CRITIQS_*` settings, and `/critiqs/config` and
`/critiqs/health`. The rename introduced protocol 3; protocol 4 additionally supports authenticated
R2 uploads and opaque capture IDs. Deploy the current matching interface. Deploy
matching backend functions and set the renamed environment variables before
using the new component with an existing deployment. Browser sessions, project
setup storage, and share links use the new `critiqs` names too, so reviewers
sign in again and developers configure the project's ID in their host app.
Existing pilot data is test data and is not migrated.

## Versioning and compatibility

**Agreed:** applications using an older Critiqs version keep working. Follow
these rules for any change to the package's public interface, the backend's
interface, or a release. Three versions are distinct:

- **Package version:** `critiqs-react`'s npm version. Its public interface is
  the component and its properties, exported types, `critiqs-react/server`,
  the `critiqs` command and MCP tools, and `CRITIQS_*` settings.
- **Backend protocol:** the number a backend reports at `/critiqs/config`,
  currently 5 (`BACKEND_PROTOCOL`). Protocol 5 adds tags, groups, search, and
  AI settings and keeps every protocol 4 call and argument; sign-in is
  unchanged, so the component accepts a protocol 4 sign-in service
  (`SIGN_IN_PROTOCOL`).
- **Prototype version:** the host app's build recorded with each message
  (see the [glossary](glossary.md)), unrelated to both.

**Agreed:** package versions follow standard [Semantic Versioning](https://semver.org/).
A stable version is MAJOR.MINOR.PATCH:

- **Patch** (1.4.2 to 1.4.3): backward-compatible fixes only.
- **Minor** (1.4.3 to 1.5.0): backward-compatible additions, such as a new
  optional property or command, or deprecating something without removing it.
  The patch number resets to 0.
- **Major** (1.5.0 to 2.0.0): any incompatible public change, such as removing
  or renaming a property, command, or setting, making an optional property
  required, or changing behavior host apps rely on. Minor and patch reset to 0.

npm's `^1.4.2` accepts any later 1.x release, including 1.5.0
([npm semantic versioning](https://docs.npmjs.com/about-semantic-versioning/)),
so a minor or patch release must never contain a breaking change. A launch may
have its own marketing name, but the name never decides the version: a
compatible fixes-only release is a patch, compatible features are a minor
release, and any incompatible public change is a major release.

**Current status:** the Critiqs packages are below 1.0.0 and published publicly
under the MIT license (the owner approved) across npm, RubyGems, and PyPI at
one shared version.
Under Semantic Versioning, 0.x is initial development whose public interface
is not yet promised stable, and `^0.1.0` accepts only 0.1.x. That describes
the version number, not Critiqs's obligation: host apps already using Critiqs
keep working, and neither 0.x nor being unpublished permits breaking them. A
breaking change needs owner approval and explicit migration and coordination
with those apps, even before publication or 1.0.0. The rename above was a
pilot-specific exception, because its data was test data. When to publish,
and when to release 1.0.0, are the owner's decisions.

**Agreed:** older clients and backends. Publishing a release changes no
installed package; each app keeps its version until its developers upgrade. A
backend changes for every app using it when deployed: Critiqs Cloud serves all
prototypes, and copies of one prototype (local, preview, deployed) on different
package versions can share a self-hosted backend.

- A backend deployment keeps serving every supported older package version.
  Add to the backend interface rather than changing what those clients call.
- A new major package version does not by itself allow removing the backend
  interface older versions use. When an incompatible change is required, serve
  a versioned interface alongside the older supported one, and publish
  migration instructions for host developers.
- Support is not promised forever. When an older interface may be removed
  is not agreed yet: a support window and deprecation rules are proposed
  below for the owner to decide.
- Stored feedback survives upgrades through compatible migrations, as the
  SQLite store already migrates forward on start.

**Built:** the component refuses a backend whose protocol is below its own
(`config.protocol >= BACKEND_PROTOCOL`). That proves only that a backend is new
enough for the component, not that a newer backend still serves older ones.

**Built:** every pull request declares its release type in a release note,
and a generated release pull request calculates the version and changelog
from those notes ([releasing](releasing.md)). CI checks each note's form; reviewers
check that its type matches the change.

**Agreed, built in the pilot:** the support window is 6 months before 1.0
(12 months at 1.0), set in `SUPPORT_MONTHS` in `scripts/support-window.ts`
so that the window and the check below change together.

- **Release lines.** A line is every release with the same MAJOR.MINOR
  (0.3, 1.4). Before 1.0.0 a minor release may break, so 0.x lines are lines
  too. Every Critiqs package follows the same rule; they share one version.
- **Which versions are supported.** The newest line is always supported. An
  older line stays supported for 6 months before 1.0 (12 months at 1.0) after
  the first stable release of
  the line that replaced it. Within a supported line, the newest patch release
  is the supported one: a patch is a compatible fix, so developers on an older
  patch upgrade within the line without changing their code. Prereleases
  (any version with a `-`, such as the name reservations on npm) and withdrawn
  versions (deprecated on npm, yanked on RubyGems or PyPI) are never
  supported.
- **What support means.** Critiqs Cloud and every backend released while a
  version is supported serve it: its sign-in, its calls and arguments, and the
  data it reads. The self-hosted server and team-owned Convex deployments are
  upgraded by their owners, so the promise there is that upgrading the server
  or deployment never breaks a supported package version still pointed at it.
- **Deprecating an interface.** A release that stops using part of the
  backend interface says so in its release note. The backend keeps serving
  that part until every package version that uses it has left the window;
  only then may a release remove it, with a release note naming the versions
  it no longer serves. Until then, an incompatible change is added beside the
  older interface, as above. A backend never reports a lower protocol than
  before.
- **Withdrawing a broken version.** Deprecate or yank it (see
  [releasing](releasing.md#publishing)) and release a fix; a withdrawn version
  leaves the window at once, and the line's previous release becomes its
  supported one.

**Built:** a check of every supported published version against the current
backends. `bun scripts/check-older-packages.ts` reads each released package's
versions from npm, RubyGems, and PyPI, applies the support window, installs
each supported version from its registry into a small app, and drives it in
Chrome against a fresh local Convex deployment of `packages/backend` and the
self-hosted server from `packages/server`: sign in with a development code,
create a project, comment with a capture, reply, then reload and read the
thread, the reply, and the capture back. `critiqs-react` has its own client;
every other package ships the `critiqs` element at the same version, so
`critiqs@<version>` stands for them. A supported version that can't be
installed fails the check. `--current` runs the same flows with the
workspace's packed packages, which proves each flow works before a release
needs it. The check knows what was released from each package's
`CHANGELOG.md`, which the release workflow writes: when a registry doesn't
list a version recorded there (a 404, or only prereleases), it fails and
says which, instead of passing with nothing to test. It passes with nothing
to test only when the support window really leaves nothing: no package was
released yet, or every released version was withdrawn. It also fails,
naming the mistake, when the release group in `.changeset/config.json` lists
a name that matches no package, or leaves out a package that would be
published, since either would leave packages untested. It drives that main
flow only, not every call a supported version may make; the backend contract
tests cover the rest of the interface, against today's clients. The
[Older packages workflow](../.github/workflows/older-packages.yml) runs it on
pull requests and pushes that change backend code, daily, and on demand; it
needs the registries, so it isn't a required check.

## Remaining before release

The pilot's data is test data and is not migrated.

1. **Contracts.** Built: permanent reviewer IDs and display names, Critiqs's own
   client types in place of Convex's generated types, and the client transport
   interface.
2. **Shared server logic.** Built for feedback: those rules run in
   `@critiqs/server`, and the same contract tests pass on Convex and on a SQLite
   store. Sign-in rules joined them in step 3.
3. **Email sign-in.** Built: email codes through Resend replace WorkOS,
   sessions end 90 days after sign-in, and the sign-in rules are shared.
4. **Thread window, mentions, and notifications.** Built.
5. **Critiqs Cloud.** Built: plans and limits, and Critiqs Cloud
   (`https://brazen-snail-591.convex.cloud`) as the component's default
   (`HOSTED_BACKEND_URL`); organizations, the Free,
   Plus, and Pro plans, per-token Critiqs AI credits, and billing through
   Autumn ([Plans and limits](#plans-and-limits)). Live billing also needs
   Stripe connected in Autumn, with the live Autumn keys set on the
   deployment. Remaining, each after owner approval: deploy the
   current backend there (it still runs an earlier one), with
   `CRITIQS_PLANS=enabled`, Resend's key, and a verified sending domain; then
   publish the packages with the manual Publish workflow
   ([releasing](releasing.md#publishing)). The owner approved public
   publication under the MIT license, and the name was unused on npm when
   checked. The release candidate builds ES modules and declarations, includes
   the Node `critiqs` CLI, and is checked as a packed tarball, with isolated
   React 18 and 19 consumers, and Vite and Next.js builds in CI. Private
   workspace code is bundled, so those packages do not need separate
   publication. Long lists are paginated.
6. **Setup tooling.** Built: `critiqs init` for Critiqs Cloud and team-owned
   Convex, `critiqs doctor`, the MCP server, and agent instructions. Deploying to
   a real Convex Cloud deployment with a deploy key is untested; the same
   deploy was tested against a local Convex backend.

Before release, verify real email-code sign-in, site consent, refresh rotation,
and sign-out on an HTTPS prototype, then repeat the two-reviewer pilot against
Critiqs Cloud. Local tests do not establish this.

After Critiqs Cloud, built: embedded SQLite (`critiqs-react/server`), with the
HTTP transport, captures in the database file, Critiqs's email-code sign-in or
the host app's own, migrations, and backup guidance. `examples/self-host` runs
the pilot this way.

## Technical references

[Resend email API](https://resend.com/docs/api-reference/emails/send-email),
[Bun](https://bun.sh/docs),
[Resend domains](https://resend.com/docs/dashboard/domains/introduction),
[Convex transactions](https://docs.convex.dev/database/advanced/occ),
[Convex scheduled functions](https://docs.convex.dev/scheduling/scheduled-functions),
[Convex self-hosting](https://docs.convex.dev/self-hosting),
[SQLite write-ahead logging](https://www.sqlite.org/wal.html),
[SQLite on Vercel](https://vercel.com/kb/guide/is-sqlite-supported-in-vercel),
[OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html),
[Convex file storage](https://docs.convex.dev/file-storage/overview),
[React IDs](https://react.dev/reference/react/useId),
[DOM capture limits](https://html2canvas.hertzen.com/documentation),
[modern-screenshot](https://github.com/qq15725/modern-screenshot),
[Convex custom JWT](https://docs.convex.dev/auth/advanced/custom-jwt),
and [browser screen capture](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia).
