# 02. Widget contrast

## Summary

Bring every failing foreground/background color pair in the Critiqs React widget up to at least WCAG 2.1 AA (`4.5:1` for normal text, `3.0:1` for non-text UI graphics) on the current light UI. Tighten existing tokens (`--faint`, `--muted`, `--success`), route selected blue pills and accent-soft text through `--accent-strong`, reuse `--faint` for resolved pins, and step the three failing avatar fills up one Tailwind shade to 700.

Dark mode is out of scope. This fix covers contrast on the current light widget surfaces only.

## Files to change

- `packages/react/src/styles.ts`
- `packages/react/src/ui/format.ts`

## Verified contrast audit

All ratios below were computed directly with the WCAG 2.1 relative luminance formula against every background each token or selector sits on in `packages/react/src/styles.ts` and `packages/react/src/ui/format.ts`.

### Failing pairs and exact replacements

| Token or selector | Old hex | Background hex | Old ratio | New hex / token | New ratio |
| --- | --- | --- | --- | --- | --- |
| `--faint` on `--surface` (`.entry .time`, `.message .time`, `.message .edited`, `.tag-placeholder`, `.ticket-chip .stale-note`) | `#9ca3af` | `#ffffff` | `2.54:1` | `#646b77` (`--faint`) | `5.37:1` |
| `--faint` on `#fafafa` (`.entry:hover .time`) | `#9ca3af` | `#fafafa` | `2.43:1` | `#646b77` (`--faint`) | `5.14:1` |
| `--faint` on `--hover` (`.ds-nav-row:hover svg`) | `#9ca3af` | `#f3f4f6` | `2.31:1` | `#646b77` (`--faint`) | `4.88:1` |
| `--faint` on `#fff8db` (`.message.focused .time`) | `#9ca3af` | `#fff8db` | `2.38:1` | `#646b77` (`--faint`) | `5.04:1` |
| `--faint` on `--accent-soft` (`.entry.selected .time`) | `#9ca3af` | `#e8f0fe` | `2.22:1` | `#646b77` (`--faint`) | `4.69:1` |
| `--muted` on `--hover` (`.step .num`, `button.chip:hover`, `.ds-nav-row:hover .value`, `.menu-item:hover .detail`, `.ticket-result:hover .status`) | `#6b7280` | `#f3f4f6` | `4.39:1` | `#525866` (`--muted`) | `6.48:1` |
| `--muted` on `--accent-soft` (`.entry.selected .details`, `.entry.selected .match`, `.composer-context .chip.comment-chip .chip-tickets`, `.ticket-result.chosen .status`) | `#6b7280` | `#e8f0fe` | `4.22:1` | `#525866` (`--muted`) | `6.22:1` |
| `--accent` on `--accent-soft` (`.chip[aria-pressed="true"]`, `.badge.ai`, `.reaction[aria-pressed="true"]`, `.btn.hold:active`, `.icon-btn[aria-pressed="true"]`, `.entry.selected .ai-tag`, `.mockup-banner .link-btn`, `.version-card.shown .link-btn`) | `#0d63f3` | `#e8f0fe` | `4.47:1` | `#0b4fc2` (`--accent-strong`) | `6.29:1` |
| `--success` on `--accent-soft` (`.entry.selected .resolved-tag`) | `#15803d` | `#e8f0fe` | `4.38:1` | `#147a3a` (`--success`) | `4.73:1` |
| `.pin.resolved` (`#ffffff` text on fill) | `#8b8f97` (bg) | `#ffffff` (fg) | `3.24:1` | `var(--faint)` (`#646b77` bg) | `5.37:1` |
| `AVATAR_COLORS[1]` teal (`#ffffff` initials on fill) | `#0d9488` (bg) | `#ffffff` (fg) | `3.74:1` | `#0f766e` (Tailwind teal-700) | `5.47:1` |
| `AVATAR_COLORS[4]` orange (`#ffffff` initials on fill) | `#ea580c` (bg) | `#ffffff` (fg) | `3.56:1` | `#c2410c` (Tailwind orange-700) | `5.18:1` |
| `AVATAR_COLORS[6]` emerald (`#ffffff` initials on fill) | `#059669` (bg) | `#ffffff` (fg) | `3.77:1` | `#047857` (Tailwind emerald-700) | `5.48:1` |

