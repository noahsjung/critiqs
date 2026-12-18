---
"critiqs": minor
"critiqs-react": minor
"critiqs-django": minor
"critiqs-flask": minor
"critiqs-rails": minor
---

Add a two-layer default startup visibility setting for Critiqs (controlling whether Critiqs starts visible or completely hidden with nothing shown on screen, matching `Cmd/Ctrl + \`):

- **Project-wide default (owners/admins):** Choose **Remember last state** (default), **Always visible**, or **Always hidden** in Project Settings (the in-app Project panel, Project setup, and `apps/web` Project setup). Persisted with full parity across Convex, SQLite (migration 29), and Postgres (migration 5), advertised via `startupVisibility: true` in `/critiqs/config` so older backends degrade safely, exposed without auth leaks for public (`anyone`) projects and review links, and cached per project in `localStorage` so starting hidden paints with zero flash.
- **Personal override (every reviewer, signed in or signed out):** Choose **Follow project default (<active default>)**, **Remember my last state**, **Always start visible**, or **Always start hidden** from the toolbar menu, stored per project (or per hashed review-link scope) in `localStorage`.
- **Precedence & keyboard behavior:** Shared comment deep links (`?critiqs=<threadId>` / `openThread`) always reveal Critiqs and open the side panel for the session; pressing `Cmd/Ctrl + \` toggles visibility in-session without silently overriding fixed `"visible"` / `"hidden"` rules on reload (and persists per project under `"remember"`); single-key shortcuts (`C`, `M`, etc.) stay disabled while hidden; the floating toolbar's collapsed pill state (`critiqs:toolbar-collapsed`) remains completely independent.
