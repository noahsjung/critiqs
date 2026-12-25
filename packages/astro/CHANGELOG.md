# critiqs-astro

## 0.8.1

### Patch Changes

- 083e737: Reduce widget rendering overhead and gate framework bundle loading:
  
  - Build a single `data-critiqs-id` index per page-layer measurement pass, keep `PageLink` state identity stable across unrelated DOM mutations while preserving activity notifications for thumbnail settling and re-drawing whenever anchor or trigger DOM nodes are replaced, and narrow `App` thread memo dependencies.
  - Keep stable page-array and flattened summary references across unrelated UI re-renders in Convex pagination queries.
  - Pause pin `requestAnimationFrame` polling while Critiqs is hidden (re-measuring immediately on show) and cache element and clipping-ancestor measurements within each frame.
  - Switch sidebar thread grouping and message reaction aggregation to linear-time passes.
  - Skip dynamically importing `critiqs` in `critiqs-solid`, `critiqs-angular`, and `critiqs-astro` when `requireProjectId` is enabled without a project ID.
- Updated dependencies [d12310e]
- Updated dependencies [540d8cb]
- Updated dependencies [083e737]
- Updated dependencies [8bb2b19]
- Updated dependencies [966a513]
- Updated dependencies [c122787]
- Updated dependencies [a590b43]
- Updated dependencies [fbaab09]
- Updated dependencies [34df762]
- Updated dependencies [6efef4e]
- Updated dependencies [8d06e66]
- Updated dependencies [1171f12]
- Updated dependencies [51afc3c]
- Updated dependencies [b1af100]
- Updated dependencies [6361de3]
  - critiqs@0.8.1

## 0.8.0

### Patch Changes

- Updated dependencies [05caec5]
- Updated dependencies [16b16e5]
- Updated dependencies [8be9902]
- Updated dependencies [2e5f71b]
- Updated dependencies [e4551da]
  - critiqs@0.8.0

## 0.7.0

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

- 4a0684f: Astro sites get Critiqs on every page from one line in `astro.config` (`integrations: [critiqs()]` from the new `critiqs-astro` package), reading the project ID from `PUBLIC_CRITIQS_PROJECT_ID` or the config, staying open across `<ClientRouter />` navigations, naming each thread's page by its route (`items/:id`) and opening it again from a thread (`router: false` turns this off; your own `restoreContext` can fall back to `restoreRoute` from `critiqs-astro/client`); setup can add it to `astro.config`.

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
