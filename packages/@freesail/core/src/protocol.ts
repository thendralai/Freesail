// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A2UI Protocol Type Definitions (v0.9)
 *
 * This module defines the TypeScript types for the A2UI (Agent-to-User Interface)
 * protocol, which enables bi-directional communication between AI Agents and
 * frontend applications.
 *
 * @see docs/a2ui_protocol.md
 * @version 0.9
 */

import type { SpatialBlock, Environment, AnchorSpec, SurfaceOrientation } from './spatial-protocol.js';

// =============================================================================
// Core Types
// =============================================================================

/** Protocol version constant */
export const A2UI_VERSION = 'v0.9' as const;

/** Unique identifier for a UI surface */
export type SurfaceId = string;

/** Unique identifier for a component within a surface */
export type ComponentId = string;

/** Unique identifier for a catalog */
export type CatalogId = string;

/** JSON Pointer path (RFC 6901) */
export type JsonPointer = string;

// =============================================================================
// Dynamic Value Types (Data Binding)
// =============================================================================

/**
 * A path-based data binding to a value in the data model.
 */
export interface DataBinding {
  path: string;
}

/**
 * A function call for computed values.
 */
export interface FunctionCall {
  call: string;
  args: Record<string, DynamicValue>;
  message?: string;
  returnType?: 'string' | 'number' | 'boolean' | 'array';
}

/**
 * Dynamic value that can be a literal, data binding, or function call.
 */
export type DynamicValue =
  | string
  | number
  | boolean
  | unknown[]
  | DataBinding
  | FunctionCall;

/**
 * A dynamic string value.
 */
export type DynamicString = string | DataBinding | (FunctionCall & { returnType?: 'string' });

/**
 * A dynamic number value.
 */
export type DynamicNumber = number | DataBinding | (FunctionCall & { returnType?: 'number' });

/**
 * A dynamic boolean value.
 */
export type DynamicBoolean = boolean | DataBinding | (FunctionCall & { returnType?: 'boolean' });

/**
 * A dynamic string list value.
 */
export type DynamicStringList = string[] | DataBinding | (FunctionCall & { returnType?: 'array' });

/**
 * Check if a value is a DataBinding.
 */
export function isDataBinding(value: unknown): value is DataBinding {
  return typeof value === 'object' && value !== null && 'path' in value;
}

/**
 * Check if a value is a FunctionCall.
 */
export function isFunctionCall(value: unknown): value is FunctionCall {
  return typeof value === 'object' && value !== null && 'call' in value;
}

// =============================================================================
// Child List Types
// =============================================================================

/**
 * Template for generating children from a data model list.
 */
export interface ChildListTemplate {
  componentId: ComponentId;
  path: string;
}

/**
 * ChildList can be a static array of IDs or a template for dynamic children.
 */
export type ChildList = ComponentId[] | ChildListTemplate;

/**
 * Check if a ChildList is a template.
 */
export function isChildListTemplate(children: ChildList): children is ChildListTemplate {
  return typeof children === 'object' && !Array.isArray(children) && 'componentId' in children;
}

// =============================================================================
// Accessibility
// =============================================================================

/**
 * Accessibility attributes for assistive technologies.
 */
export interface AccessibilityAttributes {
  label?: DynamicString;
  description?: DynamicString;
}

// =============================================================================
// Action Types
// =============================================================================

/**
 * Server action that sends an event to the server.
 */
export interface ServerAction {
  event: {
    name: string;
    context?: Record<string, DynamicValue>;
  };
}

/**
 * Local action that executes a client-side function.
 */
export interface LocalAction {
  functionCall: FunctionCall;
}

/**
 * Action definition for interactive components.
 */
export type ComponentAction = ServerAction | LocalAction;

/**
 * Validation check for input components.
 */
export interface ValidationCheck {
  call: string;
  args: Record<string, DynamicValue>;
  message: string;
}

// =============================================================================
// Component Types
// =============================================================================

/**
 * Base interface for all UI components in the A2UI protocol.
 * Components use an adjacency list pattern where relationships
 * are defined by ID references.
 */
export interface A2UIComponent {
  /** Unique identifier for this component within the surface */
  id: ComponentId;
  /** The component type from the catalog (e.g., "Text", "Column", "Button") */
  component: string;
  /** Single child component ID (for single-child containers like Card) */
  child?: ComponentId;
  /** Multiple child component IDs or template (for multi-child containers) */
  children?: ChildList;
  /** Accessibility attributes */
  accessibility?: AccessibilityAttributes;
  /** Additional component-specific properties */
  [key: string]: unknown;
}