### Why `--faint` uses `#646b77` instead of `#707070`

The landing site uses `#707070` for `--faint` on white (`4.95:1`). Inside the widget, `.entry.selected` puts `.entry .time` (`--faint`) on `--accent-soft` (`#e8f0fe`), where `#707070` drops to `4.32:1` (fail), and on `--hover` (`#f3f4f6`), where `#707070` is `4.4998:1` (under `4.5:1`). Using `#646b77` keeps the cool-gray ramp of the widget tokens and passes on all five backgrounds (`4.69:1` minimum on `#e8f0fe`).

Updating `--muted` from `#6b7280` to `#525866` fixes its failures on `--hover` (`4.39:1` to `6.48:1`) and `--accent-soft` (`4.22:1` to `6.22:1`) while keeping three distinct steps in the neutral hierarchy: `--text` (`#1a1a1a`, `17.40:1` on white), `--muted` (`#525866`, `7.13:1` on white), and `--faint` (`#646b77`, `5.37:1` on white).

### Verified passing pairs (no change needed)

- `--text` (`#1a1a1a`): `17.40:1` on `#ffffff`, `15.81:1` on `#f3f4f6`, `15.19:1` on `#e8f0fe`.
- `--accent` (`#0d63f3`): `5.13:1` on `#ffffff` and with `#ffffff` text (`.btn.primary`, `.pin.unread`, `.toolbar .badge`, `.toolbar .setup-btn`, `.target-label`), `4.91:1` on `#fafafa`, `4.81:1` on `#fff8db`, `4.79:1` on `#fff7e0`, `4.60:1` at `.btn.primary:hover` (`brightness(1.08)` -> `#0e6bff`).
- `--accent-strong` (`#0b4fc2`): `7.21:1` on `#ffffff`, `6.47:1` on `--tag-bg` (`#edf3fe`), `6.29:1` on `--accent-soft` (`#e8f0fe`), `5.85:1` on `--tag-hover-bg` (`#dde8fc`).
- `--danger` (`#c62828`): `5.62:1` on `#ffffff` and with `#ffffff` text, `5.11:1` on `#f3f4f6`.
- `--warning-text` (`#7a5300`): `6.85:1` on `#ffffff`, `6.41:1` on `--warning-bg` (`#fff7e0`), `5.98:1` on `#e8f0fe`.
- `--caution` (`#d97706`) on `#ffffff`: `3.19:1` (used only for non-text graphics `.ds-meter.high` and `.target-status .dot.warn`, passes WCAG 1.4.11 `3.0:1`).
- Dark toolbar (`#1f2023`): `#f3f4f6` (`14.80:1`), `#c7c9cf` (`9.84:1`), `#8ab4ff` toast link (`7.80:1`), `#6b6e76` drag handle (`3.19:1`, non-text).
- Remaining 5 `AVATAR_COLORS` with `#ffffff`: `#7c3aed` (`5.70:1`), `#db2777` (`4.60:1`), `#2563eb` (`5.17:1`), `#4f46e5` (`6.29:1`), `#b45309` (`5.02:1`).
- Disabled controls (`.btn:disabled`, `opacity: 0.5`): exempt under WCAG 2.1 SC 1.4.3.

## Exact change

### 1. `packages/react/src/styles.ts`

Update three tokens in `:host` (lines 14, 15, 22):

```css
  --muted: #525866;
  --faint: #646b77;
  --success: #147a3a;
```

