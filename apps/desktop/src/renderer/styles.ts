import { WORKSPACE_TOKENS_CSS } from "@critiqs/workspace-ui";

/**
 * Critiqs Desktop shell stylesheet composed on top of `@critiqs/workspace-ui`
 * tokens so the desktop app matches `apps/web` and `docs/design-system.md`.
 */
export const DESKTOP_STYLES = `${WORKSPACE_TOKENS_CSS}
:root {
  --caution: #8a5a00;
  --caution-bg: #fff7e0;
  --caution-line: #ecd392;
  --shadow-modal: 0 24px 60px -16px rgb(17 17 17 / 0.2), 0 2px 8px -2px rgb(17 17 17 / 0.08);
  --shadow-menu: 0 12px 32px -8px rgb(17 17 17 / 0.14), 0 2px 6px -1px rgb(17 17 17 / 0.06);
}

*, *::before, *::after { box-sizing: border-box; }

html, body, #root {
  margin: 0;
  padding: 0;
  height: 100%;
  overflow: hidden;
  background: var(--bg);
  color: var(--text);
  font: 13px/18px var(--font);
  -webkit-font-smoothing: antialiased;
}

button, input, select, textarea { font-family: var(--font); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.desktop-shell {
  display: flex;
  flex-direction: row;
  width: 100%;
  height: 100vh;
  overflow: hidden;
  background: var(--bg);
}

.desktop-fallback {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100vh;
  padding: var(--space-6);
  background-color: var(--bg);
  background-image: radial-gradient(circle at 1px 1px, rgb(17 17 17 / 0.06) 1px, transparent 0);
  background-size: 24px 24px;
}

.desktop-fallback-card {
  max-width: 420px;
  padding: var(--space-6);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

/* Sidebar */
.sidebar {
  width: 268px;
  flex: 0 0 268px;
  height: 100%;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border-right: 1px solid var(--line);
  min-width: 0;
}

.sidebar-header {
  height: 48px;
  flex: 0 0 48px;
  padding: 0 var(--space-3);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  border-bottom: 1px solid var(--line);
}

.sidebar-brand {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text);
}

.sidebar-logo {
  width: 20px;
  height: 20px;
  flex: none;
}

.sidebar-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}

.sidebar-controls {
  padding: var(--space-2) var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  border-bottom: 1px solid var(--line);
}

.sidebar-search {
  height: 32px;
  padding: 0 10px;
  border-radius: var(--radius-s);
  font-size: 13px;
  line-height: 18px;
}

.sidebar-org-select {
  height: 30px;
  padding: 0 8px;
  border-radius: var(--radius-s);
  font-size: 12px;
  line-height: 16px;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--line);
}

.sidebar-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: var(--space-3) var(--space-2);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.sidebar-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.sidebar-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: 0 var(--space-2);
  margin-bottom: 2px;
}

.sidebar-section-title {
  margin: 0;
  font-size: 11px;
  line-height: 16px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--faint);
}

.sidebar-org-label {
  margin: var(--space-2) var(--space-2) 2px;
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sidebar-item.workspace-row {
  position: relative;
  display: flex;
  align-items: flex-start;
  flex-wrap: nowrap;
  gap: var(--space-2);
  padding: 7px var(--space-2);
  border-bottom: 0;
  border-radius: var(--radius-m);
  transition: background-color 140ms var(--ease);
}

.sidebar-item.workspace-row:hover {
  background: var(--surface-2);
}

.sidebar-item.workspace-row[data-selected="true"] {
  background: var(--accent-soft);
}

.sidebar-item .workspace-thumb {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-s);
  font-size: 12px;
  font-weight: 600;
  flex: 0 0 28px;
  margin-top: 1px;
}

.sidebar-item .workspace-row-text {
  flex: 1 1 auto;
  min-width: 0;
  gap: 2px;
  overflow-wrap: break-word;
}

.sidebar-item .workspace-row-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.sidebar-item .workspace-row-name {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  border: 0;
  background: none;
  text-align: left;
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
  color: var(--text);
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-item[data-selected="true"] .workspace-row-name {
  font-weight: 600;
}

.sidebar-item .note {
  font-size: 11px;
  line-height: 15px;
  color: var(--muted);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.sidebar-item .workspace-row-actions {
  margin-left: 0;
  flex: none;
}

.sidebar-row-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  min-width: 0;
}

.sidebar-folder-tag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  max-width: 100%;
  color: var(--faint);
  font-size: 11px;
  line-height: 15px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sidebar-folder-tag svg {
  width: 11px;
  height: 11px;
  flex: none;
}

.sidebar-empty {
  padding: var(--space-2);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  color: var(--muted);
  font-size: 12px;
  line-height: 17px;
}

.sidebar-error {
  margin: 0 var(--space-2);
  padding: 6px 8px;
  border-radius: var(--radius-s);
  background: color-mix(in srgb, var(--danger) 8%, var(--surface));
  color: var(--danger);
  font-size: 12px;
  line-height: 16px;
}

.sidebar-footer {
  flex: 0 0 auto;
  border-top: 1px solid var(--line);
  padding: var(--space-2) var(--space-3);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  background: var(--surface);
}

.sidebar-quick-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.sidebar-slot-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  min-width: 0;
}

.account-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  padding-top: var(--space-1);
  border-top: 1px solid var(--line);
}

.account-row .workspace-thumb {
  width: 28px;
  height: 28px;
  border-radius: 999px;
  font-size: 12px;
  flex: 0 0 28px;
}

.account-row-text {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.account-row-name {
  font-size: 13px;
  line-height: 17px;
  font-weight: 500;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.account-row-email {
  font-size: 11px;
  line-height: 15px;
  color: var(--faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Main workspace column */
.workspace-column {
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg);
}

/* Browser toolbar */
.browser-toolbar {
  height: 48px;
  flex: 0 0 48px;
  padding: 0 var(--space-3);
  display: flex;
  align-items: center;
  gap: var(--space-2);
  background: var(--surface);
  border-bottom: 1px solid var(--line);
  min-width: 0;
}

.toolbar-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius-s);
  background: transparent;
  color: var(--muted);
  cursor: pointer;
  flex: none;
  transition: background-color 140ms var(--ease), color 140ms var(--ease), border-color 140ms var(--ease);
}

.icon-btn:hover:not(:disabled) {
  background: var(--surface-2);
  color: var(--text);
}

.icon-btn:disabled {
  opacity: 0.38;
  cursor: default;
}

.icon-btn[aria-pressed="true"] {
  background: var(--accent-soft);
  color: var(--accent);
}

.icon-btn.small {
  width: 24px;
  height: 24px;
}

.icon-btn.caution {
  background: var(--caution-bg);
  border-color: var(--caution-line);
  color: var(--caution);
}

.address-form {
  flex: 1 1 200px;
  min-width: 120px;
  display: flex;
  flex-direction: column;
  position: relative;
}

.address-input {
  width: 100%;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
  background: var(--bg);
  color: var(--text);
  font: 13px/18px var(--mono);
  transition: border-color 140ms var(--ease), box-shadow 140ms var(--ease), background-color 140ms var(--ease);
}

.address-input::placeholder {
  font-family: var(--font);
  color: var(--faint);
}

.address-input:hover { border-color: var(--line-strong); }
.address-input:focus {
  outline: none;
  background: var(--surface);
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.address-input[aria-invalid="true"] { border-color: var(--danger); }

.address-error {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 20;
  padding: 4px 8px;
  border: 1px solid color-mix(in srgb, var(--danger) 30%, var(--line));
  border-radius: var(--radius-s);
  background: var(--surface);
  color: var(--danger);
  font-size: 11px;
  line-height: 15px;
  box-shadow: var(--shadow-menu);
  white-space: nowrap;
}

/* Segmented viewport presets */
.viewport-segmented {
  height: 32px;
  padding: 2px;
  display: inline-flex;
  align-items: center;
  border-radius: var(--radius-m);
  background: var(--surface-2);
  border: 1px solid var(--line);
  flex: none;
}

.viewport-segmented button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--muted);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms var(--ease), color 140ms var(--ease);
}

.viewport-segmented button svg {
  width: 14px;
  height: 14px;
  flex: none;
}

.viewport-segmented button:hover {
  color: var(--text);
}

.viewport-segmented button[aria-pressed="true"] {
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.08);
}

.external-browser-btn {
  height: 32px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 500;
  gap: 6px;
  flex: none;
}

.external-browser-btn svg {
  width: 14px;
  height: 14px;
}

/* Status pills */
.status-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--muted);
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
  white-space: nowrap;
  flex: none;
}

button.status-pill {
  cursor: pointer;
  transition: border-color 140ms var(--ease), background-color 140ms var(--ease), color 140ms var(--ease);
}

button.status-pill:disabled {
  cursor: default;
}

.status-pill.overlay-btn {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
}

.status-pill.compact {
  height: 18px;
  padding: 0 6px;
  font-size: 10px;
  line-height: 14px;
}

.status-pill.active,
.status-pill.cloud {
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 28%, var(--line));
  color: var(--accent);
}

.status-pill.built-in,
.status-pill.success {
  background: color-mix(in srgb, var(--success) 10%, var(--surface));
  border-color: color-mix(in srgb, var(--success) 30%, var(--line));
  color: var(--success);
}

.status-pill.error {
  background: color-mix(in srgb, var(--danger) 8%, var(--surface));
  border-color: color-mix(in srgb, var(--danger) 30%, var(--line));
  color: var(--danger);
}

.status-pill.caution {
  background: var(--caution-bg);
  border-color: var(--caution-line);
  color: var(--caution);
}

.status-pill.local {
  background: var(--surface-2);
  border-color: var(--line);
  color: var(--muted);
}

.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex: none;
}

/* Compact project header bar */
.project-header {
  height: 40px;
  flex: 0 0 40px;
  padding: 0 var(--space-3);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  background: var(--surface);
  border-bottom: 1px solid var(--line);
  min-width: 0;
  overflow: hidden;
}

.project-header-main,
.project-header-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.project-header-main { flex: 1 1 auto; }
.project-header-actions { flex: 0 0 auto; }

.project-header-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-sites {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}

.project-site {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
}

.project-header-folder {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--line);
  border-radius: var(--radius-s);
  background: var(--bg);
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.project-header-folder:hover {
  border-color: var(--line-strong);
  color: var(--text);
  background: var(--surface-2);
}

.project-header-folder svg {
  width: 13px;
  height: 13px;
  flex: none;
}

/* Preview stage */
.preview-stage {
  flex: 1 1 auto;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
  background-color: var(--bg);
  background-image: radial-gradient(circle at 1px 1px, rgb(17 17 17 / 0.06) 1px, transparent 0);
  background-size: 24px 24px;
  overflow: hidden;
}

.stage-banner {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 8px var(--space-4);
  border-bottom: 1px solid var(--line);
  background: var(--surface);
  font-size: 12px;
  line-height: 17px;
  color: var(--text);
}

.stage-banner.caution {
  background: var(--caution-bg);
  border-bottom-color: var(--caution-line);
  color: var(--caution);
}

.stage-banner.error {
  background: color-mix(in srgb, var(--danger) 6%, var(--surface));
  border-bottom-color: color-mix(in srgb, var(--danger) 25%, var(--line));
  color: var(--danger);
}

.stage-banner-actions {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
}

.stage-frame-strip {
  flex: 0 0 28px;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  padding: 0 var(--space-3);
}

.stage-frame-label {
  width: 100%;
  height: 22px;
  padding: 0 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border: 1px solid var(--line);
  border-bottom: 0;
  border-radius: 8px 8px 0 0;
  background: var(--surface);
  color: var(--muted);
  font: 500 11px/16px var(--mono);
}

.stage-viewport {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
}

.stage-empty {
  max-width: 460px;
  padding: var(--space-6);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  background: var(--surface);
  box-shadow: 0 1px 3px rgb(17 17 17 / 0.04);
}

.stage-empty h1 {
  margin: 0;
  font-size: 18px;
  line-height: 24px;
  font-weight: 600;
  letter-spacing: -0.015em;
}

.stage-empty p {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
  line-height: 19px;
}

.stage-empty-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.stage-drawer {
  flex: 0 0 auto;
  border-top: 1px solid var(--line);
  background: var(--surface);
}

/* Ghost/compact buttons */
.btn.small {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 500;
  border-radius: var(--radius-s);
  gap: 5px;
}

.btn.tiny {
  height: 24px;
  padding: 0 8px;
  font-size: 11px;
  font-weight: 500;
  border-radius: var(--radius-s);
  gap: 4px;
}

.btn.ghost {
  border-color: transparent;
  background: transparent;
  color: var(--muted);
}

.btn.ghost:hover:not(:disabled) {
  background: var(--surface-2);
  border-color: transparent;
  color: var(--text);
}

.btn.full { width: 100%; }

/* Menus (for workspace-ui RowMenu) */
.menu {
  z-index: 60;
  min-width: 180px;
  padding: 4px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: var(--shadow-menu);
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 0;
  border-radius: var(--radius-s);
  background: transparent;
  color: var(--text);
  font-size: 13px;
  line-height: 18px;
  text-align: left;
  text-decoration: none;
  cursor: pointer;
}

.menu-item:hover,
.menu-item:focus-visible {
  background: var(--surface-2);
  outline: none;
}

.menu-item.danger { color: var(--danger); }
.menu-item > svg { width: 14px; height: 14px; flex: none; color: var(--muted); }
.menu-item.danger > svg { color: var(--danger); }
.menu-item .detail { margin-left: auto; font-size: 11px; color: var(--faint); }
.menu-divider { height: 1px; margin: 4px 0; background: var(--line); }

/* Modals */
.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: grid;
  place-items: center;
  padding: var(--space-4);
  background: rgb(17 17 17 / 0.28);
}

.modal-sheet {
  width: 100%;
  max-width: 460px;
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-4) var(--space-6) var(--space-6);
  border: 1px solid var(--line);
  border-radius: var(--radius-l);
  background: var(--surface);
  box-shadow: var(--shadow-modal);
}

.modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}

.modal-header h2 {
  margin: 0;
  font-size: 16px;
  line-height: 22px;
  font-weight: 600;
  letter-spacing: -0.015em;
}

.modal-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.modal-note {
  margin: 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--muted);
}

.modal-caution {
  padding: 10px 12px;
  border: 1px solid var(--caution-line);
  border-radius: var(--radius-m);
  background: var(--caution-bg);
  color: var(--caution);
  font-size: 12px;
  line-height: 17px;
}

.modal-error {
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--danger) 28%, var(--line));
  border-radius: var(--radius-m);
  background: color-mix(in srgb, var(--danger) 6%, var(--surface));
  color: var(--danger);
  font-size: 12px;
  line-height: 17px;
}

.modal-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  padding-top: var(--space-1);
}

.modal-actions.split {
  justify-content: space-between;
}

.modal-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.modal-field label {
  font-size: 12px;
  line-height: 16px;
  font-weight: 500;
  color: var(--text);
}

.modal-field .field {
  height: 36px;
  font-size: 13px;
  line-height: 18px;
}

.modal-field-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.modal-field-row .field { flex: 1 1 auto; min-width: 0; }

.modal-select {
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
}

/* Device sign-in code display */
.device-code-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-m);
  background: var(--bg);
}

.device-code {
  font: 600 24px/32px var(--mono);
  letter-spacing: 0.14em;
  color: var(--text);
  user-select: all;
}

.device-url {
  font: 12px/18px var(--mono);
  color: var(--muted);
  overflow-wrap: anywhere;
}

.device-wait-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: 12px;
  line-height: 17px;
  color: var(--muted);
}

.spinner {
  width: 14px;
  height: 14px;
  flex: none;
  border: 2px solid var(--line);
  border-top-color: var(--text);
  border-radius: 50%;
  animation: desktop-spin 800ms linear infinite;
}

.copy-fallback {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
}

.copy-fallback .note {
  font-size: 12px;
  line-height: 16px;
}

@keyframes desktop-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .spinner { animation: none; }
}
`;
