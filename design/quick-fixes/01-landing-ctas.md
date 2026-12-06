# 01. Landing CTAs

## Summary

Give the landing hero one primary button (**Get started**), demote **Copy command** to a secondary button style, point the pricing plan buttons at `/start`, point the self-hosted button at `/docs/self-hosting`, and show the published `critiqs-react` package in Step 1 instead of the unpublished `critiqs-vue` package. Keep the existing black primary button styling; switching the landing page to widget blue is out of scope here.

## Files to change

- `site/index.html`
- `site/styles.css`

## Exact change

### 1. Hero and final CTA button hierarchy

In `site/index.html`:

- Hero **Get started** (line 82): keep `<a class="btn btn-primary button-md" href="/start">Get started</a>` as the single primary button in the hero.
- Hero **Copy command** (line 85): change `class="btn btn-primary button-sm"` to `class="btn btn-outline button-sm"`.
- Hero **See pricing** (line 91): keep `<a class="btn btn-quiet button-md" href="#pricing">See pricing ...</a>` as the tertiary text/link action.
- Final CTA **Get started** (line 576): keep `class="btn btn-primary button-md"`.
- Final CTA **Copy command** (line 579): change `class="btn btn-primary button-sm"` to `class="btn btn-outline button-sm"` so both install bars share the same hierarchy.

In `site/styles.css`, add a dark-surface rule right after `.final .btn-primary:hover` (after line 449) so the secondary button inside `.final .inner` (`background: var(--text)`, `#111111`) stays readable instead of inheriting white background on white text:

```css
.final .btn-outline { border-color: #3a3a3a; background: #262626; color: var(--surface); }
.final .btn-outline:hover { border-color: #525252; background: #333333; }
```

Computed contrast on the dark final block: `#ffffff` on `#262626` is `15.17:1` (hover `#333333` is `12.63:1`).

### 2. Step 1 install snippet

In `site/index.html` (lines 419 to 420), replace the unpublished `critiqs-vue` command with the published `critiqs-react` package:

Before:

```html
<pre><code>npm install critiqs-vue   # or critiqs-react, bundle add critiqs-rails…
npx critiqs init</code></pre>
```

After:

```html
<pre><code>npm install critiqs-react
npx critiqs init</code></pre>
```

Only `critiqs-react` is published on npm today (`README.md`, lines 40 to 52). Running `npm install critiqs-vue` fails with a 404.

### 3. Pricing plan and self-hosted links

In `site/index.html`:

- Free plan button (line 458): change `href="#how"` to `href="/start"`.
- Plus plan button (line 473): change `href="#how"` to `href="/start"`. Keep `class="btn btn-primary button-md"` on the featured card.
- Pro plan button (line 487): change `href="#how"` to `href="/start"`.
- Self-hosted button (line 502): change `href="https://www.npmjs.com/package/critiqs-react"` to `href="/docs/self-hosting"`.

`site/docs/self-hosting.html` already exists, and `site/vercel.json` sets `"cleanUrls": true`, so `/docs/self-hosting` resolves cleanly on Vercel and in `site-src/preview-site.ts`.

## Non-goals and variants

- **Primary button color (pending Noah decision).** Do not switch `.btn-primary` from black (`--text: #111111`, hover `#2b2b2b`) to widget blue (`--accent: #0d63f3`) in this fix. If Noah later chooses blue as the site primary, change `.btn-primary` in `site/styles.css` (lines 124 to 125) to `background: var(--accent)` and hover `var(--accent-strong)` (`#0b4fc2`), and keep `.btn-outline` unchanged.
- **Pricing link query parameters (optional later variant).** `apps/web/src/route.ts` currently routes `/start` to `{ page: "start" }` without reading a plan parameter. Plain `/start` is the right target now. If onboarding later pre-selects a plan, update the three plan buttons to `/start?plan=free`, `/start?plan=plus`, and `/start?plan=pro`.
- **Framework list prose (out of scope here).** Line 418 and line 535 list other framework packages built in the repo. Trimming or qualifying that prose until those packages publish is a separate copy call, not part of this quick fix.

## Acceptance checks

1. Load the landing page on desktop (`1440x900`) and mobile (`390x844`) via `bun site-src/preview-site.ts`.
2. In the hero, confirm **Get started** is the only filled primary button, **Copy command** renders with the outline secondary border/surface, and **See pricing** stays a quiet text link.
3. Click **Copy command** in both the hero and the final CTA section; confirm clipboard copy, the **Copied** label swap, and clear button contrast in both light (hero) and dark (final CTA) sections.
4. Inspect Step 1 under **Add it to your staging build**; confirm the code block shows `npm install critiqs-react` followed by `npx critiqs init`, with no `critiqs-vue`.
5. Click **Start free**, **Start with Plus**, and **Start with Pro**; confirm all three navigate to `/start` (and load the onboarding app).
6. Click **Read the setup guide** on the Self-hosted card; confirm it opens `/docs/self-hosting` with HTTP 200.
7. Confirm `.btn-primary` remains `#111111` (black) on the light page and `#ffffff` on `.final .inner`.
