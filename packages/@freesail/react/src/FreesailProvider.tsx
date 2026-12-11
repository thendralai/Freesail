// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview FreesailProvider Component
 *
 * The root provider component that manages Freesail connections
 * and state for the React application.
 */

import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import {
  createSurfaceManager,
  createTransport,
  SurfaceShelf,
  browserThreadSupport,
  type ThreadSupport,
  SURFACES_RESTORED,
  surfacesRestoredContext,
  ensureSurfaceWindowStyles,
  type BroughtBack,
  type OnSurfacesRestore,
  type OnSurfacesSaved,
  isCreateSurfaceMessage,
  isUpdateComponentsMessage,
  isUpdateDataModelMessage,
  isDeleteSurfaceMessage,
  isGetDataModelMessage,
  isGetComponentTreeMessage,
  isInvokeFunctionMessage,
  FunctionRunner,
  InstanceIndex,
  DragController,
  type SurfaceManager,
  type SurfaceError,
  type SerializedSurface,
  type A2UITransport,
  type TransportOptions,
  type SurfaceId,
  type ComponentId,
  type CatalogId,
  type DownstreamMessage,
  type A2UIClientCapabilities,
  type A2UIComponent,
  type JsonPointer,
  type SessionStartInfo,
} from '@freesail/core';
import { FreesailContext, type FreesailContextValue } from './context.js';
import { registerCatalog, registry, type FreesailComponent } from './registry.js';
import type { CatalogDefinition } from './types.js';
import { resolveTokens, tokensToCssVars, type FreesailThemeProp, type FreesailThemeMode } from './theme-utils.js';
import { ThemeContext, type FreesailTheme } from './theme.js';

function debounce<T extends (...args: unknown[]) => void>(fn: T, ms: number): (...args: Parameters<T>) => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  return (...args: Parameters<T>) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/**
 * Returned by a surface operation interceptor.
 * allowed: whether to proceed with the operation.
 * message: if allowed and non-empty, FreesailProvider sends a
 *          'client_side_validation_message' action upstream.
 *          If not allowed, appended to the operation-specific error.
 */
export type SurfaceInterceptorResult = { allowed: boolean; message: string };

/**
 * Props for FreesailProvider.
 */
