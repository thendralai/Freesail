// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Minimizing, deleting and bringing back the agent's surfaces
 *
 * The user's say over what the agent built, the same for every 2D renderer
 * (React, Lit), which draw the buttons and lists:
 *
 * - **Minimize** hides a surface (`SurfaceManager.setHidden`): it is kept
 *   whole and live, out of sight, in the Minimized list, until the user
 *   restores it. The agent reads and changes it as usual; a change marks it
 *   in the list. The agent may also minimize or restore one
 *   (`updateSurface.hidden`), and is told when the user does.
 * - **Delete** takes it off the screen into the thread's recycle bin, as it
 *   was. The agent is told it was deleted (`surface_deleted`, `bin: true`), and
 *   its later changes to it are refused (`SURFACE_DELETED`) until it makes a
 *   new one. From the bin the user restores it (the agent is told,
 *   `surface_restored`), or clears the bin.
 *
 * The agent's own `__` surfaces (a chat panel) are the app's: never here.
 */

import type { DownstreamMessage, SurfaceId } from './protocol.js';
import { isCreateSurfaceMessage, isDeleteSurfaceMessage, isUpdateSurfaceMessage } from './protocol.js';
import type { SerializedSurface, Surface, SurfaceManager } from './surface.js';
import { surfaceTitle } from './surface-title.js';

/** A surface in the Minimized list or the recycle bin, to show. */
export interface ShelfItem {
  surfaceId: string;
  title: string;
  /** When it was minimized, or deleted: ms since 1970. */
  at: number;
  /** Minimized: the agent changed it since, and the user hasn't looked. */
  changed?: boolean;
  /** In the bin: a surface with the same id is showing now (the agent made it again), so it can't come back. */
  blocked?: boolean;
}

/** A deleted surface as it was, kept in the recycle bin. */
export interface BinEntry {
  surface: SerializedSurface;
  deletedAt: number;
}

export interface SurfaceShelfOptions {
  /** Send an upstream action about a surface to the agent. */
  sendAction(surfaceId: SurfaceId, name: string, context: Record<string, unknown>): void;
  /** Send an error about a surface to the agent. */
  sendError(surfaceId: SurfaceId, code: string, message: string): void;
  /** Register a surface brought back from the bin with the gateway (again: it may have been forgotten). */
  register?(surfaceId: SurfaceId, catalogId: string): void;
  /** Most surfaces kept in the bin: the oldest go first. Default 50. */
  binLimit?: number;
  /** For tests. */
  now?: () => number;
}

/** How many deleted surfaces the bin keeps by default. */
export const BIN_LIMIT = 50;

/** The surface a message from the agent is about, if it names one. */
function surfaceIdOf(message: DownstreamMessage): string | undefined {
  for (const value of Object.values(message as unknown as Record<string, unknown>)) {
    const id = (value as { surfaceId?: unknown } | null)?.surfaceId;
    if (typeof id === 'string') return id;
  }
  return undefined;
}

const isOwn = (id: string): boolean => id.startsWith('__');

const titleOf = (s: Surface): string =>
  surfaceTitle({ id: s.id as string, rootId: s.rootId as string | null, components: Array.from(s.components.values()), dataModel: s.dataModel });

/**
 * Minimize, delete to the recycle bin, and bring back: see the file comment.
 * One for each surface manager; `dispose` when the manager goes.
 */
export class SurfaceShelf {
  private readonly manager: SurfaceManager;
  private readonly options: SurfaceShelfOptions;
  private readonly now: () => number;
  /** The recycle bin, oldest first. */
  private binned: BinEntry[] = [];
  /** Surfaces the user deleted: the agent's changes to them are refused until it makes a new one. */
  private readonly gone = new Set<string>();
  /** Minimized surfaces the agent changed since. */
  private readonly changed = new Set<string>();
  /** Hidden or shown at the agent's word: not echoed back to it. */
  private readonly agentHidden = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private unsubscribers: Array<() => void> = [];

  constructor(manager: SurfaceManager, options: SurfaceShelfOptions) {
    this.manager = manager;
    this.options = options;
    this.now = options.now ?? Date.now;
    this.attach();
  }

