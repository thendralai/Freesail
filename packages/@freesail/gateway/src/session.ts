// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Session Manager
 *
 * Manages client sessions, session-scoped catalogs, agent bindings,
 * and their associated surfaces.
 */

import {
  A2UI_VERSION,
  type SurfaceId,
  type DownstreamMessage,
  type UpstreamMessage,
  type A2UIClientCapabilities,
  type A2UIComponent,
  type ClientRenderer,
} from '@freesail/core';
import { writeFileSync, existsSync, statSync } from 'fs';
import { join } from 'path';
import { createLogger } from '@freesail/logger';
import type { ThreadGrants } from './identity.js';

const logger = createLogger(['freesail', 'session']);
// Sub-loggers for surface events — filterable independently via --log-filter
const agentSurfaceLogger  = createLogger(['freesail', 'session', 'agent-surface']);
const clientSurfaceLogger = createLogger(['freesail', 'session', 'client-surface']);
import { generateCatalogPrompt, generateCatalogIndex, prewarmCatalogDetailCache, refreshCatalogCaches, type Catalog } from './converter.js';

/** What a client returns for get_spatial_model. */
export interface SpatialModelResponse {
  model?: Record<string, unknown>;
  /** A camera photo, base64. */
  image?: { mimeType: string; data: string };
  error?: string;
}

/** Extract the surfaceId embedded in any DownstreamMessage variant. */
function getSurfaceId(message: DownstreamMessage): string | null {
  const m = message as any;
  return m.createSurface?.surfaceId
    ?? m.updateComponents?.surfaceId
    ?? m.updateDataModel?.surfaceId
    ?? m.deleteSurface?.surfaceId
    ?? m.updateSurface?.surfaceId
    ?? m.getDataModel?.surfaceId
    ?? m.getComponentTree?.surfaceId
    ?? m.invokeFunction?.surfaceId
    ?? null;
}

/**
 * Lifecycle states a client session can be in.
 *
 * connected  → SSE connection is live; downstream messages can be written.
 * suspended  → SSE connection dropped; grace period timer is running.
 *              The session is still in memory and can be resumed if the client
 *              reconnects before the timer expires. Downstream writes are rejected.
 */
export type SessionState = 'connected' | 'suspended';

/**
 * The thread a session continues: named by the client when it connects (it
 * keeps the id), with its time zone and locale for the thread's stamps.
 */
/** A client's answer to invokeFunction: the function's value, or why it could not run. */
export interface FunctionResponse {
  ok: boolean;
  value?: unknown;
  /** A short code (e.g. `not-accepted`, `unknown-function`). */
  error?: string;
}

export interface SessionThread {
  id: string;
  timeZone?: string;
  locale?: string;
}

/** What `claim_session` tells the agent about the session's thread; `grant` lets it use the entity store. */
/** The signed-in (or anonymous) user a session belongs to. */
export interface SessionIdentity {
  user: string;
  org: string;
  /** The identity service's session id. */
  sid: string;
  /** Anonymous, or kept with a passkey. */
  kind?: 'anonymous' | 'passkey';
}

export interface ClaimedThread extends SessionThread {
  grant?: string;
}

/**
 * Represents a client session.
 */
export interface ClientSession {
  /** Unique session identifier */
  id: string;
  /** Current lifecycle state */
  state: SessionState;
  /** SSE response object for sending messages */
  response: {
    write: (data: string) => void;
    end: () => void;
  };
  /** Surfaces owned by this session */
  surfaces: Set<SurfaceId>;
  /** Catalog IDs registered by this session */
  catalogIds: Set<string>;
  /** Client capabilities (supported catalogs, etc.) */
  capabilities: A2UIClientCapabilities | null;
  /** User context injected by a reverse proxy (e.g. nginx) via X-User-Context header */
  userContext: Record<string, unknown> | null;
  /** The thread this session continues (a conversation that resumes across sessions), if the client named one. */
  thread: SessionThread | null;
  /** Who the session belongs to, when identity is on (from the verified session cookie). */
  identity: SessionIdentity | null;
  /** Session creation timestamp */
  createdAt: number;
  /** Last activity timestamp */
  lastActivity: number;
}

/**
 * Represents an agent binding to client sessions.
 */
export interface AgentBinding {
  /** Agent identifier */
  agentId: string;
  /** Client session IDs this agent has claimed */
  sessionIds: Set<string>;
  /** Timestamp of binding creation */
  createdAt: number;
}

/**
 * Session lifecycle event types.
 */
export interface SessionManagerEvents {
  sessionCreated: (session: ClientSession) => void;
  sessionRemoved: (sessionId: string) => void;
  /** The session continues a thread (named on connecting, or again on reconnecting). Its identity is set first. */
  sessionThread: (session: ClientSession) => void;
}

/**
 * Session manager configuration.
 */
export interface SessionManagerOptions {
  /** How long a session whose connection dropped may sit without activity, ms (default: 30 minutes). A connected session never times out. */
  sessionTimeout?: number;
  /** Cleanup interval in ms (default: 1 minute) */
  cleanupInterval?: number;
  /** Grace period in ms to hold a session open after SSE disconnect, allowing reconnection (default: 30 seconds) */
  reconnectGracePeriod?: number;
  /** Directory to write catalog prompt logs to (overrides CATALOG_LOG_DIR env var) */
  catalogLogDir?: string;
  /** Maximum number of sessions an agent can claim at once (default: 1). null = unlimited. */
  maxSessionsPerAgent?: number | null;
  /**
   * Signs the thread grant given to the agent that claims a session with a
   * thread (see identity.ts), for a thread store to check. Default: none,
   * and no grant is given.
   */
  threadGrants?: ThreadGrants | null;
}

const DEFAULT_OPTIONS: Required<Omit<SessionManagerOptions, 'catalogLogDir' | 'maxSessionsPerAgent' | 'threadGrants'>> = {
  sessionTimeout: 30 * 60 * 1000,
  cleanupInterval: 60 * 1000,
  reconnectGracePeriod: 180 * 1000,
};

