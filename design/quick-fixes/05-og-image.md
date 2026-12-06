# 05. Share / OG image (`site/og.png`)

## Summary

Replace `site/og.png` (`1200x630`) with a dedicated share card built from the standalone HTML/CSS prototype in `design/og-prototype/`. The new card displays the Critiqs pin-dot mark and "Critiqs" wordmark in Geist, the headline "Comment on your live build. Hand threads straight to your coding agent." (Geist 600, 42px, four lines broken at sentence boundaries), and a full, uncropped product frame with no overlapping hint bar.

Replacing `site/og.png` in production is a later Dev step after Noah signs off on the prototype and brand color call. Do not deploy or overwrite `site/og.png` on `main` from this branch.

## Problems with current `site/og.png`

Current `site/og.png` is captured by `site-src/record.mjs` (lines 260 to 279) by hiding the landing header and screenshotting the top of `site/index.html`:

1. **No brand identity.** Hiding `<header>` removes the pin-dot mark and the "Critiqs" wordmark, so shared links in Slack, X, and iMessage show no product name.
2. **Cropped comment window.** The bottom of the 630 px frame cuts right through Priya's open comment window mid-sentence.
3. **Hint bar covers the breadcrumb.** Inside `site/media/collab.jpg`, the dark `"Comment mode: select an element · V to leave"` bar overlaps `"Customers / Harbor Logistics"`.

## Source of truth (on this branch)

- `design/og-prototype/og.html` (standalone `1200x630` layout markup)
- `design/og-prototype/og.css` (landing tokens, Geist typography, full uncropped product UI)
- `design/og-prototype/render.mjs` (Playwright renderer producing `1x` and `2x` PNGs)
- `design/og-prototype/og.png` (rendered `1200x630` PNG)
- `design/og-prototype/og@2x.png` (rendered `2400x1260` PNG)
- `design/og-prototype/README.md` (exact re-render instructions)

## Files to change (later production swap PR)

- `site/og.png` (replace with rendered `1200x630` PNG from `design/og-prototype/og.png`)
- `site-src/record.mjs` (update the `og` task, lines 260 to 279, to render from `design/og-prototype/og.html` instead of hiding the landing header, or point `site-src/README.md` at `design/og-prototype/render.mjs`)
- `site/index.html` (verify `og:image:alt` on line 21 matches the new frame's content; `og:image`, `og:image:width`, `og:image:height`, and `twitter:image` already point to `https://critiqs.app/og.png` at `1200x630`)

`site-src/build-pages.mjs` already emits `https://critiqs.app/og.png` for all docs and blog pages, so swapping `site/og.png` updates every page across the site automatically.

## Exact change (when Dev swaps production)

1. Re-render if any copy or color variant changed:

```sh
bun design/og-prototype/render.mjs
```

2. Copy the `1x` `1200x630` PNG into `site/og.png`:

```sh
cp design/og-prototype/og.png site/og.png
```

3. Update `site/index.html` line 21 `og:image:alt` if the visible reviewers or copy in the prototype changed.
4. Update `site-src/record.mjs` `og` clip so future `node record.mjs og` runs do not clobber `site/og.png` with the old header-hidden landing screenshot.
5. Add a no-release changeset per `AGENTS.md` (site asset only; no npm package changes).

## Design and brand variants

- **Primary color (black vs blue).** The prototype uses the landing page palette (`#fbfbfa` dot-grid canvas, `#111111` Geist headline, `#0d63f3` pin-dot mark and active Critiqs comment pin). Switching the mark or accents if Noah chooses an all-black primary requires changing only `--accent` in `design/og-prototype/og.css` and re-running `render.mjs`.
- **Logo lockup.** The prototype uses the current header lockup (`24px` pin-dot mark beside `Critiqs` in Geist 600). Once Noah finalizes the wordmark lockup (weight, tracking, or spacing), update `.brand` in `design/og-prototype/og.css` and re-render.
- **No mascot.** Critiqs has no mascot. Keep the card focused on the pin-dot mark, wordmark, pitch headline, and the real product UI.

## Acceptance checks

1. Verify `site/og.png` dimensions are exactly `1200x630` pixels (`sips -g pixelWidth -g pixelHeight site/og.png` or `file site/og.png`).
2. Inspect `site/og.png` visually at full size and at social-card thumbnail size (~400 px wide):
   - Pin-dot mark and "Critiqs" wordmark are legible at thumbnail width.
   - Headline reads exactly "Comment on your live build. Hand threads straight to your coding agent." in Geist, wrapping as "Comment on your / live build. / Hand threads straight / to your coding agent." with no overlap into the product frame.
   - The Acme product frame is completely uncropped: breadcrumb `"Customers / Harbor Logistics"` is fully visible with no hint bar covering it, the pinned comment thread card and reply input fit inside the frame with clear bottom breathing room, and the Comments sidebar is crisp.
   - No mascot appears anywhere in the image.
3. Verify `og:image`, `og:image:width` (`1200`), `og:image:height` (`630`), `og:image:alt`, and `twitter:image` in `site/index.html` and generated docs/blog pages resolve to `/og.png` with HTTP `200`.
4. Test the deployed preview URL in a social-card validator (Open Graph / X Card preview) before merging to `main`.
