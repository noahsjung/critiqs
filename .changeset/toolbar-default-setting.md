---
"critiqs": minor
"critiqs-react": minor
"critiqs-django": minor
"critiqs-flask": minor
"critiqs-rails": minor
---

Add a two-layer default startup setting for the floating Critiqs toolbar:

- **Project-wide default (owners/admins):** Choose **Remember last state** (default), **Always open**, or **Always closed** in Project Settings (the in-app Project panel, Project setup, and `apps/web` Project setup). Persisted with full parity across Convex, SQLite (migration 29), and Postgres (migration 5), advertised via `toolbarDefault: true` in `/critiqs/config` so older backends degrade safely, exposed without auth leaks for public (`anyone`) projects and review links, and cached per project in `localStorage` for zero-flicker repeat loads.
- **Personal override (every reviewer, signed in or signed out):** Choose **Follow project default (<active default>)**, **Remember my last state**, **Always start open**, or **Always start closed** from the toolbar menu, stored per project in `localStorage`.
- **Precedence & keyboard polish:** Shared comment deep links (`?critiqs=<threadId>` / `openThread`) always open the side panel and expand the toolbar; pressing `C` or `M` while collapsed auto-expands the toolbar; fixed `"open"` / `"collapsed"` rules keep in-session collapse/expand working without silently overriding the rule on reload.
