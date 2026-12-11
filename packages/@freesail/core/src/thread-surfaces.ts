// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A thread's surfaces, kept in this browser
 *
 * With a thread (one conversation over many sessions), what the agent built is
 * kept in the browser under the thread, and brought back in a new session: the
 * user comes back to the surfaces they left, minimized ones still minimized,
 * and to their recycle bin. Only the agent's surfaces (never `__` ones, which
 * the app makes fresh), and only their content, never where they stood.
 *
 * Used by every renderer (XR, React, Lit): a thread keeps to one renderer, so
 * what is kept is the thread's alone. Keeping it with the thread on a server
 * too, for another device, is `kept-surfaces.ts`.
 */

import type { SerializedSurface, SurfaceManager } from './surface.js';
import type { BinEntry, SurfaceShelf } from './surface-shelf.js';
import { browserLocalStore, type BroughtBack, type KeyValueStore, type SurfaceKeeper, type SurfaceKeeperOptions } from './thread-support.js';

// Kept here too, for code that imported them from this file.
export { browserLocalStore, SURFACES_RESTORED, surfacesRestoredContext, type BroughtBack, type KeyValueStore, type OnSurfacesRestore, type OnSurfacesSaved } from './thread-support.js';

/** Where the agent's surfaces are kept for a thread, in localStorage: this prefix and the thread id. */
export const THREAD_SURFACES_KEY = 'freesail_thread_surfaces_';
/** Where the thread's recycle bin is kept: this prefix and the thread id. */
export const THREAD_BIN_KEY = 'freesail_thread_bin_';
/** When this browser last saved the thread's surfaces, ms: this prefix and the thread id. */
export const THREAD_SAVED_AT_KEY = 'freesail_thread_saved_at_';

export interface ThreadSurfaceKeeperOptions extends SurfaceKeeperOptions {
  /** For tests. */
  now?: () => number;
}

/** Run a storage call, which throws when storage is blocked or full. */
const quietly = <T>(f: () => T): T | null => {
  try { return f(); } catch { return null; }
};

/** Keeps a thread's surfaces (and its recycle bin) in this browser, and brings them back. */
export class ThreadSurfaceKeeper implements SurfaceKeeper {
  readonly threadId: string;
  private readonly storage: KeyValueStore | null;

  /** `storage` defaults to the browser's localStorage; null keeps nothing. */
  constructor(private readonly options: ThreadSurfaceKeeperOptions) {
    this.threadId = options.threadId;
    this.storage = options.storage !== undefined ? options.storage : browserLocalStore();
  }

  /**
   * In a new session of the thread (nothing kept for the session itself):
   * bring back the surfaces from last time, through the app's
   * `onSurfacesRestore`, and the recycle bin into `shelf`. Surfaces come back
   * through `manager.restore`, so each is created (and registered) as usual.
   */
  bringBack(manager: SurfaceManager, shelf?: SurfaceShelf): BroughtBack {
    const back: BroughtBack = { surfaces: [], hidden: [], notes: [] };
    const renders = this.options.rendersCatalog ?? (() => true);
    const kept = quietly(() => this.storage?.getItem(`${THREAD_SURFACES_KEY}${this.threadId}`) ?? null);
    let surfaces: SerializedSurface[] = [];
    try {
      const parsed: unknown = kept ? JSON.parse(kept) : [];
      if (Array.isArray(parsed)) {
        surfaces = (parsed as SerializedSurface[]).filter((s) => s && typeof s.id === 'string' && !s.id.startsWith('__') && renders(s.catalogId));
      }
    } catch { /* corrupt: nothing comes back */ }
    if (surfaces.length > 0 && this.options.onSurfacesRestore) {
      try {
        const changed = this.options.onSurfacesRestore(surfaces, new Date(this.now()));
        surfaces = changed.surfaces;
        back.notes = changed.notes ?? [];
      } catch (err) {
        console.error('[Freesail] onSurfacesRestore failed:', err);
      }
    }
    if (surfaces.length > 0) {
      manager.restore(surfaces);
      back.surfaces = surfaces.filter((s) => s.hiddenAt === undefined).map((s) => s.id);
      back.hidden = surfaces.filter((s) => s.hiddenAt !== undefined).map((s) => s.id);
    }
    if (shelf) {
      const bin = quietly(() => this.storage?.getItem(`${THREAD_BIN_KEY}${this.threadId}`) ?? null);
      if (bin) {
        try { shelf.loadBin(JSON.parse(bin)); } catch { /* corrupt: an empty bin */ }
      }
    }
    return back;
  }

  /**
   * Keep the agent's surfaces (from a snapshot of the surface manager; `__`
   * ones are left out) and, where the renderer has one, the recycle bin. Call
   * it only while connected: not for the clearing when the connection goes.
   */
  save(snapshot: SerializedSurface[], bin?: BinEntry[]): void {
    const surfaces = snapshot.filter((s) => !s.id.startsWith('__'));
    const savedAt = this.now();
    quietly(() => this.storage?.setItem(`${THREAD_SURFACES_KEY}${this.threadId}`, JSON.stringify(surfaces)));
    if (bin) quietly(() => this.storage?.setItem(`${THREAD_BIN_KEY}${this.threadId}`, JSON.stringify(bin)));
    quietly(() => this.storage?.setItem(`${THREAD_SAVED_AT_KEY}${this.threadId}`, String(savedAt)));
    try {
      this.options.onSurfacesSaved?.(this.threadId, surfaces, { ...(bin ? { bin } : {}), savedAt });
    } catch (err) {
      console.error('[Freesail] onSurfacesSaved failed:', err);
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }
}

/** Forget what this browser kept for a thread (signing out, or the thread forgotten). */
export function forgetThreadSurfaces(threadId: string, storage: KeyValueStore | null = browserLocalStore()): void {
  for (const prefix of [THREAD_SURFACES_KEY, THREAD_BIN_KEY, THREAD_SAVED_AT_KEY]) {
    quietly(() => storage?.removeItem(`${prefix}${threadId}`));
  }
}
