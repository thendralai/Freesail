// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Surface State Manager
 *
 * Manages the state of UI surfaces including component trees,
 * data models, and theme settings.
 */

import {
  isChildListTemplate,
  componentStatePath,
  STRUCTURAL_COMPONENT_PROPS,
  type SurfaceId,
  type CatalogId,
  type ComponentId,
  type A2UIComponent,
  type JsonPointer,
  type ClientErrorCode,
} from './protocol.js';
import type { SpatialBlock } from './spatial-protocol.js';

/**
 * Represents a managed UI surface.
 */
export interface Surface {
  /** Surface identifier */
  id: SurfaceId;
  /** Catalog this surface is bound to */
  catalogId: CatalogId;
  /** Component tree (flat map by component ID) */
  components: Map<ComponentId, A2UIComponent>;
  /** Root component ID */
  rootId: ComponentId | null;
  /** Data model */
  dataModel: Record<string, unknown>;
  /** Whether to send data model with actions */
  sendDataModel: boolean;
  /** Surface creation timestamp */
  createdAt: number;
  /** Last update timestamp */
  updatedAt: number;
  /** Per-path last-write timestamps for data model updates */
  dataUpdateTimestamps: Record<string, number>;
  /** Freesail XR: what it is attached to, whether it is primary there and how it is turned, if the agent said */
  spatial?: SpatialBlock;
  /**
   * Set while the user has the surface hidden (put away): when they hid it,
   * ms since the epoch. A hidden surface is kept whole and live (the agent
   * reads and changes it as usual) but not drawn. Only the client sets it,
   * with `setHidden`; it never comes from the agent.
   */
  hiddenAt?: number;
}

/**
 * JSON-serializable snapshot of a surface for sessionStorage persistence.
 * Components are stored as an array because Map is not JSON-serializable.
 */
export interface SerializedSurface {
  id: string;
  catalogId: string;
  components: A2UIComponent[];
  rootId: string | null;
  dataModel: Record<string, unknown>;
  sendDataModel: boolean;
  createdAt: number;
  updatedAt: number;
  spatial?: SpatialBlock;
  hiddenAt?: number;
}

/**
 * Configuration for creating a surface.
 */
export interface CreateSurfaceOptions {
  surfaceId: SurfaceId;
  catalogId: CatalogId;
  sendDataModel?: boolean;
  spatial?: SpatialBlock;
}

/**
 * Error info for client-to-server error reporting.
 */
export interface SurfaceError {
  code: ClientErrorCode;
  message: string;
  surfaceId: SurfaceId;
  path?: string;
  componentId?: ComponentId;
}

/**
 * Events emitted by the SurfaceManager.
 */
export interface SurfaceManagerEvents {
  surfaceCreated: (surface: Surface) => void;
  surfaceDeleted: (surfaceId: SurfaceId) => void;
  /** Fired when a surface has not received updateComponents within the orphan timeout */
  surfaceOrphan: (surfaceId: SurfaceId) => void;
  componentsUpdated: (surfaceId: SurfaceId, components: A2UIComponent[]) => void;
  dataModelUpdated: (surfaceId: SurfaceId, path: JsonPointer, value: unknown) => void;
  /** The user hid a surface, or showed it again (see `Surface.hiddenAt`). */
  surfaceHiddenChanged: (surfaceId: SurfaceId, hidden: boolean) => void;
  error: (error: SurfaceError) => void;
}

type EventCallback<K extends keyof SurfaceManagerEvents> = SurfaceManagerEvents[K];

/**
 * Manages multiple UI surfaces and their state.
 */
export class SurfaceManager {
  private surfaces: Map<SurfaceId, Surface> = new Map();
  private listeners: Map<
    keyof SurfaceManagerEvents,
    Set<EventCallback<keyof SurfaceManagerEvents>>
  > = new Map();
  /** Timers for auto-deleting surfaces that never receive updateComponents */
  private orphanTimers: Map<SurfaceId, ReturnType<typeof setTimeout>> = new Map();
  /** Periodic timers for detecting orphan (unreachable) components */
  private orphanComponentTimers: Map<SurfaceId, ReturnType<typeof setInterval>> = new Map();
  /** Last known orphan component IDs per surface — used to detect newly orphaned components */
  private lastOrphanSets: Map<SurfaceId, Set<ComponentId>> = new Map();
  /** How long (ms) to wait for updateComponents before deleting a new surface (default: 60s) */
  private readonly orphanSurfaceTimeout = 60_000;
  /** How often (ms) to check for orphan components (default: 30s) */
  private readonly orphanComponentCheckInterval = 30_000;

