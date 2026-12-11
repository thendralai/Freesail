// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A surface's window, the Minimized tray and the recycle bin
 *
 * With `<FreesailProvider windowed>`, each of the agent's surfaces is drawn in
 * a small window whose bar has its title and minimize and delete buttons.
 * Minimized surfaces are listed by `<FreesailMinimized>` (pick one to restore
 * it); deleted ones go to `<FreesailRecycleBin>`, the thread's recycle bin,
 * from which the user restores them or which they clear. The app places both.
 * The logic is core's `SurfaceShelf`; the look is core's stylesheet, shared
 * with the Lit renderer.
 */

import React, { useEffect, useState, type ReactNode } from 'react';
import { deletedWhen, ensureSurfaceWindowStyles, type SurfaceId } from '@freesail/core';
import { useShelf, useThreadTab } from './hooks.js';

const ICON = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;

function MinimizeIcon() {
  return <svg {...ICON}><line x1="5" y1="18" x2="19" y2="18" /></svg>;
}

function DeleteIcon() {
  return (
    <svg {...ICON}>
      <path d="M3 6h18" />
      <path d="M8 6V4h8v2" />
      <path d="M19 6l-1 14H6L5 6" />
    </svg>
  );
}

/** A window: on a Minimized chip, bringing the surface back (the counterpart of the minimize bar). */
function WindowIcon() {
  return (
    <svg {...ICON}>
      <rect x="4" y="5" width="16" height="14" rx="2" />
      <line x1="4" y1="9" x2="20" y2="9" />
    </svg>
  );
}

function RestoreIcon() {
  return (
    <svg {...ICON}>
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <path d="M3 3v6h6" />
    </svg>
  );
}

/** A surface's window: its title, minimize and delete, then the surface. */
export function SurfaceWindow({ surfaceId, title, children }: { surfaceId: SurfaceId; title: string; children: ReactNode }) {
  const { minimize, remove } = useShelf();
  useEffect(() => ensureSurfaceWindowStyles(), []);
  return (
    <section className="freesail-window" aria-label={title} data-freesail-window={surfaceId}>
      <div className="freesail-window__bar">
        <span className="freesail-window__title" title={title}>{title}</span>
        <button type="button" className="freesail-icon-button" aria-label={`Minimize ${title}`} title="Minimize" onClick={() => minimize(surfaceId)}>
          <MinimizeIcon />
        </button>
        <button type="button" className="freesail-icon-button freesail-icon-button--delete" aria-label={`Delete ${title}`} title="Delete" onClick={() => remove(surfaceId)}>
          <DeleteIcon />
        </button>
      </div>
      <div className="freesail-window__body">{children}</div>
    </section>
  );
}

/** Props for FreesailMinimized. */
export interface FreesailMinimizedProps {
  className?: string;
  /** The tray's label. Default "Minimized"; null for none. */
  label?: string | null;
}

/**
 * The Minimized tray: a chip for each minimized surface. Pick one to restore
 * it; the window icon on it says so (the bin keeps its undo arrow). A chip has no delete button (29 Nov
 * 2026): a surface is deleted only from its window, once shown, so a tap on
 * the tray never deletes one by accident. Draws nothing when nothing is
 * minimized.
 */
export function FreesailMinimized({ className, label = 'Minimized' }: FreesailMinimizedProps) {
  const { minimized, restore } = useShelf();
  useEffect(() => ensureSurfaceWindowStyles(), []);
  if (minimized.length === 0) return null;
  return (
    <nav className={['freesail-minimized', className].filter(Boolean).join(' ')} aria-label={label ?? 'Minimized'}>
      {label && <span className="freesail-minimized__label">{label}</span>}
      {minimized.map((item) => (
        <span key={item.surfaceId} className="freesail-chip">
          <button type="button" className="freesail-chip__restore" title={`Restore ${item.title}`} onClick={() => restore(item.surfaceId)}>
            {item.changed && <span className="freesail-changed-dot" aria-label="Changed since minimized" />}
            <span className="freesail-chip__title">{item.title}</span>
            <span className="freesail-chip__icon"><WindowIcon /></span>
          </button>
        </span>
      ))}
    </nav>
  );
}

/** Props for FreesailRecycleBin. */
export interface FreesailRecycleBinProps {
  className?: string;
  /** The bin's label. Default "Recycle bin"; null for none. */
  label?: string | null;
}

/**
 * The recycle bin: the surfaces the user deleted, most recent first, each
 * with Restore, and Clear bin to empty it for good.
 */
export function FreesailRecycleBin({ className, label = 'Recycle bin' }: FreesailRecycleBinProps) {
  const { bin, restoreFromBin, clearBin } = useShelf();
  // "5 min ago" moves on while the bin is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    ensureSurfaceWindowStyles();
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return (
    <section className={['freesail-bin', className].filter(Boolean).join(' ')} aria-label={label ?? 'Recycle bin'}>
      <div className="freesail-bin__head">
        {label && <span className="freesail-bin__label">{label}</span>}
        <button type="button" className="freesail-text-button freesail-text-button--danger" disabled={bin.length === 0} onClick={() => clearBin()}>
          Clear bin
        </button>
      </div>
      {bin.length === 0 ? (
        <div className="freesail-bin__empty">The recycle bin is empty.</div>
      ) : (
        <ul className="freesail-bin__list">
          {bin.map((item) => (
            <li key={item.surfaceId} className="freesail-bin__item">
              <span className="freesail-bin__title" title={item.title}>{item.title}</span>
              <span className="freesail-bin__when">{deletedWhen(item.at, now)}</span>
              <button
                type="button"
                className="freesail-icon-button"
                aria-label={`Restore ${item.title}`}
                title={item.blocked ? 'Something with the same name is showing' : 'Restore'}
                disabled={item.blocked}
                onClick={() => restoreFromBin(item.surfaceId)}
              >
                <RestoreIcon />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Props for FreesailThreadElsewhere. */
export interface FreesailThreadElsewhereProps {
  className?: string;
  /** What it says. Default "This conversation is open in another tab." */
  message?: string;
}

/**
 * Says the conversation is open in another tab, with "Use here" to take it
 * back. Draws nothing while this tab has it. The app places it.
 */
export function FreesailThreadElsewhere({ className, message = 'This conversation is open in another tab.' }: FreesailThreadElsewhereProps) {
  const { elsewhere, useHere } = useThreadTab();
  useEffect(() => ensureSurfaceWindowStyles(), []);
  if (!elsewhere) return null;
  return (
    <div className={['freesail-elsewhere', className].filter(Boolean).join(' ')} role="status">
      <span className="freesail-elsewhere__text">{message}</span>
      <button type="button" className="freesail-text-button" onClick={() => useHere()}>Use here</button>
    </div>
  );
}
