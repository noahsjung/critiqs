# Projects on the website

The signed-in person's Projects page at `/projects` (`/workspace` still opens it): **Add** opens a dialog that
opens a prototype's review page (`/r/<key>`), and their projects show as rows or tiles with open and unread
comments and last activity.

## Sub-features

- `sign-in`: signed out, "Projects" asks to sign in, with "New to Critiqs? Get started" linking `/start`.
- `paste`: **Add**, then "Prototype link" and **Add and review** in the "Add a project" dialog, find the link's
  project (or make one, asking which organization for someone in several; the button then reads **Create and
  review**) and open its newest active review link, or a new one, at the pasted path.
- `elsewhere`: a local or non-https address, a deployment without live review links, or a member's project
  says why in one line, with Get the extension, Install Critiqs (`/setup/<id>`) and Open prototype.
- `projects`: each row (or tile) shows a thumbnail (the saved picture from the review page, `thumbnail.url` read with the sign-in; the name's first letter before one exists), name, host, "3 open · 1 unread"
  (or "No open comments"), and last activity ("No comments yet" alone before the first comment). The row
  opens the review on the default (primary) site, as does **Open review** (`Open review of <project>`); its
  chevron (`Choose a site for <project>`) lists "Open on <site>" for each site, the default marked. **More**
  (`More actions for <project>`) holds the rest: Copy review link and Manage sites for owners, and Open site
  outside Critiqs (the default site's address, in a new tab). Search, an organization filter for someone in
  several, and **Rows** / **Tiles** (icons), remembered in the browser.

## How to get to it (user POV)

`/projects`, or **Projects** in the website's top bar once signed in.

## Driving it with walk.sh

`walk.sh --feature workspace`:

1. **workspace-sign-in**: open `/workspace` (the old address), sign in a new person, wait for "No projects yet".
2. **workspace-paste-opens-review**: press **Add**, paste `https://example.com/` into the dialog, press **Add and
   review**, wait for the address to become `/r/<key>` and the review page to show `example.com`. The evidence
   records `/r/<key>`, never the key.
3. **workspace-project-row**: at `/projects`, the new project's row shows `example`, `example.com` and "No
   comments yet" and an **Open review** button; where the row has a site chevron, its menu lists "Open on"
   each site. Its More menu offers Copy review link, Manage sites and Open site outside Critiqs, and no
   sites.

## Gotchas

- Step 2 needs live review links: the backend's `CRITIQS_WEB_URL`, `CRITIQS_REVIEW_PROXY_URL`
  (`http://review.localhost:<port>` locally) and `CRITIQS_PROXY_SECRET`, and `apps/review-proxy` serving that
  port. `stack.sh up` doesn't set these yet, so on its instances the dialog says "Review links aren't set up on
  this deployment." and the step fails.
- Each run signs in a new person, so the page starts empty and the paste always creates the project.
- Counts and last activity need a backend that reports `workspace` in `/critiqs/config`; an older one lists
  only the person's own projects, without them.
- The empty state has its own **Add** beside the heading's; either opens the same dialog.
