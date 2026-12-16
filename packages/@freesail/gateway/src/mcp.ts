// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview MCP Server Implementation
 *
 * Implements the Model Context Protocol server that exposes
 * Freesail tools to AI Agents.
 */

import { composeSystemPrompt, loadSystemPrompt, type SystemPromptOptions } from './system-prompt.js';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { SubscribeRequestSchema, UnsubscribeRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { readFileSync } from 'fs';
import { createServer as createHttpServer } from 'http';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { createLogger } from '@freesail/logger';

const logger = createLogger(['freesail', 'mcp']);
import {
  A2UI_VERSION,
  type SurfaceId,
  type CatalogId,
  type A2UIComponent,
  type DownstreamMessage,
} from '@freesail/core';
import { SURFACE_ORIENTATIONS, validateSpatialBlock, type SpatialBlock } from '@freesail/xr';
import { generateCatalogIndex, generateComponentDetails, generateFunctionDetails, agentMayCall, validateComponent, validateFunctionCall } from './converter.js';
import type { Catalog, CatalogComponent, CatalogProperty } from './converter.js';
import type { SessionManager } from './session.js';
import { TIMER_LIMITS, TimerScheduler, type TimerStore } from './timers.js';
import { validateAgentSurfaceAccess, validateComponentIds, validateDataModelPath } from './surface-access.js';

function collectEnumProps(component: CatalogComponent): Map<string, string[]> {
  const result = new Map<string, string[]>();
  const visit = (props: Record<string, CatalogProperty> | undefined) => {
    if (!props) return;
    for (const [key, prop] of Object.entries(props)) {
      if (prop.enum && prop.enum.length > 0) {
        result.set(key, prop.enum);
      } else if (prop.oneOf) {
        const enumBranch = prop.oneOf.find(b => b.enum && b.enum.length > 0);
        if (enumBranch?.enum) result.set(key, enumBranch.enum);
      }
    }
  };
  visit(component.properties);
  if (component.allOf) {
    for (const branch of component.allOf) visit((branch as CatalogComponent).properties);
  }
  return result;
}

function normalizeComponentEnums(
  catalog: Catalog,
  componentType: string,
  props: Record<string, unknown>
): Record<string, unknown> {
  const entry = Object.entries(catalog.components).find(
    ([name]) => name.toLowerCase() === componentType.toLowerCase()
  );
  if (!entry) return props;

  const enumProps = collectEnumProps(entry[1]);
  if (enumProps.size === 0) return props;

  const copy: Record<string, unknown> = { ...props };
  for (const [key, enumValues] of enumProps) {
    const val = copy[key];
    if (typeof val === 'string') {
      const match = enumValues.find(e => e.toLowerCase() === val.toLowerCase());
      if (match) copy[key] = match;
    }
  }
  return copy;
}

/**
 * Recursively strip null values from an object, converting them to undefined
 * so JSON.stringify omits them. LLMs frequently send null for optional fields.
 */
function stripNulls<T>(obj: T): T {
  if (Array.isArray(obj)) {
    return obj.map(stripNulls) as T;
  }
  if (obj !== null && typeof obj === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      if (value !== null) {
        result[key] = stripNulls(value);
      }
    }
    return result as T;
  }
  return obj;
}


/**
 * MCP Server configuration.
 */
export interface MCPServerOptions {
  /** Server name */
  name?: string;
  /** Server version */
  version?: string;
  /** Session manager for client connections */
  sessionManager: SessionManager;
  /** The app's own system prompt base, or parts added or replaced by kind of client (see system-prompt.ts). */
  systemPrompt?: SystemPromptOptions;
  /**
   * The agent's timers (timers.ts). Default: one scheduler per session
   * manager, keeping timers in memory; null for no timer tools.
   */
  timers?: TimerScheduler | null;
}

/** One scheduler per session manager, however many MCP servers (one per agent connection) share it. */
const schedulers = new WeakMap<SessionManager, TimerScheduler>();

