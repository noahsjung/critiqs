import { createElement, type ReactNode } from "react";

// Scoped stylesheet for @critiqs/desktop-workflows UI components.
// Tokens mirror packages/react/src/styles.ts and docs/design-system.md.
export const DESKTOP_WORKFLOWS_STYLES = `
.cdw-root {
  --accent: #0d63f3;
  --accent-soft: #e8f0fe;
  --accent-strong: #0b4fc2;
  --text: #1a1a1a;
  --muted: #6b7280;
  --faint: #9ca3af;
  --border: #e5e7eb;
  --hover: #f3f4f6;
  --surface: #ffffff;
  --danger: #c62828;
  --success: #15803d;
  --caution: #d97706;
  --warning-bg: #fff7e0;
  --warning-text: #7a5300;
  --switch-off: #d1d5db;
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-6: 24px;
  --radius-s: 6px;
  --radius-m: 8px;
  --radius-l: 12px;
  --text-xs: 11px;
  --text-s: 12px;
  --text-m: 13px;
  --text-l: 15px;
  --control-height: 32px;
  --row-height: 40px;
  --diff-add-bg: #ecfdf3;
  --diff-add-text: #14532d;
  --diff-del-bg: #fef2f2;
  --diff-del-text: #991b1b;
  --diff-hunk-bg: #f3f4f6;
  --diff-hunk-text: #4b5563;
  --console-bg: #16181d;
  --console-text: #e5e7eb;
  --console-stderr: #fca5a5;
  --console-system: #93c5fd;
  --console-muted: #9ca3af;
  --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;

  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  width: 100%;
  min-width: 0;
  max-width: 100%;
  padding: var(--space-4);
  background: var(--surface);
  color: var(--text);
  font: var(--text-m)/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  text-align: left;
  letter-spacing: normal;
  text-transform: none;
  box-sizing: border-box;
}

.cdw-root *,
.cdw-root *::before,
.cdw-root *::after {
  box-sizing: border-box;
}

:where(.cdw-root) :where(button, input, textarea, select) {
  font: inherit;
  color: inherit;
}

.cdw-root button {
  cursor: pointer;
}

.cdw-root button:disabled {
  cursor: default;
}

.cdw-root :focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.cdw-tabular {
  font-variant-numeric: tabular-nums;
}

.cdw-mono {
  font-family: var(--mono);
  font-size: var(--text-s);
}

.cdw-break {
  overflow-wrap: anywhere;
  word-break: break-word;
}

.cdw-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  margin: 0;
  min-width: 0;
}

/* Header & steps */
.cdw-dialog-header {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: 28px;
}

.cdw-dialog-header h2,
.cdw-dialog-header h3 {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: var(--text-l);
  font-weight: 600;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cdw-dialog-header > .cdw-icon-btn:first-child {
  margin-left: calc(-1 * var(--space-2));
}

.cdw-dialog-header > .cdw-icon-btn:last-child {
  margin-right: calc(-1 * var(--space-2));
}

.cdw-steps {
  display: inline-flex;
  flex: none;
  gap: var(--space-1);
}

.cdw-steps i {
  display: block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--border);
}

.cdw-steps i.on {
  background: var(--accent);
}

/* Layout */
.cdw-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

.cdw-group {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.cdw-group-label {
  margin: 0 0 var(--space-1);
  font-size: var(--text-s);
  font-weight: 600;
  color: var(--muted);
}

.cdw-divider {
  border: 0;
  border-top: 1px solid var(--border);
  margin: 0;
}

.cdw-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.cdw-section + .cdw-section {
  padding-top: var(--space-3);
  border-top: 1px solid var(--border);
}

.cdw-section-title {
  margin: 0;
  font-size: var(--text-m);
  font-weight: 600;
  color: var(--text);
}

.cdw-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: var(--row-height);
  min-width: 0;
}

.cdw-row-wrap {
  flex-wrap: wrap;
}

.cdw-row-label {
  min-width: 0;
  color: var(--text);
}

.cdw-row-value {
  min-width: 0;
  color: var(--muted);
  text-align: right;
  overflow-wrap: anywhere;
}

.cdw-row-control {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  min-width: 0;
  max-width: 100%;
  flex-wrap: wrap;
}

.cdw-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.cdw-stack-tight {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.cdw-inline {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  flex-wrap: wrap;
}

.cdw-inline-nowrap {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  min-width: 0;
}

.cdw-between {
  justify-content: space-between;
}

.cdw-grow {
  flex: 1 1 200px;
  min-width: 0;
}

.cdw-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
  flex-wrap: wrap;
  padding-top: var(--space-2);
  border-top: 1px solid var(--border);
}

.cdw-actions-between {
  justify-content: space-between;
}

.cdw-note {
  margin: 0;
  font-size: var(--text-s);
  color: var(--muted);
  overflow-wrap: anywhere;
}

.cdw-error-text {
  margin: 0;
  font-size: var(--text-s);
  color: var(--danger);
  overflow-wrap: anywhere;
}

/* Rows */
.cdw-nav-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--row-height);
  width: calc(100% + 2 * var(--space-2));
  margin: 0 calc(-1 * var(--space-2));
  padding: var(--space-1) var(--space-2);
  border: 0;
  border-radius: var(--radius-m);
  background: none;
  text-align: left;
}

.cdw-nav-row:hover:not(:disabled) {
  background: var(--hover);
}

.cdw-nav-row:disabled {
  opacity: 0.5;
}

.cdw-nav-row .cdw-nav-label {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.cdw-nav-row .cdw-nav-value {
  color: var(--muted);
  font-size: var(--text-s);
  text-align: right;
  overflow-wrap: anywhere;
}

.cdw-nav-row svg {
  flex: none;
  color: var(--faint);
}

.cdw-choice-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
}

.cdw-choice-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  width: 100%;
  min-height: var(--row-height);
  padding: var(--space-2) var(--space-2);
  border: 0;
  border-bottom: 1px solid var(--border);
  background: transparent;
  text-align: left;
}

.cdw-choice-row:last-child {
  border-bottom: 0;
}

.cdw-choice-row:hover:not(:disabled) {
  background: var(--hover);
}

.cdw-choice-row[aria-pressed="true"] {
  background: var(--accent-soft);
}

.cdw-choice-row[aria-pressed="true"] .cdw-choice-title {
  color: var(--accent-strong);
}

.cdw-choice-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.cdw-choice-title {
  font-weight: 500;
  color: var(--text);
}

.cdw-choice-meta {
  font-size: var(--text-s);
  color: var(--muted);
  overflow-wrap: anywhere;
}

.cdw-choice-side {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  font-size: var(--text-s);
  color: var(--muted);
}

.cdw-choice-check {
  display: inline-flex;
  color: var(--accent);
}

/* Controls */
.cdw-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: var(--control-height);
  padding: 5px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-s);
  background: var(--surface);
  color: var(--text);
  font-weight: 500;
  line-height: 18px;
  white-space: nowrap;
}

.cdw-btn:hover:not(:disabled) {
  background: var(--hover);
}

.cdw-btn:disabled {
  opacity: 0.5;
}

.cdw-btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}

.cdw-btn-primary:hover:not(:disabled) {
  background: var(--accent-strong);
  border-color: var(--accent-strong);
}

.cdw-btn-danger {
  color: var(--danger);
}

.cdw-btn-danger.cdw-btn-solid {
  background: var(--danger);
  border-color: var(--danger);
  color: #ffffff;
}

.cdw-btn-danger.cdw-btn-solid:hover:not(:disabled) {
  filter: brightness(0.92);
}

.cdw-btn-ghost {
  border-color: transparent;
  background: transparent;
}

.cdw-btn-ghost:hover:not(:disabled) {
  background: var(--hover);
}

.cdw-btn-small {
  min-height: 28px;
  padding: 3px 8px;
  font-size: var(--text-s);
}

.cdw-icon-btn {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-s);
  background: transparent;
  color: var(--muted);
}

.cdw-icon-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.cdw-field-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.cdw-field-label {
  font-size: var(--text-s);
  font-weight: 500;
  color: var(--text);
}

.cdw-field {
  width: 100%;
  min-width: 0;
  min-height: var(--control-height);
  padding: 5px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-m);
  background: var(--surface);
  color: var(--text);
}

.cdw-field::placeholder {
  color: var(--faint);
}

.cdw-field:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.cdw-field-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  min-width: 0;
}

.cdw-field-row .cdw-field {
  flex: 1 1 200px;
}

.cdw-select-native {
  min-height: var(--control-height);
  min-width: 160px;
  max-width: 100%;
  padding: 0 var(--space-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-m);
  background: var(--surface);
  color: var(--text);
  font-weight: 500;
}

.cdw-select-native:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.cdw-segmented {
  display: inline-flex;
  flex-wrap: wrap;
  border: 1px solid var(--border);
  border-radius: var(--radius-m);
  padding: 2px;
  gap: 2px;
  background: var(--surface);
  max-width: 100%;
}

.cdw-segmented button {
  border: 0;
  background: none;
  border-radius: var(--radius-s);
  padding: 4px 10px;
  font-size: var(--text-s);
  font-weight: 500;
  color: var(--muted);
  white-space: nowrap;
}

.cdw-segmented button:hover:not(:disabled) {
  color: var(--text);
}

.cdw-segmented button[aria-pressed="true"] {
  background: var(--hover);
  color: var(--text);
  font-weight: 600;
}

.cdw-switch {
  position: relative;
  flex: none;
  width: 32px;
  height: 18px;
  padding: 2px;
  border: 0;
  border-radius: 9px;
  background: var(--switch-off);
}

.cdw-switch span {
  display: block;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--surface);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.2);
  transition: transform 0.15s ease;
}

.cdw-switch[aria-checked="true"] {
  background: var(--accent);
}

.cdw-switch[aria-checked="true"] span {
  transform: translateX(14px);
}

.cdw-switch:disabled {
  opacity: 0.5;
}

/* Status pills & notices */
.cdw-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  flex: none;
  min-height: 22px;
  padding: 1px var(--space-2);
  border-radius: 999px;
  font-size: var(--text-s);
  font-weight: 500;
  line-height: 18px;
  white-space: nowrap;
  background: var(--hover);
  color: var(--muted);
}

.cdw-pill svg {
  flex: none;
}

.cdw-pill-pass,
.cdw-pill-running {
  background: var(--diff-add-bg);
  color: var(--success);
}

.cdw-pill-warn,
.cdw-pill-starting {
  background: var(--warning-bg);
  color: var(--warning-text);
}

.cdw-pill-fail {
  background: var(--diff-del-bg);
  color: var(--danger);
}

.cdw-pill-info {
  background: var(--accent-soft);
  color: var(--accent-strong);
}

.cdw-banner {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-m);
  font-size: var(--text-s);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.cdw-banner svg {
  flex: none;
  margin-top: 2px;
}

.cdw-banner-error {
  background: var(--diff-del-bg);
  color: var(--diff-del-text);
}

.cdw-banner-warning {
  background: var(--warning-bg);
  color: var(--warning-text);
}

.cdw-banner-info {
  background: var(--accent-soft);
  color: var(--accent-strong);
}

.cdw-banner-success {
  background: var(--diff-add-bg);
  color: var(--diff-add-text);
}

.cdw-confirm {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border-radius: var(--radius-m);
  background: var(--warning-bg);
  color: var(--warning-text);
  font-size: var(--text-s);
}

.cdw-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  flex-wrap: wrap;
}

/* Disclosures */
.cdw-details {
  border-top: 1px solid var(--border);
  padding-top: var(--space-2);
}

.cdw-details summary {
  cursor: pointer;
  font-size: var(--text-s);
  font-weight: 500;
  color: var(--muted);
  user-select: none;
}

.cdw-details summary:hover {
  color: var(--text);
}

.cdw-details[open] summary {
  margin-bottom: var(--space-2);
}

/* Diff viewer */
.cdw-diff-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}

.cdw-diff-file {
  border: 1px solid var(--border);
  border-radius: var(--radius-m);
  overflow: hidden;
  min-width: 0;
}

.cdw-diff-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
  padding: var(--space-2) var(--space-3);
  background: var(--hover);
  border-bottom: 1px solid var(--border);
  font-size: var(--text-s);
}

.cdw-diff-path {
  font-family: var(--mono);
  font-weight: 600;
  color: var(--text);
  min-width: 0;
  overflow-wrap: anywhere;
}

.cdw-diff-counts {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  flex: none;
  font-family: var(--mono);
  font-variant-numeric: tabular-nums;
}

.cdw-diff-count-add {
  color: var(--diff-add-text);
}

.cdw-diff-count-del {
  color: var(--diff-del-text);
}

.cdw-diff-pre {
  margin: 0;
  padding: var(--space-1) 0;
  overflow-x: auto;
  font: var(--text-s)/1.5 var(--mono);
  background: var(--surface);
  color: var(--text);
}

.cdw-diff-line {
  display: block;
  padding: 0 var(--space-3);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  width: 100%;
}

.cdw-diff-add {
  background: var(--diff-add-bg);
  color: var(--diff-add-text);
}

.cdw-diff-del {
  background: var(--diff-del-bg);
  color: var(--diff-del-text);
}

.cdw-diff-hunk {
  background: var(--diff-hunk-bg);
  color: var(--diff-hunk-text);
}

.cdw-diff-meta {
  color: var(--muted);
}

.cdw-code-inline {
  padding: 2px 6px;
  border-radius: var(--radius-s);
  background: var(--hover);
  font: var(--text-s)/1.4 var(--mono);
  overflow-wrap: anywhere;
}

/* Stages & checks */
.cdw-stage-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.cdw-stage-item {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-m);
  color: var(--muted);
}

.cdw-stage-item.active {
  color: var(--text);
  font-weight: 500;
}

.cdw-stage-item.done {
  color: var(--success);
}

.cdw-stage-item.error {
  color: var(--danger);
}

.cdw-stage-dot {
  width: 8px;
  height: 8px;
  margin: 0 3px;
  border-radius: 50%;
  background: var(--border);
  flex: none;
}

.cdw-check-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.cdw-check-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  padding: var(--space-2) 0;
  border-bottom: 1px solid var(--border);
  min-width: 0;
}

.cdw-check-item:last-child {
  border-bottom: 0;
}

.cdw-check-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.cdw-check-name {
  font-weight: 500;
  color: var(--text);
}

.cdw-check-detail {
  font-size: var(--text-s);
  color: var(--muted);
  overflow-wrap: anywhere;
}

.cdw-next-steps {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  font-size: var(--text-s);
  color: var(--text);
}

/* Console / live logs */
.cdw-log-toolbar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex-wrap: wrap;
  min-width: 0;
}

.cdw-search-wrap {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1 1 160px;
  min-width: 0;
}

.cdw-search-wrap svg {
  position: absolute;
  left: var(--space-2);
  color: var(--faint);
  pointer-events: none;
}

.cdw-search-wrap .cdw-field {
  padding-left: 28px;
  min-height: 28px;
  font-size: var(--text-s);
}

.cdw-log-count {
  font-size: var(--text-s);
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.cdw-console {
  min-height: 160px;
  max-height: 320px;
  overflow: auto;
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-m);
  background: var(--console-bg);
  color: var(--console-text);
  font: var(--text-s)/1.5 var(--mono);
  min-width: 0;
}

.cdw-console-empty {
  color: var(--console-muted);
  padding: var(--space-2) 0;
}

.cdw-log-line {
  display: flex;
  align-items: baseline;
  gap: var(--space-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.cdw-log-time {
  flex: none;
  color: var(--console-muted);
  font-variant-numeric: tabular-nums;
  user-select: none;
}

.cdw-log-stream {
  flex: none;
  font-size: var(--text-xs);
  color: var(--console-muted);
  user-select: none;
}

.cdw-log-stdout {
  color: var(--console-text);
}

.cdw-log-stderr {
  color: var(--console-stderr);
}

.cdw-log-stderr .cdw-log-stream {
  color: var(--console-stderr);
}

.cdw-log-system {
  color: var(--console-system);
}

.cdw-log-system .cdw-log-stream {
  color: var(--console-system);
}

/* URL bar in dev server drawer */
.cdw-url-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--border);
  border-radius: var(--radius-m);
  background: var(--surface);
  min-width: 0;
}

.cdw-url-text {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--text);
  font-family: var(--mono);
  font-size: var(--text-s);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.cdw-url-text svg {
  flex: none;
  color: var(--success);
}

/* Spinner */
.cdw-spinner {
  display: inline-block;
  flex: none;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid var(--accent-soft);
  border-top-color: var(--accent);
  animation: cdw-spin 0.8s linear infinite;
}

@keyframes cdw-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (max-width: 520px) {
  .cdw-root {
    padding: var(--space-3);
  }

  .cdw-row {
    flex-wrap: wrap;
    gap: var(--space-1) var(--space-2);
  }

  .cdw-row-value {
    text-align: left;
  }

  .cdw-row-control {
    justify-content: flex-start;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cdw-switch span {
    transition: none;
  }

  .cdw-spinner {
    animation-duration: 2.4s;
  }
}

@media (forced-colors: active) {
  .cdw-pill,
  .cdw-switch,
  .cdw-segmented button[aria-pressed="true"] {
    border: 1px solid CanvasText;
  }
}
`;

export function DesktopWorkflowStyles(): ReactNode {
  return createElement("style", { "data-critiqs-desktop-workflows": "" }, DESKTOP_WORKFLOWS_STYLES);
}
