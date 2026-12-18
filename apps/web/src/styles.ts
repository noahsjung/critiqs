// The website app's own styles, after the design system's (critiqs-react's
// STYLES, kept for the Select menu) in the same shadow root. The look is the
// landing page's (site/styles.css): Geist, an off-white page with a faint dot
// grid, near-black buttons, one blue, and the reviewers' cursor colours.

export const APP_STYLES = `
:host {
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
  --priya: #e0457b;
  --daniel: #0f9d6b;
  --mei: #e8811a;
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
  --font: "Geist", system-ui, -apple-system, "Segoe UI", sans-serif;
  --mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  display: block;
}

.app {
  min-height: 100vh; display: flex; flex-direction: column;
  font: 15px/22px var(--font); color: var(--text); -webkit-font-smoothing: antialiased;
  background-color: var(--bg);
  background-image: radial-gradient(circle at 1px 1px, rgb(17 17 17 / 0.06) 1px, transparent 0);
  background-size: 24px 24px;
}
.app p, .app h1, .app figure { margin: 0; }
.app h1 { text-wrap: balance; }
.app p { text-wrap: pretty; }
.app button { font-family: var(--font); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.visually-hidden { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.icon { width: 16px; height: 16px; flex: none; }

/* Top bar: the mark, and who's signed in. */
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 20px 32px; }
.brand { display: inline-flex; align-items: center; gap: 8px; color: var(--text); text-decoration: none; font-weight: 600; font-size: 16px; }
.brand .logo { width: 24px; height: 24px; }
.account { display: flex; align-items: center; gap: 12px; min-width: 0; font-size: 14px; color: var(--muted); }
/* The account button: avatar and name, as the panel's toolbar shows who is signed in; it opens the account menu. */
.account-button { display: inline-flex; align-items: center; gap: 8px; min-width: 0; max-width: 220px; min-height: 32px; padding: 2px 10px 2px 4px; border: 0; border-radius: 999px;
  background: none; color: var(--text); font: inherit; font-size: 14px; cursor: pointer; }
.account-button:hover, .account-button[aria-expanded="true"] { background: var(--surface-2); }
.account-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.page { box-sizing: border-box; flex: 1; width: 100%; max-width: 1120px; margin: 0 auto; padding: 40px 32px 96px; display: flex; flex-direction: column; gap: 20px; }
.page.narrow { max-width: 600px; }

/* Onboarding: the form, and beside it the preview. */
.flow { display: grid; grid-template-columns: minmax(0, 440px) minmax(0, 1fr); gap: 80px; align-items: start; }
.flow-main { display: flex; flex-direction: column; gap: 24px; padding-top: 24px; }
.stacked { display: flex; flex-direction: column; gap: 12px; }
.panels, .panel { display: flex; flex-direction: column; gap: 24px; }
.trackers { display: flex; flex-direction: column; gap: 12px; padding-top: 24px; border-top: 1px solid var(--line); }
.trackers h2 { margin: 0; font-size: 17px; line-height: 24px; }
.tracker-rows { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
.tracker-row { display: flex; flex-direction: column; gap: 10px; padding: 12px 16px; }
.tracker-row + .tracker-row { border-top: 1px solid var(--line); }
.tracker-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; min-height: 40px; }
.tracker-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.tracker-form { display: flex; flex-direction: column; gap: 10px; }
.tracker-form label { display: flex; flex-direction: column; gap: 4px; }
.tracker-form .field-label { font-size: 13px; line-height: 18px; font-weight: 600; color: var(--muted); }
.panel[hidden] { display: none; }

.progress { display: flex; gap: 6px; }
.progress span { width: 28px; height: 4px; border-radius: 2px; background: var(--line); transition: background-color 400ms var(--ease); }
.progress span.done { background: var(--text); }

.heading { display: flex; flex-direction: column; gap: 8px; }
.heading h1 { font-size: 32px; line-height: 40px; font-weight: 600; letter-spacing: -0.025em; }
.heading h1:focus { outline: none; }
.lead { font-size: 16px; line-height: 24px; color: var(--muted); }
.note { font-size: 14px; line-height: 20px; color: var(--muted); }
.error { font-size: 14px; line-height: 20px; color: var(--danger); }
.caution { padding: 12px 16px; border-radius: 12px; background: #fff7e0; color: #7a5300; font-size: 14px; line-height: 20px; }
.then { color: var(--text); }
/* Typed links and addresses can be one long word: they wrap instead of widening the page. */
.app p, .app li, .facts dd { overflow-wrap: anywhere; }

/* Fields */
.field { box-sizing: border-box; width: 100%; height: 40px; padding: 0 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface);
  font: 15px/22px var(--font); color: var(--text); transition: border-color 200ms var(--ease), box-shadow 200ms var(--ease); }
.field.large { height: 52px; padding: 0 16px; border-radius: 12px; font-size: 17px; }
.field::placeholder { color: #9a9a96; }
.field:hover { border-color: var(--line-strong); }
.field:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.field[aria-invalid="true"] { border-color: var(--danger); }
.field-row { display: flex; align-items: center; gap: 8px; }

/* Buttons: black for the one action, white for others, and quiet text for the rest. */
.btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; box-sizing: border-box; height: 40px; padding: 0 16px;
  border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--text);
  font: 600 14px/20px var(--font); text-decoration: none; cursor: pointer; white-space: nowrap;
  transition: background-color 300ms var(--ease), border-color 300ms var(--ease), transform 500ms var(--ease); }
.btn:hover { border-color: var(--line-strong); background: var(--surface-2); }
.btn:active { transform: scale(0.98); }
.btn:disabled, .btn[aria-disabled="true"] { opacity: 0.45; cursor: default; transform: none; }
/* Busy but still focusable, so focus stays where it was: clicks reach it (and do nothing), with no hover or press. */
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
.quiet { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 0; border: 0; background: none; color: var(--muted);
  font: 500 14px/20px var(--font); cursor: pointer; text-align: left;
  text-decoration: underline; text-decoration-color: transparent; text-underline-offset: 3px; transition: color 200ms var(--ease), text-decoration-color 200ms var(--ease); }
.quiet:hover { color: var(--text); text-decoration-color: currentColor; }
.quiet:disabled { opacity: 0.5; cursor: default; }
.quiet.back { align-self: flex-start; margin: -12px 0 -12px -2px; }
.actions { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 24px; margin-top: 4px; }

/* Who will add Critiqs: the recommended way first, each a single tap. */
.choices { display: flex; flex-direction: column; gap: 12px; }
.choice { display: flex; align-items: center; gap: 16px; width: 100%; padding: 18px 20px; border: 1px solid var(--line); border-radius: 16px; background: var(--surface);
  color: var(--text); text-align: left; cursor: pointer; transition: border-color 300ms var(--ease), background-color 300ms var(--ease), transform 500ms var(--ease); }
.choice:hover { border-color: var(--line-strong); }
.choice:active { transform: scale(0.99); }
.choice:disabled { cursor: default; transform: none; }
.choice:disabled:not([aria-busy="true"]) { opacity: 0.5; }
.choice[aria-busy="true"] { border-color: var(--text); }
.choice-icon { display: grid; place-items: center; flex: none; width: 44px; height: 44px; border-radius: 12px; background: var(--surface-2); }
.choice-icon svg { width: 22px; height: 22px; }
.choice-text { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; }
.choice-label { font-size: 17px; line-height: 24px; font-weight: 600; }
.choice-detail { font-size: 14px; line-height: 20px; color: var(--muted); }
.choice.recommended { border-color: var(--line-strong); }
.choice-label .badge { display: inline-block; margin-left: 8px; padding: 0 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent);
  font-size: 12px; line-height: 20px; font-weight: 500; vertical-align: 2px; }
.other-ways { display: flex; flex-direction: column; align-items: flex-start; gap: 0; }
/* Whether Critiqs has loaded on the prototype yet. */
.connection { display: flex; align-items: flex-start; gap: 10px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); font-size: 14px; }
.connection.connected { color: var(--success); border-color: color-mix(in srgb, var(--success) 35%, var(--line)); }
.connection.connected .icon { margin-top: 3px; }
.connection .note { color: var(--muted); }
.connection .grow { flex: 1; min-width: 0; }
.stacked.tight { gap: 2px; }
.pulse { flex: none; width: 8px; height: 8px; margin: 7px 4px 0; border-radius: 50%; background: var(--accent); animation: pulse 1.6s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: 0.3; } }
@media (prefers-reduced-motion: reduce) { .pulse { animation: none; } }
/* The thread page: the extension's way beside Open in prototype, and @ suggestions. */
.extension-way { display: flex; flex-direction: column; gap: 2px; margin-top: 8px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); font-size: 14px; }
.extension-way a { color: var(--accent); }
.mention-field { position: relative; }
.mention-list { position: absolute; z-index: 2; left: 0; right: 0; top: calc(100% + 4px); margin: 0; padding: 4px; list-style: none; border: 1px solid var(--line); border-radius: 10px; background: var(--surface);
  box-shadow: 0 8px 24px rgb(17 17 17 / 0.08); max-height: 240px; overflow: auto; }
.mention-list li { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 6px; cursor: pointer; font-size: 14px; }
.mention-list li[aria-selected="true"] { background: var(--surface-2); }
.mention-agent { display: inline-flex; align-items: center; gap: 4px; padding: 0 5px; border-radius: 6px; background: var(--surface-2); color: var(--accent); font-weight: 600; }
.mention-agent-badge { display: inline-block; padding: 0 5px; border-radius: 999px; background: var(--surface); border: 1px solid var(--line); color: var(--muted); font-size: 10px; font-weight: 600; line-height: 15px; text-transform: uppercase; }
/* A project's setup emails, for its owners. */
.section-title { margin: 8px 0 0; font-size: 15px; line-height: 22px; font-weight: 600; }
.send-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; border-top: 1px solid var(--line); }
.send-list li { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; padding: 10px 0; border-bottom: 1px solid var(--line); font-size: 14px; overflow-wrap: anywhere; }
.send-list li.error .note { color: var(--danger); }
.send-email { font-weight: 500; min-width: 0; }
.send-state { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 4px 12px; }
/* The extension's steps, numbered. */
.steps { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 12px; }
.steps li { padding-left: 4px; }
.steps a { color: var(--accent); }
.spinner { width: 18px; height: 18px; flex: none; border: 2px solid var(--line); border-top-color: var(--text); border-radius: 50%; animation: spin 800ms linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
.organization { display: flex; align-items: center; gap: 12px; }
.limit-recovery { gap: 12px; }
.project-list { display: flex; flex-direction: column; gap: 8px; }
.project-list button { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px;
  background: var(--surface); cursor: pointer; text-align: left; overflow-wrap: anywhere; font: inherit; }
.project-list button:hover { border-color: var(--line-strong); }
.project-name { font-weight: 600; }

/* The one command, each part on its own line, and a pasted property. */
.command { margin: 0; padding: 16px 18px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); white-space: pre-wrap; overflow-wrap: anywhere; }
.command code { font: 14px/24px var(--mono); }
.btn .i-check, .btn.copied .i-copy { display: none; }
.btn.copied .i-check { display: block; }
.property { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 8px 8px 8px 16px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
.property code { flex: 1 1 200px; min-width: 0; font: 13px/20px var(--mono); overflow-wrap: anywhere; }
.copy-fallback { flex-basis: 100%; display: flex; flex-direction: column; gap: 4px; }
.copy-fallback textarea { width: 100%; box-sizing: border-box; height: auto; padding: 8px 12px; resize: vertical; font: 12px/1.5 var(--mono); }

/* Developer emails */
.developers { display: flex; flex-direction: column; gap: 4px; }
.developer-field { display: flex; flex-direction: column; gap: 4px; }
.quiet.add { margin-top: 4px; }
.deliveries { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.deliveries li { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; overflow-wrap: anywhere; }
.deliveries li.success { color: var(--success); }
.deliveries li.error { color: var(--danger); }
.deliveries li.note { color: var(--muted); }
.delivery-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.delivery-main { display: inline-flex; align-items: center; gap: 8px; font-weight: 500; }
.request-failure { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }

/* While you're here: one question at a time, after the setup. */
.about { display: flex; flex-direction: column; gap: 12px; margin-top: 16px; padding: 20px; border: 1px solid var(--line); border-radius: 16px; background: var(--surface);
  animation: arrive 400ms var(--ease) both; }
.about-heading { font-size: 13px; line-height: 18px; color: var(--muted); font-weight: 500; }
.about-title { font-size: 16px; line-height: 24px; font-weight: 600; margin-top: -8px !important; }
.chips { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.chips .chip { height: 36px; padding: 0 14px; border: 1px solid var(--line); border-radius: 999px; background: var(--surface); color: var(--text);
  font: 500 14px/20px var(--font); cursor: pointer; transition: border-color 200ms var(--ease), background-color 200ms var(--ease); }
.chips .chip:hover { border-color: var(--line-strong); background: var(--surface-2); }
.chips .quiet { margin-left: 4px; }
.about-done { margin-top: 8px; animation: arrive 400ms var(--ease) both; }
@keyframes arrive { from { opacity: 0; transform: translateY(6px); } }

/* The developer's setup page */
.facts { margin: 0; display: flex; flex-direction: column; border-top: 1px solid var(--line); }
.fact { display: flex; justify-content: space-between; gap: 16px; padding: 10px 0; border-bottom: 1px solid var(--line); font-size: 14px; }
.facts dt { color: var(--muted); }
.facts dd { margin: 0; text-align: right; overflow-wrap: anywhere; min-width: 0; }

/* The preview: the person's own link in a browser window, sketched. */
.preview { position: sticky; top: 32px; }
.window { border: 1px solid var(--line); border-radius: 16px; background: var(--surface); overflow: hidden; box-shadow: 0 32px 64px -32px rgb(17 17 17 / 0.22), 0 2px 6px -2px rgb(17 17 17 / 0.06); }
.window-bar { display: flex; align-items: center; gap: 12px; height: 44px; padding: 0 14px; border-bottom: 1px solid var(--line); background: #fafaf9; }
.lights { display: flex; gap: 6px; flex: none; }
.lights i { width: 10px; height: 10px; border-radius: 50%; background: #e2e2de; }
.url { display: flex; align-items: center; justify-content: center; gap: 6px; flex: 1; min-width: 0; max-width: 340px; height: 28px; margin: 0 auto; padding: 0 12px;
  border-radius: 8px; background: var(--surface-2); font-size: 13px; line-height: 18px; color: var(--text); transform: translateX(-24px); }
.url svg { width: 11px; height: 11px; flex: none; color: var(--faint); }
.url.url-none { color: var(--faint); }
.url-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.page-sketch { position: relative; height: 460px; padding: 22px 28px; box-sizing: border-box; overflow: hidden; }
.page-sketch i { display: block; }
.sk-nav { display: flex; align-items: center; gap: 18px; }
.sk-nav i { width: 44px; height: 8px; border-radius: 4px; background: #ececea; }
.sk-nav .sk-logo { width: 24px; height: 24px; border-radius: 7px; background: #e4e4e0; margin-right: auto; }
.sk-hero { display: flex; flex-direction: column; gap: 12px; margin-top: 52px; }
.sk-title { width: 72%; height: 24px; border-radius: 6px; background: #e4e4e0; }
.sk-line { width: 88%; height: 10px; border-radius: 5px; background: #efefec; }
.sk-line.short { width: 58%; }
.sk-button { width: 120px; height: 34px; margin-top: 8px; border-radius: 8px; background: #dcdcd8; }
.sk-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-top: 44px; }
.sk-cards i { height: 104px; border: 1px solid #eeeeea; border-radius: 10px; background: #f6f6f4; }

/* Once Critiqs is set up: the toolbar, the team's cursors, and their comments arrive, once. */
.cur, .pv-pin, .pv-toolbar { position: absolute; opacity: 0; pointer-events: none; }
.cur { display: flex; align-items: flex-start; --c: var(--priya); --l: #c2305f; }
.cur.daniel { --c: var(--daniel); --l: #0b7a53; }
.cur.mei { --c: var(--mei); --l: #b45f06; }
.cur svg { width: 18px; height: 18px; fill: var(--c); stroke: #fff; stroke-width: 1.2; filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.35)); }
.cur b { margin: 14px 0 0 -4px; padding: 1px 6px; border-radius: 4px; background: var(--l); color: #fff; font-size: 11px; line-height: 16px; font-weight: 600; white-space: nowrap; }
.cur.priya { top: 104px; left: 64%; }
.cur.daniel { top: 352px; left: 40%; }
.cur.mei { top: 232px; left: 82%; }
.pv-pin { display: flex; align-items: center; gap: 8px; }
.pin-dot { display: grid; place-items: center; width: 26px; height: 26px; border: 2px solid #fff; border-radius: 50% 50% 50% 4px; color: #fff; font-size: 11px; font-weight: 600;
  box-shadow: 0 4px 10px -2px rgb(0 0 0 / 0.25); }
.pin-dot.priya { background: #c2305f; } .pin-dot.daniel { background: #0b7a53; } .pin-dot.mei { background: #b45f06; }
.pin-text { padding: 6px 10px; border-radius: 10px; background: var(--surface); box-shadow: 0 8px 20px -8px rgb(0 0 0 / 0.3), 0 0 0 1px rgb(17 17 17 / 0.05); font-size: 12px; line-height: 16px; white-space: nowrap; }
.pv-pin.pin-1 { top: 74px; left: 70%; }
.pv-pin.pin-2 { top: 300px; left: 12%; }
.pv-pin.pin-3 { top: 196px; left: 50%; }
.pv-toolbar { left: 50%; bottom: 18px; display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 12px; border-radius: 999px; background: #111; transform: translateX(-50%);
  box-shadow: 0 10px 24px -10px rgb(0 0 0 / 0.5); }
.pv-toolbar .logo { width: 18px; height: 18px; }
.pv-toolbar i { width: 14px; height: 14px; border-radius: 4px; background: #4a4a4a; }
.live .pv-toolbar { animation: rise 500ms var(--ease) 100ms both; }
.live .cur, .live .pv-pin { animation: arrive 500ms var(--ease) both; }
.live .cur.priya { animation-delay: 500ms; } .live .pv-pin.pin-1 { animation-delay: 800ms; }
.live .cur.mei { animation-delay: 1000ms; } .live .pv-pin.pin-3 { animation-delay: 1300ms; }
.live .cur.daniel { animation-delay: 1500ms; } .live .pv-pin.pin-2 { animation-delay: 1800ms; }
@keyframes rise { from { opacity: 0; transform: translate(-50%, 10px); } to { opacity: 1; transform: translateX(-50%); } }
.live .cur, .live .pv-pin { opacity: 1; }
.live .pv-toolbar { opacity: 1; }

/* A thread page: one comment's capture, discussion, and reply box. */
.page.thread { max-width: 720px; }
.reasons { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px; color: var(--muted); font-size: 15px; line-height: 22px; }
.thread-page { display: flex; flex-direction: column; gap: 24px; }
.thread-head { display: flex; flex-direction: column; gap: 12px; }
.thread-head .heading h1 { font-size: 28px; line-height: 36px; }
.thread-head .lead { font-size: 15px; line-height: 22px; overflow-wrap: anywhere; }
.thread-head .lead code { font: 14px/20px var(--mono); color: var(--text); }
.thread-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.thread-actions .copy-fallback { flex-basis: 100%; }
.resolved { padding: 10px 14px; border-radius: 10px; background: #ecfdf3; color: var(--success); font-size: 14px; line-height: 20px; }
.thread-capture { position: relative; display: grid; place-items: center; width: 100%; max-height: 480px; margin: 0; overflow: hidden;
  border: 1px solid var(--line); border-radius: 12px; background: var(--surface-2); }
.thread-capture img { display: block; width: 100%; height: auto; max-height: 480px; object-fit: contain; background: var(--surface); }
.thread-capture figcaption { position: absolute; left: 0; right: 0; bottom: 0; padding: 8px 12px; background: rgb(255 255 255 / 0.92); }
.capture-failed { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 16px; text-align: center; }
.capture-none { padding: 12px 14px; border: 1px dashed var(--line-strong); border-radius: 12px; }
.thread-tags { display: flex; flex-wrap: wrap; gap: 6px; margin: -8px 0 0; padding: 0; list-style: none; }
.thread-tags .tag-chip { font-size: 13px; line-height: 20px; padding: 1px 9px; }
.thread-tickets { display: flex; flex-wrap: wrap; gap: 8px; margin: -8px 0 0; padding: 0; list-style: none; }
.ticket-chip { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border: 1px solid var(--line); border-radius: 999px;
  background: var(--surface); color: var(--text); font-size: 13px; line-height: 20px; text-decoration: none; }
a.ticket-chip:hover { border-color: var(--line-strong); background: var(--surface-2); }
.ticket-chip .tracker { color: var(--muted); }
.ticket-chip .key { font-weight: 600; }
.ticket-chip .status { color: var(--muted); }
.ticket-chip .status.done { color: var(--success); }
.discussion { display: flex; flex-direction: column; border: 1px solid var(--line); border-radius: 16px; background: var(--surface); overflow: hidden; }
.thread-messages { list-style: none; margin: 0; padding: 8px 0; }
.thread-page .message { padding: 12px 20px; gap: 12px; font-size: 15px; line-height: 22px; }
.thread-page .message .avatar.large { width: 32px; height: 32px; font-size: 12px; }
.thread-page .message .meta { padding-right: 0; line-height: 22px; column-gap: 8px; }
.thread-page .message .time, .thread-page .message .edited, .thread-page .message .via { font-size: 13px; }
.thread-page .message .body { margin-top: 2px; }
.thread-page .grow { flex: 1; min-width: 0; }
.reply { display: flex; flex-direction: column; gap: 10px; padding: 16px 20px 20px; border-top: 1px solid var(--line); }
.reply textarea.field { height: auto; min-height: 88px; padding: 10px 12px; resize: vertical; line-height: 22px; }
.reply-actions { display: flex; justify-content: flex-end; }

@media (prefers-reduced-motion: reduce) {
  .live .cur, .live .pv-pin, .live .pv-toolbar, .about, .about-done { animation: none; }
  .spinner { animation: none; border-top-color: var(--line); }
}

@media (max-width: 960px) {
  .flow { grid-template-columns: minmax(0, 1fr); }
  .flow-main { max-width: 520px; }
  .preview { display: none; }
}
@media (max-width: 520px) {
  .topbar { padding: 16px; }
  .page { padding: 16px 16px 64px; }
  .flow-main { padding-top: 8px; gap: 20px; }
  .heading h1 { font-size: 26px; line-height: 32px; }
  .actions .btn.large { width: 100%; }
  .thread-head .heading h1 { font-size: 24px; line-height: 30px; }
  .thread-actions .btn { flex: 1 1 0; }
  .thread-page .message { padding: 12px 16px; }
  .reply { padding: 12px 16px 16px; }
  .reply-actions .btn { width: 100%; height: 44px; }
  .account-name { display: none; }
  .account-button { padding: 4px; }
  /* Phones zoom into fields with smaller text. */
  .field { font-size: 16px; }
  .field.large { font-size: 17px; }
}

/* The Projects page: its heading with Add, then the person's projects, grouped by organization. Add opens a dialog holding the paste flow. */
.workspace-header { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--space-3) var(--space-4); }
.workspace-empty { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-3); }
.workspace-paste { display: flex; flex-direction: column; gap: var(--space-2); margin-top: var(--space-4); }
.workspace-paste .ds-actions { margin-top: var(--space-2); }
.workspace-step { display: flex; flex-direction: column; gap: var(--space-3); padding-top: var(--space-1); }
.workspace-step .actions { margin-top: 0; gap: var(--space-2); }
.workspace-projects { display: flex; flex-direction: column; gap: var(--space-3); margin-top: var(--space-6); }
.workspace-tools { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-3); }
.workspace-tools .field { flex: 1 1 240px; width: auto; min-width: 0; }
.segmented button { display: inline-flex; align-items: center; gap: 6px; }
.workspace-layout { margin-left: auto; }
.workspace-layout button { padding: 0 8px; }
.workspace-group-label { margin: var(--space-4) 0 0; font-size: 13px; line-height: 18px; font-weight: 600; color: var(--muted); }
.workspace-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; border-top: 1px solid var(--line); }
.workspace-row { position: relative; display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2) var(--space-4); padding: var(--space-3) var(--space-2); border-bottom: 1px solid var(--line); }
.workspace-row-text { display: flex; flex-direction: column; gap: 2px; flex: 1 1 160px; min-width: 0; overflow-wrap: anywhere; }
.workspace-row-name { font-weight: 600; color: var(--text); text-decoration: none; }
/* A row that opens a page: its link's hit area stretches over the whole row (the row is the positioned parent), with the row's own controls above it. */
.row-link::after { content: ""; position: absolute; inset: 0; border-radius: var(--radius-m); }
.row-link:focus-visible { outline: none; }
.row-link:focus-visible::after { outline: 2px solid var(--accent); outline-offset: -2px; }
.workspace-row:has(.row-link:hover) { background: var(--surface-2); }
/* A project's picture: its first letter on a neutral box until it has a screenshot. */
.workspace-thumb { box-sizing: border-box; display: grid; place-items: center; flex: none; width: 120px; height: 75px; border: 1px solid var(--line); border-radius: var(--radius-s);
  background: var(--surface-2); color: var(--muted); font-size: 24px; font-weight: 600; object-fit: cover; object-position: top; }
/* Tiles: a grid of cards, each a thumbnail above the name and details, with Open site and More under them. */
.workspace-list.tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: var(--space-4); border-top: 0; }
.tiles .workspace-row { align-items: flex-start; align-content: flex-start; padding: var(--space-3); border: 1px solid var(--line); border-radius: var(--radius-l); background: var(--surface); }
.tiles .workspace-row:has(.row-link:hover) { background: var(--surface); border-color: var(--line-strong); }
.tiles .row-link::after { border-radius: var(--radius-l); }
.tiles .workspace-thumb { width: 100%; height: auto; aspect-ratio: 16 / 10; border-radius: var(--radius-m); font-size: 32px; }
.tiles .workspace-row-text { flex-basis: 100%; }
.tiles .workspace-row-actions { flex-basis: 100%; }
.tiles .workspace-row-more { margin-left: auto; }
/* Open site and More sit at the row's end, and on their own line when the row is narrow. */
.workspace-row-actions { display: flex; align-items: center; gap: var(--space-2); margin-left: auto; }
.workspace-open { display: inline-flex; }
.workspace-open.split .workspace-row-open { border-top-right-radius: 0; border-bottom-right-radius: 0; }
.workspace-open-sites { width: 32px; padding: 0; border-left: 0; border-top-left-radius: 0; border-bottom-left-radius: 0; }
.workspace-open-sites svg { width: 16px; height: 16px; }
.workspace-row-open, .workspace-row-more, .workspace-open-sites { position: relative; z-index: 1; }
.workspace-row-more svg { width: 16px; height: 16px; }
/* A project's insights page (and a mockup's): the back link, the name with its sites and Open site, then comments and mockups as rows. */
.project-header { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: var(--space-3) var(--space-4); }
.project-header .heading { flex: 1 1 320px; min-width: 0; }
.project-header .heading h1 { overflow-wrap: anywhere; }
.project-actions { display: flex; align-items: center; gap: var(--space-2); }
.project-sites { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1) var(--space-4); }
.project-site { display: inline-flex; align-items: center; gap: var(--space-2); }
.project-section { display: flex; flex-direction: column; gap: var(--space-3); margin-top: var(--space-6); }
.project-section h2 { margin: 0; font-size: 18px; line-height: 26px; font-weight: 600; }
.insight-row { flex-wrap: nowrap; }
.insight-thumb { width: 96px; height: 60px; }
.insight-row-title { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; padding: 0; border: 0; background: none; font: inherit; font-weight: 500;
  color: var(--text); text-align: left; text-decoration: none; cursor: pointer; }
.insight-status { flex: none; padding: 0 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-size: 12px; line-height: 20px; font-weight: 500; }
.insight-status.resolved { background: var(--surface-2); color: var(--muted); }
.insight-more { align-self: flex-start; }
.load-failed { display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-2) var(--space-3); }
.load-failed .error { margin: 0; }
/* A mockup's page copy: drawn at its own width, scaled to the column, scrolling inside its frame. */
.mockup-copy { display: flex; flex-direction: column; gap: var(--space-2); margin: 0; }
.mockup-stage { position: relative; overflow: hidden; border: 1px solid var(--line); border-radius: var(--radius-m); background: var(--surface); }
.mockup-frame { display: block; border: 0; transform-origin: 0 0; background: #fff; }
.mockup-cover { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--space-2); background: var(--surface); }
.thread-status-error { flex-basis: 100%; margin: 0; }
@media (max-width: 600px) {
  .insight-thumb { width: 72px; height: 45px; }
  .insight-row { flex-wrap: wrap; }
}
.menu .menu-item > svg { flex: none; color: var(--muted); }
.menu .menu-item.danger > svg { color: var(--danger); }
.menu-divider { height: 1px; margin: 4px 0; background: var(--line); }
a.menu-item { box-sizing: border-box; color: var(--text); text-decoration: none; }
/* Delete project confirmation dialog, Project setup danger section, Recently deleted section, and toasts. */
.dialog:has(.delete-dialog) { width: min(520px, calc(100vw - 32px)); }
.delete-dialog { display: flex; flex-direction: column; gap: var(--space-3); margin-top: var(--space-3); }
.delete-dialog-copy { margin: 0; color: var(--text); overflow-wrap: anywhere; }
.delete-dialog-copy strong { font-weight: 600; color: var(--text); }
.delete-dialog-group { display: flex; flex-direction: column; gap: 4px; }
.delete-dialog-label { margin: 0; font-size: 13px; line-height: 18px; font-weight: 600; color: var(--text); }
.delete-dialog-list { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 3px; font-size: 14px; line-height: 20px; color: var(--muted); }
.delete-dialog-field { display: flex; flex-direction: column; gap: 6px; margin-top: 2px; }
.delete-dialog-field label { font-size: 13px; line-height: 18px; color: var(--muted); overflow-wrap: anywhere; }
.delete-dialog-field strong { color: var(--text); font-weight: 600; }
.delete-dialog .error { margin: 0; }
.delete-dialog .ds-actions { margin-top: var(--space-1); }
.restore-limit-dialog { display: flex; flex-direction: column; gap: var(--space-3); margin-top: var(--space-3); }
.restore-limit-dialog p { margin: 0; }
.setup-setting { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); margin-top: var(--space-6); padding-top: var(--space-6); border-top: 1px solid var(--line); }
.setup-setting h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
.setup-setting p { margin: 0; }
.setup-setting .ds-select { min-width: 240px; }
.setup-danger { display: flex; flex-direction: column; align-items: flex-start; gap: var(--space-2); margin-top: var(--space-6); padding-top: var(--space-6); border-top: 1px solid var(--line); }
.setup-danger h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
.setup-danger p { margin: 0; }
.workspace-deleted { display: flex; flex-direction: column; gap: var(--space-3); margin-top: var(--space-6); padding-top: var(--space-6); border-top: 1px solid var(--line); }
.workspace-deleted-head { display: flex; flex-direction: column; gap: var(--space-1); }
.workspace-deleted-toggle { display: inline-flex; align-items: center; gap: var(--space-2); align-self: flex-start; padding: 0; border: 0; background: none; color: var(--text);
  font: 600 18px/26px var(--font); cursor: pointer; }
.workspace-deleted-toggle svg { width: 16px; height: 16px; color: var(--muted); transition: transform 180ms var(--ease); }
.workspace-deleted-toggle[aria-expanded="false"] svg { transform: rotate(-90deg); }
.workspace-deleted-count { font-size: 14px; line-height: 20px; font-weight: 500; color: var(--muted); }
.workspace-thumb.deleted { border-style: dashed; opacity: 0.6; }
.workspace-row-name.deleted { color: var(--muted); }
.deleted-countdown { font-weight: 600; color: var(--text); }
.deleted-countdown.urgent { color: var(--danger); }
.workspace-row-error { flex-basis: 100%; margin: 0; }
.workspace-toast { position: fixed; left: 50%; bottom: 24px; z-index: 900; transform: translateX(-50%); display: inline-flex; align-items: center; gap: var(--space-3);
  box-sizing: border-box; width: max-content; max-width: min(560px, calc(100vw - 32px)); padding: 10px 12px 10px 16px; border: 1px solid var(--line-strong); border-radius: 12px;
  background: var(--text); color: #fff; font: 500 14px/20px var(--font); box-shadow: 0 12px 32px rgb(0 0 0 / 0.18); }
.workspace-toast-text { min-width: 0; overflow-wrap: anywhere; }
.workspace-toast-undo { flex: none; padding: 4px 10px; border: 1px solid rgb(255 255 255 / 0.25); border-radius: 6px; background: transparent; color: #fff;
  font: 600 13px/18px var(--font); cursor: pointer; }
.workspace-toast-undo:hover { background: rgb(255 255 255 / 0.12); }
.workspace-toast-close { flex: none; display: inline-grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px;
  background: transparent; color: rgb(255 255 255 / 0.72); font-size: 16px; line-height: 1; cursor: pointer; }
.workspace-toast-close:hover { color: #fff; background: rgb(255 255 255 / 0.12); }
/* Opening a site where Critiqs may not be: one line, Install on the site and Get the extension, then Open site anyway as a quiet link under them. */
.open-site-lead { margin: 0 0 var(--space-4); color: var(--muted); }
.open-site-actions { flex-wrap: wrap; }
.open-site-anyway { display: block; width: fit-content; margin: var(--space-3) 0 0 auto; font-size: 13px; }
/* Change thumbnail: the current picture at the tile's shape, one line of help, then Use automatic and Upload image. */
.thumbnail-preview { display: block; margin: 0 0 var(--space-3); }
.thumbnail-preview .workspace-thumb { width: 100%; height: auto; aspect-ratio: 16 / 10; border-radius: var(--radius-m); font-size: 32px; }
.thumbnail-lead { margin: 0 0 var(--space-4); color: var(--muted); }
.thumbnail-dialog .error { margin: 0 0 var(--space-3); }

/* A review link's page: its bar and the prototype's frame on the left, Critiqs's panel (fixed, drawn by the panel) on the right. */
.review { position: fixed; top: 0; bottom: 0; left: 0; display: flex; flex-direction: column; min-width: 0;
  font: 14px/20px var(--font); color: var(--text); background: var(--surface-2); -webkit-font-smoothing: antialiased; }
.review button, .review select { font-family: var(--font); }
.review-bar { display: flex; align-items: center; gap: 12px; height: 52px; padding: 0 12px 0 16px; box-sizing: border-box; flex: none;
  background: var(--surface); border-bottom: 1px solid var(--line); }
.review-bar .brand .logo { width: 22px; height: 22px; }
/* The bar's menus open above Critiqs's panel, as the review page's own dialogs do, so a phone's sheet covers none of their items. */
.review-bar .menu { z-index: 2147483646; }
.review-attribution { flex: none; font-size: 12px; line-height: 16px; font-weight: 400; color: var(--faint); text-decoration: none; white-space: nowrap; transition: color 200ms var(--ease); }
.review-attribution:hover { color: var(--muted); text-decoration: underline; text-underline-offset: 2px; }
.review-bar .review-attribution { padding-left: 12px; border-left: 1px solid var(--line); }
.page-attribution { display: flex; align-items: center; padding-top: 24px; }
.review-message-page .page-attribution { box-sizing: border-box; width: 100%; max-width: 600px; margin: 0 auto; padding: 0 32px 24px; }
@media (max-width: 520px) {
  .review-message-page .page-attribution { padding: 0 16px 20px; }
}
.review-source { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; overflow: hidden; white-space: nowrap; }
.review-path { color: var(--muted); overflow: hidden; text-overflow: ellipsis; }
/* The site's name and its chevron: one button that opens the menu of the project's sites. */
.review-site { display: inline-flex; align-items: center; gap: 4px; min-width: 0; height: 32px; padding: 0 6px; border: 0; border-radius: 8px;
  background: transparent; color: var(--text); font: inherit; align-self: center; cursor: pointer; }
.review-site:hover, .review-site[aria-expanded="true"] { background: var(--surface-2); }
.review-site:disabled { opacity: 0.45; cursor: default; }
.review-site strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.review-site svg { flex: none; width: 14px; height: 14px; color: var(--muted); }
.segmented { display: inline-flex; padding: 2px; border-radius: 9px; background: var(--surface-2); border: 1px solid var(--line); flex: none; }
.segmented button { height: 30px; padding: 0 14px; border: 0; border-radius: 7px; background: transparent; color: var(--muted); font-size: 13px; font-weight: 500; cursor: pointer; }
.segmented button[aria-pressed="true"] { background: var(--surface); color: var(--text); box-shadow: 0 1px 2px rgb(0 0 0 / 0.08); }
.review-width select { height: 32px; padding: 0 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface); color: var(--text); font-size: 13px; }
/* The account, on the bar only while the panel's toolbar that holds it isn't shown. */
.review-account { display: inline-flex; align-items: center; gap: 8px; min-width: 0; flex: none; max-width: 200px; color: var(--muted); }
.review-account .account-button { max-width: 100%; }
/* Back to Projects, after the logo; icon-only on a narrow screen. */
.review-back { display: inline-flex; align-items: center; gap: 4px; flex: none; height: 32px; padding: 0 10px 0 6px; border-radius: 8px; color: var(--muted); text-decoration: none; font-size: 13px; font-weight: 500; }
.review-back:hover { background: var(--surface-2); color: var(--text); }
.review.narrow .review-back { width: 32px; padding: 0; justify-content: center; }
.review-strip { margin: 0; padding: 8px 16px; font-size: 13px; line-height: 18px; background: var(--accent-soft); color: var(--text); border-bottom: 1px solid var(--line); flex: none; }
.review-strip.extension { background: #fff7e0; }
.review-strip.problem { background: #fdecea; color: var(--danger); }
.review-strip a { margin-right: 12px; color: var(--accent); }
.review-canvas { flex: 1; min-height: 0; display: flex; justify-content: center; overflow-x: auto; overflow-y: hidden; }
.review-frame { height: 100%; border: 0; background: #fff; box-shadow: 0 0 0 1px var(--line); }
.review-dialog-backdrop { position: fixed; inset: 0; z-index: 2147483646; display: grid; place-items: center; background: rgb(17 17 17 / 0.32); }
.review-dialog { box-sizing: border-box; width: min(400px, calc(100vw - 32px)); padding: 24px; border-radius: 14px; background: var(--surface);
  box-shadow: 0 24px 64px rgb(0 0 0 / 0.24); font: 15px/22px var(--font); color: var(--text); }
.review-dialog h2 { margin: 0 0 6px; font-size: 20px; line-height: 28px; font-weight: 600; }
.review-dialog form { display: flex; flex-direction: column; gap: 12px; margin: 0; }
.review-dialog p { margin: 0; }
.review-field { display: flex; flex-direction: column; gap: 6px; font-size: 14px; font-weight: 500; }
.review-dialog-actions { display: flex; justify-content: flex-end; align-items: center; gap: 8px; margin-top: 4px; }
.review-dialog-actions .quiet { margin-right: auto; }
.review-dialog form > .quiet { align-self: flex-start; }
.review-message { display: flex; flex-direction: column; gap: 12px; padding-top: 40px; }
.review-message h1 { font-size: 28px; line-height: 36px; font-weight: 600; }
.review-links { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.review-link-row { display: flex; align-items: center; gap: 16px; padding: 14px 16px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
.review-link-text { display: flex; flex-direction: column; gap: 2px; flex: 1; min-width: 0; overflow-wrap: anywhere; }
.review-link-actions { display: flex; gap: 8px; flex: none; }
/* A project's Sites page: the back link, the title with Add site, then one row per site, and sharing a build folded below. */
.sites-back { align-self: flex-start; margin: -8px 0 4px -2px; text-decoration: none; }
.sites-back svg { width: 16px; height: 16px; }
.sites-header { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: var(--space-3) var(--space-4); }
.site-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; border-top: 1px solid var(--line); }
.site-row { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2) var(--space-4); padding: var(--space-3) var(--space-2); border-bottom: 1px solid var(--line); }
.site-row-text { display: flex; flex-direction: column; gap: 2px; flex: 1 1 240px; min-width: 0; overflow-wrap: anywhere; }
.site-row-name { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); }
.site-default { padding: 0 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); font-size: 12px; line-height: 20px; font-weight: 500; }
.site-installed { background: var(--surface-2); color: var(--muted); }
.site-row-actions { display: flex; align-items: center; gap: var(--space-2); flex: none; margin-left: auto; }
.site-row-more svg { width: 16px; height: 16px; }
.site-row-error, .site-row .copy-fallback { flex-basis: 100%; margin: 0; }
.sites-notice:empty { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
.share-build summary { cursor: pointer; font-weight: 600; }
.share-build summary .note { font-weight: 400; }
.share-build > .stacked { margin-top: var(--space-4); }
.site-form { display: flex; flex-direction: column; gap: var(--space-3); padding-top: var(--space-1); }
.site-field { display: flex; flex-direction: column; gap: 6px; }
.site-field label { font-size: 13px; line-height: 18px; font-weight: 500; }
.site-field .hint { color: var(--muted); font-weight: 400; }
.share-build, .allow-explainer { margin-top: 32px; padding-top: 24px; border-top: 1px solid var(--line); }
.share-build h2, .allow-setup h2, .allow-explainer h2 { font-size: 18px; line-height: 26px; font-weight: 600; margin: 8px 0 0; }
.allow-explainer ol, .allow-rule-notes { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px; }
.allow-rules { margin: 0; display: flex; flex-direction: column; gap: 10px; }
.allow-rules dt { font-size: 13px; color: var(--muted); }
.allow-rules dd { margin: 2px 0 0; overflow-wrap: anywhere; }
.allow-token code, .allow-proof code { white-space: pre-wrap; overflow-wrap: anywhere; }
.success { color: var(--success); }
.way-card { display: flex; flex-direction: column; gap: 8px; padding: 16px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
.way-card h2 { margin: 0; font-size: 16px; line-height: 24px; font-weight: 600; }
/* A way shown in place among the other ways: as wide as the screen's column. */
.other-ways .way-card { align-self: stretch; margin: 8px 0; }
/* Narrow screens (NARROW_QUERY in ReviewPage.tsx): the panel is a sheet the toolbar opens; the frame takes the width. */
.review.narrow .review-bar { gap: 8px; padding: 0 8px; }
/* A phone: one row whose site takes what's left, so every control stays on screen. */
@media (max-width: 600px) {
  .review.narrow .review-bar { height: auto; min-height: 52px; padding: 6px 8px; flex-wrap: wrap; row-gap: 4px; }
  .review.narrow .review-bar .review-attribution { flex-basis: 100%; padding: 4px 0 0; border-left: 0; border-top: 1px solid var(--line); font-size: 11px; line-height: 16px; }
  /* The site's name is never cut: it wraps if it must, with the path below it on one line. */
  .review.narrow .review-source { flex: 1 1 60px; flex-direction: column; align-items: flex-start; gap: 0; white-space: normal; }
  .review.narrow .review-source strong { overflow-wrap: break-word; line-height: 18px; }
  /* The chevron stays beside the name's first line; a long name wraps beside it rather than pushing it to a line of its own. */
  .review.narrow .review-site { align-items: flex-start; align-self: flex-start; height: auto; max-width: 100%; padding: 2px 6px; text-align: left; }
  .review.narrow .review-site strong { overflow: visible; }
  .review.narrow .review-site svg { margin-top: 2px; }
  .review.narrow .review-path { max-width: 100%; white-space: nowrap; font-size: 12px; line-height: 16px; }
  /* The width keeps to its chosen label, leaving the site's name the room. */
  .review.narrow .review-width select { width: 96px; }
  .review.narrow .review-account { max-width: 120px; }
  /* A shared build's label carries its end date: on a phone it wraps rather than losing it. */
  .review.narrow .review-source.shared { flex-wrap: wrap; white-space: normal; row-gap: 0; line-height: 18px; }
}
`;