Check `--success` (`#147a3a`) on every background it uses: `#ffffff` (`5.42:1`), `#ecfdf3` (`.status-banner`, `5.14:1`), `#dcfce7` (`.step.done .num`, `4.93:1`), `#e8f0fe` (`.entry.selected .resolved-tag`, `4.73:1`).

Update selectors that place `--accent` on `--accent-soft` to use `var(--accent-strong)`:

- Line 76: `.icon-btn[aria-pressed="true"] { background: var(--accent-soft); color: var(--accent-strong); }`
- Line 161: `.chip[aria-pressed="true"] { background: var(--accent-soft); border-color: #b9d0fb; color: var(--accent-strong); }`
- Line 306: `.badge.ai { background: var(--accent-soft); color: var(--accent-strong); }`
- Line 453: `.reaction[aria-pressed="true"] { background: var(--accent-soft); border-color: #b9d0fb; color: var(--accent-strong); }`
- Line 476: `.btn.hold:active { background: var(--accent-soft); border-color: #b9d0fb; color: var(--accent-strong); }`
- Line 480: `.mockup-banner .link-btn { font-size: 12px; color: var(--accent-strong); }`
- Line 560: `.entry .ai-tag { color: var(--accent-strong); }`
- Line 578: split or add `.version-card.shown .link-btn { color: var(--accent-strong); }` right after line 578.

Update `.pin.resolved` (line 138) to reuse `--faint` instead of hard-coding `#8b8f97`:

```css
.pin.resolved { background: var(--faint); }
```

Style native input and textarea placeholders (right after line 148) so browser defaults (such as Firefox `opacity: 0.54`) never drop below `4.5:1`:

```css
textarea.field::placeholder, input.field::placeholder { color: var(--faint); opacity: 1; }
```

### 2. `packages/react/src/ui/format.ts`

Update `AVATAR_COLORS` (line 27) to replace the three failing Tailwind-600 fills with their Tailwind-700 counterparts while keeping the same array length and index order so existing user hashes stay deterministic:

```ts
const AVATAR_COLORS = ["#7c3aed", "#0f766e", "#db2777", "#2563eb", "#c2410c", "#4f46e5", "#047857", "#b45309"];
```

## Variants and notes

- **Primary brand color (black vs blue).** This fix tightens contrast within the existing widget accent palette (`--accent` `#0d63f3` and `--accent-strong` `#0b4fc2`). If Noah later switches the widget primary accent to black (`#111111`), `--accent` and `--accent-strong` can both move to dark neutral values without changing any of the selector rules above, since every rule uses tokens.
- **Dark mode.** Out of scope. When a dark widget theme is designed later, define a separate token map under a dark theme selector rather than adjusting these light-surface tokens.
- **Changeset.** Changes in `packages/react/src/` ship in `critiqs-react` and the framework packages that bundle it; add a `patch` changeset per `AGENTS.md` when implementing.

## Acceptance checks

1. Run a contrast calculation check over the updated `:host` tokens, `.pin.resolved`, and `AVATAR_COLORS`; confirm zero text pairs fall below `4.5:1` and zero non-text UI graphics fall below `3.0:1`.
2. Open the widget via `verify-critiqs` and inspect in Chromium:
   - Sidebar thread list timestamps (default, hovered, and selected `.entry.selected`).
   - Composer placeholder (`.tag-placeholder`) and search input placeholder (`input.field::placeholder`).
   - Active filter chips (`.chip[aria-pressed="true"]`), AI search badge (`.badge.ai`), active reactions (`.reaction[aria-pressed="true"]`), and `.mockup-banner .link-btn`.
   - A resolved pin (`.pin.resolved`) beside open and unread pins; confirm it remains visibly quieter than `#1f2023` while `#ffffff` text stays crisp.
   - Reviewers hashed to indices 1, 4, and 6 in `AVATAR_COLORS`; confirm white initials read cleanly.
3. Run `bun run check` and confirm all React and core tests pass.
