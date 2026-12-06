# 03. Collapsed toolbar logo

## Summary

Replace the generic speech-bubble `LogoIcon` in the collapsed widget toolbar with the Critiqs pin-dot mark from `site/favicon.svg`, reusing its exact `24x24` geometry. This change updates the icon mark only; a wordmark lockup is out of scope while Noah decides on the lockup treatment.

## Files to change

- `packages/react/src/ui/icons.tsx` (lines 46 to 48)
- `packages/react/src/styles.ts` (only if Variant B below is chosen)

## Current state and toolbar surface

In `packages/react/src/ui/Toolbar.tsx` (lines 152 to 161), the collapsed toolbar renders `<LogoIcon />` inside `<div className="toolbar collapsed"><button className="icon-btn">`.

In `packages/react/src/styles.ts` (lines 81 to 85), the toolbar is already dark:

- `.toolbar` background: `#1f2023`
- `.toolbar .icon-btn` resting icon color: `#c7c9cf` (`9.84:1` on `#1f2023`)
- `.toolbar .icon-btn:hover` background `#34363b`, icon color `#ffffff` (`12.09:1` on `#34363b`)

No light-background toolbar exists today.

## Exact change

Source geometry in `site/favicon.svg`:

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <path d="M12 2a10 10 0 1 1 0 20H4a2 2 0 0 1-2-2v-8A10 10 0 0 1 12 2Z" fill="#0d63f3"/>
  <circle cx="12" cy="12" r="3.5" fill="#fff"/>
</svg>
```

### Recommended implementation: Variant A (monochrome `currentColor` with `evenodd` dot cutout)

Replace `LogoIcon` in `packages/react/src/ui/icons.tsx` (lines 46 to 48) with the exact outer pin path and the exact `cx=12 cy=12 r=3.5` circle expressed as an inner subpath with `fillRule="evenodd"`:

```tsx
export const LogoIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      fill="currentColor"
      fillRule="evenodd"
      clipRule="evenodd"
      d="M12 2a10 10 0 1 1 0 20H4a2 2 0 0 1-2-2v-8A10 10 0 0 1 12 2Zm3.5 10a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z"
    />
  </svg>
);
```

Why Variant A is recommended:

- Uses the exact pin-dot silhouette and center dot radius (`3.5` in `24x24` viewBox, scaling cleanly to `18x18` inside the `32x32` toolbar button) with no `<mask id="...">` that could collide across multiple shadow roots.
- Matches the monochrome icon language of the rest of the toolbar (`CursorIcon`, `CommentIcon`, `MockupIcon`, `SidebarIcon`) and the `.vs-label` marks on `site/index.html`.
- Passes WCAG 1.4.11 (`3.0:1`) by a wide margin on the existing dark toolbar: `9.84:1` resting (`#c7c9cf` on `#1f2023`) and `12.09:1` on hover (`#ffffff` on `#34363b`).
- Works automatically on any future light toolbar (`#ffffff` surface with dark `currentColor`) and works unchanged whether Noah picks black or blue as the brand primary.

## Color and lockup variants

### Variant B (brand-blue mark from `site/favicon.svg`)

If Noah chooses to show the mark in Critiqs blue even inside the dark toolbar:

```tsx
export const LogoIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M12 2a10 10 0 1 1 0 20H4a2 2 0 0 1-2-2v-8A10 10 0 0 1 12 2Z" fill="var(--accent)" />
    <circle cx="12" cy="12" r="3.5" fill="#fff" />
  </svg>
);
```

Dark-toolbar contrast note for Variant B:

- Resting `#0d63f3` on `#1f2023` is `3.18:1` (passes `3.0:1` non-text), and the inner `#ffffff` dot on `#0d63f3` is `5.13:1`.
- Hover `#0d63f3` on `#34363b` drops to `2.36:1` (fails `3.0:1`). If Variant B is picked, brighten the mark fill on hover (for example `#3b82f6` on `#34363b` is `3.29:1`) or keep a subtle hover ring instead of filling the button with `#34363b`.
- On a future light toolbar (`#ffffff`), Variant B is `5.13:1` and needs no hover override.

### Wordmark lockup (out of scope)

The collapsed toolbar is a single `32x32` button inside a `40x40` pill (`padding: 4px`). Showing a "Critiqs" wordmark lockup here does not fit the collapsed state and waits on Noah's lockup decision. Keep this fix mark-only.

### Light toolbar / theme follow-up

Because `.toolbar` is dark (`#1f2023`) today, Variant A already handles both the current dark toolbar and any future light theme. If a light toolbar theme is added alongside dark mode later, verify that `.toolbar .icon-btn` sets a dark `currentColor` (`>= 3.0:1` on the light toolbar background).

## Acceptance checks

1. Collapse the widget toolbar via the collapse button (`Collapse toolbar`) in Chromium (`verify-critiqs`).
2. Confirm the collapsed button shows the Critiqs pin-dot mark (rounded top-right, sharp bottom-left corner, circular center dot), not the old speech bubble.
3. Inspect at `1x` and `2x` DPR at `18x18` CSS px; confirm edges and the center dot stay sharp with no clipping, including when the unread `.badge` is visible in the top-right corner.
4. Hover and focus the collapsed button; confirm the mark stays legible (`>= 3.0:1`) and the focus outline stays clear.
5. Run `bun run check` and confirm all `packages/react` tests pass. Add a `patch` changeset when implementing.