// =============================================================================
// Server -> Client Messages (Downstream via SSE)
// =============================================================================

/**
 * Base message interface with version field.
 */
interface A2UIMessageBase {
  /** Protocol version - always "v0.9" */
  version: typeof A2UI_VERSION;
}


/**
 * Initializes a UI container and loads a specific Catalog.
 * This should be sent first to prepare the client for rendering.
 */
export interface CreateSurfaceMessage extends A2UIMessageBase {
  createSurface: {
    /** Unique identifier for this UI surface */
    surfaceId: SurfaceId;
    /** The catalog defining allowed components for this surface */
    catalogId: CatalogId;
    /** If true, client sends full data model with every action */
    sendDataModel?: boolean;
    /**
     * Freesail XR: what the surface is attached to and how important it
     * is. Ignored by 2D renderers. Never contains coordinates.
     */
    spatial?: SpatialBlock;
  };
}

/**
 * Streams the structural definition of UI components to add or update.
 * Components are provided as a flat list with relationships defined by ID references.
 */
export interface UpdateComponentsMessage extends A2UIMessageBase {
  updateComponents: {
    /** The surface to update */
    surfaceId: SurfaceId;
    /** Array of component definitions */
    components: A2UIComponent[];
  };
}

/**
 * Updates the data model that populates UI components.
 * Allows changing content without resending the component structure.
 */
export interface UpdateDataModelMessage extends A2UIMessageBase {
  updateDataModel: {
    /** The surface this update applies to */
    surfaceId: SurfaceId;
    /** JSON Pointer to the location in the data model (defaults to "/") */
    path?: JsonPointer;
    /** The data value. If omitted, the key at path is removed. */
    value?: unknown;
  };
}

/**
 * Instructs the client to remove a surface and all associated data.
 */
export interface DeleteSurfaceMessage extends A2UIMessageBase {
  deleteSurface: {
    /** The surface to delete */
    surfaceId: SurfaceId;
  };
}

/**
 * Changes a surface's own settings (not its components or data). Only the
 * fields given change.
 */
export interface UpdateSurfaceMessage extends A2UIMessageBase {
  updateSurface: {
    surfaceId: SurfaceId;
    /**
     * Put the surface away (true), kept whole and live, out of sight, or bring
     * it back as it is now (false). Sent only to clients that declare the
     * `hiddenSurfaces` capability.
     */
    hidden?: boolean;
    /**
     * Spatial clients: make it the primary surface on its anchor (true: any
     * other primary there stops being one), or no longer primary (false).
     */
    primary?: boolean;
    /**
     * Spatial clients: attach it somewhere else (as `spatial.anchor` on
     * createSurface). The headset places it there again, even where the user
     * had put it by hand.
     */
    anchor?: AnchorSpec;
    /** Spatial clients: stand it up or lay it down (as `spatial.orientation`). */
    orientation?: SurfaceOrientation;
  };
}

/**
 * Requests the client to send back the current data model for a surface.
 * The client responds with an action named '__get_data_model_response'
 * containing the full data model in the action context.
 */
export interface GetDataModelMessage extends A2UIMessageBase {
  getDataModel: {
    /** The surface to get the data model for */
    surfaceId: SurfaceId;
  };
}

/**
 * Added to a moved component's action context when the user moves it into
 * another container (or reorders it within one): which container it left and
 * which it joined, with its position there. Containers are named by component
 * id; across surfaces, the surfaces differ. Sent by every renderer that
 * lets the user move things (Freesail XR; React and Lit, 28 Nov 2026).
 */
export interface MoveContext {
  from: { surfaceId: string; parent: string };
  to: { surfaceId: string; parent: string; index: number };
}

/**
 * Requests the client to send back the current component tree for a surface.
 * The client responds with an action named '__get_component_tree_response'
 * containing the components array and root component ID in the action context.
 */
export interface GetComponentTreeMessage extends A2UIMessageBase {
  getComponentTree: {
    /** The surface to get the component tree for */
    surfaceId: SurfaceId;
  };
}

