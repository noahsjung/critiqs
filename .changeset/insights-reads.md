---
"critiqs": patch
"critiqs-react": patch
"critiqs-django": patch
"critiqs-flask": patch
"critiqs-rails": patch
---

The backend serves the website's insights page in pages: `threads:list` takes `order: "newest"` to list a project's comments newest created first, so a reply or a new comment while someone pages never skips or repeats one (Convex and the self-hosted server's SQLite alike, and the self-hosted server's `threads` call accepts it), `mockups:listPage` takes `scope: { all: true }` for every screen's mockups newest created first, so a mockup changed or made while someone pages is never skipped either, and mockups say which comments were added to them (`linkedThreadCount`, and `linkedThreads` on `mockups:get`). `/critiqs/config` reports them as `insights`. Every earlier call and argument works as before, and the panel is unchanged.
