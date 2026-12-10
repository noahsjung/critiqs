---
"critiqs": minor
"critiqs-react": minor
"critiqs-vue": minor
"critiqs-svelte": minor
"critiqs-solid": minor
"critiqs-rails": minor
"critiqs-django": minor
"critiqs-flask": minor
---

Opening the Critiqs side panel on wide desktop viewports (`>= 1024px` with at least `640px` left for the host page) now smoothly shifts the host page aside (`padding-right` and `box-sizing: border-box` on `<html>`, synchronized with a 180ms `ease-out` sidebar slide that honors `prefers-reduced-motion: reduce` and disables transition while dragging `SidebarResizer`), automatically falling back to an overlay on narrower screens. Critiqs exposes `--critiqs-sidebar-width` (`<width>px` when pushing, `0px` otherwise) and `data-critiqs-sidebar-open` on `<html>` for fixed host headers, adds the optional `sidebarLayout="push" | "overlay"` prop (`sidebar-layout` on `<critiqs-app>`, `data-sidebar-layout` on the script tag) to opt out of shifting, and crops automatic captures to the host content width so screenshots have no blank right-hand strip while keeping marker coordinates aligned.