  /**
   * Create a new surface.
   */
  createSurface(options: CreateSurfaceOptions): Surface {
    const { surfaceId, catalogId, sendDataModel, spatial } = options;

    if (this.surfaces.has(surfaceId)) {
      // Surface already exists, update if different
      const existing = this.surfaces.get(surfaceId)!;
      if (existing.catalogId !== catalogId) {
        existing.catalogId = catalogId;
        existing.updatedAt = Date.now();
      }
      if (sendDataModel !== undefined) {
        existing.sendDataModel = sendDataModel;
      }
      if (spatial !== undefined) {
        existing.spatial = spatial;
      }
      return existing;
    }

    const surface: Surface = {
      id: surfaceId,
      catalogId,
      components: new Map(),
      rootId: null,
      dataModel: {},
      sendDataModel: sendDataModel ?? false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      dataUpdateTimestamps: {},
    };
    if (spatial !== undefined) surface.spatial = spatial;

    this.surfaces.set(surfaceId, surface);
    this.emit('surfaceCreated', surface);

    // Start orphan timer — if updateComponents isn't called within the
    // timeout, emit a surfaceOrphan event so the client can remind the
    // agent to clean up. Client-managed surfaces (__) are exempt.
    if (!surfaceId.startsWith('__') && this.orphanSurfaceTimeout > 0) {
      const existingOrphanTimer = this.orphanTimers.get(surfaceId);
      if (existingOrphanTimer) clearTimeout(existingOrphanTimer);
      const timer = setTimeout(() => {
        this.orphanTimers.delete(surfaceId);
        const s = this.surfaces.get(surfaceId);
        if (s && s.components.size === 0) {
          console.warn(`[Freesail] Surface '${String(surfaceId)}' has no components after ${this.orphanSurfaceTimeout}ms — notifying agent`);
          this.emit('surfaceOrphan', surfaceId);
        }
      }, this.orphanSurfaceTimeout);
      this.orphanTimers.set(surfaceId, timer);
    }

    return surface;
  }

  /**
   * Delete a surface and clean up resources.
   */
  deleteSurface(surfaceId: SurfaceId): boolean {
    const surface = this.surfaces.get(surfaceId);
    if (!surface) {
      this.emitSurfaceNotFoundError(surfaceId, 'deleteSurface');
      return false;
    }

    // Cancel any pending orphan timer
    const orphanTimer = this.orphanTimers.get(surfaceId);
    if (orphanTimer) {
      clearTimeout(orphanTimer);
      this.orphanTimers.delete(surfaceId);
    }

    // Cancel any pending orphan-component timer
    const orphanComponentTimer = this.orphanComponentTimers.get(surfaceId);
    if (orphanComponentTimer) {
      clearInterval(orphanComponentTimer);
      this.orphanComponentTimers.delete(surfaceId);
    }
    this.lastOrphanSets.delete(surfaceId);

    this.surfaces.delete(surfaceId);
    this.emit('surfaceDeleted', surfaceId);

    return true;
  }

  /**
   * Clear all active surfaces except those that start with __ (which are client managed)
   */
  clearSurfaces(): void {
    const surfaceIdsToClear = Array.from(this.surfaces.keys()).filter(id => !id.startsWith('__'));
    
    for (const id of surfaceIdsToClear) {
      this.surfaces.delete(id);
      this.emit('surfaceDeleted', id);
    }
  }

  /**
   * Get a surface by ID.
   */
  getSurface(surfaceId: SurfaceId): Surface | undefined {
    return this.surfaces.get(surfaceId);
  }

  /**
   * Hide a surface, or show it again: the user's choice, never the agent's.
   * It stays live while hidden (the agent reads and changes it as usual); a
   * renderer just doesn't draw it. Returns false if there is no such surface;
   * emits surfaceHiddenChanged when it changes.
   */
  setHidden(surfaceId: SurfaceId, hidden: boolean): boolean {
    const surface = this.surfaces.get(surfaceId);
    if (!surface) return false;
    if ((surface.hiddenAt !== undefined) === hidden) return true;
    if (hidden) surface.hiddenAt = Date.now();
    else delete surface.hiddenAt;
    this.emit('surfaceHiddenChanged', surfaceId, hidden);
    return true;
  }

  /** Whether the user has hidden a surface. */
  isHidden(surfaceId: SurfaceId): boolean {
    return this.surfaces.get(surfaceId)?.hiddenAt !== undefined;
  }

  /**
   * Get all surfaces.
   */
  getAllSurfaces(): Surface[] {
    return Array.from(this.surfaces.values());
  }

