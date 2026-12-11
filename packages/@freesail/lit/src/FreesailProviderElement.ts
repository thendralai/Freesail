// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview FreesailProviderElement (<freesail-provider>)
 *
 * The root element that manages the Freesail transport connection and
 * surface state, publishing it via @lit/context to descendant elements
 * (in particular <freesail-surface>). This is the Lit analogue of
 * @freesail/react's FreesailProvider component.
 *
 * Renders in the light DOM (no shadow root) so that declaratively-authored
 * children (e.g. nested <freesail-surface> elements) are left completely
 * untouched — this element's own render() output is empty; it exists purely
 * to run the connection lifecycle and publish context.
 */

import { LitElement } from 'lit';
import { ContextProvider } from '@lit/context';
import {
  createSurfaceManager,
  createTransport,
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
  resolveTokens,
  tokensToCssVars,
  SurfaceShelf,
  browserThreadSupport,
  type ThreadSupport,
  SURFACES_RESTORED,
  surfacesRestoredContext,
  ensureSurfaceWindowStyles,
} from '@freesail/core';
import type {
  SurfaceManager,
  SurfaceError,
  SerializedSurface,
  A2UITransport,
  TransportOptions,
  SurfaceId,
  ComponentId,
  CatalogId,
  DownstreamMessage,
  A2UIClientCapabilities,
  A2UIComponent,
  JsonPointer,
  SessionStartInfo,
  FreesailContextValue,
  FreesailThemeProp,
  FreesailThemeMode,
  BroughtBack,
  OnSurfacesRestore,
  OnSurfacesSaved,
} from '@freesail/core';
import { freesailContext } from './context.js';
import { registerCatalog, registry, type FreesailComponent } from './registry.js';
import type { CatalogDefinition } from './types.js';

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
 * message: if allowed and non-empty, the provider sends a
 *          'client_side_validation_message' action upstream.
 *          If not allowed, appended to the operation-specific error.
 */
export type SurfaceInterceptorResult = { allowed: boolean; message: string };

export type BeforeCreateSurface = (
  surfaceId: SurfaceId,
  catalogId: CatalogId,
  sendDataModel: boolean | undefined,
  surfaceManager: SurfaceManager
) => SurfaceInterceptorResult | Promise<SurfaceInterceptorResult>;

export type BeforeUpdateComponents = (
  surfaceId: SurfaceId,
  components: A2UIComponent[],
  surfaceManager: SurfaceManager
) => SurfaceInterceptorResult | Promise<SurfaceInterceptorResult>;

export type BeforeUpdateDataModel = (
  surfaceId: SurfaceId,
  path: JsonPointer | undefined,
  value: unknown,
  surfaceManager: SurfaceManager
) => SurfaceInterceptorResult | Promise<SurfaceInterceptorResult>;

export type BeforeDeleteSurface = (
  surfaceId: SurfaceId,
  surfaceManager: SurfaceManager
) => SurfaceInterceptorResult | Promise<SurfaceInterceptorResult>;

/** Tracks derived sessionStorage keys of currently mounted providers to detect duplicates. */
const mountedProviderKeys = new Set<string>();

/**
 * Root element for Freesail.
 *
 * Manages the transport connection and surface state, publishing them via
 * @lit/context so any descendant element (in particular <freesail-surface>)
 * can consume them.
 *
 * Usage:
 * ```html
 * <freesail-provider gateway="https://gateway.example.com">
 *   <freesail-surface surface-id="main"></freesail-surface>
 * </freesail-provider>
 * ```
 * ```ts
 * const provider = document.querySelector('freesail-provider');
 * provider.catalogs = [StandardCatalogLit];
 * ```
 */
export class FreesailProviderElement extends LitElement {
  static override properties = {
    gateway: { type: String },
    name: { type: String },
    theme: { attribute: false },
    catalogs: { attribute: false },
    transportOptions: { attribute: false },
    windowed: { type: Boolean },
    onSurfacesRestore: { attribute: false },
    onSurfacesSaved: { attribute: false },
    threadSupport: { attribute: false },
    additionalCapabilities: { attribute: false },
    onConnectionChange: { attribute: false },
    onSessionInvalidated: { attribute: false },
    onError: { attribute: false },
    onBeforeCreateSurface: { attribute: false },
    onBeforeUpdateComponents: { attribute: false },
    onBeforeUpdateDataModel: { attribute: false },
    onBeforeDeleteSurface: { attribute: false },
  };