/** The session manager's timer scheduler: made the first time, with `store` (default: in memory). */
export function timersFor(sessionManager: SessionManager, store?: TimerStore): TimerScheduler {
  let scheduler = schedulers.get(sessionManager);
  if (!scheduler) {
    scheduler = new TimerScheduler(sessionManager, store, { onError: (error) => logger.warn('[Timers] The timer store failed:', error) });
    schedulers.set(sessionManager, scheduler);
  }
  return scheduler;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf-8')) as { version: string };
const GATEWAY_VERSION = pkg.version;

/** The prompt's parts as shipped (an app's own are laid over them per server, see createMCPServer). */
const shippedPrompt = loadSystemPrompt(__dirname, {}, (file, err) => logger.error(`[MCP] Failed to load ${file}:`, err));

/**
 * Derive the agent ID from the MCP transport session.
 * In HTTP mode, extra.sessionId is the UUID assigned by StreamableHTTPServerTransport
 * at the initialize handshake. In stdio mode it is undefined, so we fall back to
 * the fixed string "local-agent".
 */
function getAgentId(extra: { sessionId?: string }): string {
  return extra.sessionId ?? 'local-agent';
}

/**
 * Creates the MCP server with Freesail tools.
 * Returns the McpServer instance and a `clearSubscriptions` function that must be
 * called when an agent transport closes so stale event listeners are removed.
 */
export function createMCPServer(options: MCPServerOptions): { server: McpServer; clearSubscriptions: () => void } {
  const {
    name = 'freesail-gateway',
    version = GATEWAY_VERSION,
    sessionManager,
  } = options;
  const promptParts = options.systemPrompt
    ? { base: options.systemPrompt.base ?? shippedPrompt.base, kinds: { ...shippedPrompt.kinds, ...(options.systemPrompt.kinds ?? {}) } }
    : shippedPrompt;

  const server = new McpServer(
    { name, version },
    { capabilities: { tools: {}, resources: { subscribe: true }, prompts: {} } }
  );

  // ========================================================================
  // Prompt — authoritative A2UI system prompt for agents
  // ========================================================================

  server.registerPrompt(
    'a2ui_system',
    {
      title: 'A2UI System Prompt',
      description: 'Complete system prompt for AI agents using the A2UI protocol to create dynamic UIs. Includes protocol docs, available catalogs, and tool usage instructions. ' +
        'Give sessionId for the prompt of that session\'s kind of client (a page, a headset); without it, every kind\'s part is included.',
      argsSchema: {
        sessionId: z.string().optional().describe('The client session the prompt is for'),
      },
    },
    async ({ sessionId }) => {
      const kind = sessionId ? sessionManager.rendererOf(sessionId)?.kind : undefined;
      return {
        messages: [{
          role: 'assistant' as const,
          content: {
            type: 'text' as const,
            text: composeSystemPrompt(promptParts, kind),
          },
        }],
      };
    }
  );

  // ========================================================================
  // Resources + Subscription Support
  // ========================================================================

  const SESSIONS_URI = 'mcp://freesail.ai/sessions';

  // Active resource subscriptions: uri → cleanup function.
  // clearSubscriptions() must be called when an agent transport closes so
  // stale sessionManager listeners are removed before the next agent connects.
  const subscriptionCleanups = new Map<string, () => void>();

  function sendResourceUpdated(uri: string): void {
    try {
      server.server.sendResourceUpdated({ uri });
    } catch {
      // Agent may have disconnected
    }
  }

  function clearSubscriptions(): void {
    for (const cleanup of subscriptionCleanups.values()) {
      cleanup();
    }
    subscriptionCleanups.clear();
  }

  // Static resource: current browser session list.
  // Agents subscribe to learn when sessions connect or disconnect.
  server.registerResource(
    'Browser Sessions',
    SESSIONS_URI,
    {
      description:
        'Active browser sessions connected to this gateway. ' +
        'Reading returns the current session list. ' +
        'Subscribe to receive a notification whenever a session connects or disconnects.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const summaries = sessionManager.getSessionSummaries();
      return {
        contents: [{
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(summaries),
        }],
      };
    }
  );

  // Resource template: per-session action queue.
  // Agents subscribe to a specific session URI to receive per-action notifications.
  // Reading the resource drains the queue.
  server.registerResource(
    'Browser Session Actions',
    new ResourceTemplate('mcp://freesail.ai/sessions/{sessionId}', { list: undefined }),
    {
      description:
        'Pending upstream actions for a specific browser session. ' +
        'Reading drains the action queue. ' +
        'Subscribe to receive a notification whenever a new action arrives or the session disconnects.',
      mimeType: 'application/json',
    },
    async (uri, { sessionId }) => {
      const actions = sessionManager.dequeueActions(sessionId as string);
      return {
        contents: [{
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(actions),
        }],
      };
    }
  );

  // Handle resources/subscribe — wire up sessionManager listeners for the subscribed URI
  server.server.setRequestHandler(SubscribeRequestSchema, async (request) => {
    const { uri } = request.params;

    if (uri === SESSIONS_URI) {
      if (!subscriptionCleanups.has(uri)) {
        const unsubCreated = sessionManager.onSessionEvent('sessionCreated', () => {
          sendResourceUpdated(SESSIONS_URI);
        });
        const unsubRemoved = sessionManager.onSessionEvent('sessionRemoved', () => {
          sendResourceUpdated(SESSIONS_URI);
        });
        subscriptionCleanups.set(uri, () => { unsubCreated(); unsubRemoved(); });
      }
      return {};
    }

    const match = /^mcp:\/\/freesail\.ai\/sessions\/(.+)$/.exec(uri);
    if (match) {
      const sessionId = decodeURIComponent(match[1]!);
      if (!subscriptionCleanups.has(uri)) {
        const unsubAction = sessionManager.onAction((sid, _message) => {
          if (sid === sessionId) {
            sendResourceUpdated(uri);
          }
        });
        const unsubRemoved = sessionManager.onSessionEvent('sessionRemoved', (removedId) => {
          if (removedId === sessionId) {
            // Send one final notification so the subscriber can observe the disconnect
            sendResourceUpdated(uri);
            const cleanup = subscriptionCleanups.get(uri);
            if (cleanup) {
              cleanup();
              subscriptionCleanups.delete(uri);
            }
          }
        });
        subscriptionCleanups.set(uri, () => { unsubAction(); unsubRemoved(); });
      }
      return {};
    }

    return {};
  });

  // Handle resources/unsubscribe — remove sessionManager listeners for the URI
  server.server.setRequestHandler(UnsubscribeRequestSchema, async (request) => {
    const { uri } = request.params;
    const cleanup = subscriptionCleanups.get(uri);
    if (cleanup) {
      cleanup();
      subscriptionCleanups.delete(uri);
    }
    return {};
  });

  // ========================================================================
  // Tools
  // ========================================================================

  // Helper to send a message to a specific session (sessionId is always required)
  const sendToSession = (
    message: DownstreamMessage,
    sessionId: string
  ): { success: boolean; message: DownstreamMessage; error?: string } => {
    const session = sessionManager.getSession(sessionId);
    if (!session) {
      return { success: false, message, error: `Session ${sessionId} not found` };
    }

    const surfaceId =
      'createSurface' in message ? message.createSurface.surfaceId :
        'updateComponents' in message ? message.updateComponents.surfaceId :
          'updateDataModel' in message ? message.updateDataModel.surfaceId :
            'deleteSurface' in message ? message.deleteSurface.surfaceId :
              'updateSurface' in message ? message.updateSurface.surfaceId :
                null;

    const writeSuccess = sessionManager.sendToSession(sessionId, message);
    if (!writeSuccess) {
      return {
        success: false,
        message,
        error: `Failed to deliver message to session ${sessionId}. The client connection may have been lost.`,
      };
    }

    // Register surface→session mapping for createSurface
    if (surfaceId && 'createSurface' in message) {
      sessionManager.addSurface(sessionId, surfaceId, message.createSurface.catalogId);
    }

    return { success: true, message };
  };


  // Register tools using the modern McpServer API

  server.registerTool(
    'create_surface',
    {
      description:
        'Initialize a new UI surface for a specific client session. This must be called before updating components. ' +
        'The surface will be bound to a specific catalog that the client supports.',
      inputSchema: {
        surfaceId: z.string().describe('Unique identifier for this surface (e.g., "main", "sidebar")'),
        catalogId: z.string().describe('The catalog ID defining available components'),
        sessionId: z.string().describe('Target client session ID'),
        sendDataModel: z.boolean().optional().describe('If true, client sends full data model with every action. Defaults to false. When false only the context relevant to the action is sent. You can also use the get_data_model tool to get the full data model on demand.'),
        spatial: z.object({
          anchor: z.union([z.string(), z.object({ beside: z.string() })]).nullish().describe(
            'What the surface is attached to: "user" (default), "table", "wall", "floor", "hand", ' +
            'a target id from the environment\'s anchorTargets (the device\'s own ids), or { "beside": "<surfaceId>" }.'
          ),
          primary: z.boolean().nullish().describe(
            'true for the main surface on its anchor: it gets the best spot there and the others make room. ' +
            'One per anchor (a newer one takes over); leave it out for the others.'
          ),
          orientation: z.enum(SURFACE_ORIENTATIONS).nullish().describe(
            'Leave it out and the headset decides, for comfort: on something near, a few rows lie along it; taller, or further away, it stands upright. ' +
            'Give "vertical" or "horizontal" only when the user asks for it that way.'
          ),
        }).passthrough().nullish().describe(
          'Spatial (headset) clients only: what the surface is attached to, whether it is the main one there, and how it is turned if that matters. ' +
          'Never give positions, rotations, scales or offsets; the headset places and sizes surfaces itself.'
        ),
      },
    },
    async ({ surfaceId, catalogId, sessionId, sendDataModel, spatial }) => {
      const accessError = validateAgentSurfaceAccess(surfaceId, 'create_surface');
      if (accessError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: accessError }) }],
          isError: true,
        };
      }

      // Schema-only check of the spatial block; placement and comfort are the headset's job.
      let spatialBlock: SpatialBlock | undefined;
      if (spatial != null) {
        const result = validateSpatialBlock(stripNulls(spatial));
        if (!result.ok) {
          return {
            content: [{ type: 'text', text: JSON.stringify({ success: false, error: `Invalid spatial block: ${result.error}` }) }],
            isError: true,
          };
        }
        spatialBlock = result.value;
      }

      // Validate catalog against session capabilities
      const validationError = sessionManager.validateCatalogForSession(sessionId, catalogId);
      if (validationError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: validationError }) }],
          isError: true,
        };
      }

      if (sessionManager.hasPendingActionsForSurface(sessionId, surfaceId)) {
        return {
          content: [{ type: 'text', text: JSON.stringify({
            success: false,
            error: `There are pending actions or client errors for surface '${surfaceId}' that have not been read yet. ` +
                   `Call get_pending_actions with sessionId "${sessionId}" to drain them before retrying.`,
          }) }],
          isError: true,
        };
      }

      // Default sendDataModel to false as per A2UI spec (and to save tokens). Agents can set it to true or use the get_data_model tool to get the full data model on demand.
      const effectiveSendDataModel = sendDataModel ?? false;

      const message: DownstreamMessage = {
        version: A2UI_VERSION,
        createSurface: {
          surfaceId: surfaceId as SurfaceId,
          catalogId: catalogId as CatalogId,
          sendDataModel: effectiveSendDataModel,
          ...(spatialBlock ? { spatial: spatialBlock } : {}),
        },
      };
      const result = sendToSession(message, sessionId);
      if (!result.success) {
        return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: true };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify({ ...result, next: `Call update_components with surfaceId "${surfaceId}" to add components to the surface.` }) }],
      };
    }
  );

  server.registerTool(
    'update_components',
    {
      description:
        'Update the component tree of a surface. ' +
        'IMPORTANT: Every entry MUST include a "component" field with the type name from the catalog (e.g. "Text", "Column", "Button"). ' +
        'The array MUST be completely flat — never nest component objects inside other objects. ' +
        'Use children: ["id1", "id2"] to express parent-child relationships. ' +
        'Exactly one component in the surface MUST have id "root" to serve as the component tree root. ' +
        'Components are matched by id: each one sent replaces the component with that id whole (so include every property it should keep), ' +
        'new ids are added, and components not sent stay as they are. To change one component, send only that one: never resend the whole tree.',
      inputSchema: {
        surfaceId: z.string().describe('The surface to update'),
        sessionId: z.string().describe('Target client session ID'),
        components: z.preprocess(
          (val) => Array.isArray(val) ? (val as unknown[]).flat() : val,
          z.array(z.object({
            id: z.string().describe('Unique component ID. The root component must use id "root".'),
            component: z.string().describe('Component type name from the catalog (e.g. "Text", "Column", "Button"). REQUIRED on every entry.'),
          }).passthrough())
        ).describe('Flat array of component definitions. MUST be flat — never nest arrays. Every entry must have "component". Use children: ["id"] for parent-child relationships.'),
      },
    },
    async ({ surfaceId, sessionId, components }) => {
      const accessError = validateAgentSurfaceAccess(surfaceId, 'update_components');
      if (accessError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: accessError }) }],
          isError: true,
        };
      }

      if (sessionManager.hasPendingActionsForSurface(sessionId, surfaceId)) {
        return {
          content: [{ type: 'text', text: JSON.stringify({
            success: false,
            error: `There are pending actions or client errors for surface '${surfaceId}' that have not been read yet. ` +
                   `Call get_pending_actions with sessionId "${sessionId}" to drain them before retrying.`,
          }) }],
          isError: true,
        };
      }

      const componentIdError = validateComponentIds(components);
      if (componentIdError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: componentIdError }) }],
          isError: true,
        };
      }

      // Reject if the surface hasn't been created for this session yet
      const surfaceError = sessionManager.validateSurfaceForSession(sessionId, surfaceId);
      if (surfaceError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: surfaceError }) }],
          isError: true,
        };
      }
      // STRICT VALIDATION: Ensure components exist in the surface's catalog
      const catalog = sessionManager.getCatalogForSurface(sessionId, surfaceId);
      if (catalog) {
        const normalizedComponents = components.map(comp => normalizeComponentEnums(catalog, comp.component, comp) as typeof comp);
        const errors: string[] = [];
        for (const comp of normalizedComponents) {
          const validation = validateComponent(catalog, comp.component, comp);
          if (!validation.valid) {
            errors.push(`Component '${comp.id}' (${comp.component}): ${validation.errors.join(', ')}`);
          }
        }

        if (errors.length > 0) {
          logger.warn(`[MCP] update_components validation failed for surface '${surfaceId}':`, errors);
          return {
            content: [{ type: 'text', text: `Validation failed for surface '${surfaceId}':\n${errors.join('\n')}\n\nCorrect the errors above and call update_components again.` }],
            isError: true,
          };
        }

        const message: DownstreamMessage = {
          version: A2UI_VERSION,
          updateComponents: {
            surfaceId: surfaceId as SurfaceId,
            components: stripNulls(normalizedComponents) as A2UIComponent[],
          },
        };
        const result = sendToSession(message, sessionId);
        if (!result.success) {
          return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: true };
        }
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } else {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: `No catalog found for surface '${surfaceId}'. Ensure the surface was created with a valid catalogId before calling update_components.` }) }],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    'update_data_model',
    {
      description:
        'Update the data model of a surface. This changes the content displayed by ' +
        'components without changing the component structure. ' +
        'Omit "path" or pass "/" to replace the entire data model for the surface. ' +
        'Components use data bindings like {"path": "/user/name"} to reference data.' +
        'Always check for any pending actions or errors for the surface before calling this tool.',
      inputSchema: {
        surfaceId: z.string().describe('The surface to update'),
        sessionId: z.string().describe('Target client session ID'),
        path: z.string().optional().describe('JSON pointer to the data location (e.g., "/user/name", "/projects"). If omitted or "/", the entire data model is replaced. Paths starting with "__" are reserved for client-side use.'),
        value: z.unknown().optional().describe('The value to set. Pass native objects/arrays/primitives — do NOT pass a JSON-encoded string (e.g. pass {"key":"val"}, not "{\"key\":\"val\"}"). If omitted, removes the key at path.'),
      },
    },
    async ({ surfaceId, sessionId, path, value }) => {
      const accessError = validateAgentSurfaceAccess(surfaceId, 'update_data_model');
      if (accessError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: accessError }) }],
          isError: true,
        };
      }

      if (sessionManager.hasPendingActionsForSurface(sessionId, surfaceId)) {
        return {
          content: [{ type: 'text', text: JSON.stringify({
            success: false,
            error: `There are pending actions or client errors for surface '${surfaceId}' that have not been read yet. ` +
                   `Call get_pending_actions with sessionId "${sessionId}" to drain them before retrying.`,
          }) }],
          isError: true,
        };
      }

      // Reject JSON-encoded strings — agents must pass native objects, not serialized JSON.
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try {
            value = JSON.parse(value);
          } catch {
            return {
              content: [{ type: 'text', text: JSON.stringify({ success: false, error: `'value' appears to be a JSON-encoded string but could not be parsed. Pass a native object/array instead of a JSON string.` }) }],
              isError: true,
            };
          }
        }
      }

      const pathError = validateDataModelPath(path, value);
      if (pathError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: pathError }) }],
          isError: true,
        };
      }

      // Reject if the surface hasn't been created for this session yet
      const surfaceError = sessionManager.validateSurfaceForSession(sessionId, surfaceId);
      if (surfaceError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: surfaceError }) }],
          isError: true,
        };
      }
      const message: DownstreamMessage = {
        version: A2UI_VERSION,
        updateDataModel: {
          surfaceId: surfaceId as SurfaceId,
          ...(path !== undefined ? { path } : {}),
          value,
        },
      };
      const result = sendToSession(message, sessionId);
      if (!result.success) {
        return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: true };
      }
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
      };
    }
  );



  server.registerTool(
    'get_data_model',
    {
      description:
        'Retrieve the current data model for a surface from the client. ' +
        'Sends a request to the frontend which responds with the full data model ' +
        'regardless of the sendDataModel setting.',
      inputSchema: {
        surfaceId: z.string().describe('The surface to get the data model for'),
        sessionId: z.string().describe('Target client session ID'),
      },
    },
    async ({ surfaceId, sessionId }) => {
      const session = sessionManager.getSession(sessionId);
      if (!session) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: `Session ${sessionId} not found` }) }],
          isError: true,
        };
      }

      const surfaceError = sessionManager.validateSurfaceForSession(sessionId, surfaceId);
      if (surfaceError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: surfaceError }) }],
          isError: true,
        };
      }

      try {
        const dataModel = await sessionManager.requestDataModel(sessionId, surfaceId as SurfaceId);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({ success: true, surfaceId, dataModel }),
          }],
        };
      } catch (error) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              success: false,
              error: error instanceof Error ? error.message : String(error),
            }),
          }],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    'get_spatial_model',
    {
      description:
        'Headset clients only: read a snapshot of the user\'s surroundings, as get_component_tree reads the UI. ' +
        'Returns, as far as the user allows each: the room (what the device reads in it, by the device\'s own labels, ' +
        'with sizes, distances and directions relative to the user), the user (seated or standing, what they face), ' +
        'their gaze (what they look at now and recently), ' +
        'and where your surfaces are. No photos: for those, use get_photo. ' +
        'Senses the user has not allowed are listed in "withheld": do not ask again unless the user wants to share them. ' +
        'Points the user picked out by pinching at the room (point-1, ...) are listed in "points" with what they are on; name one as an anchor to place something beside it. ' +
        'Call it when you need to know the room or what the user means by "this" or "here"; it is a one-off snapshot, not a stream. ' +
        'Never derive positions from it for your own output: you still only name anchors (an anchor kind or a target id).',
      inputSchema: {
        sessionId: z.string().describe('Target client session ID'),
        include: z.array(z.enum(['room', 'position', 'gaze'])).nullish()
          .describe('What you need (default: everything the user allows).'),
      },
    },
    async ({ sessionId, include }) => {
      const session = sessionManager.getSession(sessionId);
      if (!session) {
        return { content: [{ type: 'text', text: JSON.stringify({ success: false, error: `Session ${sessionId} not found` }) }], isError: true };
      }
      if (!sessionManager.hasSpatialModel(sessionId)) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: 'This client has no spatial model (it is not a headset).' }) }],
          isError: true,
        };
      }
      try {
        const senses = include && include.length > 0 ? include : ['room', 'position', 'gaze'];
        const { model, error } = await sessionManager.requestSpatialModel(sessionId, senses);
        if (error || !model) {
          return { content: [{ type: 'text', text: JSON.stringify({ success: false, error: error ?? 'No spatial model returned' }) }], isError: true };
        }
        logger.info(`[MCP] get_spatial_model: session=${sessionId} include=${senses.join(',')}`);
        return { content: [{ type: 'text', text: JSON.stringify({ success: true, model }) }] };
      } catch (err) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: err instanceof Error ? err.message : String(err) }) }],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    'get_photo',
    {
      description:
        'Headset clients only: a photo from the headset camera, only if the user allows photos. ' +
        'Use it only when the user\'s words need you to see something (what it is, what it says, what it looks like); ' +
        'names in the environment and get_spatial_model answer most questions without one. ' +
        'With "of" set to the point the user picked out (point-1, ...: see "pointed" in the environment), you get the photo taken the moment they pointed, ' +
        'with the spot ringed, even if they have looked away since; only the latest point has a photo. ' +
        'Without "of", a photo of where the user is looking now. ' +
        'Describe what the photo shows; never identify a person.',
      inputSchema: {
        sessionId: z.string().describe('Target client session ID'),
        of: z.string().nullish().describe('A point the user picked out (point-1, ...). Leave out for where they are looking now.'),
        reason: z.string().max(200).describe('Why the user\'s words need a photo, in a few words (e.g. "they asked what this is").'),
      },
    },
    async ({ sessionId, of, reason }) => {
      const session = sessionManager.getSession(sessionId);
      if (!session) {
        return { content: [{ type: 'text', text: JSON.stringify({ success: false, error: `Session ${sessionId} not found` }) }], isError: true };
      }
      if (!sessionManager.hasSpatialModel(sessionId)) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: 'This client has no camera (it is not a headset).' }) }],
          isError: true,
        };
      }
      try {
        const { model, image, error } = await sessionManager.requestSpatialModel(sessionId, ['view'], undefined, of ?? undefined);
        if (error || !model) {
          return { content: [{ type: 'text', text: JSON.stringify({ success: false, error: error ?? 'No photo returned' }) }], isError: true };
        }
        logger.info(`[MCP] get_photo: session=${sessionId} of=${of ?? 'view'} reason=${JSON.stringify(reason)}${image ? ' +photo' : ' (none)'}`);
        // The model's view entry says whether a photo is attached, how old it is, or why there is none.
        const view = (model as { view?: unknown }).view ?? { attached: false };
        const content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = [
          { type: 'text', text: JSON.stringify({ success: true, photo: view }) },
        ];
        if (image) content.push({ type: 'image', data: image.data, mimeType: image.mimeType });
        return { content };
      } catch (err) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: err instanceof Error ? err.message : String(err) }) }],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    'get_component_tree',
    {
      description:
        'Retrieve the current component tree for a surface from the client. ' +
        'Returns the flat list of components and the root component ID. ' +
        'Useful after reconnects or agent restarts to verify the current rendered state.',
      inputSchema: {
        surfaceId: z.string().describe('The surface to get the component tree for'),
        sessionId: z.string().describe('Target client session ID'),
      },
    },
    async ({ surfaceId, sessionId }) => {
      const session = sessionManager.getSession(sessionId);
      if (!session) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: `Session ${sessionId} not found` }) }],
          isError: true,
        };
      }

      const surfaceError = sessionManager.validateSurfaceForSession(sessionId, surfaceId);
      if (surfaceError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: surfaceError }) }],
          isError: true,
        };
      }

      try {
        const { components, rootId } = await sessionManager.requestComponentTree(sessionId, surfaceId as SurfaceId);
        logger.info(`[MCP] get_component_tree: surface=${surfaceId} components=${components.length} rootId=${rootId}`);
        logger.debug(`[MCP] get_component_tree payload: ${JSON.stringify({ components, rootId })}`);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({ success: true, surfaceId, components, rootId }),
          }],
        };
      } catch (error) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              success: false,
              error: error instanceof Error ? error.message : String(error),
            }),
          }],
          isError: true,
        };
      }
    }
  );

  server.registerTool(
    'invoke_catalog_function',
    {
      description:
        'Run one of a surface\'s catalog functions yourself: one that acts on the UI on its own rather than ' +
        'being part of a component (for example moving a component between slots). Only functions whose ' +
        'allowedCallers is rendererOrAgent can be called; get_function_details describes their arguments. ' +
        'A component\'s own functions (its visible, its action) are set with update_components instead. ' +
        'Returns the function\'s value, or an error code when the client could not run it.',
      inputSchema: {
        sessionId: z.string().describe('Target client session ID'),
        surfaceId: z.string().describe('The surface it acts on; its catalog holds the function'),
        call: z.string().describe('The function\'s name in that catalog'),
        args: z.record(z.string(), z.unknown()).optional().describe('Its arguments, by name'),
      },
    },
    async ({ sessionId, surfaceId, call, args }) => {
      const fail = (error: string) => ({
        content: [{ type: 'text' as const, text: JSON.stringify({ success: false, error }) }],
        isError: true,
      });
      if (!sessionManager.getSession(sessionId)) return fail(`Session ${sessionId} not found`);
      const accessError = validateAgentSurfaceAccess(surfaceId, 'invoke_catalog_function');
      if (accessError) return fail(accessError);
      const surfaceError = sessionManager.validateSurfaceForSession(sessionId, surfaceId);
      if (surfaceError) return fail(surfaceError);
      const catalog = sessionManager.getCatalogForSurface(sessionId, surfaceId);
      if (!catalog) return fail(`No catalog is known for surface '${surfaceId}'`);
      if (!agentMayCall(catalog, call)) {
        const callable = Object.keys(catalog.functions ?? {}).filter((f) => agentMayCall(catalog, f));
        return fail(
          `'${call}' is called only by the renderer in catalog '${catalog.catalogId}' (allowedCallers rendererOnly). ` +
          (callable.length > 0 ? `Functions you can call: ${callable.join(', ')}.` : 'It has no functions you can call.'),
        );
      }
      const { valid, errors } = validateFunctionCall(catalog, call, args);
      if (!valid) return fail(`Invalid arguments for ${call}: ${errors.join('; ')}`);
      try {
        const answer = await sessionManager.requestFunction(sessionId, surfaceId as SurfaceId, call, args);
        logger.info(`[MCP] invoke_catalog_function: surface=${surfaceId} call=${call} ok=${answer.ok}${answer.error ? ` error=${answer.error}` : ''}`);
        return {
          content: [{ type: 'text', text: JSON.stringify(answer.ok ? { success: true, value: answer.value ?? null } : { success: false, error: answer.error ?? 'failed' }) }],
          ...(answer.ok ? {} : { isError: true }),
        };
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    }
  );

  server.registerTool(
    'delete_surface',
    {
      description: 'Remove a surface and all its components from the UI for a specific client.',
      inputSchema: {
        surfaceId: z.string().describe('The surface to delete'),
        sessionId: z.string().describe('Target client session ID'),
      },
    },
    async ({ surfaceId, sessionId }) => {
      const accessError = validateAgentSurfaceAccess(surfaceId, 'delete_surface');
      if (accessError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: accessError }) }],
          isError: true,
        };
      }

      const surfaceError = sessionManager.validateSurfaceForSession(sessionId, surfaceId);
      if (surfaceError) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: surfaceError }) }],
          isError: true,
        };
      }

      if (sessionManager.hasPendingActionsForSurface(sessionId, surfaceId)) {
        return {
          content: [{ type: 'text', text: JSON.stringify({
            success: false,
            error: `There are pending actions or client errors for surface '${surfaceId}' that have not been read yet. ` +
                   `Call get_pending_actions with sessionId "${sessionId}" to drain them before retrying.`,
          }) }],
          isError: true,
        };
      }

      const message: DownstreamMessage = {
        version: A2UI_VERSION,
        deleteSurface: {
          surfaceId: surfaceId as SurfaceId,
        },
      };
      const result = sendToSession(message, sessionId);
      if (!result.success) {
        return { content: [{ type: 'text', text: JSON.stringify(result) }], isError: true };
      }
      sessionManager.removeSurface(sessionId, surfaceId as SurfaceId);
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
      };
    }
  );


  server.registerTool(
    'update_surface',
    {
      description:
        'Change a surface\'s own settings (not its components or data); only what you give changes. ' +
        '`hidden` (clients whose capabilities include `hiddenSurfaces`: headsets, and 2D apps that show surfaces in windows): ' +
        'true puts the surface away (minimizes it), out of sight; ' +
        'it stays whole and live, so you can still read and update it, and the user is told when you change it. ' +
        'false brings it back as it is now, placed where a new surface would be. ' +
        '`primary` (headset clients only): true makes it the main surface on its anchor, so it takes the best spot there ' +
        'and the surface that was primary there no longer is; false makes it an ordinary one again. ' +
        '`anchor` (headset clients only): move it, attaching it somewhere else, with the same values as `spatial.anchor` on create_surface; ' +
        'the headset places it there again, even where the user had put it by hand. ' +
        '`orientation` (headset clients only): "vertical" stands it up, "horizontal" lays it down, only when the user asks.',
      inputSchema: {
        surfaceId: z.string().describe('The surface to change'),
        sessionId: z.string().describe('Target client session ID'),
        hidden: z.boolean().nullish().describe('Put it away (true) or bring it back (false)'),
        primary: z.boolean().nullish().describe('Make it the main surface on its anchor (true), or an ordinary one (false)'),
        anchor: z.union([z.string(), z.object({ beside: z.string() })]).nullish().describe(
          'Move it: "user", "table", "wall", "floor", "hand", a target id from the environment\'s anchorTargets (the device\'s own ids), or { "beside": "<surfaceId>" }.'
        ),
        orientation: z.enum(SURFACE_ORIENTATIONS).nullish().describe('Stand it up ("vertical") or lay it down ("horizontal"), only when the user asks'),
      },
    },
    async ({ surfaceId, sessionId, hidden, primary, anchor, orientation }) => {
      const fail = (error: string) => ({ content: [{ type: 'text' as const, text: JSON.stringify({ success: false, error }) }], isError: true });
      const accessError = validateAgentSurfaceAccess(surfaceId, 'update_surface');
      if (accessError) return fail(accessError);
      if (!sessionManager.getSession(sessionId)) return fail(`Session ${sessionId} not found`);
      const hasHidden = hidden !== undefined && hidden !== null;
      const hasPrimary = primary !== undefined && primary !== null;
      const hasAnchor = anchor !== undefined && anchor !== null;
      const hasOrientation = orientation !== undefined && orientation !== null;
      if (!hasHidden && !hasPrimary && !hasAnchor && !hasOrientation) return fail('Nothing to update: give `hidden`, `primary`, `anchor` or `orientation`.');
      if (hasHidden && !sessionManager.canHideSurfaces(sessionId)) return fail('This client cannot put surfaces away (its capabilities have no `hiddenSurfaces`).');
      if (hasPrimary && !sessionManager.hasSpatialModel(sessionId)) return fail('This client has no primary surfaces (it is not a headset).');
      if ((hasAnchor || hasOrientation) && !sessionManager.hasSpatialModel(sessionId)) return fail('This client has no anchors (it is not a headset).');
      // Schema-only check, as for create_surface's spatial block; placement is the headset's job.
      if (hasAnchor || hasOrientation) {
        const checked = validateSpatialBlock({ ...(hasAnchor ? { anchor } : {}), ...(hasOrientation ? { orientation } : {}) });
        if (!checked.ok) return fail(`Invalid spatial values: ${checked.error}`);
      }
      const surfaceError = sessionManager.validateSurfaceForSession(sessionId, surfaceId);
      if (surfaceError) return fail(surfaceError);
      const message: DownstreamMessage = {
        version: A2UI_VERSION,
        updateSurface: {
          surfaceId: surfaceId as SurfaceId,
          ...(hasHidden ? { hidden: hidden! } : {}),
          ...(hasPrimary ? { primary: primary! } : {}),
          ...(hasAnchor ? { anchor: anchor! } : {}),
          ...(hasOrientation ? { orientation: orientation! } : {}),
        },
      };
      const result = sendToSession(message, sessionId);
      if (!result.success) return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError: true };
      logger.info(`[MCP] update_surface: session=${sessionId} surface=${surfaceId} hidden=${hidden} primary=${primary} anchor=${JSON.stringify(anchor)} orientation=${orientation}`);
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
    }
  );

  // Tool to read pending actions for a session.
  // Equivalent to reading mcp://freesail.ai/sessions/{sessionId} — use that URI
  // with resources/subscribe to get push notifications instead of polling.
  server.registerTool(
    'get_pending_actions',
    {
      description:
        'Retrieve and drain all pending upstream actions (button clicks, form submissions, etc.) ' +
        'from a specific client session. Returns an array of action messages. ' +
        'For push-based delivery, subscribe to mcp://freesail.ai/sessions/{sessionId} instead.',
      inputSchema: {
        sessionId: z.string().describe('The session ID to get actions for'),
      },
    },
    async ({ sessionId }) => {
      const session = sessionManager.getSession(sessionId);
      if (!session) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, error: `Session ${sessionId} not found or has disconnected.` }) }],
          isError: true,
        };
      }

      const actions = sessionManager.dequeueActions(sessionId);
      return {
        content: [
          {
            type: 'text',
            text: actions.length > 0
              ? JSON.stringify(actions, null, 2)
              : 'No pending actions.',
          },
        ],
      };
    }
  );

  // Tool to drain all pending actions for the calling agent's sessions
  server.registerTool(
    'get_all_pending_actions',
    {
      description:
        'Retrieve and drain all pending upstream actions from all sessions claimed by this agent. ' +
        'Returns an array of { sessionId, actions } objects. Only sessions with pending actions are included.',
      inputSchema: {},
    },
    async (_params, extra) => {
      const agentId = getAgentId(extra);
      const sessionIds = sessionManager.getSessionsForAgent(agentId);
      const allActions: Array<{ sessionId: string, actions: any[] }> = sessionIds
        .map(sid => ({ sessionId: sid, actions: sessionManager.dequeueActions(sid) }))
        .filter(a => a.actions.length > 0);

      // Drain any disconnect notifications for browser sessions that went offline
      const disconnectNotifications = sessionManager.drainDisconnectNotifications(agentId);
      if (disconnectNotifications.length > 0) {
        allActions.push(...disconnectNotifications);
      }

      return {
        content: [
          {
            type: 'text',
            text: allActions.length > 0
              ? JSON.stringify(allActions, null, 2)
              : 'No pending actions.',
          },
        ],
      };
    }
  );

  // Tool to list active sessions
  server.registerTool(
    'list_sessions',
    {
      description:
        'List the client sessions owned by this agent. Each session includes: ' +
        'surfaces (with surfaceId, surfaceCatalog, and pendingActionCount per surface), ' +
        'capabilities (catalogs the client supports), agentId, createdAt, and lastActivity.',
      inputSchema: {},
    },
    async (_params, extra) => {
      const agentId = getAgentId(extra);
      const ownedSessionIds = new Set(sessionManager.getSessionsForAgent(agentId));
      const summaries = sessionManager.getSessionSummaries()
        .filter(s => ownedSessionIds.has(s.id));
      return {
        content: [
          {
            type: 'text',
            text: summaries.length > 0
              ? JSON.stringify(summaries, null, 2)
              : 'No active sessions owned by this agent.',
          },
        ],
      };
    }
  );

  // Tool to get catalogs and their component definitions for a specific session
  server.registerTool(
    'get_catalogs',
    {
      description:
        'Get a summary of catalogs supported by a specific client session. ' +
        'Returns an array of { catalogId, title, content } objects where content lists component names, function names, and all shared type definitions. ' +
        'Use the catalogId when calling create_surface. ' +
        'Call get_component_details or get_function_details to get full property details before building a surface.',
      inputSchema: {
        sessionId: z.string().describe('The client session ID'),
      },
    },
    async ({ sessionId }) => {
      const session = sessionManager.getSession(sessionId);
      if (!session) {
        return {
          content: [{ type: 'text', text: `Session ${sessionId} not found.` }],
          isError: true,
        };
      }

      const catalogs = sessionManager.getCatalogsForSession(sessionId);
      if (catalogs.length === 0) {
        return {
          content: [{
            type: 'text',
            text: 'No catalogs registered for this session yet. ' +
              'The client may still be initializing — retry in a moment, ' +
              'or tell the user no UI components are available.',
          }],
        };
      }

      const result = catalogs.map(c => ({
        catalogId: c.catalogId,
        title: c.title,
        content: generateCatalogIndex(c),
      }));
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.registerTool(
    'get_component_details',
    {
      description:
        'Get full property details for one or more components from a catalog. ' +
        'Call this before using any component in update_components to understand its required and optional properties. ' +
        'Type definitions are available via get_catalogs.',
      inputSchema: {
        sessionId: z.string().describe('The client session ID'),
        catalogId: z.string().describe('The catalog ID to look up components in'),
        components: z.array(z.string()).describe('Component names to get details for, e.g. ["Column", "Button", "Text"]'),
      },
    },
    async ({ sessionId, catalogId, components }) => {
      const session = sessionManager.getSession(sessionId);
      if (!session) {
        return { content: [{ type: 'text', text: `Session ${sessionId} not found.` }], isError: true };
      }
      const catalogs = sessionManager.getCatalogsForSession(sessionId);
      const catalog = catalogs.find(c => c.catalogId === catalogId);
      if (!catalog) {
        const available = catalogs.map(c => c.catalogId).join(', ');
        return {
          content: [{ type: 'text', text: `Catalog '${catalogId}' not found for this session. Available: ${available}` }],
          isError: true,
        };
      }
      const componentDetails = generateComponentDetails(catalog, components);
      logger.debug(`[MCP] get_component_details for catalog '${catalogId}', components: ${components.join(', ')}\n${componentDetails}`);
      return {
        content: [{ type: 'text', text: componentDetails }],
      };
    }
  );

  server.registerTool(
    'get_function_details',
    {
      description:
        'Get full usage details for one or more functions from a catalog. ' +
        'Call this before using any function call expression to understand its arguments and return type.',
      inputSchema: {
        sessionId: z.string().describe('The client session ID'),
        catalogId: z.string().describe('The catalog ID to look up functions in'),
        functions: z.array(z.string()).describe('Function names to get details for, e.g. ["formatString", "formatDate"]'),
      },
    },
    async ({ sessionId, catalogId, functions }) => {
      const session = sessionManager.getSession(sessionId);
      if (!session) {
        return { content: [{ type: 'text', text: `Session ${sessionId} not found.` }], isError: true };
      }
      const catalogs = sessionManager.getCatalogsForSession(sessionId);
      const catalog = catalogs.find(c => c.catalogId === catalogId);
      if (!catalog) {
        const available = catalogs.map(c => c.catalogId).join(', ');
        return {
          content: [{ type: 'text', text: `Catalog '${catalogId}' not found for this session. Available: ${available}` }],
          isError: true,
        };
      }
      const functionDetails = generateFunctionDetails(catalog, functions);
      logger.debug(`[MCP] get_function_details for catalog '${catalogId}', functions: ${functions.join(', ')}\n${functionDetails}`);
      return {
        content: [{ type: 'text', text: functionDetails }],
      };
    }
  );

  // ========================================================================
  // Timers (timers.ts)
  // ========================================================================

  const timers = options.timers === undefined ? timersFor(sessionManager) : options.timers;
  if (timers) {
    server.registerTool(
      'set_timer',
      {
        description:
          'Set a timer for this session\'s conversation. When it comes, you get a __timer action with your note, ' +
          'as if the user had pressed something, and you act on it then. Give either at (a local date and time in the user\'s ' +
          'time zone, e.g. 2026-11-17T09:00) or inMinutes. Timers last between sessions of the same conversation; one that ' +
          'comes while the user is away is missed and not sent later. ' +
          `At most ${TIMER_LIMITS.pending} pending, from 10 seconds to 60 days ahead. Returns the timer's id and when it goes off.`,
        inputSchema: {
          sessionId: z.string().describe('The client session ID'),
          note: z.string().describe(`What to do when it comes, written for yourself (at most ${TIMER_LIMITS.note} characters)`),
          at: z.string().optional().describe('A local date and time in the user\'s time zone, e.g. 2026-11-17T09:00'),
          inMinutes: z.number().optional().describe('Minutes from now, instead of at'),
        },
      },
      async ({ sessionId, note, at, inMinutes }) => {
        const result = await timers.set(sessionId, { note, ...(at !== undefined ? { at } : {}), ...(inMinutes !== undefined ? { inMinutes } : {}) });
        return result.ok
          ? { content: [{ type: 'text', text: JSON.stringify(result.timer) }] }
          : { content: [{ type: 'text', text: result.error }], isError: true };
      }
    );

    server.registerTool(
      'list_timers',
      {
        description: 'The pending timers of this session\'s conversation, soonest first: id, note and when each goes off.',
        inputSchema: {
          sessionId: z.string().describe('The client session ID'),
        },
      },
      async ({ sessionId }) => {
        const list = await timers.list(sessionId);
        return list
          ? { content: [{ type: 'text', text: JSON.stringify({ timers: list }) }] }
          : { content: [{ type: 'text', text: `Session ${sessionId} not found, or timers are not available just now.` }], isError: true };
      }
    );

    server.registerTool(
      'cancel_timer',
      {
        description: 'Cancel a pending timer of this session\'s conversation, by its id.',
        inputSchema: {
          sessionId: z.string().describe('The client session ID'),
          timerId: z.string().describe('The timer\'s id, from set_timer or list_timers'),
        },
      },
      async ({ sessionId, timerId }) => {
        const cancelled = await timers.cancel(sessionId, timerId);
        return cancelled
          ? { content: [{ type: 'text', text: 'Cancelled.' }] }
          : { content: [{ type: 'text', text: `No pending timer ${timerId} in this conversation.` }], isError: true };
      }
    );
  }

  // ========================================================================
  // Agent Binding Tools
  // ========================================================================

  server.registerTool(
    'claim_session',
    {
      description:
        'Claim a client session for this agent. Once claimed, get_all_pending_actions ' +
        'will return actions only from your claimed sessions. ' +
        'A session can only be claimed by one agent at a time.',
      inputSchema: {
        sessionId: z.string().describe('The client session ID to claim'),
      },
    },
    async ({ sessionId }, extra) => {
      const agentId = getAgentId(extra);
      const result = sessionManager.claimSession(agentId, sessionId);
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        isError: !result.success,
      };
    }
  );

  server.registerTool(
    'release_session',
    {
      description: 'Release your claim on a client session, making it available to other agents.',
      inputSchema: {
        sessionId: z.string().describe('The session to release'),
      },
    },
    async ({ sessionId }, extra) => {
      const agentId = getAgentId(extra);
      const released = sessionManager.releaseSession(agentId, sessionId);
      return {
        content: [{
          type: 'text',
          text: released
            ? 'Session released successfully.'
            : 'Session was not claimed by this agent.',
        }],
      };
    }
  );

  return { server, clearSubscriptions };
}

