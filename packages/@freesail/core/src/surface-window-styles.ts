// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview How a 2D renderer draws a surface's window, the Minimized
 * tray and the recycle bin: one stylesheet, so React and Lit look the same.
 * It uses the theme's custom properties, with plain fallbacks.
 */

/** The stylesheet's element id, so it is added once a document. */
export const SURFACE_WINDOW_STYLE_ID = 'freesail-surface-window-styles';

export const SURFACE_WINDOW_CSS = `
.freesail-window {
  display: flex; flex-direction: column; min-height: 0;
  border: 1px solid var(--freesail-border, #e2e8f0);
  border-radius: var(--freesail-radius-md, 8px);
  background: var(--freesail-bg, #fff);
  box-shadow: var(--freesail-shadow-sm, none);
  overflow: hidden;
}
.freesail-window__bar {
  display: flex; align-items: center; gap: 2px;
  min-height: 32px; padding: 2px 4px 2px 12px;
  border-bottom: 1px solid var(--freesail-border, #e2e8f0);
  background: var(--freesail-bg-muted, #f1f5f9);
  color: var(--freesail-text-secondary, #64748b);
  font-size: 13px; line-height: 1.3;
}
.freesail-window__title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.freesail-window__body { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.freesail-icon-button {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; padding: 0; flex: none;
  border: none; border-radius: var(--freesail-radius-sm, 4px);
  background: transparent; color: inherit; cursor: pointer;
}
.freesail-icon-button:hover { background: var(--freesail-bg-raised, rgba(0,0,0,0.06)); color: var(--freesail-text-foreground, #0f172a); }
.freesail-icon-button--delete:hover { color: var(--freesail-error, #dc2626); }
.freesail-icon-button:focus-visible, .freesail-text-button:focus-visible, .freesail-chip__restore:focus-visible {
  outline: 2px solid var(--freesail-primary, #2563eb); outline-offset: 1px;
}
.freesail-icon-button:disabled { opacity: 0.4; cursor: default; background: transparent; }

.freesail-minimized { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 13px; color: var(--freesail-text-secondary, #64748b); }
.freesail-minimized__label { font-weight: 600; margin-right: 2px; }
.freesail-chip {
  display: inline-flex; align-items: center; max-width: 240px;
  border: 1px solid var(--freesail-border, #e2e8f0);
  border-radius: 999px; background: var(--freesail-bg, #fff);
  color: var(--freesail-text-foreground, #0f172a);
}
.freesail-chip__restore {
  display: inline-flex; align-items: center; gap: 6px; min-width: 0;
  padding: 4px 8px 4px 12px; border: none; background: transparent; color: inherit;
  font: inherit; cursor: pointer; border-radius: 999px;
}
.freesail-chip__restore:hover { color: var(--freesail-primary, #2563eb); }
.freesail-chip__title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.freesail-chip__icon { flex: none; display: inline-flex; color: var(--freesail-text-secondary, #64748b); }
.freesail-chip__restore:hover .freesail-chip__icon { color: var(--freesail-primary, #2563eb); }
.freesail-changed-dot { width: 7px; height: 7px; flex: none; border-radius: 50%; background: var(--freesail-primary, #2563eb); }

.freesail-bin { display: flex; flex-direction: column; gap: 4px; font-size: 13px; color: var(--freesail-text-foreground, #0f172a); }
.freesail-bin__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.freesail-bin__label { font-weight: 600; color: var(--freesail-text-secondary, #64748b); }
.freesail-bin__empty { color: var(--freesail-text-secondary, #64748b); padding: 4px 0; }
.freesail-bin__list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.freesail-bin__item { display: flex; align-items: center; gap: 8px; padding: 2px 0 2px 8px; border-radius: var(--freesail-radius-sm, 4px); }
.freesail-bin__item:hover { background: var(--freesail-bg-muted, #f1f5f9); }
.freesail-bin__title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.freesail-bin__when { color: var(--freesail-text-secondary, #64748b); font-size: 12px; flex: none; }
.freesail-text-button {
  padding: 4px 10px; border: 1px solid var(--freesail-border, #e2e8f0);
  border-radius: var(--freesail-radius-sm, 4px); background: var(--freesail-bg, #fff);
  color: var(--freesail-text-foreground, #0f172a); font: inherit; cursor: pointer;
}
.freesail-text-button:hover { border-color: var(--freesail-primary, #2563eb); color: var(--freesail-primary, #2563eb); }
.freesail-text-button--danger:hover { border-color: var(--freesail-error, #dc2626); color: var(--freesail-error, #dc2626); }
.freesail-text-button:disabled { opacity: 0.4; cursor: default; }
.freesail-elsewhere { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 14px; border: 1px solid var(--freesail-border, #d4d4d8); border-radius: var(--freesail-radius-md, 8px); background: var(--freesail-bg-raised, #fff); color: var(--freesail-text-foreground, inherit); font: inherit; }
.freesail-elsewhere__text { flex: 1; min-width: 12em; }
`;

/** Add the stylesheet to the document once (no document: nothing). */
export function ensureSurfaceWindowStyles(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): void {
  if (!doc || doc.getElementById(SURFACE_WINDOW_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = SURFACE_WINDOW_STYLE_ID;
  style.textContent = SURFACE_WINDOW_CSS;
  doc.head.appendChild(style);
}

/** When a surface went into the bin, in words: "just now", "5 min ago", "14:05", or a date. */
export function deletedWhen(at: number, now: number = Date.now()): string {
  const seconds = Math.max(0, (now - at) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  const d = new Date(at);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