export interface FreesailProviderProps {
  /** Child components */
  children: ReactNode;
  /** Theme to apply to Freesail surfaces. Defaults to light mode if undefined. */
  theme?: FreesailThemeProp;
  /**
   * Base gateway URL. SSE and POST endpoints are derived automatically.
   *
   * Omit (or leave as default '') when the app and gateway share the same origin —
   * i.e. the gateway is reverse-proxied onto the same domain (nginx in production,
   * Vite proxy in dev). Requests will use relative paths and no CORS is needed.
   *
   * Set explicitly when the gateway is on a different origin:
   *   gateway="https://gateway.example.com"
   */
  gateway?: string;
  /**
   * Optional name to scope this provider's session within the same gateway.
   * Only needed when two providers on the same page connect to the same gateway
   * (e.g. two independent same-origin shells embedded in a portal).
   *
   * Defaults to a key derived from the current pathname, which is correct for
   * the typical case of one provider per page or one provider in the app shell.
   *
   * Analogous to <input name="..."> — a stable, developer-assigned identity.
   */
  name?: string;
  /**
   * Array of catalogs to register.
   * Each definition bundles a namespace, schema, and component map.
   * Components are auto-registered on mount.
   */
  catalogs?: CatalogDefinition[];
  /** Additional transport options */
  transportOptions?: Partial<Omit<TransportOptions, 'gateway' | 'capabilities' | 'name'>>;
  /**
   * Draw each of the agent's surfaces in a small window with minimize and
   * delete buttons. Minimized surfaces are listed by `<FreesailMinimized>`,
   * deleted ones go to the recycle bin (`<FreesailRecycleBin>`), and the agent
   * may minimize and restore surfaces too. Default false.
   */
  windowed?: boolean;
  /**
   * With a thread (`transportOptions.thread`), the agent's surfaces and the
   * recycle bin are kept in this browser under the thread and brought back in
   * a new session. This is the app's say over them on the way back, before
   * they are shown and the agent hears of it (such as rolling yesterday's
   * unfinished tasks onto today): return the surfaces to show, and notes for
   * the agent on what changed.
   */
  onSurfacesRestore?: OnSurfacesRestore;
  /**
   * The thread's surfaces were saved in this browser: the app may keep them
   * elsewhere too, such as with the thread on the server
   * (Freesail Pro's `keepSurfacesOnServer`, in `@freesail-pro/threads`).
   */
  onSurfacesSaved?: OnSurfacesSaved;
  /**
   * How threads are continued (see ThreadSupport in @freesail/core): a keeper
   * for the thread's surfaces and recycle bin, and one live tab per thread.
   * Used only with a thread (`transportOptions.thread`). Default: this
   * browser's (`browserThreadSupport`); null keeps nothing between sessions.
   */
  threadSupport?: ThreadSupport | null;
  /** Callback when connection state changes */
  onConnectionChange?: (connected: boolean) => void;
  /**
   * Called when the gateway declined to resume the previous session, after the stale
   * surfaces have been cleared. The UI is now empty and the agent has no memory of what
   * came before, so this is where an app re-runs whatever bootstrapping it does on a cold
   * start (e.g. re-creating a chat surface).
   */
  onSessionInvalidated?: (previousSessionId: string | null) => void;
  /** Callback when an error occurs */
  onError?: (error: Error) => void;
  /**
   * Extra capability key/values merged into the standard catalog list
   * advertised to the agent on every upstream message.
   * e.g. { MaxAgentSurfaceCount: 5 }
   */
  additionalCapabilities?: Record<string, unknown>;
  /** Called before honouring an agent createSurface. Return allowed: false to block. */
  onBeforeCreateSurface?: (
    surfaceId: SurfaceId,
    catalogId: CatalogId,
    sendDataModel: boolean | undefined,
    surfaceManager: SurfaceManager
  ) => SurfaceInterceptorResult | Promise<SurfaceInterceptorResult>;
  /** Called before honouring an agent updateComponents. Return allowed: false to block. */
  onBeforeUpdateComponents?: (
    surfaceId: SurfaceId,
    components: A2UIComponent[],
    surfaceManager: SurfaceManager
  ) => SurfaceInterceptorResult | Promise<SurfaceInterceptorResult>;
  /** Called before honouring an agent updateDataModel. Return allowed: false to block. */
  onBeforeUpdateDataModel?: (
    surfaceId: SurfaceId,
    path: JsonPointer | undefined,
    value: unknown,
    surfaceManager: SurfaceManager
  ) => SurfaceInterceptorResult | Promise<SurfaceInterceptorResult>;
  /** Called before honouring an agent deleteSurface. Return allowed: false to block. */
  onBeforeDeleteSurface?: (
    surfaceId: SurfaceId,
    surfaceManager: SurfaceManager
  ) => SurfaceInterceptorResult | Promise<SurfaceInterceptorResult>;
}

/** Tracks derived sessionStorage keys of currently mounted providers to detect duplicates. */
const mountedProviderKeys = new Set<string>();

/**
 * Root provider component for Freesail.
 *
 * Manages the transport connection and surface state,
 * making them available to all child components.
 *
 * Switching threads (a new `transportOptions.thread` id) starts afresh: the
 * provider and everything in it are made again, on a session of the other
 * thread, with that thread's surfaces brought back.
 */
export function FreesailProvider(props: FreesailProviderProps) {
  return <ThreadProvider key={props.transportOptions?.thread?.id ?? ''} {...props} />;
}