/**
 * Manages client sessions for SSE connections.
 */
export class SessionManager {
  private sessions: Map<string, ClientSession> = new Map();
  private surfaceToSession: Map<SurfaceId, string> = new Map();
  private surfaceToCatalog: Map<SurfaceId, string> = new Map();
  private catalogStore: Map<string, Catalog> = new Map();
  private catalogListeners: Array<(catalogs: Catalog[]) => void> = [];
  // --- Action queues (fire-and-forget upstream messages from the client) ---

  /** Live upstream actions from connected clients, keyed by sessionId. Drained by the agent via get_pending_actions. */
  private actionQueue: Map<string, UpstreamMessage[]> = new Map();
  private actionListeners: Array<(sessionId: string, message: UpstreamMessage) => void> = [];

  /** Upstream actions buffered for an agent when its claimed browser session goes offline.
   *  Keyed by agentId. Held until the agent drains them via get_all_pending_actions,
   *  or discarded if the agent itself disconnects. */
  private disconnectNotifications: Map<string, Array<{ sessionId: string, actions: UpstreamMessage[] }>> = new Map();

  /** Actions that arrived for a surface after it was deleted. Keyed by surfaceId.
   *  Audit only — never exposed to agents. Destroyed when the session is removed. */
  private deadLetterQueue: Map<SurfaceId, { sessionId: string; actions: UpstreamMessage[] }> = new Map();

  // --- In-flight request trackers (NOT queues) ---
  // get_data_model and get_component_tree are request-response round-trips: the gateway sends a
  // downstream SSE message asking the client for data, then suspends the MCP tool call until the
  // client responds via a separate HTTP POST. These maps hold the pending promise resolver + timeout
  // for each in-flight request, keyed by `${sessionId}:${surfaceId}`.
  // Unlike action queues, these are never drained by the agent — they resolve automatically when
  // the client responds, or reject on timeout.

  private pendingDataModelRequests: Map<string, { resolve: (data: Record<string, unknown>) => void; timer: ReturnType<typeof setTimeout> }> = new Map();
  private pendingComponentTreeRequests: Map<string, { resolve: (data: { components: A2UIComponent[]; rootId: string | null }) => void; timer: ReturnType<typeof setTimeout> }> = new Map();
  // get_spatial_model: keyed by request id. The snapshot passes through and is never stored.
  private pendingSpatialModelRequests: Map<string, { sessionId: string; resolve: (data: SpatialModelResponse) => void; timer: ReturnType<typeof setTimeout> }> = new Map();
  private spatialRequestCounter = 0;
  // invoke_catalog_function is a round trip too: the client runs the function and answers.
  private pendingFunctionRequests: Map<string, { sessionId: string; resolve: (data: FunctionResponse) => void; timer: ReturnType<typeof setTimeout> }> = new Map();
  private functionRequestCounter = 0;

  private agentBindings: Map<string, AgentBinding> = new Map();
  private sessionToAgent: Map<string, string> = new Map();
  private sessionEventListeners: Map<keyof SessionManagerEvents, Array<(...args: any[]) => void>> = new Map();
  private options: Required<Omit<SessionManagerOptions, 'catalogLogDir' | 'maxSessionsPerAgent' | 'threadGrants'>>;
  private catalogLogDir: string | undefined;
  private readonly maxSessionsPerAgent: number | null;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private pendingReconnects: Map<string, ReturnType<typeof setTimeout>> = new Map();

  private readonly threadGrants: ThreadGrants | null;

  constructor(options: SessionManagerOptions = {}) {
    const { catalogLogDir, maxSessionsPerAgent, threadGrants, ...rest } = options;
    this.options = { ...DEFAULT_OPTIONS, ...rest };
    this.catalogLogDir = catalogLogDir;
    this.threadGrants = threadGrants ?? null;
    this.maxSessionsPerAgent = maxSessionsPerAgent === undefined ? null : maxSessionsPerAgent;
    this.startCleanup();
  }

  /**
   * Create a new client session.
   */
  createSession(
    id: string,
    response: ClientSession['response'],
    capabilities?: A2UIClientCapabilities,
    userContext?: Record<string, unknown> | null
  ): ClientSession {
    const session: ClientSession = {
      id,
      state: 'connected',
      response,
      surfaces: new Set(),
      catalogIds: new Set(),
      capabilities: capabilities ?? null,
      userContext: userContext ?? null,
      identity: null,
      thread: null,
      createdAt: Date.now(),
      lastActivity: Date.now(),
    };

    this.sessions.set(id, session);
    this.actionQueue.set(id, []);

    // Emit lifecycle event
    this.emitSessionEvent('sessionCreated', session);

    // Inject synthetic __session_connected action into the action queue
    const connectEvent: UpstreamMessage = {
      version: A2UI_VERSION,
      action: {
        name: '__session_connected',
        surfaceId: '__system' as SurfaceId,
        sourceComponentId: '__gateway',
        timestamp: new Date().toISOString(),
        context: { sessionId: id },
      },
    };
    this.enqueueAction(id, connectEvent);

    return session;
  }

  /** The renderer the session's client declared (`capabilities.renderer`), when it names one. */
  rendererOf(sessionId: string): ClientRenderer | undefined {
    const r = this.sessions.get(sessionId)?.capabilities?.renderer as Partial<ClientRenderer> | undefined;
    return r && typeof r.name === 'string' && typeof r.kind === 'string' ? { name: r.name, kind: r.kind } : undefined;
  }

