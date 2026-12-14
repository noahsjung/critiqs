---
"critiqs": minor
"critiqs-react": minor
"critiqs-django": minor
"critiqs-flask": minor
"critiqs-rails": minor
---

Calm the sidebar's hidden-thread rows and improve live re-attachment for portaled overlays:

- Rename the sidebar's "Other views on this screen" section to **Hidden on this page** with compact muted metadata instead of amber warning rows, keeping full status details inside the open thread card.
- Add an unambiguous portal fallback in `@critiqs/core` so comments inside portaled dialogs, menus, listboxes, and popovers re-attach when toasts or sibling portals shift DOM indices under `<body>`, fix `visibleRect` clipping for `position: fixed` targets, and auto-snap open docked thread windows onto newly visible pins.
- Passively capture optional `anchor.trigger` clues for comments left inside ephemeral surfaces, render subtle dashed trigger hint pins when closed, and add hybrid safe auto-open for verified closed non-destructive ARIA/HTML triggers with a 1-click **Open \<Trigger\>** / **Go to /path** fallback otherwise. Backends report `anchorTrigger: true` in `/critiqs/config`; clients omit `anchor.trigger` when talking to older backends.