/**
 * The room itself, as the source of actions about the physical world rather
 * than one of the agent's surfaces: the user pointed at something, the anchor
 * targets changed, a surface could not go where it was asked, the spatial
 * model answer. Client-managed (the `__` prefix) and never created as a
 * surface; actions from it are routed by session. Headset clients only.
 */
export const SPATIAL_SURFACE = '__spatial' as SurfaceId;

/**
 * Requests a snapshot of the client's spatial model (headset renderers that
 * advertise the `spatialModel` capability): the room, where the user is,
 * their gaze and hands, and a camera photo, each only as far as the user
 * allows. Never a stream. The client responds with an action named
 * '__get_spatial_model_response' on the '__spatial' surface whose context
 * holds `requestId`, `model`, and `image` ({ mimeType, data } in base64) when
 * a photo was taken. The gateway passes it through and stores nothing.
 */
export interface GetSpatialModelMessage extends A2UIMessageBase {
  getSpatialModel: {
    /** Correlates the response with the request. */
    requestId: string;
    /** Senses wanted (room, position, gaze, view); default all that are allowed except `view` (a photo only when asked for by name). */
    include?: string[];
    /** With view: a picked point (point-1, ...) whose photo, taken when the user pinched, is wanted. */
    focus?: string;
  };
}

/**
 * Asks the client to run one of its catalog's functions for the agent: one
 * that stands on its own rather than being part of a component (a component's
 * own functions are reached through updateComponents). Only functions the
 * catalog marks `"allowedCallers": "rendererOrAgent"` are sent, so a client is asked only for
 * what its catalog says it does. The client runs the function as it would for
 * a control, and responds with an action named '__invoke_function_response' on
 * the same surface whose context holds `requestId` and either `ok: true` with
 * the function's `value`, or `ok: false` with an `error` code.
 */
export interface InvokeFunctionMessage extends A2UIMessageBase {
  invokeFunction: {
    /** Correlates the response with the request. */
    requestId: string;
    /** The surface it acts on; its catalog holds the function. */
    surfaceId: SurfaceId;
    /** The function's name in that catalog. */
    call: string;
    /** Its arguments, by name, as the catalog's schema describes them. */
    args?: Record<string, unknown>;
  };
}

/** The action a client answers an InvokeFunctionMessage with. */
export const INVOKE_FUNCTION_RESPONSE = '__invoke_function_response';

// =============================================================================
// Client -> Server Messages (Upstream via HTTP POST)
// =============================================================================

/**
 * Reports a user action/interaction to the server.
 * This is the primary way the agent learns about user intent.
 */
export interface ActionMessage extends A2UIMessageBase {
  action: {
    /** The name of the action, from the component's action.event.name property */
    name: string;
    /** The surface where the action originated */
    surfaceId: SurfaceId;
    /** The component that triggered the action */
    sourceComponentId: ComponentId;
    /** ISO 8601 timestamp of when the event occurred */
    timestamp: string;
    /** Contextual data resolved from the action definition */
    context: Record<string, unknown>;
    /**
     * Freesail XR: compact scene summary (device profile, anchor target
     * names, selection) from a spatial client. Passed to the agent untouched.
     */
    environment?: Environment;
  };
}

/**
 * Error codes for client-to-server error messages.
 */
export type ClientErrorCode =
  | 'VALIDATION_FAILED'
  | 'SURFACE_NOT_FOUND'
  | 'COMPONENT_RENDER_FAILED'
  | 'DATA_MODEL_UPDATE_FAILED'
  | string;

/**
 * Reports a client-side error to the server.
 */
export interface ErrorMessage extends A2UIMessageBase {
  error: {
    /** Error code */
    code: ClientErrorCode;
    /** Error message */
    message: string;
    /** The surface where the error occurred */
    surfaceId: SurfaceId;
    /** JSON pointer to the field that failed (for VALIDATION_FAILED) */
    path?: string;
  };
}

// =============================================================================
// Metadata Types
// =============================================================================

/**
 * Client capabilities sent with every upstream message.
 */
/**
 * The renderer a client draws with, as it declares itself (29 Nov 2026).
 * `name` is the renderer's own open id ('react', 'lit', 'iwsdk'); `kind` is
 * what the agent's system prompt depends on: 'page' (a browser page) or
 * 'spatial' (a headset), open for others. Set by each renderer package,
 * never by the app.
 */
export interface ClientRenderer {
  name: string;
  kind: 'page' | 'spatial' | (string & {});
}

