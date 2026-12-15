---
"critiqs": patch
"critiqs-react": patch
"critiqs-django": patch
"critiqs-flask": patch
"critiqs-rails": patch
---

Fix Mockup mode's side panel covering page content on desktop viewports. Opening the Mockup side panel now pushes both the Mockup canvas and the underlying host page beside the panel on wide desktop viewports (`>= 1024px` with at least `640px` remaining, matching the regular side panel), tracks `SidebarResizer` drags 1:1, falls back to overlay on narrow viewports or when `sidebarLayout="overlay"`, strips Critiqs's viewport-push styles from frozen page copies to avoid double offsets, and cleans up offsets across panel toggles and mode switches.
