# critiqs-solid

## 0.9.0

### Patch Changes

- 083e737: Reduce widget rendering overhead and gate framework bundle loading:
  
  - Build a single `data-critiqs-id` index per page-layer measurement pass, keep `PageLink` state identity stable across unrelated DOM mutations while preserving activity notifications for thumbnail settling and re-drawing whenever anchor or trigger DOM nodes are replaced, and narrow `App` thread memo dependencies.
  - Keep stable page-array and flattened summary references across unrelated UI re-renders in Convex pagination queries.
  - Pause pin `requestAnimationFrame` polling while Critiqs is hidden (re-measuring immediately on show) and cache element and clipping-ancestor measurements within each frame.
  - Switch sidebar thread grouping and message reaction aggregation to linear-time passes.
  - Skip dynamically importing `critiqs` in `critiqs-solid`, `critiqs-angular`, and `critiqs-astro` when `requireProjectId` is enabled without a project ID.
- dec4209: Update bundled runtime and build dependencies (Convex 1.52.0, AI SDK 7.1.16 and providers, Svelte 5.63.0, and TypeScript 7.1.2 for non-Svelte packages while keeping TypeScript 6.x in critiqs-svelte), and prevent Vercel AI Gateway requests from forwarding an ambient `x-vercel-oidc-token` from the Vercel runtime environment alongside an explicit API key.
- Updated dependencies [be48f4a]
- Updated dependencies [d12310e]
- Updated dependencies [540d8cb]
- Updated dependencies [083e737]
- Updated dependencies [1f2ac03]
- Updated dependencies [8bb2b19]
- Updated dependencies [966a513]
- Updated dependencies [e095143]
- Updated dependencies [c122787]
- Updated dependencies [7a417e2]
- Updated dependencies [0f69c57]
- Updated dependencies [5f25de3]
- Updated dependencies [9083d58]
- Updated dependencies [a590b43]
- Updated dependencies [805a89c]
- Updated dependencies [dc7f25c]
- Updated dependencies [dfc090a]
- Updated dependencies [fbaab09]
- Updated dependencies [34df762]
- Updated dependencies [5c544ea]
- Updated dependencies [23e5ecd]
- Updated dependencies [dec4209]
- Updated dependencies [6efef4e]
- Updated dependencies [54c7092]
- Updated dependencies [a47699f]
- Updated dependencies [9d3eb4c]
- Updated dependencies [8d06e66]
- Updated dependencies [a0658ad]
- Updated dependencies [1171f12]
- Updated dependencies [51afc3c]
- Updated dependencies [b1af100]
- Updated dependencies [6361de3]
- Updated dependencies [277e2dd]
  - critiqs@0.9.0

## 0.8.0

### Patch Changes

- Updated dependencies [05caec5]
- Updated dependencies [16b16e5]
- Updated dependencies [8be9902]
- Updated dependencies [2e5f71b]
- Updated dependencies [e4551da]
  - critiqs@0.8.0

## 0.7.0

### Minor Changes

- 7ee1737: Opening the Critiqs side panel on wide desktop viewports (`>= 1024px` with at least `640px` left for the host page) now smoothly shifts the host page aside (`padding-right` and `box-sizing: border-box` on `<html>`, synchronized with a 180ms `ease-out` sidebar slide that honors `prefers-reduced-motion: reduce` and disables transition while dragging `SidebarResizer`), automatically falling back to an overlay on narrower screens. Critiqs exposes `--critiqs-sidebar-width` (`<width>px` when pushing, `0px` otherwise) and `data-critiqs-sidebar-open` on `<html>` for fixed host headers, adds the optional `sidebarLayout="push" | "overlay"` prop (`sidebar-layout` on `<critiqs-app>`, `data-sidebar-layout` on the script tag) to opt out of shifting, and crops automatic captures to the host content width so screenshots have no blank right-hand strip while keeping marker coordinates aligned.

### Patch Changes