function logMcpEvent(event: 'connected' | 'disconnected', proto: 'http' | 'stdio', sessionId: string, ip: string): void {
  logger.info(`[MCP] session ${event}  proto=${proto}  session=${sessionId}  ip=${ip}`);
}

/**
 * Run the MCP server with stdio transport.
 */
export async function runMCPServer(options: MCPServerOptions): Promise<void> {
  const { server } = createMCPServer(options);
  const transport = new StdioServerTransport();
  transport.onclose = () => logMcpEvent('disconnected', 'stdio', 'local-agent', '127.0.0.1');
  await server.connect(transport);
  logMcpEvent('connected', 'stdio', 'local-agent', '127.0.0.1');
}

/**
 * Options for the HTTP MCP server.
 */
export interface MCPHTTPServerOptions extends MCPServerOptions {
  /** Port for the MCP HTTP server (default: 3000) */
  port?: number;
  /** Host to bind to (default: '127.0.0.1' for localhost-only access) */
  host?: string;
  /** JSON body size limit (default: '5mb') */
  bodyLimit?: string;
}

/**
 * Run the MCP server with Streamable HTTP transport on a separate port.
 *
 * This is the decoupled mode: the gateway exposes MCP over HTTP
 * so that agents (in any language) can connect as standalone processes.
 *
 * All MCP communication goes through a single endpoint:
 * - GET  /mcp  → SSE stream for server-to-client messages
 * - POST /mcp  → client-to-server JSON-RPC messages
 * - DELETE /mcp → session termination
 *
 * Bound to 127.0.0.1 by default for network-level isolation.
 */