  /**
   * Listen to the surface manager (done when made). Again after something
   * dropped its listeners (`SurfaceManager.dispose`, as React's StrictMode
   * remount does). Returns a function that stops listening.
   */
  attach(): () => void {
    this.detach();
    const manager = this.manager;
    const changedWhileHidden = (surfaceId: SurfaceId) => {
      const id = surfaceId as string;
      if (isOwn(id) || !manager.isHidden(surfaceId) || this.changed.has(id)) return;
      this.changed.add(id);
      this.notify();
    };
    this.unsubscribers = [
      manager.on('surfaceHiddenChanged', (surfaceId, hidden) => {
        const id = surfaceId as string;
        this.changed.delete(id);
        this.notify();
        if (this.agentHidden.delete(id) || isOwn(id)) return;
        this.options.sendAction(surfaceId, hidden ? 'surface_hidden' : 'surface_shown', { surfaceId: id, by: 'user' });
      }),
      manager.on('componentsUpdated', changedWhileHidden),
      manager.on('dataModelUpdated', changedWhileHidden),
      manager.on('surfaceCreated', (surface) => {
        if (surface.hiddenAt !== undefined || this.binned.some((e) => e.surface.id === surface.id)) this.notify();
      }),
      manager.on('surfaceDeleted', (surfaceId) => {
        this.changed.delete(surfaceId as string);
        this.notify();
      }),
    ];
    return () => this.detach();
  }

  /** Stop listening to the surface manager. */
  detach(): void {
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
  }

  // ---------------------------------------------------------------------------
  // The user's actions
  // ---------------------------------------------------------------------------

  /** Minimize one of the agent's surfaces. False if there is none (or it is the app's own, or already minimized). */
  minimize(surfaceId: SurfaceId | string): boolean {
    const id = surfaceId as SurfaceId;
    if (isOwn(id) || !this.manager.getSurface(id) || this.manager.isHidden(id)) return false;
    return this.manager.setHidden(id, true);
  }

  /** Bring a minimized surface back, as it is now. False if it isn't minimized. */
  restore(surfaceId: SurfaceId | string): boolean {
    const id = surfaceId as SurfaceId;
    if (!this.manager.isHidden(id)) return false;
    return this.manager.setHidden(id, false);
  }

  /**
   * Delete one of the agent's surfaces that is showing into the recycle bin.
   * False if there is none, it is the app's own, or it is minimized: a
   * surface is deleted only once shown, so it is never deleted by accident
   * from where it is listed (29 Nov 2026).
   */
  delete(surfaceId: SurfaceId | string): boolean {
    const id = surfaceId as SurfaceId;
    if (isOwn(id) || !this.manager.getSurface(id) || this.manager.isHidden(id)) return false;
    const snapshot = this.manager.snapshot().find((s) => s.id === id);
    if (!snapshot) return false;
    // A copy of its own: the surface's data model is not the bin's to share.
    const { hiddenAt: _hidden, ...surface } = JSON.parse(JSON.stringify(snapshot)) as SerializedSurface;
    this.binned = this.binned.filter((e) => e.surface.id !== id);
    this.binned.push({ surface, deletedAt: this.now() });
    const limit = this.options.binLimit ?? BIN_LIMIT;
    if (this.binned.length > limit) this.binned = this.binned.slice(this.binned.length - limit);
    this.gone.add(id);
    this.manager.deleteSurface(id);
    this.notify();
    return true;
  }

  /**
   * Bring a deleted surface back from the bin, as it was, and tell the
   * agent. False if it isn't in the bin, or one with its id is showing.
   */
  restoreFromBin(surfaceId: SurfaceId | string): boolean {
    const id = surfaceId as string;
    const entry = this.binned.find((e) => e.surface.id === id);
    if (!entry || this.manager.getSurface(id as SurfaceId)) return false;
    this.binned = this.binned.filter((e) => e !== entry);
    this.gone.delete(id);
    this.manager.restore([entry.surface]);
    this.options.register?.(id as SurfaceId, entry.surface.catalogId);
    this.options.sendAction(id as SurfaceId, 'surface_restored', { surfaceId: id, from: 'bin' });
    this.notify();
    return true;
  }

  /** Remove one surface from the bin for good. */
  discard(surfaceId: SurfaceId | string): boolean {
    const before = this.binned.length;
    this.binned = this.binned.filter((e) => e.surface.id !== surfaceId);
    if (this.binned.length === before) return false;
    this.notify();
    return true;
  }