function ThreadProvider({
  children,
  theme,
  gateway = '',
  name,
  catalogs = [],
  transportOptions,
  windowed = false,
  onSurfacesRestore,
  onSurfacesSaved,
  threadSupport,
  onConnectionChange,
  onSessionInvalidated,
  onError,
  additionalCapabilities,
  onBeforeCreateSurface,
  onBeforeUpdateComponents,
  onBeforeUpdateDataModel,
  onBeforeDeleteSurface,
}: FreesailProviderProps) {
  const [surfaceManager] = useState<SurfaceManager>(() => createSurfaceManager());
  const [transport, setTransport] = useState<A2UITransport | null>(null);
  const [isConnected, setIsConnected] = useState(false);
  // The thread is open in another tab: this one has stopped until "Use here".
  const [threadElsewhere, setThreadElsewhere] = useState(false);
  const useHereRef = useRef<(() => void) | null>(null);
  // The transport the shelf tells the agent through (made in the effect below).
  const transportRef = useRef<A2UITransport | null>(null);
  // Minimize, delete to the recycle bin, and bring back: one for the surface manager's lifetime.
  const [shelf] = useState<SurfaceShelf>(() => new SurfaceShelf(surfaceManager, {
    sendAction: (surfaceId, actionName, context) => { void transportRef.current?.sendAction(surfaceId, actionName, '__system' as ComponentId, context); },
    sendError: (surfaceId, code, message) => { void transportRef.current?.sendError(surfaceId, code, message); },
    register: (surfaceId, catalogId) => transportRef.current?.registerSurface(surfaceId, catalogId, true),
  }));
  // What the surfaces drew, recorded as they draw, for moving things by hand and by the agent.
  const [instances] = useState<InstanceIndex>(() => new InstanceIndex());
  // Catalog functions, run as every renderer runs them: a control's function call and the agent's
  // (invoke_catalog_function). One for the surface manager's lifetime; actions carry the data model as a control's do.
  const [functionRunner] = useState<FunctionRunner>(() => new FunctionRunner({
    manager: surfaceManager,
    functions: registry,
    instances,
    sendAction: (surfaceId, name, source, context) => {
      const shared = surfaceManager.shouldSendDataModel(surfaceId) ? surfaceManager.getSharedDataModel(surfaceId) : undefined;
      const dataModel = shared && Object.keys(shared).length > 0 ? { surfaceId, dataModel: shared } : undefined;
      void transportRef.current?.sendAction(surfaceId, name, source, context, dataModel);
    },
  }));
  useEffect(() => { if (windowed) ensureSurfaceWindowStyles(); }, [windowed]);
  // Moving things by hand: one drag controller for the page's surfaces (core's, as every 2D renderer has).
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const drag = new DragController({ manager: surfaceManager, instances });
    drag.attach();
    // A deleted surface's things can't be moved: forget what it drew.
    const unsub = surfaceManager.on('surfaceDeleted', (surfaceId: SurfaceId) => instances.forget(String(surfaceId)));
    return () => { drag.dispose(); unsub(); };
  }, [surfaceManager, instances]);
  // Track surfaces deleted by agent messages so we don't echo them back
  const agentDeletedRef = useRef<Set<string>>(new Set());
  // Refs for callbacks so the transport effect always uses current values
  // without needing to be recreated when callbacks change
  const onConnectionChangeRef = useRef(onConnectionChange);
  const onSessionInvalidatedRef = useRef(onSessionInvalidated);
  const onErrorRef = useRef(onError);
  const catalogsRef = useRef(catalogs);
  const interceptorsRef = useRef({ onBeforeCreateSurface, onBeforeUpdateComponents, onBeforeUpdateDataModel, onBeforeDeleteSurface });
  const keptRef = useRef({ onSurfacesRestore, onSurfacesSaved });
  const threadSupportRef = useRef(threadSupport);
  useEffect(() => {
    onConnectionChangeRef.current = onConnectionChange;
    onSessionInvalidatedRef.current = onSessionInvalidated;
    onErrorRef.current = onError;
    catalogsRef.current = catalogs;
    interceptorsRef.current = { onBeforeCreateSurface, onBeforeUpdateComponents, onBeforeUpdateDataModel, onBeforeDeleteSurface };
    keptRef.current = { onSurfacesRestore, onSurfacesSaved };
    threadSupportRef.current = threadSupport;
  });

  // Register custom catalog definitions
  useEffect(() => {
    for (const def of catalogs) {
      registerCatalog(
        def.namespace as CatalogId,
        def.components as Record<string, FreesailComponent>,
        def.functions,
        def.schema as Record<string, unknown> | undefined
      );
    }
  }, [catalogs]);

  const mergedCatalogs = useMemo(() => {
    return catalogs.map((d) => d.namespace as CatalogId);
  }, [catalogs]);

  // Build capabilities from catalogs and any additional custom capabilities
  const capabilities: A2UIClientCapabilities | undefined = useMemo(() => {
    const hasExtra = additionalCapabilities && Object.keys(additionalCapabilities).length > 0;
    if (mergedCatalogs.length === 0 && !hasExtra && !windowed) return undefined;
    // In windows, the user can minimize surfaces: so can the agent (update_surface's `hidden`).
    // The renderer, so the gateway gives the agent the prompt for a page.
    return { catalogs: mergedCatalogs, ...additionalCapabilities, renderer: { name: 'react', kind: 'page' }, ...(windowed ? { hiddenSurfaces: true } : {}) };
  }, [mergedCatalogs, additionalCapabilities, windowed]);

  // Propagate runtime capability changes to the transport.
  // Skips the initial render — the transport creation effect already captures the initial value.
  const isFirstCapabilitiesRender = useRef(true);
  useEffect(() => {
    if (isFirstCapabilitiesRender.current) { isFirstCapabilitiesRender.current = false; return; }
    transport?.updateCapabilities(capabilities);
  }, [capabilities, transport]);

  // Initialize transport
  useEffect(() => {
    // Warn if two providers on the same page share the same derived sessionStorage key —
    // this likely means they will compete for the same session.
    // Import deriveStorageKey logic inline via the transport's own key derivation:
    // We reconstruct the key the same way transport.ts does to detect the collision.
    const hostname = gateway
      ? (() => { try { return new URL(gateway, window.location.href).hostname; } catch { return window.location.hostname; } })()
      : window.location.hostname;
    const hostSlug = hostname.replace(/[^a-zA-Z0-9]/g, '_');
    const scope = name
      ? name
      : (window.location.pathname.replace(/\/$/, '').replace(/\//g, '_') || '_');
    const providerKey = `freesail_session_${hostSlug}_${scope}`;

    if (mountedProviderKeys.has(providerKey)) {
      console.warn(
        `[FreesailProvider] Two providers share the same session key "${providerKey}". ` +
        `Use the 'name' prop to distinguish them.`
      );
    }
    mountedProviderKeys.add(providerKey);

    // Listen again: an earlier cleanup's surfaceManager.dispose() dropped the shelf's listeners.
    const detachShelf = shelf.attach();

    const newTransport = createTransport({
      gateway,
      name,
      capabilities,
      ...transportOptions,
    });

    // With a thread, the agent's surfaces and the recycle bin are kept under it in this
    // browser, and brought back in a new session of it.
    const threadId = transportOptions?.thread?.id;
    const support = threadSupportRef.current === undefined ? browserThreadSupport() : threadSupportRef.current;
    const keeper = threadId && support
      ? support.keeper({
        threadId,
        rendersCatalog: (catalogId) => catalogsRef.current.some((d) => d.namespace === catalogId),
        onSurfacesRestore: (surfaces, now) => keptRef.current.onSurfacesRestore?.(surfaces, now) ?? { surfaces },
        onSurfacesSaved: (thread, surfaces, kept) => keptRef.current.onSurfacesSaved?.(thread, surfaces, kept),
      })
      : null;
    // Kept under the thread only while connected: not the clearing when the connection goes.
    let live = false;
    // Quiet while the thread is in another tab: what this tab drops isn't the user's doing.
    let quiet = false;
    // One live tab per thread: opened in another tab, it moves there; "Use here" takes it back, on a
    // new session that starts from what the thread kept (the other tab kept it up to date).
    const tab = threadId && support?.tab
      ? support.tab(threadId, {
        onElsewhere: () => {
          quiet = true;
          const sid = newTransport.sessionId;
          if (sid) {
            try {
              sessionStorage.removeItem(`freesail_surfaces_${sid}`);
              sessionStorage.removeItem(`freesail_bin_${sid}`);
            } catch { /* storage unavailable */ }
          }
          newTransport.disconnect(true);
          surfaceManager.clearSurfaces();
          shelf.loadBin([]);
          shelf.reset();
          setThreadElsewhere(true);
        },
      })
      : null;
    useHereRef.current = tab
      ? () => {
        quiet = false;
        setThreadElsewhere(false);
        tab.claim();
        newTransport.connect();
      }
      : null;

    // Handle incoming messages
    newTransport.on('message', (message: DownstreamMessage) => {
      if (isInvokeFunctionMessage(message)) {
        functionRunner.answer(message.invokeFunction, newTransport);
        return;
      }
      if (isGetDataModelMessage(message)) {
        const { surfaceId } = message.getDataModel;
        const surface = surfaceManager.getSurface(surfaceId as any);
        if (!surface) {
          console.warn(`[FreesailProvider] get_data_model: surface '${surfaceId}' not found, ignoring request`);
          return;
        }
        newTransport.sendAction(
          surfaceId,
          '__get_data_model_response',
          '__system' as ComponentId,
          // Same view the piggybacked data model uses — an explicit request must not
          // expose client-only `__` state that the implicit path strips.
          { current_data_model: surfaceManager.getSharedDataModel(surfaceId as any) ?? {} }
        );
        return;
      }
      if (isGetComponentTreeMessage(message)) {
        const { surfaceId } = message.getComponentTree;
        const surface = surfaceManager.getSurface(surfaceId as any);
        if (!surface) {
          console.warn(`[FreesailProvider] get_component_tree: surface '${surfaceId}' not found, ignoring request`);
          return;
        }
        const components = Array.from(surface.components?.values() ?? []);
        const rootId = surface.rootId ?? null;
        console.log(`[FreesailProvider] get_component_tree request: surface=${surfaceId} components=${components.length} rootId=${rootId}`, components);
        newTransport.sendAction(
          surfaceId,
          '__get_component_tree_response',
          '__system' as ComponentId,
          { components, root_id: rootId }
        );
        return;
      }
      // Minimizing at the agent's word, and its changes to surfaces the user deleted.
      if (shelf.intercept(message)) return;
      void handleMessage(message, surfaceManager, agentDeletedRef.current, newTransport, interceptorsRef.current);
    });

    // Notify agent when a surface is deleted client-side (e.g. disconnect cleanup)
    const unsubSurfaceDeleted = surfaceManager.on('surfaceDeleted', (surfaceId: SurfaceId) => {
      if (quiet) return;
      if (agentDeletedRef.current.delete(surfaceId as string)) {
        // Agent-initiated delete — don't echo back
        return;
      }
      // Client-initiated delete — notify the agent (deleted by the user, it is in their recycle bin)
      newTransport.sendAction(
        surfaceId,
        'surface_deleted',
        '__system' as ComponentId,
        { surfaceId, reason: 'client', ...(shelf.inBin(surfaceId) ? { bin: true } : {}) }
      );
    });

    // When a surface has no components after the orphan timeout,
    // send a reminder action so the agent can decide to delete it.
    const unsubOrphan = surfaceManager.on('surfaceOrphan', (surfaceId: SurfaceId) => {
      newTransport.sendAction(
        surfaceId,
        'surface_cleanup_reminder',
        '__system' as ComponentId,
        { surfaceId, message: `Surface ${String(surfaceId)} has no components. You may have forgotten to call update_components, or a previous attempt to update components may have failed. Use the surface or delete it if it is no longer needed.` }
      );
    });

    // Handle connection state changes
    newTransport.on('stateChange', (state: string) => {
      const connected = state === 'connected';
      live = connected;
      setIsConnected(connected);

      if (state === 'disconnected') {
        // Clear all surfaces when connection is lost
        surfaceManager.clearSurfaces();
      }

      onConnectionChangeRef.current?.(connected);
    });

    // Persist surface state to sessionStorage on every significant change so it
    // survives page refresh. Debounced to avoid flooding on rapid dataModel updates.
    const saveSurfaceState = debounce(() => {
      const sid = newTransport.sessionId;
      if (!sid || quiet) return;
      const snapshot = surfaceManager.snapshot();
      const bin = shelf.binSnapshot();
      try {
        sessionStorage.setItem(`freesail_surfaces_${sid}`, JSON.stringify(snapshot));
        sessionStorage.setItem(`freesail_bin_${sid}`, JSON.stringify(bin));
      } catch {
        // sessionStorage unavailable (SSR, quota exceeded) — fail silently
      }
      if (keeper && live) keeper.save(snapshot, bin);
    }, 300);

    const unsubSaveCreated   = surfaceManager.on('surfaceCreated',    saveSurfaceState);
    const unsubSaveUpdated   = surfaceManager.on('componentsUpdated', saveSurfaceState);
    const unsubSaveDataModel = surfaceManager.on('dataModelUpdated',  saveSurfaceState);
    const unsubSaveDeleted   = surfaceManager.on('surfaceDeleted',    saveSurfaceState);
    const unsubSaveHidden    = surfaceManager.on('surfaceHiddenChanged', saveSurfaceState);
    const unsubSaveShelf     = shelf.onChange(saveSurfaceState);

    // Claim every surface that actually exists, whoever created it. Surfaces the agent
    // creates are also registered from the transport, but client-created ones (a locally
    // bootstrapped chat surface) have no other path — without the mapping, an upstream
    // action that arrives with no session header is discarded by the gateway.
    // Registration is deduped and deferred until the session ID is known.
    const unsubRegisterSurface = surfaceManager.on('surfaceCreated', (surface) => {
      // With its catalog: one brought back (from storage or the recycle bin) wasn't created in this session.
      newTransport.registerSurface(surface.id, surface.catalogId);
    });

    // When session starts, restore surface state from sessionStorage (covers page refresh
    // within the gateway's reconnect grace period), then register catalog schemas.
    // Note: restore() overwrites surfaces that were pre-created by client bootstrapping
    // code (e.g. ChatBootstrapper) so that saved state wins over empty initial defaults.
    newTransport.on('sessionStart', (sessionId: string, info?: SessionStartInfo) => {
      // The gateway refused to resume the session these surfaces belong to. Because
      // reconnects move through 'reconnecting' rather than 'disconnected', the
      // clearSurfaces() above never ran and the UI is still rendering surfaces whose
      // component IDs the new session has never seen — interactive, but backed by nothing.
      // Drop them so the app starts from a state the gateway agrees with.
      if (info?.invalidated) {
        surfaceManager.clearSurfaces();
        if (info.previousSessionId) {
          try {
            sessionStorage.removeItem(`freesail_surfaces_${info.previousSessionId}`);
            sessionStorage.removeItem(`freesail_bin_${info.previousSessionId}`);
          } catch {
            // Storage unavailable — the orphaned snapshot dies with the tab anyway.
          }
        }
        onSessionInvalidatedRef.current?.(info.previousSessionId);
      }

      let back: BroughtBack | null = null;
      try {
        const saved = sessionStorage.getItem(`freesail_surfaces_${sessionId}`);
        if (saved) {
          const snapshots = JSON.parse(saved) as SerializedSurface[];
          surfaceManager.restore(snapshots);
          const bin = sessionStorage.getItem(`freesail_bin_${sessionId}`);
          if (bin) shelf.loadBin(JSON.parse(bin));
        } else if (keeper) {
          // A new session of the thread: the surfaces from last time (minimized ones still
          // minimized) and the recycle bin come back.
          back = keeper.bringBack(surfaceManager, shelf);
        }
      } catch {
        // Corrupt storage or SSR — start fresh
      }

      // Once the gateway knows the catalogs, tell the agent what came back (it did not make
      // these surfaces in this session: it updates them rather than making them again).
      const announce = () => {
        const told = back ? surfacesRestoredContext(back) : null;
        if (told) void newTransport.sendAction('__system' as SurfaceId, SURFACES_RESTORED, '__system' as ComponentId, told);
      };
      const schemas = catalogsRef.current
        .map((def) => def.schema)
        .filter((s) => s && Object.keys(s).length > 0);
      if (schemas.length > 0) {
        newTransport.registerCatalogs(schemas).then((ok: boolean) => {
          if (ok) console.log('[Freesail] Catalogs registered with gateway');
          announce();
        }, announce);
      } else {
        announce();
      }
    });

    // Forward surface manager errors upstream so the agent can react to them
    const unsubError = surfaceManager.on('error', (error: SurfaceError) => {
      newTransport.sendError(error.surfaceId, error.code, error.message, error.path);
    });

    // Handle errors
    newTransport.on('error', (error: Error) => {
      console.error('[Freesail] Transport error:', error);
      onErrorRef.current?.(error);
    });

    setTransport(newTransport);
    transportRef.current = newTransport;

    tab?.claim();
    newTransport.connect();

    // Cleanup
    return () => {
      mountedProviderKeys.delete(providerKey);
      unsubSurfaceDeleted();
      unsubOrphan();
      unsubError();
      unsubSaveCreated();
      unsubSaveUpdated();
      unsubSaveDataModel();
      unsubSaveDeleted();
      unsubSaveHidden();
      unsubSaveShelf();
      unsubRegisterSurface();
      transportRef.current = null;
      useHereRef.current = null;
      tab?.dispose();
      detachShelf();
      newTransport.disconnect();
      surfaceManager.dispose();
    };
  }, [gateway]); // Only recreate if gateway URL changes

  // Send action callback (v0.9 format)
  const sendAction = useCallback(
    async (
      surfaceId: SurfaceId,
      name: string,
      sourceComponentId: ComponentId,
      context: Record<string, unknown>
    ) => {
      if (!transport) {
        console.warn('[Freesail] Cannot send action: transport not initialized');
        return;
      }

      // Send only the data model of the surface that triggered the action.
      let dataModel: { surfaceId: SurfaceId; dataModel: Record<string, unknown> } | undefined;
      if (surfaceManager.shouldSendDataModel(surfaceId)) {
        const shared = surfaceManager.getSharedDataModel(surfaceId);
        if (shared && Object.keys(shared).length > 0) {
          dataModel = { surfaceId, dataModel: shared };
        }
      }

      await transport.sendAction(surfaceId, name, sourceComponentId, context, dataModel);
    },
    [transport, surfaceManager]
  );

  // Get surface callback
  const getSurface = useCallback(
    (surfaceId: SurfaceId) => surfaceManager.getSurface(surfaceId),
    [surfaceManager]
  );

  const useThreadHere = useCallback(() => useHereRef.current?.(), []);

  // Context value
  const contextValue: FreesailContextValue = useMemo(
    () => ({
      surfaceManager,
      transport,
      sendAction,
      getSurface,
      isConnected,
      shelf,
      windowed,
      threadElsewhere,
      useThreadHere,
      functions: functionRunner,
      instances,
    }),
    [surfaceManager, transport, sendAction, getSurface, isConnected, shelf, windowed, threadElsewhere, useThreadHere, functionRunner, instances]
  );

  const resolvedTheme = useMemo(() => resolveTokens(theme) || resolveTokens('light'), [theme]);
  const currentTheme = useMemo<FreesailTheme>(() => {
    return { mode: (theme === 'dark' ? 'dark' : 'light') as FreesailThemeMode, tokens: resolvedTheme! };
  }, [resolvedTheme, theme]);
  const cssVars = useMemo(() => tokensToCssVars(resolvedTheme!, currentTheme.mode), [resolvedTheme, currentTheme.mode]);

  return (
    <ThemeContext.Provider value={currentTheme}>
      <FreesailContext.Provider value={contextValue}>
        <div style={{ display: 'contents', ...cssVars }}>
          {children}
        </div>
      </FreesailContext.Provider>
    </ThemeContext.Provider>
  );
}

// =============================================================================
// Message Handler
// =============================================================================

async function handleMessage(
  message: DownstreamMessage,
  manager: SurfaceManager,
  agentDeleted: Set<string>,
  transport: A2UITransport,
  interceptors: {
    onBeforeCreateSurface?: FreesailProviderProps['onBeforeCreateSurface'];
    onBeforeUpdateComponents?: FreesailProviderProps['onBeforeUpdateComponents'];
    onBeforeUpdateDataModel?: FreesailProviderProps['onBeforeUpdateDataModel'];
    onBeforeDeleteSurface?: FreesailProviderProps['onBeforeDeleteSurface'];
  }
): Promise<void> {
  if (isCreateSurfaceMessage(message)) {
    const { surfaceId, catalogId, sendDataModel } = message.createSurface;
    if (interceptors.onBeforeCreateSurface) {
      const { allowed, message: msg } = await interceptors.onBeforeCreateSurface(surfaceId, catalogId, sendDataModel, manager);
      if (!allowed) {
        transport.sendError(surfaceId, 'CLIENT_SIDE_VALIDATION_FAILURE', `Create surface operation failed: ${msg}`);
        return;
      }
      if (msg) {
        transport.sendAction(surfaceId, 'client_side_validation_message', '__system' as ComponentId, { message: msg });
      }
    }
    manager.createSurface({ surfaceId, catalogId, sendDataModel });
  } else if (isUpdateComponentsMessage(message)) {
    const { surfaceId, components } = message.updateComponents;
    if (interceptors.onBeforeUpdateComponents) {
      const { allowed, message: msg } = await interceptors.onBeforeUpdateComponents(surfaceId, components, manager);
      if (!allowed) {
        const ids = components.map((c: A2UIComponent) => c.id).join(', ');
        transport.sendError(surfaceId, 'CLIENT_SIDE_VALIDATION_FAILURE', `Update components operation failed for components [${ids}]: ${msg}`);
        return;
      }
      if (msg) {
        transport.sendAction(surfaceId, 'client_side_validation_message', '__system' as ComponentId, { message: msg });
      }
    }
    manager.updateComponents(surfaceId, components);
  } else if (isUpdateDataModelMessage(message)) {
    const { surfaceId, path, value } = message.updateDataModel;
    if (interceptors.onBeforeUpdateDataModel) {
      const { allowed, message: msg } = await interceptors.onBeforeUpdateDataModel(surfaceId, path, value, manager);
      if (!allowed) {
        const pathDisplay = path ?? '/';
        transport.sendError(surfaceId, 'CLIENT_SIDE_VALIDATION_FAILURE', `Update data model operation failed at paths [${pathDisplay}]: ${msg}`);
        return;
      }
      if (msg) {
        transport.sendAction(surfaceId, 'client_side_validation_message', '__system' as ComponentId, { message: msg });
      }
    }
    manager.updateDataModel(surfaceId, path, value);
  } else if (isDeleteSurfaceMessage(message)) {
    const { surfaceId } = message.deleteSurface;
    if (interceptors.onBeforeDeleteSurface) {
      const { allowed, message: msg } = await interceptors.onBeforeDeleteSurface(surfaceId, manager);
      if (!allowed) {
        transport.sendError(surfaceId, 'CLIENT_SIDE_VALIDATION_FAILURE', `Delete surface operation failed: ${msg}`);
        return;
      }
      if (msg) {
        transport.sendAction(surfaceId, 'client_side_validation_message', '__system' as ComponentId, { message: msg });
      }
    }
    agentDeleted.add(surfaceId as string);
    manager.deleteSurface(surfaceId);
  }
}