export async function runMCPServerHTTP(options: MCPHTTPServerOptions): Promise<void> {
  const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
  const { randomUUID } = await import('crypto');
  const express = (await import('express')).default;
  const cors = (await import('cors')).default;

  const port = options.port ?? 3000;
  const host = options.host ?? '127.0.0.1';
  const { bodyLimit = '5mb' } = options;

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: bodyLimit }));

  // Track per-session resources: transport, subscription cleanup, and client IP
  type SessionEntry = { transport: InstanceType<typeof StreamableHTTPServerTransport>; clearSubscriptions: () => void; ip: string };
  const sessions: Record<string, SessionEntry> = {};

  // Single /mcp endpoint handles GET (SSE), POST (messages), and DELETE (session termination)
  app.all('/mcp', async (req, res) => {
    // For new connections (no session header), create a new transport
    const sessionId = req.headers['mcp-session-id'] as string | undefined;

    if (req.method === 'POST' && !sessionId) {
      // New session — create a dedicated McpServer + transport per agent connection.
      // The SDK does not allow connecting one McpServer to multiple transports simultaneously.
      const ip = req.socket.remoteAddress ?? req.ip ?? 'unknown';

      const { server, clearSubscriptions } = createMCPServer(options);

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
      });

      transport.onclose = () => {
        const sid = transport.sessionId;
        if (sid) {
          logMcpEvent('disconnected', 'http', sid, sessions[sid]?.ip ?? ip);
          delete sessions[sid];

          // Close all browser sessions owned by this agent
          const claimedSessions = options.sessionManager.getSessionsForAgent(sid);
          for (const browserSessionId of claimedSessions) {
            logger.info(`[MCP-HTTP] Closing browser session ${browserSessionId} — agent ${sid} disconnected`);
            options.sessionManager.removeSession(browserSessionId);
          }

          // Discard pending disconnect notifications — agent is gone and cannot collect them
          options.sessionManager.clearDisconnectNotifications(sid);

          // Remove resource subscriptions scoped to this agent's server instance
          clearSubscriptions();

          // Explicitly close the McpServer to release SDK-internal state
          server.close().catch(() => {});
        }
      };

      await server.connect(transport);

      // handleRequest processes the initialize request and generates the session ID.
      // The session ID is only available AFTER this call completes.
      await transport.handleRequest(req, res, req.body);

      const sid = transport.sessionId;
      if (sid) {
        sessions[sid] = { transport, clearSubscriptions, ip };
        logMcpEvent('connected', 'http', sid, ip);
      }
      return;
    }

    // Existing session — route to the right transport
    if (sessionId && sessions[sessionId]) {
      await sessions[sessionId].transport.handleRequest(req, res, req.body);
      return;
    }

    // Unknown session
    if (sessionId) {
      res.status(404).send('Session not found');
      return;
    }

    // GET without session (initial SSE connection is handled by POST in Streamable HTTP)
    res.status(400).send('Missing mcp-session-id header');
  });

  // Start the MCP HTTP server on its own port
  return new Promise((resolve) => {
    const server = createHttpServer(app);
    server.listen(port, host, () => {
      logger.info(`[MCP-HTTP] HTTP server listening on ${host}:${port}`);
      logger.info(`[MCP-HTTP] Endpoint: http://${host}:${port}/mcp`);
      resolve();
    });
  });
}