  /**
   * Update session capabilities (from handshake).
   */
  setCapabilities(sessionId: string, capabilities: A2UIClientCapabilities): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    const changed = JSON.stringify(session.capabilities) !== JSON.stringify(capabilities);
    session.capabilities = capabilities;
    session.lastActivity = Date.now();
    if (changed) {
      const event: UpstreamMessage = {
        version: A2UI_VERSION,
        action: {
          name: '__capabilities_set',
          surfaceId: '__system' as SurfaceId,
          sourceComponentId: '__gateway',
          timestamp: new Date().toISOString(),
          context: { sessionId, capabilities },
        },
      };
      this.enqueueAction(sessionId, event);
    }
    return true;
  }

  /**
   * Get session capabilities.
   */
  getCapabilities(sessionId: string): A2UIClientCapabilities | null {
    return this.sessions.get(sessionId)?.capabilities ?? null;
  }

  /**
   * Check if a session supports a catalog.
   */
  supportsCatalog(sessionId: string, catalogId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session?.capabilities) return true; // Default to allowing if no capabilities set
    return session.capabilities.catalogs.includes(catalogId);
  }

  // ==========================================================================
  // Catalog Store
  // ==========================================================================

  /**
   * Register catalogs provided by a client.
   * Catalogs are stored globally AND associated with the registering session.
   */
  registerCatalogs(sessionId: string, catalogs: Catalog[]): void {
    const session = this.sessions.get(sessionId);

    for (const catalog of catalogs) {
      // An updated catalog under the same id replaces the old one everywhere, caches included.
      refreshCatalogCaches(catalog);
      this.catalogStore.set(catalog.catalogId, catalog);
      if (session) {
        session.catalogIds.add(catalog.catalogId);
      }
      logger.info(`[SessionManager] Registered catalog: ${catalog.title} (${catalog.catalogId}) for session ${sessionId}`);
      prewarmCatalogDetailCache(catalog);

      const logDir = this.catalogLogDir ?? process.env['CATALOG_LOG_DIR'];
      if (logDir) {
        try {
          if (!existsSync(logDir) || !statSync(logDir).isDirectory()) {
            logger.warn(`[SessionManager] CATALOG_LOG_DIR '${logDir}' is not a valid directory — skipping catalog prompt write`);
          } else {
            const slug = catalog.title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
            const filePath = join(logDir, `${slug}.md`);
            const logContent = generateCatalogIndex(catalog) + '\n---\n\n' + generateCatalogPrompt(catalog);
            writeFileSync(filePath, logContent, 'utf8');
            logger.info(`[SessionManager] Wrote catalog prompt to ${filePath}`);
          }
        } catch (err) {
          logger.error(`[SessionManager] Failed to write catalog prompt for '${catalog.title}':`, err);
        }
      }
    }
    // Notify listeners
    for (const listener of this.catalogListeners) {
      listener(catalogs);
    }
  }

  /**
   * Get all registered catalogs.
   */
  getCatalogs(): Catalog[] {
    return Array.from(this.catalogStore.values());
  }

  /**
   * Get a catalog by ID.
   */
  getCatalog(catalogId: string): Catalog | undefined {
    return this.catalogStore.get(catalogId);
  }

  /**
   * Get catalogs available to a specific session.
   * Returns catalogs the session registered OR declared in capabilities.
   * Returns an empty array if no catalog constraints have been declared.
   */
  getCatalogsForSession(sessionId: string): Catalog[] {
    const session = this.sessions.get(sessionId);
    if (!session) return [];

    const allowedIds = new Set<string>(session.catalogIds);
    if (session.capabilities) {
      for (const id of session.capabilities.catalogs) {
        allowedIds.add(id);
      }
    }

    // If no constraints declared, return nothing (don't leak other clients' catalogs)
    if (allowedIds.size === 0) return [];

    return Array.from(allowedIds)
      .map(id => this.catalogStore.get(id))
      .filter((c): c is Catalog => c !== undefined);
  }

  /**
   * Get the catalog associated with a surface.
   */
  getCatalogForSurface(surfaceId: string): Catalog | undefined {
    // Explicit mapping first
    const catalogId = this.surfaceToCatalog.get(surfaceId as SurfaceId);
    if (catalogId) {
      return this.catalogStore.get(catalogId);
    }
    return undefined;
  }

  /**
   * Validate that a session supports a catalog.
   * Returns an error string if invalid, null if OK.
   */
  validateCatalogForSession(sessionId: string, catalogId: string): string | null {
    // Ensure the catalog is actually registered in the gateway
    if (!this.catalogStore.has(catalogId)) {
      return `Catalog '${catalogId}' is not registered in the gateway`;
    }

    const session = this.sessions.get(sessionId);
    if (!session) return `Session ${sessionId} not found`;

    // Check capabilities
    if (session.capabilities?.catalogs.includes(catalogId)) return null;

    // Check registered catalogs
    if (session.catalogIds.has(catalogId)) return null;

    const supported = [
      ...session.catalogIds,
      ...(session.capabilities?.catalogs ?? []),
    ];
    return `Session ${sessionId} does not support catalog ${catalogId}. Supported: [${supported.join(', ')}]`;
  }

  /**
   * Validate that a surface exists for a session before sending data/components.
   * System surfaces (prefixed with __) are always allowed.
   * Agent-created surfaces must have been registered via create_surface.
   * Returns an error string if invalid, null if OK.
   */
  validateSurfaceForSession(sessionId: string, surfaceId: string): string | null {
    // System surfaces (__chat, __system, etc.) are always valid
    if (surfaceId.startsWith('__')) return null;

    const session = this.sessions.get(sessionId);
    if (!session) return `Session ${sessionId} not found`;

    if (!session.surfaces.has(surfaceId as SurfaceId)) {
      const existing = Array.from(session.surfaces);
      const hint = existing.length > 0
        ? ` Active surfaces: [${existing.join(', ')}]. Call create_surface first.`
        : ' No surfaces have been created for this session yet. Call create_surface first.';
      return `Surface '${surfaceId}' does not exist for session ${sessionId}.${hint}`;
    }

    return null;
  }

  /**
   * Subscribe to catalog registration events.
   */
  onCatalogsRegistered(listener: (catalogs: Catalog[]) => void): () => void {
    this.catalogListeners.push(listener);
    return () => {
      const idx = this.catalogListeners.indexOf(listener);
      if (idx >= 0) this.catalogListeners.splice(idx, 1);
    };
  }

  // ==========================================================================
  // Action Queue
  // ==========================================================================

  /**
   * Enqueue an upstream action for a session.
   */
  enqueueAction(sessionId: string, message: UpstreamMessage): boolean {
    const queue = this.actionQueue.get(sessionId);
    if (!queue) return false;

    const session = this.sessions.get(sessionId);
    if (session) session.lastActivity = Date.now();

    queue.push(message);

    // Notify listeners
    for (const listener of this.actionListeners) {
      listener(sessionId, message);
    }

    return true;
  }

  /**
   * Enqueue an action by resolving the session from the surfaceId in the message.
   * Returns the resolved sessionId, or null.
   */
  enqueueActionBySurface(message: UpstreamMessage): string | null {
    const surfaceId =
      'action' in message ? (message as Record<string, any>)['action']?.surfaceId :
        'error' in message ? (message as Record<string, any>)['error']?.surfaceId :
          null;

    if (!surfaceId) return null;

    const sessionId = this.surfaceToSession.get(surfaceId as SurfaceId);
    if (!sessionId) {
      // Surface has been deleted — route to dead letter queue if we know this surface
      const dlq = this.deadLetterQueue.get(surfaceId as SurfaceId);
      if (dlq) {
        logger.warn(`[Session] Action for deleted surface '${surfaceId}' routed to dead letter queue`);
        dlq.actions.push(message);
      }
      return null;
    }

    this.enqueueAction(sessionId, message);
    return sessionId;
  }

  /**
   * Dequeue all pending actions for a session (drains the queue).
   */
  dequeueActions(sessionId: string): UpstreamMessage[] {
    const queue = this.actionQueue.get(sessionId);
    if (!queue || queue.length === 0) return [];
    const actions = [...queue];
    queue.length = 0;
    return actions;
  }

  /**
   * Get pending action count for a session.
   */
  getActionCount(sessionId: string): number {
    return this.actionQueue.get(sessionId)?.length ?? 0;
  }

  /**
   * Returns true if the action queue for a session contains any pending
   * actions or errors for a specific surface. Does not drain the queue.
   */
  hasPendingActionsForSurface(sessionId: string, surfaceId: string): boolean {
    const queue = this.actionQueue.get(sessionId);
    if (!queue) return false;
    return queue.some(msg => {
      const m = msg as any;
      return m.action?.surfaceId === surfaceId || m.error?.surfaceId === surfaceId;
    });
  }

  /**
   * Dequeue all pending actions across all sessions.
   * Returns only sessions that have pending actions.
   */
  dequeueAllActions(): Array<{ sessionId: string; actions: UpstreamMessage[] }> {
    const result: Array<{ sessionId: string; actions: UpstreamMessage[] }> = [];
    for (const [sessionId, queue] of this.actionQueue) {
      if (queue.length > 0) {
        result.push({ sessionId, actions: [...queue] });
        queue.length = 0;
      }
    }
    return result;
  }

  /**
   * Store a disconnect notification for a browser session that has gone offline.
   * Held under the claiming agent's ID until the agent drains them.
   */
  enqueueDisconnectNotification(agentId: string, sessionId: string, message: UpstreamMessage): void {
    let queues = this.disconnectNotifications.get(agentId);
    if (!queues) {
      queues = [];
      this.disconnectNotifications.set(agentId, queues);
    }

    // Check if we already have an entry for this session
    let sessionQueue = queues.find((q: { sessionId: string; actions: UpstreamMessage[] }) => q.sessionId === sessionId);
    if (!sessionQueue) {
      sessionQueue = { sessionId, actions: [] };
      queues.push(sessionQueue);
    }
    sessionQueue.actions.push(message);
  }

  /**
   * Drain all pending disconnect notifications for an agent and return them.
   */
  drainDisconnectNotifications(agentId: string): Array<{ sessionId: string; actions: UpstreamMessage[] }> {
    const queues = this.disconnectNotifications.get(agentId);
    if (!queues || queues.length === 0) return [];
    this.disconnectNotifications.delete(agentId);
    return queues;
  }

  /**
   * Discard all pending disconnect notifications for an agent.
   * Called when the agent itself disconnects and can no longer collect them.
   */
  clearDisconnectNotifications(agentId: string): void {
    this.disconnectNotifications.delete(agentId);
  }

  /**
   * Get summaries of all active sessions.
   */
  getSessionSummaries(): Array<{
    id: string;
    state: SessionState;
    surfaces: Array<{ surfaceId: string; surfaceCatalog: string | null; pendingActionCount: number }>;
    capabilities: A2UIClientCapabilities | null;
    userContext: Record<string, unknown> | null;
    agentId: string | null;
    createdAt: string;
    lastActivity: string;
  }> {
    return Array.from(this.sessions.values()).map(s => {
      const queue = this.actionQueue.get(s.id) ?? [];
      const actionCountBySurface = new Map<string, number>();
      for (const msg of queue) {
        if ('action' in msg) {
          const sid = msg.action.surfaceId;
          actionCountBySurface.set(sid, (actionCountBySurface.get(sid) ?? 0) + 1);
        }
      }
      return {
        id: s.id,
        state: s.state,
        surfaces: Array.from(s.surfaces).map(surfaceId => ({
          surfaceId,
          surfaceCatalog: this.surfaceToCatalog.get(surfaceId) ?? null,
          pendingActionCount: actionCountBySurface.get(surfaceId) ?? 0,
        })),
        capabilities: s.capabilities,
        userContext: s.userContext,
        agentId: this.sessionToAgent.get(s.id) ?? null,
        createdAt: new Date(s.createdAt).toISOString(),
        lastActivity: new Date(s.lastActivity).toISOString(),
      };
    });
  }

  /**
   * Subscribe to action events.
   * Listener receives the sessionId and the action message.
   */
  onAction(listener: (sessionId: string, message: UpstreamMessage) => void): () => void {
    this.actionListeners.push(listener);
    return () => {
      const idx = this.actionListeners.indexOf(listener);
      if (idx >= 0) this.actionListeners.splice(idx, 1);
    };
  }

  /**
   * Get a session by ID.
   */
  getSession(id: string): ClientSession | undefined {
    return this.sessions.get(id);
  }

  /**
   * Get the session that owns a surface.
   */
  getSessionBySurface(surfaceId: SurfaceId): ClientSession | undefined {
    const sessionId = this.surfaceToSession.get(surfaceId);
    if (!sessionId) {
      logger.warn(`[SessionManager] No surface-to-session mapping found for surface: ${surfaceId}`);
      return undefined;
    }
    const session = this.sessions.get(sessionId);
    if (!session) {
      logger.warn(`[SessionManager] Session ${sessionId} not found for surface: ${surfaceId}`);
    }
    return session;
  }

  /**
   * Remove a session.
   */
  removeSession(id: string): void {
    const session = this.sessions.get(id);
    if (session) {
      // Cancel any pending reconnect grace timer
      const pendingTimer = this.pendingReconnects.get(id);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        this.pendingReconnects.delete(id);
      }

      // Clean up surface mappings
      for (const surfaceId of session.surfaces) {
        this.surfaceToSession.delete(surfaceId);
        this.surfaceToCatalog.delete(surfaceId);
      }

      // Clean up agent binding
      const agentId = this.sessionToAgent.get(id);
      if (agentId) {
        this.releaseSession(agentId, id);
      }

      // Remove catalogs that were registered by this session and are no longer
      // referenced by any remaining session.
      const remainingCatalogIds = new Set<string>();
      for (const [sid, s] of this.sessions) {
        if (sid !== id) {
          for (const cid of s.catalogIds) remainingCatalogIds.add(cid);
        }
      }
      for (const catalogId of session.catalogIds) {
        if (!remainingCatalogIds.has(catalogId)) {
          this.catalogStore.delete(catalogId);
        }
      }

      // Cancel any pending data model requests for this session
      for (const key of this.pendingDataModelRequests.keys()) {
        if (key.startsWith(`${id}:`)) {
          const pending = this.pendingDataModelRequests.get(key)!;
          clearTimeout(pending.timer);
          this.pendingDataModelRequests.delete(key);
        }
      }

      // Cancel any pending component tree requests for this session
      for (const key of this.pendingComponentTreeRequests.keys()) {
        if (key.startsWith(`${id}:`)) {
          const pending = this.pendingComponentTreeRequests.get(key)!;
          clearTimeout(pending.timer);
          this.pendingComponentTreeRequests.delete(key);
        }
      }

      // Destroy dead letter queue entries for this session
      for (const [surfaceId, entry] of this.deadLetterQueue) {
        if (entry.sessionId === id) {
          if (entry.actions.length > 0) {
            logger.info(`[Session] Discarding ${entry.actions.length} dead letter action(s) for surface '${surfaceId}' (session ${id} removed)`);
          }
          this.deadLetterQueue.delete(surfaceId);
        }
      }

      session.response.end();
      this.sessions.delete(id);
      this.actionQueue.delete(id);

      // Emit lifecycle event
      this.emitSessionEvent('sessionRemoved', id);
    }
  }

  /**
   * Suspend a session after its SSE connection drops.
   * Ends the SSE response and starts a grace period timer. If the client does
   * not reconnect within the grace period, removeSession() is called and the
   * claiming agent (if any) is notified of the disconnect.
   */
  suspendSession(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;

    session.state = 'suspended';
    session.response.end();

    const timer = setTimeout(() => {
      this.pendingReconnects.delete(id);

      const agentId = this.sessionToAgent.get(id);
      if (agentId) {
        this.enqueueDisconnectNotification(agentId, id, {
          version: 'v0.9' as const,
          action: {
            name: '__session_disconnected',
            surfaceId: '__system' as SurfaceId,
            sourceComponentId: '__gateway',
            timestamp: new Date().toISOString(),
            context: { sessionId: id },
          },
        } as UpstreamMessage);
      }

      this.removeSession(id);
    }, this.options.reconnectGracePeriod);

    this.pendingReconnects.set(id, timer);
  }

  /**
   * Returns true if the session exists and has a live SSE connection (not suspended).
   * A suspended session has a pending reconnect timer — its SSE response has already ended.
   */
  isSessionActive(id: string): boolean {
    return this.sessions.get(id)?.state === 'connected';
  }

  /**
   * Resume a suspended session by swapping in a new SSE response.
   * Cancels the grace period timer and resets lastActivity.
   * Returns true if the session was found and resumed, false otherwise.
   */
  resumeSession(id: string, newResponse: ClientSession['response'], userContext?: Record<string, unknown> | null): boolean {
    const session = this.sessions.get(id);
    if (!session) return false;

    const timer = this.pendingReconnects.get(id);
    if (timer) {
      clearTimeout(timer);
      this.pendingReconnects.delete(id);
    }

    session.state = 'connected';
    session.response = newResponse;
    session.lastActivity = Date.now();
    // Refresh user context on reconnect — claims may have changed since last connect
    if (userContext !== undefined) {
      session.userContext = userContext;
    }
    return true;
  }

  /**
   * Associate a surface with a session and catalog.
   */
  addSurface(sessionId: string, surfaceId: SurfaceId, catalogId?: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;

    session.surfaces.add(surfaceId);
    this.surfaceToSession.set(surfaceId, sessionId);
    if (catalogId) {
      this.surfaceToCatalog.set(surfaceId, catalogId);
    }
    session.lastActivity = Date.now();

    return true;
  }

  /** The surface's catalog, unless it already has one (set by create_surface). */
  rememberCatalog(surfaceId: SurfaceId, catalogId: string): void {
    if (!this.surfaceToCatalog.has(surfaceId)) this.surfaceToCatalog.set(surfaceId, catalogId);
  }

  /**
   * Remove a surface from its session.
   */
  removeSurface(surfaceId: SurfaceId): boolean {
    const sessionId = this.surfaceToSession.get(surfaceId);
    if (!sessionId) return false;

    const session = this.sessions.get(sessionId);
    if (session) {
      session.surfaces.delete(surfaceId);
      session.lastActivity = Date.now();
    }

    // Initialize DLQ entry before removing from surfaceToSession so that
    // any racing actions arriving after this point can still be routed here.
    this.deadLetterQueue.set(surfaceId, { sessionId, actions: [] });

    // Sweep any actions already sitting in the session queue for this surface
    // into the dead letter queue.
    const liveQueue = this.actionQueue.get(sessionId);
    if (liveQueue) {
      const dead: UpstreamMessage[] = [];
      const live: UpstreamMessage[] = [];
      for (const msg of liveQueue) {
        const m = msg as any;
        const msgSurface = m.action?.surfaceId ?? m.error?.surfaceId;
        if (msgSurface === surfaceId) {
          dead.push(msg);
        } else {
          live.push(msg);
        }
      }
      if (dead.length > 0) {
        logger.warn(`[Session] Moved ${dead.length} action(s) for deleted surface '${surfaceId}' to dead letter queue`);
        this.deadLetterQueue.get(surfaceId)!.actions.push(...dead);
        liveQueue.length = 0;
        liveQueue.push(...live);
      }
    }

    this.surfaceToSession.delete(surfaceId);
    this.surfaceToCatalog.delete(surfaceId);
    return true;
  }

  /**
   * Send a message to a specific surface's session.
   */
  sendToSurface(surfaceId: SurfaceId, message: DownstreamMessage): boolean {
    const session = this.getSessionBySurface(surfaceId);
    if (!session) {
      logger.warn(`[SessionManager] No session found for surface: ${surfaceId}`);
      return false;
    }

    return this.sendToSession(session.id, message);
  }

  /**
   * Send a message to a specific session.
   */
  sendToSession(sessionId: string, message: DownstreamMessage): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      logger.warn(`[SessionManager] Session not found: ${sessionId}`);
      return false;
    }

    if (session.state === 'suspended') {
      logger.warn(`[SessionManager] Cannot send to suspended session ${sessionId} — client is disconnected, grace period is active`);
      return false;
    }

    try {
      const surfaceId = getSurfaceId(message);
      const isClientSurface = surfaceId?.startsWith('__') ?? false;
      const surfaceLogger = isClientSurface ? clientSurfaceLogger : agentSurfaceLogger;

      if ('updateComponents' in message) {
        surfaceLogger.info(`[SessionManager] Sending updateComponents to session ${sessionId}:`,
          JSON.stringify((message as any).updateComponents, null, 2));
      } else if ('updateDataModel' in message) {
        surfaceLogger.info(`[SessionManager] Sending updateDataModel to session ${sessionId}:`,
          JSON.stringify((message as any).updateDataModel, null, 2));
      } else if ('createSurface' in message) {
        surfaceLogger.info(`[SessionManager] Sending createSurface to session ${sessionId}:`,
          JSON.stringify((message as any).createSurface, null, 2));
      }
      const data = `data: ${JSON.stringify(message)}\n\n`;
      session.response.write(data);
      session.lastActivity = Date.now();
      return true;
    } catch (error) {
      logger.error(`[SessionManager] Error sending to session ${sessionId}:`, error);
      this.removeSession(sessionId);
      return false;
    }
  }




  /**
   * Get all active sessions.
   */
  getAllSessions(): ClientSession[] {
    return Array.from(this.sessions.values());
  }

  /**
   * Get session count.
   */
  getSessionCount(): number {
    return this.sessions.size;
  }

  /**
   * Update session activity timestamp.
   */
  touch(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.lastActivity = Date.now();
    }
  }

  // ==========================================================================
  // Agent Binding
  // ==========================================================================

  /**
   * Bind an agent to a client session (claim it).
   * A session can only be claimed by one agent at a time.
   */
  /** The thread the session continues, as the client named it on connecting (or null). */
  setThread(sessionId: string, thread: SessionThread | null): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.thread = thread;
    if (thread) this.emitSessionEvent('sessionThread', session);
  }

  /** Who the session belongs to (from its verified session cookie), or null without identity. */
  setIdentity(sessionId: string, identity: SessionIdentity | null): void {
    const session = this.sessions.get(sessionId);
    if (session) session.identity = identity;
  }

  /** The thread the session continues, or null (none, or no such session). */
  getThread(sessionId: string): SessionThread | null {
    return this.sessions.get(sessionId)?.thread ?? null;
  }

  getIdentity(sessionId: string): SessionIdentity | null {
    return this.sessions.get(sessionId)?.identity ?? null;
  }

  /** What the claiming agent is told about the session's thread, with a grant if grants are signed (naming the user, with identity on). */
  private claimedThread(session: ClientSession): ClaimedThread | undefined {
    const thread = session.thread;
    if (!thread) return undefined;
    const grants = this.threadGrants;
    const who = session.identity ? { user: session.identity.user, org: session.identity.org, ...(session.identity.kind ? { userKind: session.identity.kind } : {}) } : {};
    return grants ? { ...thread, grant: grants.sign({ thread: thread.id, session: session.id, ...(thread.timeZone ? { timeZone: thread.timeZone } : {}), ...(thread.locale ? { locale: thread.locale } : {}), ...who }) } : { ...thread };
  }

  claimSession(agentId: string, sessionId: string): { success: boolean; error?: string; thread?: ClaimedThread } {
    const session = this.sessions.get(sessionId);
    if (!session) return { success: false, error: `Session ${sessionId} not found` };

    const existingAgent = this.sessionToAgent.get(sessionId);
    if (existingAgent && existingAgent !== agentId) {
      return {
        success: false,
        error: `Session ${sessionId} is already claimed by another agent`,
      };
    }

    let binding = this.agentBindings.get(agentId);
    if (!binding) {
      binding = { agentId, sessionIds: new Set(), createdAt: Date.now() };
      this.agentBindings.set(agentId, binding);
    }

    if (
      this.maxSessionsPerAgent !== null &&
      binding.sessionIds.size >= this.maxSessionsPerAgent &&
      !binding.sessionIds.has(sessionId)
    ) {
      return {
        success: false,
        error: `Agent has reached the maximum of ${this.maxSessionsPerAgent} claimed session(s)`,
      };
    }

    binding.sessionIds.add(sessionId);
    this.sessionToAgent.set(sessionId, agentId);

    const thread = this.claimedThread(session);
    return thread ? { success: true, thread } : { success: true };
  }

  /**
   * Release an agent's claim on a session.
   */
  releaseSession(agentId: string, sessionId: string): boolean {
    const binding = this.agentBindings.get(agentId);
    if (!binding) return false;

    binding.sessionIds.delete(sessionId);
    if (this.sessionToAgent.get(sessionId) === agentId) {
      this.sessionToAgent.delete(sessionId);
    }

    if (binding.sessionIds.size === 0) {
      this.agentBindings.delete(agentId);
    }
    return true;
  }

  /**
   * Get the agent that owns a session.
   */
  getAgentForSession(sessionId: string): string | null {
    return this.sessionToAgent.get(sessionId) ?? null;
  }

  /**
   * Get all sessions claimed by an agent.
   */
  getSessionsForAgent(agentId: string): string[] {
    return Array.from(this.agentBindings.get(agentId)?.sessionIds ?? []);
  }

  /**
   * Get all agent bindings summary.
   */
  getAgentSummaries(): Array<{ agentId: string; sessionIds: string[]; createdAt: number }> {
    return Array.from(this.agentBindings.values()).map(b => ({
      agentId: b.agentId,
      sessionIds: Array.from(b.sessionIds),
      createdAt: b.createdAt,
    }));
  }

  // ==========================================================================
  // Session Lifecycle Events
  // ==========================================================================

  /**
   * Subscribe to session lifecycle events.
   */
  onSessionEvent<K extends keyof SessionManagerEvents>(
    event: K,
    listener: SessionManagerEvents[K]
  ): () => void {
    if (!this.sessionEventListeners.has(event)) {
      this.sessionEventListeners.set(event, []);
    }
    this.sessionEventListeners.get(event)!.push(listener as (...args: any[]) => void);
    return () => {
      const arr = this.sessionEventListeners.get(event);
      if (arr) {
        const idx = arr.indexOf(listener as (...args: any[]) => void);
        if (idx >= 0) arr.splice(idx, 1);
      }
    };
  }

  private emitSessionEvent<K extends keyof SessionManagerEvents>(
    event: K,
    ...args: Parameters<SessionManagerEvents[K]>
  ): void {
    const listeners = this.sessionEventListeners.get(event);
    if (listeners) {
      for (const listener of listeners) {
        try {
          listener(...args);
        } catch (error) {
          logger.error(`[SessionManager] Error in ${event} listener:`, error);
        }
      }
    }
  }

  /**
   * Clean up resources.
   */
  dispose(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }

    for (const timer of this.pendingReconnects.values()) {
      clearTimeout(timer);
    }
    this.pendingReconnects.clear();

    for (const session of this.sessions.values()) {
      session.response.end();
    }

    this.sessions.clear();
    this.surfaceToSession.clear();
    this.surfaceToCatalog.clear();
    this.actionQueue.clear();
    this.disconnectNotifications.clear();
    this.agentBindings.clear();
    this.sessionToAgent.clear();
    for (const pending of this.pendingDataModelRequests.values()) {
      clearTimeout(pending.timer);
    }
    this.pendingDataModelRequests.clear();
    for (const pending of this.pendingComponentTreeRequests.values()) {
      clearTimeout(pending.timer);
    }
    this.pendingComponentTreeRequests.clear();
    this.deadLetterQueue.clear();
    this.catalogListeners.length = 0;
    this.actionListeners.length = 0;
    this.sessionEventListeners.clear();
  }

  // ==========================================================================
  // Data Model Request/Response
  // ==========================================================================

  /**
   * Request the current data model from the client for a surface.
   * Sends a getDataModel downstream message and returns a Promise that
   * resolves when the client responds with __get_data_model_response.
   */
  requestDataModel(sessionId: string, surfaceId: SurfaceId, timeoutMs = 10_000): Promise<Record<string, unknown>> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return Promise.reject(new Error(`Session ${sessionId} not found`));
    }

    const message: DownstreamMessage = {
      version: A2UI_VERSION,
      getDataModel: { surfaceId },
    } as DownstreamMessage;

    const sent = this.sendToSession(sessionId, message);
    if (!sent) {
      return Promise.reject(new Error(`Failed to send getDataModel request to session ${sessionId}: client connection may be lost`));
    }

    const key = `${sessionId}:${surfaceId}`;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingDataModelRequests.delete(key);
        reject(new Error(`Timed out waiting for data model response from client (surface: ${surfaceId})`));
      }, timeoutMs);

      this.pendingDataModelRequests.set(key, { resolve, timer });
    });
  }

  /**
   * Resolve a pending data model request when the client responds.
   * Returns true if a pending request was found and resolved.
   */
  resolveDataModelRequest(sessionId: string, surfaceId: string, dataModel: Record<string, unknown>): boolean {
    const key = `${sessionId}:${surfaceId}`;
    const pending = this.pendingDataModelRequests.get(key);
    if (!pending) return false;

    clearTimeout(pending.timer);
    this.pendingDataModelRequests.delete(key);
    pending.resolve(dataModel);
    return true;
  }

  // ==========================================================================
  // Component Tree Request/Response
  // ==========================================================================

  /**
   * Request the current component tree from the client for a surface.
   * Sends a getComponentTree downstream message and returns a Promise that
   * resolves when the client responds with __get_component_tree_response.
   */
  requestComponentTree(sessionId: string, surfaceId: SurfaceId, timeoutMs = 10_000): Promise<{ components: A2UIComponent[]; rootId: string | null }> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return Promise.reject(new Error(`Session ${sessionId} not found`));
    }

    const message: DownstreamMessage = {
      version: A2UI_VERSION,
      getComponentTree: { surfaceId },
    } as DownstreamMessage;

    const sent = this.sendToSession(sessionId, message);
    if (!sent) {
      return Promise.reject(new Error(`Failed to send getComponentTree request to session ${sessionId}: client connection may be lost`));
    }

    const key = `${sessionId}:${surfaceId}`;
    return new Promise<{ components: A2UIComponent[]; rootId: string | null }>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingComponentTreeRequests.delete(key);
        reject(new Error(`Timed out waiting for component tree response from client (surface: ${surfaceId})`));
      }, timeoutMs);

      this.pendingComponentTreeRequests.set(key, { resolve, timer });
    });
  }

  /**
   * Resolve a pending component tree request when the client responds.
   * Returns true if a pending request was found and resolved.
   */
  resolveComponentTreeRequest(sessionId: string, surfaceId: string, data: { components: A2UIComponent[]; rootId: string | null }): boolean {
    const key = `${sessionId}:${surfaceId}`;
    const pending = this.pendingComponentTreeRequests.get(key);
    if (!pending) return false;

    clearTimeout(pending.timer);
    this.pendingComponentTreeRequests.delete(key);
    pending.resolve(data);
    return true;
  }

  // ==========================================================================
  // Spatial Model Request/Response
  // ==========================================================================

  /** Whether the session's client can put surfaces away and bring them back (a headset renderer). */
  canHideSurfaces(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.capabilities?.['hiddenSurfaces'] === true;
  }

  /** Whether the session's client can describe its room (a headset renderer). */
  hasSpatialModel(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.capabilities?.['spatialModel'] === true;
  }

  /**
   * Ask the client for a snapshot of its spatial model (room, position, gaze,
   * hands, camera photo: each only if the user allows it). Resolves when the
   * client answers with __get_spatial_model_response. Nothing is kept.
   */
  requestSpatialModel(sessionId: string, include: string[] | undefined, timeoutMs = 10_000, focus?: string): Promise<SpatialModelResponse> {
    if (!this.sessions.get(sessionId)) {
      return Promise.reject(new Error(`Session ${sessionId} not found`));
    }
    const requestId = `spatial_${++this.spatialRequestCounter}_${Date.now().toString(36)}`;
    const message = {
      version: A2UI_VERSION,
      getSpatialModel: { requestId, ...(include ? { include } : {}), ...(focus ? { focus } : {}) },
    } as DownstreamMessage;
    if (!this.sendToSession(sessionId, message)) {
      return Promise.reject(new Error(`Failed to send getSpatialModel request to session ${sessionId}: client connection may be lost`));
    }
    return new Promise<SpatialModelResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingSpatialModelRequests.delete(requestId);
        reject(new Error('Timed out waiting for the spatial model from the client'));
      }, timeoutMs);
      this.pendingSpatialModelRequests.set(requestId, { sessionId, resolve, timer });
    });
  }

  /** Resolve a pending spatial model request; false if there is none for this session. */
  resolveSpatialModelRequest(sessionId: string | undefined, requestId: string, data: SpatialModelResponse): boolean {
    const pending = this.pendingSpatialModelRequests.get(requestId);
    if (!pending || (sessionId && pending.sessionId !== sessionId)) return false;
    clearTimeout(pending.timer);
    this.pendingSpatialModelRequests.delete(requestId);
    pending.resolve(data);
    return true;
  }

  /**
   * Ask the client to run a catalog function the agent may call (allowedCallers rendererOrAgent) on a
   * surface. Resolves with its answer (`ok` and `value`, or `error`).
   */
  requestFunction(sessionId: string, surfaceId: SurfaceId, call: string, args: Record<string, unknown> | undefined, timeoutMs = 10_000): Promise<FunctionResponse> {
    if (!this.sessions.get(sessionId)) {
      return Promise.reject(new Error(`Session ${sessionId} not found`));
    }
    const requestId = `fn_${++this.functionRequestCounter}_${Date.now().toString(36)}`;
    const message = {
      version: A2UI_VERSION,
      invokeFunction: { requestId, surfaceId, call, ...(args ? { args } : {}) },
    } as DownstreamMessage;
    if (!this.sendToSession(sessionId, message)) {
      return Promise.reject(new Error(`Failed to send invokeFunction request to session ${sessionId}: client connection may be lost`));
    }
    return new Promise<FunctionResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingFunctionRequests.delete(requestId);
        reject(new Error(`Timed out waiting for the client to run ${call}`));
      }, timeoutMs);
      this.pendingFunctionRequests.set(requestId, { sessionId, resolve, timer });
    });
  }

  /** Resolve a pending function request; false if there is none for this session. */
  resolveFunctionRequest(sessionId: string | undefined, requestId: string, data: FunctionResponse): boolean {
    const pending = this.pendingFunctionRequests.get(requestId);
    if (!pending || (sessionId && pending.sessionId !== sessionId)) return false;
    clearTimeout(pending.timer);
    this.pendingFunctionRequests.delete(requestId);
    pending.resolve(data);
    return true;
  }

  // ==========================================================================
  // Private Methods
  // ==========================================================================

  private startCleanup(): void {
    this.cleanupTimer = setInterval(() => {
      this.cleanupStaleSessions();
    }, this.options.cleanupInterval);
  }

  private cleanupStaleSessions(): void {
    const now = Date.now();
    const stale: string[] = [];

    for (const [id, session] of this.sessions) {
      // A live connection is never stale, however quiet: someone may be looking at the
      // surfaces for half an hour without a word. Only a session whose connection has gone
      // is removed (its reconnect grace period normally removes it first).
      if (session.state !== 'connected' && now - session.lastActivity > this.options.sessionTimeout) {
        stale.push(id);
      }
    }

    for (const id of stale) {
      logger.info(`[SessionManager] Removing stale session: ${id}`);
      this.removeSession(id);
    }
  }
}

/**
 * Create a new session manager.
 */
export function createSessionManager(
  options?: SessionManagerOptions
): SessionManager {
  return new SessionManager(options);
}
