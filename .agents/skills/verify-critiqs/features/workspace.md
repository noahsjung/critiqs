# Workspace on the website

The signed-in person's workspace at `/workspace`: a paste bar that opens a prototype's review page
(`/r/<key>`), and their projects as rows with open and unread comments and last activity.

## Sub-features

- `sign-in`: signed out, "Your workspace" asks to sign in, with "New to Critiqs? Get started" linking `/start`.
- `paste`: "Prototype link" and **Review** find the link's project (or make one, asking which organization
  for someone in several) and open its newest active review link, or a new one, at the pasted path.
- `elsewhere`: a local or non-https address, a deployment without live review links, or a member's project
  says why in one line, with Get the extension, Install Critiqs (`/setup/<id>`) and Open prototype.
- `projects`: rows of name, host, "3 open · 1 unread" (or "No open comments"), and last activity ("No comments
  yet" alone before the first comment); owners get
  Open review, Copy link and Manage. Search, and an organization filter for someone in several.

## How to get to it (user POV)

`/workspace`, or **Workspace** in the website's top bar once signed in.

## Driving it with walk.sh

`walk.sh --feature workspace`:

1. **workspace-sign-in**: open `/workspace`, sign in a new person, wait for "No projects yet".
2. **workspace-paste-opens-review**: paste `https://example.com/`, press **Review**, wait for the address to
   become `/r/<key>` and the review page to show `example.com`. The evidence records `/r/<key>`, never the key.
3. **workspace-project-row**: back at `/workspace`, the new project's row shows `example`, `example.com`, "No
   comments yet" and **Open review**.

## Gotchas

- Step 2 needs live review links: the backend's `CRITIQS_WEB_URL`, `CRITIQS_REVIEW_PROXY_URL`
  (`http://review.localhost:<port>` locally) and `CRITIQS_PROXY_SECRET`, and `apps/review-proxy` serving that
  port. `stack.sh up` doesn't set these yet, so on its instances the page says "Review links aren't set up on
  this deployment." and the step fails.
- Each run signs in a new person, so the workspace starts empty and the paste always creates the project.
- Counts and last activity need a backend that reports `workspace` in `/critiqs/config`; an older one lists
  only the person's own projects, without them.
