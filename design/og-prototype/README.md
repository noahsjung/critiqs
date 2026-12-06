# Critiqs OG image prototype

Standalone HTML and CSS source for the `1200x630` Critiqs share image (`og.png`).

## Files

- `og.html`: `1200x630` card markup with the pin-dot mark (`site/favicon.svg`), "Critiqs" wordmark, headline, and full uncropped Acme and Critiqs comment UI.
- `og.css`: landing page tokens (`site/styles.css`), Geist typography, and WCAG AA contrast values matching `design/quick-fixes/02-widget-contrast.md`.
- `render.mjs`: Playwright script that renders `og.png` (`1200x630`, DPR 1) and `og@2x.png` (`2400x1260`, DPR 2).
- `og.png`: `1200x630` rendered share image.
- `og@2x.png`: `2400x1260` retina render.

## Re-render

From the repository root (requires Bun, Playwright, and Chrome or Playwright Chromium):

```sh
bun design/og-prototype/render.mjs
```

Set `CHROME=/path/to/chrome` if Chrome lives in a custom location. Confirm dimensions after rendering:

```sh
sips -g pixelWidth -g pixelHeight design/og-prototype/og.png design/og-prototype/og@2x.png
```

## Notes

- Edit `og.html` or `og.css` and re-run `bun design/og-prototype/render.mjs` to update both PNGs.
- To test a black-primary variant, change `--accent` in `og.css` and re-render.
- Production `site/og.png` is unchanged on this branch. See `design/quick-fixes/05-og-image.md` for the production swap steps.
