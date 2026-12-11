// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail React Hooks
 *
 * Custom hooks for interacting with Freesail surfaces and data.
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import type { SurfaceId, Surface, JsonPointer, ComponentId, ShelfItem } from '@freesail/core';
import { useFreesailContext } from './context.js';
import { getDataAtPath } from './utils.js';

/**
 * Hook to access and subscribe to a specific surface.
 */
export function useSurface(surfaceId: SurfaceId): Surface | undefined {
  const { surfaceManager, getSurface } = useFreesailContext();
  const [surface, setSurface] = useState<Surface | undefined>(() =>
    getSurface(surfaceId)
  );

  useEffect(() => {
    // Initial state
    setSurface(getSurface(surfaceId));

    // Subscribe to surface changes
    const unsubCreate = surfaceManager.on('surfaceCreated', (created: Surface) => {
      if (created.id === surfaceId) {
        setSurface(created);
      }
    });

    const unsubDelete = surfaceManager.on('surfaceDeleted', (deletedId: SurfaceId) => {
      if (deletedId === surfaceId) {
        setSurface(undefined);
      }
    });

    const unsubComponents = surfaceManager.on('componentsUpdated', (updatedId: SurfaceId) => {
      if (updatedId === surfaceId) {
        const current = getSurface(surfaceId);
        setSurface(current ? { ...current } : undefined);
      }
    });

    const unsubData = surfaceManager.on('dataModelUpdated', (updatedId: SurfaceId) => {
      if (updatedId === surfaceId) {
        const current = getSurface(surfaceId);
        setSurface(current ? { ...current } : undefined);
      }
    });

    // Minimized or restored: drawn, or not.
    const unsubHidden = surfaceManager.on('surfaceHiddenChanged', (changedId: SurfaceId) => {
      if (changedId === surfaceId) {
        const current = getSurface(surfaceId);
        setSurface(current ? { ...current } : undefined);
      }
    });

    return () => {
      unsubCreate();
      unsubDelete();
      unsubComponents();
      unsubData();
      unsubHidden();
    };
  }, [surfaceId, surfaceManager, getSurface]);

  return surface;
}

/**
 * Hook to access data from a surface's data model.
 */
export function useSurfaceData<T = unknown>(
  surfaceId: SurfaceId,
  path?: JsonPointer
): T | undefined {
  const { surfaceManager, getSurface } = useFreesailContext();
  const [data, setData] = useState<T | undefined>(() => {
    const surface = getSurface(surfaceId);
    if (!surface) return undefined;
    return getDataAtPath(surface.dataModel, path) as T;
  });

  useEffect(() => {
    const surface = getSurface(surfaceId);
    if (surface) {
      setData(getDataAtPath(surface.dataModel, path) as T);
    }

    const unsub = surfaceManager.on('dataModelUpdated', (updatedId: SurfaceId, updatedPath: JsonPointer) => {
      if (updatedId === surfaceId) {
        // Check if the update affects our path
        if (!path || updatedPath.startsWith(path) || path.startsWith(updatedPath)) {
          const currentSurface = getSurface(surfaceId);
          if (currentSurface) {
            setData(getDataAtPath(currentSurface.dataModel, path) as T);
          }
        }
      }
    });

    return unsub;
  }, [surfaceId, path, surfaceManager, getSurface]);

  return data;
}

/**
 * Hook to send user actions (v0.9 format).
 */
export function useAction(surfaceId: SurfaceId) {
  const { sendAction } = useFreesailContext();

  const dispatch = useCallback(
    async (
      name: string,
      sourceComponentId: ComponentId,
      context: Record<string, unknown> = {}
    ) => {
      await sendAction(surfaceId, name, sourceComponentId, context);
    },
    [surfaceId, sendAction]
  );

  return dispatch;
}

/**
 * Hook to get connection status.
 */
export function useConnectionStatus(): {
  isConnected: boolean;
} {
  const { isConnected } = useFreesailContext();
  return useMemo(() => ({ isConnected }), [isConnected]);
}

/**
 * Hook to get all surfaces.
 */