export interface A2UIClientCapabilities {
  /** List of supported catalog IDs */
  catalogs: CatalogId[];
  /** The renderer it draws with: the gateway gives the agent the system prompt for its kind. */
  renderer?: ClientRenderer;
  /** Optional custom capabilities */
  [key: string]: unknown;
}

/**
 * Client data model sent when sendDataModel is enabled.
 */
export interface A2UIClientDataModel {
  /** Surface ID */
  surfaceId: SurfaceId;
  /** Current data model state */
  dataModel: Record<string, unknown>;
}

// =============================================================================
// Union Types
// =============================================================================

/**
 * All possible server-to-client (downstream) messages.
 */
export type DownstreamMessage =
  | CreateSurfaceMessage
  | UpdateComponentsMessage
  | UpdateDataModelMessage
  | DeleteSurfaceMessage
  | UpdateSurfaceMessage
  | GetDataModelMessage
  | GetComponentTreeMessage
  | GetSpatialModelMessage
  | InvokeFunctionMessage;

/**
 * All possible client-to-server (upstream) messages.
 */
export type UpstreamMessage = ActionMessage | ErrorMessage;

/**
 * Any A2UI protocol message.
 */
export type A2UIMessage = DownstreamMessage | UpstreamMessage;

// =============================================================================
// Component State Helpers
// =============================================================================

/**
 * Structural component properties that may not be overridden via setComponentState.
 * These are owned by the A2UI protocol and carry structural meaning.
 */
export const STRUCTURAL_COMPONENT_PROPS = new Set([
  'id',
  'component',
  'child',
  'children',
  'action',
]);

/**
 * Returns the JSON Pointer path for a runtime component state override.
 * When property is an empty string, returns the path to the component's state object.
 * e.g. componentStatePath('my-btn', 'visible') → '/__componentState/my-btn/visible'
 */
export function componentStatePath(componentId: ComponentId, property: string): string {
  return property === ''
    ? `/__componentState/${componentId}`
    : `/__componentState/${componentId}/${property}`;
}

// =============================================================================
// Type Guards
// =============================================================================

export function isCreateSurfaceMessage(msg: A2UIMessage): msg is CreateSurfaceMessage {
  return 'createSurface' in msg;
}

export function isUpdateComponentsMessage(msg: A2UIMessage): msg is UpdateComponentsMessage {
  return 'updateComponents' in msg;
}

export function isUpdateDataModelMessage(msg: A2UIMessage): msg is UpdateDataModelMessage {
  return 'updateDataModel' in msg;
}

export function isDeleteSurfaceMessage(msg: A2UIMessage): msg is DeleteSurfaceMessage {
  return 'deleteSurface' in msg;
}

export function isUpdateSurfaceMessage(msg: A2UIMessage): msg is UpdateSurfaceMessage {
  return 'updateSurface' in msg;
}

export function isGetDataModelMessage(msg: A2UIMessage): msg is GetDataModelMessage {
  return 'getDataModel' in msg;
}

export function isGetComponentTreeMessage(msg: A2UIMessage): msg is GetComponentTreeMessage {
  return 'getComponentTree' in msg;
}

export function isGetSpatialModelMessage(msg: A2UIMessage): msg is GetSpatialModelMessage {
  return 'getSpatialModel' in msg;
}

export function isInvokeFunctionMessage(msg: A2UIMessage): msg is InvokeFunctionMessage {
  return 'invokeFunction' in msg;
}

export function isActionMessage(msg: A2UIMessage): msg is ActionMessage {
  return 'action' in msg;
}

export function isErrorMessage(msg: A2UIMessage): msg is ErrorMessage {
  return 'error' in msg;
}

export function isDownstreamMessage(msg: A2UIMessage): msg is DownstreamMessage {
  return (
    isCreateSurfaceMessage(msg) ||
    isUpdateComponentsMessage(msg) ||
    isUpdateDataModelMessage(msg) ||
    isDeleteSurfaceMessage(msg) ||
    isUpdateSurfaceMessage(msg) ||
    isGetDataModelMessage(msg) ||
    isGetComponentTreeMessage(msg) ||
    isGetSpatialModelMessage(msg) ||
    isInvokeFunctionMessage(msg)
  );
}

export function isUpstreamMessage(msg: A2UIMessage): msg is UpstreamMessage {
  return isActionMessage(msg) || isErrorMessage(msg);
}
