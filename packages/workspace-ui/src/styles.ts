/**
 * Critiqs workspace visual design tokens and reusable primitive styles shared
 * between `apps/web` and `apps/desktop`. Works in both Shadow DOM (`:host`) and
 * document roots (`:root`).
 */
export const WORKSPACE_TOKENS_CSS = `
:host, :root {
  --bg: #fbfbfa;
  --surface: #ffffff;
  --surface-2: #f3f3f1;
  --text: #111111;
  --muted: #5c5c5c;
  --faint: #707070;
  --line: #e6e6e2;
  --line-strong: #cfcfca;
  --border: var(--line);
  --hover: var(--surface-2);
  --accent: #0d63f3;
  --accent-soft: #e8f0fe;
  --success: #1a7f4b;
  --danger: #c62828;
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
  --font: "Geist", system-ui, -apple-system, "Segoe UI", sans-serif;
  --mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-6: 24px;
  --radius-s: 6px;
  --radius-m: 8px;
  --radius-l: 12px;
}

.note { font-size: 14px; line-height: 20px; color: var(--muted); }
.error { font-size: 14px; line-height: 20px; color: var(--danger); }

.field { box-sizing: border-box; width: 100%; height: 40px; padding: 0 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface);
  font: 15px/22px var(--font); color: var(--text); transition: border-color 200ms var(--ease), box-shadow 200ms var(--ease); }
.field.large { height: 52px; padding: 0 16px; border-radius: 12px; font-size: 17px; }
.field::placeholder { color: #9a9a96; }
.field:hover { border-color: var(--line-strong); }
.field:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.field[aria-invalid="true"] { border-color: var(--danger); }

.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; box-sizing: border-box; height: 40px; padding: 0 16px;
  border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--text);
  font: 600 14px/20px var(--font); text-decoration: none; cursor: pointer; white-space: nowrap;
  transition: background-color 300ms var(--ease), border-color 300ms var(--ease), transform 500ms var(--ease); }
.btn:hover { border-color: var(--line-strong); background: var(--surface-2); }
.btn:active { transform: scale(0.98); }
.btn:disabled, .btn[aria-disabled="true"] { opacity: 0.45; cursor: default; transform: none; }
.btn[aria-disabled="true"]:hover { border-color: var(--line); background: var(--surface); }
.btn.primary[aria-disabled="true"]:hover { border-color: var(--text); background: var(--text); }
.btn[aria-disabled="true"]:active { transform: none; }
.btn.primary { border-color: var(--text); background: var(--text); color: #fff; }
.btn.primary:hover { border-color: #2b2b2b; background: #2b2b2b; }
.btn.danger { border-color: var(--line); background: var(--surface); color: var(--danger); }
.btn.danger:hover { border-color: color-mix(in srgb, var(--danger) 45%, var(--line)); background: color-mix(in srgb, var(--danger) 6%, var(--surface)); }
.btn.danger.solid { border-color: var(--danger); background: var(--danger); color: #fff; }
.btn.danger.solid:hover { border-color: color-mix(in srgb, var(--danger) 85%, #000); background: color-mix(in srgb, var(--danger) 85%, #000); }
.btn.danger.solid:disabled:hover, .btn.danger.solid[aria-disabled="true"]:hover { border-color: var(--danger); background: var(--danger); }
.btn.large { height: 48px; padding: 0 22px; border-radius: 10px; font-size: 15px; }
.btn.small { height: 32px; padding: 0 12px; font-size: 13px; }
.btn .i-check, .btn.copied .i-copy { display: none; }
.btn.copied .i-check { display: block; }

.segmented { display: inline-flex; padding: 2px; border-radius: 9px; background: var(--surface-2); border: 1px solid var(--line); flex: none; }
.segmented button { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 14px; border: 0; border-radius: 7px; background: transparent; color: var(--muted); font-size: 13px; font-weight: 500; cursor: pointer; }
.segmented button[aria-pressed="true"] { background: var(--surface); color: var(--text); box-shadow: 0 1px 2px rgb(0 0 0 / 0.08); }

.workspace-row { position: relative; display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2) var(--space-4); padding: var(--space-3) var(--space-2); border-bottom: 1px solid var(--line); }
.workspace-row-text { display: flex; flex-direction: column; gap: 2px; flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
.workspace-row-name { font-weight: 600; color: var(--text); text-decoration: none; }
.workspace-row-actions { display: flex; align-items: center; gap: var(--space-2); margin-left: auto; }
.workspace-thumb { box-sizing: border-box; display: grid; place-items: center; flex: none; width: 120px; height: 75px; border: 1px solid var(--line); border-radius: var(--radius-s);
  background: var(--surface-2); color: var(--muted); font-size: 24px; font-weight: 600; object-fit: cover; object-position: top; }

.site-default { padding: 0 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-size: 12px; line-height: 20px; font-weight: 500; }
.site-installed { background: var(--surface-2); color: var(--muted); }
`;
