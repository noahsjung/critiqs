# Projects on the website

The signed-in person's Projects page at `/projects` (`/workspace` still opens it): **Add** opens a dialog that
makes or finds a prototype's project and opens its setup page (`/setup/<id>`), and their projects show as rows
or tiles with open and unread comments and last activity, each opening its site live.

## Sub-features

- `sign-in`: signed out, "Projects" asks to sign in, with "New to Critiqs? Get started" linking `/start`.
- `add`: **Add**, then "Prototype link" and **Add project** in the "Add a project" dialog, find the link's
  project (or make one, asking which organization for someone in several; the button then reads **Create
  project**) and open its setup page. No review link is made.
- `projects`: each row (or tile) shows a thumbnail (the saved picture, `thumbnail.url` read with the sign-in; the name's first letter before one exists), name, host, "3 open · 1 unread"
  (or "No open comments"), and last activity ("No comments yet" alone before the first comment). The row
  opens the default (primary) site live in a new tab, as does **Open site** (`Open <project>'s site`); its
  chevron (`Choose a site for <project>`) lists "Open <site>" for each site, the default marked. Where Critiqs
  isn't installed on the site and the extension isn't known to be there, a "Comment on <host>" dialog offers
  Install on the site (owners), Get the extension and Open site anyway. **More** (`More actions for
  <project>`) holds, for owners, Manage sites (where the backend has live review links) and Change thumbnail… (where it keeps custom thumbnails). Search, an organization filter for someone in several, and
  **Rows** / **Tiles** (icons), remembered in the browser.

## How to get to it (user POV)

`/projects`, or **Projects** in the website's top bar once signed in.

## Driving it with walk.sh

`walk.sh --feature workspace`:

1. **workspace-sign-in**: open `/workspace` (the old address), sign in a new person, wait for "No projects yet".
2. **workspace-add-opens-setup**: press **Add**, paste `https://example.com/` into the dialog, press **Add
   project**, wait for the address to become `/setup/<id>`.
3. **workspace-project-row**: at `/projects`, the new project's row shows `example`, `example.com` and "No
   comments yet", and an **Open site** link to `https://example.com/` in a new tab with no referrer. Clicking
   it opens "Comment on example.com" (Critiqs isn't installed there) with Install on the site, Get the extension
   and Open site anyway. Its More menu offers Manage sites, Change thumbnail…, or both, as the backend allows; nothing else.

## Gotchas

- Opening a site never makes a review link, so this walk needs no review proxy.
- Each run signs in a new person, so the page starts empty and Add always creates the project.
- Counts and last activity need a backend that reports `workspace` in `/critiqs/config`; an older one lists
  only the person's own projects, without them.
- The empty state has its own **Add** beside the heading's; either opens the same dialog.
- The setup dialog shows because the website can't yet tell whether the browser has the extension
  (`useExtensionPresence` says `unknown`); once it can, a browser with the extension opens the site at once.
