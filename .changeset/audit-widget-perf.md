---
"critiqs": patch
"critiqs-react": patch
"critiqs-solid": patch
"critiqs-angular": patch
"critiqs-astro": patch
"critiqs-django": patch
"critiqs-flask": patch
"critiqs-rails": patch
---

Reduce widget rendering overhead and gate framework bundle loading:

- Build a single `data-critiqs-id` index per page-layer measurement pass, keep `PageLink` state identity stable across unrelated DOM mutations while preserving activity notifications for thumbnail settling and re-drawing whenever anchor or trigger DOM nodes are replaced, and narrow `App` thread memo dependencies.
- Keep stable page-array and flattened summary references across unrelated UI re-renders in Convex pagination queries.
- Pause pin `requestAnimationFrame` polling while Critiqs is hidden (re-measuring immediately on show) and cache element and clipping-ancestor measurements within each frame.
- Switch sidebar thread grouping and message reaction aggregation to linear-time passes.
- Skip dynamically importing `critiqs` in `critiqs-solid`, `critiqs-angular`, and `critiqs-astro` when `requireProjectId` is enabled without a project ID.
