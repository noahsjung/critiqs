// The extension's own cards on the page (sign-in, the page's project, the
// automatic-comments switch), on Critiqs's design system tokens. The sign-in
// card is drawn by the extension's sign-in page with these same styles, in a
// frame placed where the card sits. They sit
// where Critiqs's toolbar sits, at the bottom centre, above it when it shows.
// Each card: a short heading, at most one line under it, one primary action,
// and quiet secondary actions.
export const OVERLAY_STYLES = `
.xt-card { position: fixed; left: 50%; bottom: 72px; transform: translateX(-50%); z-index: 1; box-sizing: border-box;
  width: min(360px, calc(100vw - 32px)); max-height: calc(100vh - 104px); overflow: auto;
  display: flex; flex-direction: column; gap: var(--space-4); padding: var(--space-6) var(--space-4) var(--space-4);
  background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: var(--radius-l); box-shadow: var(--shadow);
  font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; pointer-events: auto; }
.xt-card.alone { bottom: 16px; }
.xt-card h1 { font-size: var(--text-l); font-weight: 600; margin: 0; line-height: 1.3; }
.xt-card .xt-line { margin: calc(var(--space-2) * -1) 0 0; color: var(--muted); overflow-wrap: anywhere; }
.xt-card form { display: flex; flex-direction: column; gap: var(--space-3); margin: 0; }
.xt-card label { display: flex; flex-direction: column; gap: var(--space-1); font-weight: 500; }
.xt-card .ds-actions { display: flex; justify-content: flex-end; gap: var(--space-2); flex-wrap: wrap; }
.xt-card .note { margin: 0; color: var(--muted); font-size: var(--text-s); }
.xt-card .error { margin: 0; color: var(--danger); font-size: var(--text-s); }
.xt-quiet { display: flex; flex-wrap: wrap; gap: var(--space-1); margin-left: calc(var(--space-2) * -1); }
.xt-quiet .btn.ghost { color: var(--muted); font-weight: 400; }
.xt-list { display: flex; flex-direction: column; }
.xt-list .ds-nav-row .value { overflow: hidden; text-overflow: ellipsis; }
.xt-site { font-weight: 500; color: var(--text); }
.xt-who { color: var(--muted); font-size: var(--text-s); overflow-wrap: anywhere; }
.xt-allow { display: block; width: 100%; height: 40px; border: 0; }
/* The sign-in card drawn by the extension's sign-in page in a frame: the frame sits, and looks, where the card does. */
.xt-frame { position: fixed; left: 50%; bottom: 72px; transform: translateX(-50%); z-index: 1; box-sizing: border-box; display: block;
  width: min(360px, calc(100vw - 32px)); margin: 0; padding: 0; border: 0; border-radius: var(--radius-l); box-shadow: var(--shadow);
  background: transparent; color-scheme: normal; pointer-events: auto; }
.xt-frame-back { position: fixed; left: 50%; bottom: 72px; transform: translateX(-50%); z-index: 0; box-sizing: border-box; display: block;
  width: min(360px, calc(100vw - 32px)); background: transparent; pointer-events: auto; }
.xt-covered { position: fixed; left: 50%; transform: translateX(-50%); z-index: 1; box-sizing: border-box; width: min(360px, calc(100vw - 32px));
  margin: 0; padding: var(--space-2) var(--space-3); border-radius: var(--radius-m); background: var(--warning-bg); color: var(--warning-text);
  font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; pointer-events: auto; }
.xt-toast { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); z-index: 2147483000; box-sizing: border-box;
  max-width: min(440px, calc(100vw - 32px)); padding: var(--space-2) var(--space-4); border-radius: var(--radius-m);
  background: var(--text); color: var(--surface); box-shadow: var(--shadow); font: 13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
`;