  /**
   * Base gateway URL. SSE and POST endpoints are derived automatically.
   *
   * Omit (or leave as default '') when the app and gateway share the same origin —
   * i.e. the gateway is reverse-proxied onto the same domain (nginx in production,
   * Vite proxy in dev). Requests will use relative paths and no CORS is needed.
   */
  gateway: string;
  /**
   * Optional name to scope this provider's session within the same gateway.
   * Only needed when two providers on the same page connect to the same gateway.
   */
  name?: string;
  /** Theme to apply to Freesail surfaces. Defaults to light mode if undefined. */
  theme?: FreesailThemeProp;
  /**
   * Array of catalogs to register. Property-only — arrays cannot be expressed
   * as HTML attributes, so this must be set imperatively: `el.catalogs = [...]`.
   * Components are auto-registered on connect and whenever this changes.
   */
  catalogs: CatalogDefinition[];
  /** Additional transport options. */
  transportOptions?: Partial<Omit<TransportOptions, 'gateway' | 'capabilities' | 'name'>>;
  /**
   * Draw each of the agent's surfaces in a small window with minimize and
   * delete buttons. Minimized surfaces are listed by `<freesail-minimized>`,
   * deleted ones go to the recycle bin (`<freesail-recycle-bin>`), and the
   * agent may minimize and restore surfaces too. Default false.
   */
  windowed: boolean;
  /**
   * With a thread (`transportOptions.thread`), the agent's surfaces and the
   * recycle bin are kept in this browser under the thread and brought back in
   * a new session. This is the app's say over them on the way back, before
   * they are shown and the agent hears of it: return the surfaces to show, and
   * notes for the agent on what changed.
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
  /**
   * Extra capability key/values merged into the standard catalog list
   * advertised to the agent on every upstream message.
   */
  additionalCapabilities?: Record<string, unknown>;
  /** Called when connection state changes. */
  onConnectionChange?: (connected: boolean) => void;
  /**
   * Called when the gateway declined to resume the previous session, after the stale
   * surfaces have been cleared. The UI is now empty and the agent has no memory of what
   * came before, so this is where an app re-runs whatever bootstrapping it does on a cold
   * start. Also dispatched as a `freesail-session-invalidated` DOM event.
   */
  onSessionInvalidated?: (previousSessionId: string | null) => void;
  /** Called when an error occurs. */
  onError?: (error: Error) => void;
  /** Called before honouring an agent createSurface. Return allowed: false to block. */
  onBeforeCreateSurface?: BeforeCreateSurface;
  /** Called before honouring an agent updateComponents. Return allowed: false to block. */
  onBeforeUpdateComponents?: BeforeUpdateComponents;
  /** Called before honouring an agent updateDataModel. Return allowed: false to block. */
  onBeforeUpdateDataModel?: BeforeUpdateDataModel;
  /** Called before honouring an agent deleteSurface. Return allowed: false to block. */
  onBeforeDeleteSurface?: BeforeDeleteSurface;

  /** Surface manager instance, created once for the lifetime of this element. */
  readonly surfaceManager: SurfaceManager;
  /** Minimize, delete to the recycle bin, and bring back the agent's surfaces. */
  readonly shelf: SurfaceShelf;
  /** Catalog functions, run as every renderer runs them: a control's function call and the agent's (invoke_catalog_function). */
  readonly functions: FunctionRunner;
  /** What the surfaces drew, recorded as they draw, for moving things by hand and by the agent. */
  readonly instances = new InstanceIndex();
  /** Moving things by hand: one drag controller for the page's surfaces (core's, as every 2D renderer has). */
  private _drag: DragController | null = null;
  private _forgetDeleted: (() => void) | null = null;

  private _transport: A2UITransport | null = null;
  /** The thread the transport was made for (a new one in `transportOptions` switches). */
  private _threadId: string | undefined;
  /** The thread is open in another tab: this one has stopped until "Use here". */
  private _threadElsewhere = false;
  private _useHere: (() => void) | null = null;
  private _connected = false;
  private _agentDeleted = new Set<string>();
  private _providerKey: string | null = null;
  private _unsubscribers: Array<() => void> = [];
  private readonly _contextProvider: ContextProvider<typeof freesailContext>;