  /**
   * Update components in a surface.
   */
  updateComponents(surfaceId: SurfaceId, components: A2UIComponent[]): boolean {
    const surface = this.surfaces.get(surfaceId);
    if (!surface) {
      this.emitSurfaceNotFoundError(surfaceId, 'updateComponents');
      return false;
    }

    for (const component of components) {
      surface.components.set(component.id, component);

      // When the agent explicitly sets any non-structural property, clear the
      // client-side override for that property so the agent's intent takes effect.
      for (const property of Object.keys(component)) {
        if (STRUCTURAL_COMPONENT_PROPS.has(property)) continue;
        this.removeAtJsonPointer(surface.dataModel, componentStatePath(component.id, property));
      }

      // Track root component
      if (component.id === 'root') {
        surface.rootId = component.id;
      }
    }

    surface.updatedAt = Date.now();
    this.emit('componentsUpdated', surfaceId, components);

    // Surface received components — cancel orphan timer
    const orphanTimer = this.orphanTimers.get(surfaceId);
    if (orphanTimer) {
      clearTimeout(orphanTimer);
      this.orphanTimers.delete(surfaceId);
    }

    this.startOrphanCheck(surfaceId);

    return true;
  }

  /**
   * Remove components from a surface (a client-side move took them to another
   * surface). Their parents' `children` are not touched: that is the caller's
   * to update. Emits componentsUpdated, with the components that remain.
   */
  removeComponents(surfaceId: SurfaceId, componentIds: readonly ComponentId[]): boolean {
    const surface = this.surfaces.get(surfaceId);
    if (!surface) {
      this.emitSurfaceNotFoundError(surfaceId, 'removeComponents');
      return false;
    }
    for (const id of componentIds) {
      surface.components.delete(id);
      if (surface.rootId === id) surface.rootId = null;
    }
    surface.updatedAt = Date.now();
    this.emit('componentsUpdated', surfaceId, Array.from(surface.components.values()));
    return true;
  }

  /**
   * Update the data model for a surface.
   * In v0.9, we use simple path + value semantics (upsert).
   */
  updateDataModel(
    surfaceId: SurfaceId,
    path: JsonPointer = '/',
    value?: unknown
  ): boolean {
    const surface = this.surfaces.get(surfaceId);
    if (!surface) {
      this.emitSurfaceNotFoundError(surfaceId, 'updateDataModel');
      return false;
    }

    if (path === '/' || path === '') {
      // Root update — preserve client-side __ prefixed keys (e.g. __componentState)
      const reserved: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(surface.dataModel)) {
        if (k.startsWith('__')) reserved[k] = v;
      }
      const incoming = value === undefined ? {} : ((value as Record<string, unknown>) ?? {});
      surface.dataModel = { ...incoming, ...reserved };
    } else {
      // Nested update using JSON pointer
      if (value === undefined) {
        // Remove the key at path
        this.removeAtJsonPointer(surface.dataModel, path);
      } else {
        // Set the value at path
        const ok = this.setAtJsonPointer(surface.dataModel, path, value);
        if (!ok) {
          this.emit('error', {
            code: 'DATA_MODEL_UPDATE_FAILED',
            message: `Cannot set value at path '${path}': an intermediate segment is not an object. Ensure parent paths are initialised as objects before setting nested values.`,
            surfaceId,
            path,
          });
          return false;
        }
      }
    }

    if (path && path !== '/' && path !== '') {
      surface.dataUpdateTimestamps[path] =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
    }

    surface.updatedAt = Date.now();
    this.emit('dataModelUpdated', surfaceId, path, value);