  /** Empty the bin: what was in it is gone for good. */
  clearBin(): void {
    if (this.binned.length === 0) return;
    this.binned = [];
    this.notify();
  }

  // ---------------------------------------------------------------------------
  // What to show
  // ---------------------------------------------------------------------------

  /** Minimized surfaces, most recently minimized first. */
  minimized(): ShelfItem[] {
    return this.manager.getAllSurfaces()
      .filter((s) => s.hiddenAt !== undefined && !isOwn(s.id as string))
      .sort((a, b) => b.hiddenAt! - a.hiddenAt!)
      .map((s) => ({
        surfaceId: s.id as string,
        title: titleOf(s),
        at: s.hiddenAt!,
        ...(this.changed.has(s.id as string) ? { changed: true } : {}),
      }));
  }

  /** The recycle bin, most recently deleted first. */
  bin(): ShelfItem[] {
    return [...this.binned].reverse().map((e) => ({
      surfaceId: e.surface.id,
      title: surfaceTitle(e.surface),
      at: e.deletedAt,
      ...(this.manager.getSurface(e.surface.id as SurfaceId) ? { blocked: true } : {}),
    }));
  }

  /** Whether a surface is in the bin. */
  inBin(surfaceId: SurfaceId | string): boolean {
    return this.binned.some((e) => e.surface.id === surfaceId);
  }

  /** Be told when the Minimized list or the bin changes. Returns a function that stops it. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  // ---------------------------------------------------------------------------
  // Keeping the bin (with the thread, or the session)
  // ---------------------------------------------------------------------------

  /** The bin as it is, to keep (oldest first). */
  binSnapshot(): BinEntry[] {
    return this.binned.map((e) => ({ surface: e.surface, deletedAt: e.deletedAt }));
  }

  /**
   * Put back a kept bin (a reload, a new session of the thread), replacing
   * what is there. Its surfaces count as deleted: the agent's changes to
   * them are refused until it makes them again.
   */
  loadBin(entries: unknown): void {
    const valid = Array.isArray(entries)
      ? entries.filter((e): e is BinEntry => !!e && typeof e === 'object'
        && typeof (e as BinEntry).deletedAt === 'number'
        && typeof (e as BinEntry).surface?.id === 'string'
        && Array.isArray((e as BinEntry).surface?.components))
      : [];
    this.binned = valid.map((e) => ({ surface: e.surface, deletedAt: e.deletedAt }));
    for (const e of this.binned) this.gone.add(e.surface.id);
    this.notify();
  }

  // ---------------------------------------------------------------------------
  // The agent's messages
  // ---------------------------------------------------------------------------

  /**
   * Look at a message from the agent before the renderer applies it. True
   * when the shelf has dealt with it (the renderer does nothing more):
   * `updateSurface` (minimize or restore at the agent's word), and anything
   * but a new `createSurface` for a surface the user deleted.
   */
  intercept(message: DownstreamMessage): boolean {
    const id = surfaceIdOf(message);
    if (id === undefined) return false;
    if (this.gone.has(id)) {
      if (isCreateSurfaceMessage(message)) {
        this.gone.delete(id);
        return false;
      }
      if (!isDeleteSurfaceMessage(message)) {
        this.options.sendError(id as SurfaceId, 'SURFACE_DELETED', 'The user deleted this surface: it is in their recycle bin. Make it again only if they ask.');
      }
      return true;
    }
    if (isUpdateSurfaceMessage(message)) {
      const { hidden } = message.updateSurface;
      if (isOwn(id)) return true;
      if (!this.manager.getSurface(id as SurfaceId)) {
        this.options.sendError(id as SurfaceId, 'SURFACE_NOT_FOUND', `Surface '${id}' not found during updateSurface`);
        return true;
      }
      if (typeof hidden === 'boolean' && this.manager.isHidden(id as SurfaceId) !== hidden) {
        this.agentHidden.add(id);
        this.manager.setHidden(id as SurfaceId, hidden);
      }
      return true;
    }
    return false;
  }

  /** A new session that doesn't continue the last: the agent's earlier messages no longer count. */
  reset(): void {
    this.gone.clear();
    for (const e of this.binned) this.gone.add(e.surface.id);
    this.agentHidden.clear();
  }

  dispose(): void {
    this.detach();
    this.listeners.clear();
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}