export function useSurfaces(): Surface[] {
  const { surfaceManager } = useFreesailContext();
  const [surfaces, setSurfaces] = useState<Surface[]>(() =>
    surfaceManager.getAllSurfaces()
  );

  useEffect(() => {
    setSurfaces(surfaceManager.getAllSurfaces());

    const unsubCreate = surfaceManager.on('surfaceCreated', () => {
      setSurfaces(surfaceManager.getAllSurfaces());
    });

    const unsubDelete = surfaceManager.on('surfaceDeleted', () => {
      setSurfaces(surfaceManager.getAllSurfaces());
    });

    const unsubHidden = surfaceManager.on('surfaceHiddenChanged', () => {
      setSurfaces(surfaceManager.getAllSurfaces());
    });

    return () => {
      unsubCreate();
      unsubDelete();
      unsubHidden();
    };
  }, [surfaceManager]);

  return surfaces;
}

/**
 * Hook to get the surfaces to show: all but the minimized ones.
 */
export function useVisibleSurfaces(): Surface[] {
  const surfaces = useSurfaces();
  return useMemo(() => surfaces.filter((s) => s.hiddenAt === undefined), [surfaces]);
}

/** What `useShelf` gives: the Minimized list, the recycle bin, and the user's actions on them. */
export interface ShelfState {
  /** Minimized surfaces, most recently minimized first. */
  minimized: ShelfItem[];
  /** The recycle bin, most recently deleted first. */
  bin: ShelfItem[];
  minimize: (surfaceId: SurfaceId | string) => boolean;
  restore: (surfaceId: SurfaceId | string) => boolean;
  /** Delete into the recycle bin. */
  remove: (surfaceId: SurfaceId | string) => boolean;
  restoreFromBin: (surfaceId: SurfaceId | string) => boolean;
  /** Remove one from the bin for good. */
  discard: (surfaceId: SurfaceId | string) => boolean;
  clearBin: () => void;
}

const noShelf = (): boolean => false;

/**
 * Hook to minimize, delete and bring back the agent's surfaces, with the
 * Minimized list and the recycle bin kept current.
 */
export function useShelf(): ShelfState {
  const { shelf } = useFreesailContext();
  const [lists, setLists] = useState(() => ({ minimized: shelf?.minimized() ?? [], bin: shelf?.bin() ?? [] }));

  useEffect(() => {
    if (!shelf) return;
    const refresh = () => setLists({ minimized: shelf.minimized(), bin: shelf.bin() });
    refresh();
    return shelf.onChange(refresh);
  }, [shelf]);

  return useMemo((): ShelfState => ({
    ...lists,
    minimize: shelf ? (id: SurfaceId | string) => shelf.minimize(id) : noShelf,
    restore: shelf ? (id: SurfaceId | string) => shelf.restore(id) : noShelf,
    remove: shelf ? (id: SurfaceId | string) => shelf.delete(id) : noShelf,
    restoreFromBin: shelf ? (id: SurfaceId | string) => shelf.restoreFromBin(id) : noShelf,
    discard: shelf ? (id: SurfaceId | string) => shelf.discard(id) : noShelf,
    clearBin: shelf ? () => shelf.clearBin() : () => {},
  }), [lists, shelf]);
}

/**
 * Hook to access the current session ID assigned by the Gateway.
 * This ID is available after the transport successfully connects.
 */
export function useSessionId(): string | null {
  const { transport } = useFreesailContext();
  const [sessionId, setSessionId] = useState<string | null>(() => transport?.sessionId ?? null);

  useEffect(() => {
    if (!transport) return;
    
    setSessionId(transport.sessionId);
    
    const unsub = transport.on('sessionStart', (sid: string) => {
      setSessionId(sid);
    });
    
    return unsub;
  }, [transport]);

  return sessionId;
}

/** Whether the thread is open in another tab (this one has stopped), and "Use here" to take it back. */
export function useThreadTab(): { elsewhere: boolean; useHere: () => void } {
  const { threadElsewhere, useThreadHere } = useFreesailContext();
  return { elsewhere: threadElsewhere ?? false, useHere: useThreadHere ?? (() => {}) };
}