  constructor() {
    super();
    this.gateway = '';
    this.catalogs = [];
    this.windowed = false;
    this.surfaceManager = createSurfaceManager();
    this.shelf = new SurfaceShelf(this.surfaceManager, {
      sendAction: (surfaceId, actionName, context) => { void this._transport?.sendAction(surfaceId, actionName, '__system' as ComponentId, context); },
      sendError: (surfaceId, code, message) => { void this._transport?.sendError(surfaceId, code, message); },
      register: (surfaceId, catalogId) => this._transport?.registerSurface(surfaceId, catalogId, true),
    });
    // Actions a function sends carry the data model as a control's do.
    this.functions = new FunctionRunner({
      manager: this.surfaceManager,
      functions: registry,
      instances: this.instances,
      sendAction: (surfaceId, name, source, context) => { void this._sendAction(surfaceId, name, source, context); },
    });
    this._contextProvider = new ContextProvider(this, {
      context: freesailContext,
      initialValue: this._buildContextValue(),
    });
  }

  override createRenderRoot(): this {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this._registerCatalogs();
    this._applyTheme();
    this._connectTransport();
    this._drag = new DragController({ manager: this.surfaceManager, instances: this.instances });
    this._drag.attach();
    // A deleted surface's things can't be moved: forget what it drew (never on an element's
    // disconnect: moving an element in the page disconnects it while its surface is still shown).
    this._forgetDeleted = this.surfaceManager.on('surfaceDeleted', (surfaceId: SurfaceId) => this.instances.forget(String(surfaceId)));
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this._disconnectTransport();
    this._drag?.dispose();
    this._drag = null;
    this._forgetDeleted?.();
    this._forgetDeleted = null;
  }

  override updated(changed: Map<string, unknown>): void {
    if (changed.has('catalogs')) {
      this._registerCatalogs();
      this._pushCapabilities();
    }
    if (changed.has('theme')) {
      this._applyTheme();
    }
    if (changed.has('windowed')) {
      if (this.windowed) ensureSurfaceWindowStyles();
      this._pushCapabilities();
      this._contextProvider.setValue(this._buildContextValue());
    }
    // Another thread: start afresh on a session of it, with its surfaces brought back.
    if (changed.has('transportOptions') && this._transport && this.transportOptions?.thread?.id !== this._threadId) {
      this._stopTransport();
      this.surfaceManager.clearSurfaces();
      this.shelf.loadBin([]);
      this.shelf.reset();
      this._threadElsewhere = false;
      this._connectTransport();
    }
  }

  private _registerCatalogs(): void {
    for (const def of this.catalogs) {
      registerCatalog(
        def.namespace as CatalogId,
        def.components as Record<string, FreesailComponent>,
        def.functions,
        def.schema as Record<string, unknown> | undefined
      );
    }
  }

  private _buildCapabilities(): A2UIClientCapabilities | undefined {
    const catalogIds = this.catalogs.map((d) => d.namespace as CatalogId);
    const hasExtra = this.additionalCapabilities && Object.keys(this.additionalCapabilities).length > 0;
    if (catalogIds.length === 0 && !hasExtra && !this.windowed) return undefined;
    // In windows, the user can minimize surfaces: so can the agent (update_surface's `hidden`).
    // The renderer, so the gateway gives the agent the prompt for a page.
    return { catalogs: catalogIds, ...this.additionalCapabilities, renderer: { name: 'lit', kind: 'page' }, ...(this.windowed ? { hiddenSurfaces: true } : {}) };
  }

  private _pushCapabilities(): void {
    this._transport?.updateCapabilities(this._buildCapabilities());
  }

  private _applyTheme(): void {
    const resolvedTheme = resolveTokens(this.theme) ?? resolveTokens('light');
    const mode: FreesailThemeMode = this.theme === 'dark' ? 'dark' : 'light';
    const cssVars = tokensToCssVars(resolvedTheme!, mode);
    this.style.display = 'contents';
    for (const [key, value] of Object.entries(cssVars)) {
      this.style.setProperty(key, String(value));
    }
  }