- Updated dependencies [0f12c64]
- Updated dependencies [d32b786]
- Updated dependencies [13fdd4f]
- Updated dependencies [5759fda]
- Updated dependencies [1f2442b]
- Updated dependencies [30bb88b]
- Updated dependencies [f01fa41]
- Updated dependencies [6dda53a]
- Updated dependencies [04a40eb]
- Updated dependencies [aa3b63b]
- Updated dependencies [9fbcd82]
- Updated dependencies [ae366cf]
- Updated dependencies [a40193f]
- Updated dependencies [d203c45]
- Updated dependencies [43947a6]
- Updated dependencies [7ee1737]
- Updated dependencies [6fac85a]
- Updated dependencies [1ea5cfd]
- Updated dependencies [4b3f5f5]
  - critiqs@0.7.0

## 0.6.0

### Patch Changes

- Updated dependencies [960515a]
- Updated dependencies [438b079]
- Updated dependencies [7a77878]
- Updated dependencies [11e8970]
- Updated dependencies [f96c138]
- Updated dependencies [9caee07]
- Updated dependencies [648c0bd]
- Updated dependencies [775bec6]
- Updated dependencies [45fe618]
- Updated dependencies [f96c138]
- Updated dependencies [e2cd1c5]
- Updated dependencies [f83e332]
- Updated dependencies [69958e8]
- Updated dependencies [a210358]
- Updated dependencies [3608d4f]
- Updated dependencies [b36f34b]
- Updated dependencies [37e98c5]
- Updated dependencies [19ad154]
- Updated dependencies [86bfc4c]
- Updated dependencies [8f47113]
- Updated dependencies [02e58c3]
- Updated dependencies [f3afe66]
- Updated dependencies [c116711]
- Updated dependencies [949da1f]
- Updated dependencies [86bfc4c]
- Updated dependencies [8b31f5f]
  - critiqs@0.6.0

## 0.5.0

### Patch Changes

- critiqs@0.5.0

## 0.4.0

### Minor Changes

- a030688: Solid and SolidStart apps (Solid 1.9 or 2) can add Critiqs with `<Critiqs />` from `critiqs-solid`, or from `critiqs-solid/router` in apps with Solid Router so threads name routes such as `users/:id` and opening one navigates there, and Critiqs's setup adds it to `src/App.tsx` or SolidStart's `src/app.tsx` with the project ID read from `VITE_CRITIQS_PROJECT_ID`.

### Patch Changes

- Updated dependencies [b4c9908]
- Updated dependencies [b4c9908]
- Updated dependencies [5ac9651]
- Updated dependencies [4a0684f]
- Updated dependencies [75cc0dc]
- Updated dependencies [3363e81]
- Updated dependencies [d1e2f8d]
- Updated dependencies [7d9071c]
- Updated dependencies [412c467]
- Updated dependencies [9aa4d5b]
- Updated dependencies [865af11]
- Updated dependencies [75cc0dc]
- Updated dependencies [7d9071c]
- Updated dependencies [0814566]
- Updated dependencies [12c0616]
- Updated dependencies [d1e2f8d]
- Updated dependencies [b469cef]
- Updated dependencies [2b9f743]
- Updated dependencies [8254f5b]
- Updated dependencies [7a95d90]
- Updated dependencies [957ce10]
- Updated dependencies [639ea04]
- Updated dependencies [213b564]
- Updated dependencies [e0ffbbc]
- Updated dependencies [e0ffbbc]
- Updated dependencies [70461a2]
- Updated dependencies [5c83648]
- Updated dependencies [7d9071c]
- Updated dependencies [7d9071c]
- Updated dependencies [7d9071c]
- Updated dependencies [7c63f5c]
- Updated dependencies [a030688]
- Updated dependencies [d1e2f8d]
- Updated dependencies [31ba122]
- Updated dependencies [da1dd80]
- Updated dependencies [3b5b7e4]
- Updated dependencies [ab5c1f9]
  - critiqs@0.4.0
