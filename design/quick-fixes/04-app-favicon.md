# 04. App favicon

## Summary

Replace the blank `<link rel="icon" href="data:," />` in `apps/web/index.html` with the Critiqs pin-dot SVG favicon and a multi-size `favicon.ico` fallback, so app routes (`/start`, `/projects`, `/r/*`, `/t/*`, `/setup/*`, `/sites/*`, `/allow-critiqs`) show the Critiqs icon in browser tabs both in production and in local Vite dev.

## How `apps/web` is built and served

- **Production (`site/vercel.json` and `apps/web/package.json`).** `bun run --cwd apps/web build:site` runs `vite build --base=/app/ --outDir ../../site/app --emptyOutDir`. Vercel serves `site/` as the web root and rewrites `/start`, `/projects`, `/r/:key`, `/t/:key`, `/setup/:id`, `/sites/:id`, `/review-links/:id`, `/allow-critiqs`, and `/workspace` to `/app` (`site/app/index.html`).
- **Local Vite dev (`bun --cwd apps/web run dev`).** Vite serves `apps/web/index.html` directly at `/` without `site/` mounted.
- **Local site preview (`bun site-src/preview-site.ts`).** Serves `site/` with `site/vercel.json` rewrites; its MIME map (`TYPES`, lines 24 to 38) currently omits `.ico`.

Because `apps/web` runs both standalone under Vite (`base = /`) and under `site/app/` (`base = /app/`), placing `favicon.svg` and `favicon.ico` in `apps/web/public/` makes Vite serve them in dev AND copy them into `site/app/` during `build:site` (with `href="/favicon.svg"` rewritten automatically to `/app/favicon.svg` by Vite). Also committing `site/favicon.ico` at the site root ensures browsers that blindly request `/favicon.ico` at `https://critiqs.app/favicon.ico` get a `200` instead of a `404`.

## Files to change

- `apps/web/index.html`
- `apps/web/public/favicon.svg` (new; exact copy of `site/favicon.svg`)
- `apps/web/public/favicon.ico` (new; generated from `site/favicon.svg`)
- `site/favicon.ico` (new; same generated `.ico` for root fallback requests)
- `site-src/preview-site.ts` (add `".ico": "image/x-icon"` to `TYPES`)
- Optional consistency pass: `site/index.html` and `site-src/build-pages.mjs` (add the `<link rel="icon" href="/favicon.ico" sizes="32x32">` fallback line next to `/favicon.svg`)

## Exact change

### 1. Copy the SVG favicon into `apps/web/public/`

Copy `site/favicon.svg` unchanged to `apps/web/public/favicon.svg`:

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 1 0 20H4a2 2 0 0 1-2-2v-8A10 10 0 0 1 12 2Z" fill="#0d63f3"/><circle cx="12" cy="12" r="3.5" fill="#fff"/></svg>
```

### 2. Generate `favicon.ico` from `site/favicon.svg`

Generate a multi-resolution `.ico` containing `16x16` and `32x32` (and optionally `48x48`) PNG-encoded frames from `site/favicon.svg`, then place identical copies at `apps/web/public/favicon.ico` and `site/favicon.ico`.

Option 1 (ImageMagick 7):

```sh
magick -background none site/favicon.svg -define icon:auto-resize=48,32,16 site/favicon.ico
cp site/favicon.ico apps/web/public/favicon.ico
```

Option 2 (no ImageMagick; using Playwright or `rsvg-convert` plus `png-to-ico`, or Node/Bun):

1. Render `site/favicon.svg` at transparent `16x16`, `32x32`, and `48x48` PNGs (for example with `rsvg-convert -w 32 -h 32 site/favicon.svg -o /tmp/icon-32.png` or a 15-line Playwright script with `omitBackground: true`).
2. Pack the PNG frames into an ICO container (`npx png-to-ico icon-16.png icon-32.png icon-48.png > site/favicon.ico`), or write the 6-byte ICONDIR header + 16-byte ICONDIRENTRY per PNG frame directly in Bun.
3. Copy `site/favicon.ico` to `apps/web/public/favicon.ico`.

Verify the generated file header and embedded sizes with `file site/favicon.ico` (expected: `MS Windows icon resource - 3 icons, 48x48, ... 32x32, ... 16x16`).

### 3. Update `apps/web/index.html`

Replace line 8:

```html
    <link rel="icon" href="data:," />
```

with:

```html
    <link rel="icon" href="/favicon.ico" sizes="32x32" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
```

Put `/favicon.ico` first and `/favicon.svg` second: modern browsers pick the SVG icon (because `type="image/svg+xml"` is preferred when listed after `.ico`), while legacy browsers and tools that ignore SVG favicons fall back to `favicon.ico`.

Note on `apple-touch-icon`: in production `site/apple-touch-icon.png` already exists at `/apple-touch-icon.png`; copy it to `apps/web/public/apple-touch-icon.png` as well if standalone Vite dev should serve it with `200`, or omit that third line if only tab favicons are in scope.

### 4. Add `.ico` MIME type to `site-src/preview-site.ts`

In `site-src/preview-site.ts` (`TYPES`, around line 31), add:

```ts
  ".ico": "image/x-icon",
```

### 5. Single-source guard (recommended)

Keep `apps/web/public/favicon.svg` byte-identical to `site/favicon.svg`. Add a short test in `apps/web/test/` asserting that `apps/web/index.html` has no `data:,` icon link and that `apps/web/public/favicon.svg` matches `site/favicon.svg`.

## Color variants

- **Current pin-dot color (`#0d63f3` fill, `#ffffff` dot).** Matches `site/favicon.svg` and the live landing site.
- **If Noah switches the brand primary to black (`#111111`).** Update `fill="#0d63f3"` in `site/favicon.svg` (and copy to `apps/web/public/favicon.svg`), regenerate `favicon.ico` using the command above, and consider adding a `<style>@media (prefers-color-scheme: dark) { path { fill: #ffffff; } circle { fill: #111111; } }</style>` inside the SVG so a black mark does not disappear in dark browser tabs.

## Acceptance checks

1. Run `bun run --cwd apps/web build:site` and verify `site/app/index.html` contains `/app/favicon.svg` and `/app/favicon.ico` (no `data:,`), and that both files exist in `site/app/`.
2. Start `bun site-src/preview-site.ts` and open `/start`, `/projects`, and `/r/<any-key>` in Chromium.
3. Inspect the tab icon and DevTools Network tab: confirm `/app/favicon.svg` returns HTTP `200` with `Content-Type: image/svg+xml` and `/app/favicon.ico` (plus `/favicon.ico`) returns HTTP `200` with `Content-Type: image/x-icon`.
4. Start `bun --cwd apps/web run dev` and open `/start`; confirm `/favicon.svg` returns HTTP `200` and the tab shows the pin-dot mark.
5. Check `apps/web/index.html` and `site/app/index.html` for `data:,`; confirm zero matches.
6. Run `bun --cwd apps/web run test` and confirm all tests pass (including `review-page-details.test.tsx`). Add a no-release changeset per `AGENTS.md` when implementing, since `apps/web` and `site` do not ship in npm packages.