  private _connectTransport(): void {
    // Warn if two providers on the same page share the same derived sessionStorage key —
    // this likely means they will compete for the same session.
    const hostname = this.gateway
      ? (() => { try { return new URL(this.gateway, window.location.href).hostname; } catch { return window.location.hostname; } })()
      : window.location.hostname;
    const hostSlug = hostname.replace(/[^a-zA-Z0-9]/g, '_');
    const scope = this.name
      ? this.name
      : (window.location.pathname.replace(/\/$/, '').replace(/\//g, '_') || '_');
    const providerKey = `freesail_session_${hostSlug}_${scope}`;

    if (mountedProviderKeys.has(providerKey)) {
      console.warn(
        `[FreesailProvider] Two providers share the same session key "${providerKey}". ` +
        `Use the 'name' property to distinguish them.`
      );
    }
    mountedProviderKeys.add(providerKey);
    this._providerKey = providerKey;

    // Listen again: an earlier disconnect's surfaceManager.dispose() dropped the shelf's listeners.
    const detachShelf = this.shelf.attach();
    const shelf = this.shelf;

    const transport = createTransport({
      gateway: this.gateway,
      name: this.name,
      capabilities: this._buildCapabilities(),
      ...this.transportOptions,
    });

    const { surfaceManager } = this;
    const agentDeleted = this._agentDeleted;

    // With a thread, the agent's surfaces and the recycle bin are kept under it in this
    // browser, and brought back in a new session of it.
    const threadId = this.transportOptions?.thread?.id;
    this._threadId = threadId;
    const support = this.threadSupport === undefined ? browserThreadSupport() : this.threadSupport;
    // Quiet while the thread is in another tab: what this tab drops isn't the user's doing.
    let quiet = false;
    // One live tab per thread: opened in another tab, it moves there; "Use here" takes it back, on a
    // new session that starts from what the thread kept (the other tab kept it up to date).
    const tab = threadId && support?.tab
      ? support.tab(threadId, {
        onElsewhere: () => {
          quiet = true;
          const sid = transport.sessionId;
          if (sid) {
            try {
              sessionStorage.removeItem(`freesail_surfaces_${sid}`);
              sessionStorage.removeItem(`freesail_bin_${sid}`);
            } catch { /* storage unavailable */ }
          }
          transport.disconnect(true);
          surfaceManager.clearSurfaces();
          shelf.loadBin([]);
          shelf.reset();
          this._threadElsewhere = true;
          this._contextProvider.setValue(this._buildContextValue());
          this.dispatchEvent(new CustomEvent('freesail-thread-elsewhere', { bubbles: true, composed: true }));
        },
      })
      : null;
    this._useHere = tab
      ? () => {
        quiet = false;
        this._threadElsewhere = false;
        this._contextProvider.setValue(this._buildContextValue());
        tab.claim();
        transport.connect();
      }
      : null;
    const keeper = threadId && support
      ? support.keeper({
        threadId,
        rendersCatalog: (catalogId) => this.catalogs.some((d) => d.namespace === catalogId),
        onSurfacesRestore: (surfaces, now) => this.onSurfacesRestore?.(surfaces, now) ?? { surfaces },
        onSurfacesSaved: (thread, surfaces, kept) => this.onSurfacesSaved?.(thread, surfaces, kept),
      })
      : null;

    // Handle incoming messages
    transport.on('message', (message: DownstreamMessage) => {
      if (isInvokeFunctionMessage(message)) {
        this.functions.answer(message.invokeFunction, transport);
        return;
      }
      if (isGetDataModelMessage(message)) {
        const { surfaceId } = message.getDataModel;
        const surface = surfaceManager.getSurface(surfaceId as any);
        if (!surface) {
          console.warn(`[FreesailProvider] get_data_model: surface '${surfaceId}' not found, ignoring request`);
          return;
        }
        transport.sendAction(
          surfaceId,
          '__get_data_model_response',
          '__system' as ComponentId,
          // Same view the piggybacked data model uses — an explicit request must not
          // expose client-only `__` state that the implicit path strips.
          { current_data_model: surfaceManager.getSharedDataModel(surfaceId) ?? {} }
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
        transport.sendAction(
          surfaceId,
          '__get_component_tree_response',
          '__system' as ComponentId,
          { components, root_id: rootId }
        );
        return;
      }
      // Minimizing at the agent's word, and its changes to surfaces the user deleted.
      if (shelf.intercept(message)) return;
      void handleMessage(message, surfaceManager, agentDeleted, transport, {
        onBeforeCreateSurface: this.onBeforeCreateSurface,
        onBeforeUpdateComponents: this.onBeforeUpdateComponents,
        onBeforeUpdateDataModel: this.onBeforeUpdateDataModel,
        onBeforeDeleteSurface: this.onBeforeDeleteSurface,
      });
    });

    // Notify agent when a surface is deleted client-side (e.g. disconnect cleanup)
    const unsubSurfaceDeleted = surfaceManager.on('surfaceDeleted', (surfaceId: SurfaceId) => {
      if (quiet) return;
      if (agentDeleted.delete(surfaceId as string)) {
        // Agent-initiated delete — don't echo back
        return;
      }
      // Deleted by the user, it is in their recycle bin.
      transport.sendAction(surfaceId, 'surface_deleted', '__system' as ComponentId, { surfaceId, reason: 'client', ...(shelf.inBin(surfaceId) ? { bin: true } : {}) });
    });

    // When a surface has no components after the orphan timeout,
    // send a reminder action so the agent can decide to delete it.
    const unsubOrphan = surfaceManager.on('surfaceOrphan', (surfaceId: SurfaceId) => {
      transport.sendAction(
        surfaceId,
        'surface_cleanup_reminder',
        '__system' as ComponentId,
        { surfaceId, message: `Surface ${String(surfaceId)} has no components. You may have forgotten to call update_components, or a previous attempt to update components may have failed. Use the surface or delete it if it is no longer needed.` }
      );
    });

    // Handle connection state changes
    transport.on('stateChange', (state: string) => {
      const connected = state === 'connected';
      this._connected = connected;
      this._contextProvider.setValue(this._buildContextValue());

      if (state === 'disconnected') {
        surfaceManager.clearSurfaces();
      }

      this.onConnectionChange?.(connected);
    });

    // Persist surface state to sessionStorage on every significant change so it
    // survives page refresh. Debounced to avoid flooding on rapid dataModel updates.
    const saveSurfaceState = debounce(() => {
      const sid = transport.sessionId;
      if (!sid || quiet) return;
      const snapshot = surfaceManager.snapshot();
      const bin = shelf.binSnapshot();
      try {
        sessionStorage.setItem(`freesail_surfaces_${sid}`, JSON.stringify(snapshot));
        sessionStorage.setItem(`freesail_bin_${sid}`, JSON.stringify(bin));
      } catch {
        // sessionStorage unavailable (SSR, quota exceeded) — fail silently
      }
      // Kept under the thread only while connected: not the clearing when the connection goes.
      if (keeper && this._connected) keeper.save(snapshot, bin);
    }, 300);

    // Claim every surface that actually exists, whoever created it. Surfaces the agent
    // creates are also registered from the transport, but client-created ones (a locally
    // bootstrapped chat surface) have no other path — without the mapping, an upstream
    // action that arrives with no session header is discarded by the gateway.
    // Registration is deduped and deferred until the session ID is known.
    const unsubRegisterSurface = surfaceManager.on('surfaceCreated', (surface) => {
      // With its catalog: one brought back (from storage or the recycle bin) wasn't created in this session.
      transport.registerSurface(surface.id, surface.catalogId);
    });

    const unsubSaveCreated   = surfaceManager.on('surfaceCreated',    saveSurfaceState);
    const unsubSaveUpdated   = surfaceManager.on('componentsUpdated', saveSurfaceState);
    const unsubSaveDataModel = surfaceManager.on('dataModelUpdated',  saveSurfaceState);
    const unsubSaveDeleted   = surfaceManager.on('surfaceDeleted',    saveSurfaceState);
    const unsubSaveHidden    = surfaceManager.on('surfaceHiddenChanged', saveSurfaceState);
    const unsubSaveShelf     = shelf.onChange(saveSurfaceState);

    // When session starts, restore surface state from sessionStorage, then register catalog schemas.
    transport.on('sessionStart', (sessionId: string, info?: SessionStartInfo) => {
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
        this.onSessionInvalidated?.(info.previousSessionId);
        this.dispatchEvent(
          new CustomEvent('freesail-session-invalidated', {
            detail: { previousSessionId: info.previousSessionId },
            bubbles: true,
            composed: true,
          })
        );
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
        if (told) void transport.sendAction('__system' as SurfaceId, SURFACES_RESTORED, '__system' as ComponentId, told);
      };
      const schemas = this.catalogs
        .map((def) => def.schema)
        .filter((s) => s && Object.keys(s).length > 0);
      if (schemas.length > 0) {
        transport.registerCatalogs(schemas).then((ok: boolean) => {
          if (ok) console.log('[Freesail] Catalogs registered with gateway');
          announce();
        }, announce);
      } else {
        announce();
      }
    });

    // Forward surface manager errors upstream so the agent can react to them
    const unsubError = surfaceManager.on('error', (error: SurfaceError) => {
      transport.sendError(error.surfaceId, error.code, error.message, error.path);
    });

    // Handle errors
    transport.on('error', (error: Error) => {
      console.error('[Freesail] Transport error:', error);
      this.onError?.(error);
    });

    this._transport = transport;
    this._contextProvider.setValue(this._buildContextValue());

    tab?.claim();
    transport.connect();

    this._unsubscribers = [
      unsubSurfaceDeleted, unsubOrphan, unsubError,
      unsubSaveCreated, unsubSaveUpdated, unsubSaveDataModel, unsubSaveDeleted,
      unsubSaveHidden, unsubSaveShelf,
      unsubRegisterSurface, detachShelf,
      () => { tab?.dispose(); this._useHere = null; },
    ];
  }

  /** Take the thread back from the other tab ("Use here"). */
  useThreadHere(): void {
    this._useHere?.();
  }

  /** Whether the thread is open in another tab (this one has stopped). */
  get threadElsewhere(): boolean {
    return this._threadElsewhere;
  }

  private _disconnectTransport(): void {
    this._stopTransport();
    this.surfaceManager.dispose();
  }

  /** Stop listening and close the connection, keeping the surface manager's own listeners (its controllers'). */
  private _stopTransport(): void {
    if (this._providerKey) mountedProviderKeys.delete(this._providerKey);
    for (const unsub of this._unsubscribers) unsub();
    this._unsubscribers = [];
    this._transport?.disconnect();
    this._transport = null;
  }

  // Send action callback (v0.9 format)
  private _sendAction = async (
    surfaceId: SurfaceId,
    name: string,
    sourceComponentId: ComponentId,
    context: Record<string, unknown>
  ): Promise<void> => {
    const transport = this._transport;
    if (!transport) {
      console.warn('[Freesail] Cannot send action: transport not initialized');
      return;
    }

    // Send only the data model of the surface that triggered the action.
    let dataModel: { surfaceId: SurfaceId; dataModel: Record<string, unknown> } | undefined;
    if (this.surfaceManager.shouldSendDataModel(surfaceId)) {
      const shared = this.surfaceManager.getSharedDataModel(surfaceId);
      if (shared && Object.keys(shared).length > 0) {
        dataModel = { surfaceId, dataModel: shared };
      }
    }

    await transport.sendAction(surfaceId, name, sourceComponentId, context, dataModel);
  };

  private _buildContextValue(): FreesailContextValue {
    return {
      surfaceManager: this.surfaceManager,
      transport: this._transport,
      sendAction: this._sendAction,
      getSurface: (surfaceId: SurfaceId) => this.surfaceManager.getSurface(surfaceId),
      isConnected: this._connected,
      shelf: this.shelf,
      windowed: this.windowed,
      threadElsewhere: this._threadElsewhere,
      useThreadHere: () => this.useThreadHere(),
      functions: this.functions,
      instances: this.instances,
    };
  }
}

if (!customElements.get('freesail-provider')) {
  customElements.define('freesail-provider', FreesailProviderElement);
}

declare global {
  interface HTMLElementTagNameMap {
    'freesail-provider': FreesailProviderElement;
  }
}

// =============================================================================
// Message Handler (framework-agnostic — shared shape with @freesail/react)
// =============================================================================

async function handleMessage(
  message: DownstreamMessage,
  manager: SurfaceManager,
  agentDeleted: Set<string>,
  transport: A2UITransport,
  interceptors: {
    onBeforeCreateSurface?: BeforeCreateSurface;
    onBeforeUpdateComponents?: BeforeUpdateComponents;
    onBeforeUpdateDataModel?: BeforeUpdateDataModel;
    onBeforeDeleteSurface?: BeforeDeleteSurface;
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