    return true;
  }



  /**
   * Get the data model for a surface (for sendDataModel feature).
   */
  getDataModel(surfaceId: SurfaceId): Record<string, unknown> | undefined {
    const surface = this.surfaces.get(surfaceId);
    return surface?.dataModel;
  }

  /**
   * Get the data model for a surface with client-only state removed.
   *
   * Top-level keys prefixed with `__` hold internal client state that exists purely to
   * drive local rendering — the agent has no use for it. Every path that sends a data
   * model upstream must read it through here rather than touching `dataModel` directly,
   * so that "what the agent may see" is defined in exactly one place.
   *
   * Only top-level keys are filtered, matching the convention used for `__`-prefixed
   * surface and component IDs elsewhere in the protocol.
   */
  getSharedDataModel(surfaceId: SurfaceId): Record<string, unknown> | undefined {
    const model = this.surfaces.get(surfaceId)?.dataModel;
    if (!model) return undefined;

    const shared: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(model)) {
      if (!key.startsWith('__')) {
        shared[key] = value;
      }
    }
    return shared;
  }

  /**
   * Check if a surface has sendDataModel enabled.
   */
  shouldSendDataModel(surfaceId: SurfaceId): boolean {
    const surface = this.surfaces.get(surfaceId);
    return surface?.sendDataModel ?? false;
  }

  /**
   * Report a component render error.
   * Called when the client fails to render a component.
   */
  reportComponentRenderError(
    surfaceId: SurfaceId,
    componentId: ComponentId,
    errorMessage: string
  ): void {
    this.emit('error', {
      code: 'COMPONENT_RENDER_FAILED',
      message: errorMessage,
      surfaceId,
      componentId,
    });
  }

  /**
   * Subscribe to events.
   */
  on<K extends keyof SurfaceManagerEvents>(
    event: K,
    callback: SurfaceManagerEvents[K]
  ): () => void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(callback as EventCallback<keyof SurfaceManagerEvents>);

    return () => {
      this.listeners.get(event)?.delete(callback as EventCallback<keyof SurfaceManagerEvents>);
    };
  }

  /**
   * Return a JSON-serializable snapshot of all surfaces.
   * Used to persist state to sessionStorage so it survives page refresh.
   */
  snapshot(): SerializedSurface[] {
    return Array.from(this.surfaces.values()).map(s => ({
      id: s.id as string,
      catalogId: s.catalogId as string,
      components: Array.from(s.components.values()),
      rootId: s.rootId as string | null,
      dataModel: s.dataModel,
      sendDataModel: s.sendDataModel,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      ...(s.spatial !== undefined ? { spatial: s.spatial } : {}),
      ...(s.hiddenAt !== undefined ? { hiddenAt: s.hiddenAt } : {}),
    }));
  }

  /**
   * Restore surfaces from a previously saved snapshot (e.g. from sessionStorage).
   *
   * If a surface already exists (e.g. created by client bootstrapping code that runs
   * before the session reconnects), its state is overwritten with the snapshot so that
   * conversation history and interaction state are recovered. Re-render events are
   * emitted so React picks up the change.
   *
   * If a surface does not yet exist it is created from scratch and `surfaceCreated`
   * is emitted as normal.
   */
  restore(snapshots: SerializedSurface[]): void {
    for (const s of snapshots) {
      const existing = this.surfaces.get(s.id as SurfaceId);

      if (existing) {
        // Surface was pre-created by client code with empty defaults — overwrite with
        // the saved state to recover conversation history and interaction state.
        existing.components = new Map(s.components.map(c => [c.id, c]));
        existing.rootId = s.rootId as ComponentId | null;
        existing.dataModel = s.dataModel;
        existing.sendDataModel = s.sendDataModel;
        existing.updatedAt = s.updatedAt;
        if (s.spatial !== undefined) existing.spatial = s.spatial;
        const wasHidden = existing.hiddenAt !== undefined;
        if (s.hiddenAt !== undefined) existing.hiddenAt = s.hiddenAt;
        else delete existing.hiddenAt;
        // Emit update events so React re-renders with the restored state.
        this.emit('componentsUpdated', existing.id, Array.from(existing.components.values()));
        this.emit('dataModelUpdated', existing.id, '/', existing.dataModel);
        if (wasHidden !== (s.hiddenAt !== undefined)) this.emit('surfaceHiddenChanged', existing.id, !wasHidden);
      } else {
        // Surface doesn't exist yet — create it from scratch.
        const surface: Surface = {
          id: s.id as SurfaceId,
          catalogId: s.catalogId as CatalogId,
          components: new Map(s.components.map(c => [c.id, c])),
          rootId: s.rootId as ComponentId | null,
          dataModel: s.dataModel,
          sendDataModel: s.sendDataModel,
          createdAt: s.createdAt,
          updatedAt: s.updatedAt,
          dataUpdateTimestamps: {},
        };
        if (s.spatial !== undefined) surface.spatial = s.spatial;
        if (typeof s.hiddenAt === 'number') surface.hiddenAt = s.hiddenAt;

        this.surfaces.set(surface.id, surface);
        this.emit('surfaceCreated', surface);

        // Start orphan-component timer for surfaces that already have components
        // (mirrors the logic at the end of updateComponents).
        // The orphan-surface timer (60s wait for first updateComponents) is intentionally
        // not started because restored surfaces already have components.
        if (surface.components.size > 0) this.startOrphanCheck(surface.id);
      }
    }
  }

  /**
   * Clean up all surfaces and resources.
   */
  dispose(): void {
    this.surfaces.clear();
    this.listeners.clear();
    for (const timer of this.orphanTimers.values()) clearTimeout(timer);
    this.orphanTimers.clear();
    for (const timer of this.orphanComponentTimers.values()) clearInterval(timer);
    this.orphanComponentTimers.clear();
    this.lastOrphanSets.clear();
  }

  /**
   * Check a surface for orphan components every so often (once per surface).
   * See removeOrphans.
   */
  private startOrphanCheck(surfaceId: SurfaceId): void {
    if (this.orphanComponentTimers.has(surfaceId)) return;
    const timer = setInterval(() => this.removeOrphans(surfaceId), this.orphanComponentCheckInterval);
    this.orphanComponentTimers.set(surfaceId, timer);
  }

  /**
   * Remove components that nothing reaches from the root: they would never
   * render. A component is removed only when it is still unreachable at the
   * next check, so an agent building a tree over several calls has time to
   * wire it up. Logged, never reported to the agent (reminders confused it).
   */
  removeOrphans(surfaceId: SurfaceId): ComponentId[] {
    const orphans = this.getOrphanComponents(surfaceId);
    const seen = this.lastOrphanSets.get(surfaceId) ?? new Set<ComponentId>();
    const stale = orphans.filter((id) => seen.has(id));
    this.lastOrphanSets.set(surfaceId, new Set(orphans.filter((id) => !seen.has(id))));
    if (stale.length > 0) {
      console.info(`[Freesail] Removed components unreachable from the root of surface '${String(surfaceId)}': ${stale.join(', ')}`);
      this.removeComponents(surfaceId, stale);
    }
    return stale;
  }

  /**
   * Find component IDs that exist in the surface but are not reachable
   * from the root component via child/children references.
   */
  getOrphanComponents(surfaceId: SurfaceId): ComponentId[] {
    const surface = this.surfaces.get(surfaceId);
    if (!surface || !surface.rootId || surface.components.size === 0) return [];

    const reachable = new Set<ComponentId>();
    const queue: ComponentId[] = [surface.rootId];

    while (queue.length > 0) {
      const id = queue.pop()!;
      if (reachable.has(id)) continue;
      reachable.add(id);

      const comp = surface.components.get(id);
      if (!comp) continue;

      if (comp.child) {
        queue.push(comp.child);
      }
      if (comp.children) {
        if (Array.isArray(comp.children)) {
          for (const childId of comp.children) {
            queue.push(childId);
          }
        } else if (isChildListTemplate(comp.children)) {
          queue.push(comp.children.componentId);
        }
      }
    }

    const orphans: ComponentId[] = [];
    for (const id of surface.components.keys()) {
      if (!reachable.has(id)) {
        orphans.push(id);
      }
    }
    return orphans;
  }

  // ==========================================================================
  // Private Methods
  // ==========================================================================

  private emit<K extends keyof SurfaceManagerEvents>(
    event: K,
    ...args: Parameters<SurfaceManagerEvents[K]>
  ): void {
    const callbacks = this.listeners.get(event);
    if (callbacks) {
      callbacks.forEach((callback) => {
        try {
          (callback as (...args: Parameters<SurfaceManagerEvents[K]>) => void)(...args);
        } catch (error) {
          console.error(`Error in ${event} listener:`, error);
        }
      });
    }
  }

  private emitSurfaceNotFoundError(surfaceId: SurfaceId, operation: string): void {
    this.emit('error', {
      code: 'SURFACE_NOT_FOUND',
      message: `Surface '${surfaceId}' not found during ${operation}`,
      surfaceId,
    });
  }

  private setAtJsonPointer(
    obj: Record<string, unknown>,
    pointer: JsonPointer,
    value: unknown
  ): boolean {
    const parts = pointer.split('/').filter((p) => p !== '');
    let current: Record<string, unknown> = obj;

    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i]!;
      if (!(part in current)) {
        current[part] = {};
      }
      if (typeof current[part] !== 'object' || current[part] === null) {
        return false;
      }
      current = current[part] as Record<string, unknown>;
    }

    const lastPart = parts[parts.length - 1];
    if (lastPart) {
      current[lastPart] = value;
    }
    return true;
  }

  private removeAtJsonPointer(
    obj: Record<string, unknown>,
    pointer: JsonPointer
  ): void {
    const parts = pointer.split('/').filter((p) => p !== '');
    let current: Record<string, unknown> = obj;

    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i]!;
      if (!(part in current)) {
        return; // Path doesn't exist
      }
      current = current[part] as Record<string, unknown>;
    }

    const lastPart = parts[parts.length - 1];
    if (lastPart) {
      delete current[lastPart];
    }
  }

}

/**
 * Create a new surface manager.
 */
export function createSurfaceManager(): SurfaceManager {
  return new SurfaceManager();
}
