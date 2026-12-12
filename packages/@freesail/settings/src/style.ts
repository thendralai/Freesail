// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * The menu's and the gate's look: one stylesheet, added to the page once.
 * Colours are CSS custom properties, so an app sets its own on any parent:
 * `--fs-settings-bg`, `--fs-settings-fg`, `--fs-settings-muted`,
 * `--fs-settings-raised`, `--fs-settings-primary`, `--fs-settings-negative`,
 * `--fs-settings-note`, `--fs-settings-font`.
 */

const CSS = `
.fs-settings, .fs-gate {
  --_bg: var(--fs-settings-bg, rgba(20, 32, 46, 0.97));
  --_fg: var(--fs-settings-fg, #f1ece0);
  --_muted: var(--fs-settings-muted, #c9c2b4);
  --_raised: var(--fs-settings-raised, rgba(255, 255, 255, 0.08));
  --_primary: var(--fs-settings-primary, #3d7bd9);
  --_negative: var(--fs-settings-negative, #c2410c);
  --_note: var(--fs-settings-note, #f2a93b);
  font-family: var(--fs-settings-font, system-ui, sans-serif);
}
.fs-settings-toggle {
  padding: 9px 20px; border: 1px solid rgba(241, 236, 224, 0.35); border-radius: 999px;
  background: var(--_raised); color: var(--_fg); font: 600 15px var(--fs-settings-font, system-ui, sans-serif); cursor: pointer;
}
.fs-settings-menu {
  margin-top: 8px; box-sizing: border-box; width: 340px; max-width: calc(100vw - 32px); text-align: left;
  padding: 12px 14px; border-radius: 14px; background: var(--_bg); color: var(--_fg);
  font-size: 15px; line-height: 1.4; box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45);
}
.fs-settings-heading {
  margin: 12px 0 2px; font-weight: 700; font-size: 13px; letter-spacing: 0.04em; text-transform: uppercase; color: var(--_muted);
}
.fs-settings-level > .fs-settings-heading:first-child { margin-top: 0; }
.fs-settings-muted { color: var(--_muted); font-size: 13px; }
.fs-settings-text { margin-bottom: 4px; }
.fs-settings-item, .fs-gate-button {
  display: block; width: 100%; margin-top: 6px; padding: 9px 12px; border: 0; border-radius: 10px; text-align: left;
  font: 600 15px var(--fs-settings-font, system-ui, sans-serif); cursor: pointer;
  background: var(--_raised); color: var(--_fg);
}
.fs-settings-item[data-look="primary"], .fs-gate-button[data-look="primary"] { background: var(--_primary); color: #fff; }
.fs-settings-item[data-look="negative"] { background: var(--_negative); color: #fff; }
.fs-settings-item:disabled, .fs-gate-button:disabled { opacity: 0.6; cursor: default; }
.fs-settings-row {
  display: flex; align-items: center; gap: 12px; margin-top: 6px; padding: 8px 12px; border-radius: 10px;
  background: var(--_raised); cursor: pointer;
}
.fs-settings-row > span { flex: 1; }
.fs-settings-row input { width: 22px; height: 22px; accent-color: var(--_primary); }
.fs-settings-permission { margin-top: 6px; padding: 8px 12px; border-radius: 10px; background: var(--_raised); }
.fs-settings-permission-head { display: flex; align-items: center; gap: 12px; }
.fs-settings-permission-head > :first-child { flex: 1; font-weight: 600; }
.fs-settings-status { font-weight: 600; color: var(--_muted); }
.fs-settings-title { font-weight: 600; }
.fs-settings-note { margin-top: 8px; color: var(--_note); min-height: 1em; }
.fs-settings-confirm > div { margin-top: 8px; }
.fs-gate {
  position: fixed; inset: 0; z-index: 20; display: flex; align-items: center; justify-content: center;
  padding: 16px; background: rgba(8, 14, 20, 0.6);
}
.fs-gate-dialog {
  width: 380px; max-width: 100%; padding: 20px; border-radius: 16px; background: var(--_bg);
  color: var(--_fg); font-size: 16px; line-height: 1.45; box-shadow: 0 10px 40px rgba(0, 0, 0, 0.5);
}
.fs-gate-dialog h2 { margin: 0 0 8px; font-size: 19px; }
.fs-gate-dialog p { margin: 0 0 8px; }
.fs-gate-button { margin-top: 10px; padding: 11px 14px; font-size: 16px; }
`;

let added = false;

/** Add the stylesheet to the page, once. */
export function addStyle(): void {
  if (added || typeof document === 'undefined') return;
  added = true;
  const style = document.createElement('style');
  style.setAttribute('data-freesail', 'settings');
  style.textContent = CSS;
  document.head.append(style);
}

/** An element with a class and, if given, its text. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}
