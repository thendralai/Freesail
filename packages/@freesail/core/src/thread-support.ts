// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview What a renderer needs to continue a thread
 *
 * A thread is one conversation over many sessions (`TransportOptions.thread`,
 * chosen by the app). To bring the user back to what they left, a renderer
 * keeps the thread's surfaces and recycle bin and brings them back in a new
 * session (a SurfaceKeeper), and continues the thread in one tab of the
 * browser at a time (a ThreadTabGuard). Both come from a ThreadSupport the
 * app hands the renderer; without one, a renderer still works: each session
 * starts afresh, and every tab carries on.
 */

import type { SerializedSurface, SurfaceManager } from './surface.js';
import type { BinEntry, SurfaceShelf } from './surface-shelf.js';

/** Somewhere to keep small strings: the shape of the Web Storage API. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The browser's localStorage, when there is one (reading it can throw). */
export function browserLocalStore(): KeyValueStore | null {
  try {
    return (globalThis as unknown as { localStorage?: KeyValueStore }).localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * The action that tells the agent what came back in a new session, sent on
 * `__system` once the catalogs are registered: `{ surfaces, hidden?, notes? }`.
 */
export const SURFACES_RESTORED = '__surfaces_restored';

/**
 * The app's say over a surface coming back in a new session of its thread,
 * before it is shown and before the agent hears of it: for rules that are the
 * app's, such as rolling yesterday's unfinished tasks onto today. Return the
 * surfaces to show, and notes for the agent on what changed.
 */
export type OnSurfacesRestore = (surfaces: SerializedSurface[], now: Date) => { surfaces: SerializedSurface[]; notes?: string[] };

/**
 * The thread's surfaces were saved (after a change): the app may keep them
 * elsewhere too, such as with the thread on a server, so they come back on
 * another device. `kept` has the recycle bin (where the renderer has one) and
 * when they were saved.
 */
export type OnSurfacesSaved = (threadId: string, surfaces: SerializedSurface[], kept: { bin?: BinEntry[]; savedAt: number }) => void;

/** What came back in a new session. */
export interface BroughtBack {
  /** Showing. */
  surfaces: string[];
  /** Still minimized (or in the chest). */
  hidden: string[];
  /** The app's notes on what changed on the way back. */
  notes: string[];
}

/** What to tell the agent about what came back, or null when nothing did. */
export function surfacesRestoredContext(back: BroughtBack): Record<string, unknown> | null {
  if (back.surfaces.length === 0 && back.hidden.length === 0) return null;
  return {
    surfaces: back.surfaces,
    ...(back.hidden.length > 0 ? { hidden: back.hidden } : {}),
    ...(back.notes.length > 0 ? { notes: back.notes } : {}),
  };
}

/** What a renderer tells a keeper about itself and the app. */
export interface SurfaceKeeperOptions {
  threadId: string;
  /** Where to keep things on this device, when the renderer has a say. Default: the keeper's own. */
  storage?: KeyValueStore | null;
  /** Whether this client draws a catalog: surfaces of others aren't brought back. Default: all. */
  rendersCatalog?: (catalogId: string) => boolean;
  onSurfacesRestore?: OnSurfacesRestore;
  onSurfacesSaved?: OnSurfacesSaved;
}

/** Keeps a thread's surfaces (and its recycle bin), and brings them back in a new session. */
export interface SurfaceKeeper {
  /**
   * In a new session of the thread (nothing kept for the session itself):
   * bring back the surfaces from last time, through `manager.restore`, and
   * the recycle bin into `shelf`.
   */
  bringBack(manager: SurfaceManager, shelf?: SurfaceShelf): BroughtBack;
  /**
   * Keep the agent's surfaces (a snapshot of the surface manager; `__` ones
   * are left out) and, where the renderer has one, the recycle bin. Called
   * only while connected: not for the clearing when the connection goes.
   */
  save(snapshot: SerializedSurface[], bin?: BinEntry[]): void;
}

/** The part of BroadcastChannel used (tests pass a fake). */
export interface TabChannel {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  close(): void;
}

export interface ThreadTabOptions {
  /** Another tab took the thread: stop, and offer "Use here". */
  onElsewhere: () => void;
  /** For tests. Default: a BroadcastChannel, where there is one. */
  channel?: TabChannel | null;
}

/** One live tab per thread: `claim` takes it here (any other tab on it stops). */
export interface ThreadTabGuard {
  claim(): void;
  dispose(): void;
}

/**
 * How a renderer continues a thread: a keeper for its surfaces and, where the
 * app wants one live tab per thread, a tab guard. Handed to a renderer by the
 * app; none, and each session starts afresh.
 */
export interface ThreadSupport {
  keeper(options: SurfaceKeeperOptions): SurfaceKeeper;
  tab?(threadId: string, options: ThreadTabOptions): ThreadTabGuard;
}
