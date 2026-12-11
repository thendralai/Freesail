// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail Core - Public API
 *
 * This module exports the public API for @freesail/core.
 */

// Protocol version
export { A2UI_VERSION } from './protocol.js';

// Protocol types
export type {
  SurfaceId,
  ComponentId,
  CatalogId,
  JsonPointer,
  DataBinding,
  FunctionCall,
  DynamicValue,
  DynamicString,
  DynamicNumber,
  DynamicBoolean,
  DynamicStringList,
  ChildListTemplate,
  ChildList,
  AccessibilityAttributes,
  ServerAction,
  LocalAction,
  ComponentAction,
  ValidationCheck,
  A2UIComponent,
  CreateSurfaceMessage,
  UpdateComponentsMessage,
  UpdateDataModelMessage,
  DeleteSurfaceMessage,
  UpdateSurfaceMessage,
  GetDataModelMessage,
  GetComponentTreeMessage,
  GetSpatialModelMessage,
  InvokeFunctionMessage,
  MoveContext,
  ActionMessage,
  ErrorMessage,
  ClientErrorCode,
  A2UIClientCapabilities,
  ClientRenderer,
  A2UIClientDataModel,
  DownstreamMessage,
  UpstreamMessage,
  A2UIMessage,
} from './protocol.js';

// Protocol type guards and helpers
export {
  isDataBinding,
  isFunctionCall,
  isChildListTemplate,
  isCreateSurfaceMessage,
  isUpdateComponentsMessage,
  isUpdateDataModelMessage,
  isDeleteSurfaceMessage,
  isUpdateSurfaceMessage,
  isGetDataModelMessage,
  isGetComponentTreeMessage,
  isGetSpatialModelMessage,
  isInvokeFunctionMessage,
  INVOKE_FUNCTION_RESPONSE,
  SPATIAL_SURFACE,
  isActionMessage,
  isErrorMessage,
  isDownstreamMessage,
  isUpstreamMessage,
  componentStatePath,
  STRUCTURAL_COMPONENT_PROPS,
} from './protocol.js';

// Parser
export type { ParseResult, ParseError, ParserOptions } from './parser.js';
export { A2UIParser, parseMessage, serializeMessage } from './parser.js';

// Transport
export type {
  ConnectionState,
  TransportOptions,
  TransportEvents,
  SessionStartInfo,
  TransportThread,
} from './transport.js';
export { A2UITransport, createTransport, connectUrl, storedThreadId } from './transport.js';
// What a renderer needs to continue a thread (the interfaces), and the browser's own.
export {
  SURFACES_RESTORED,
  surfacesRestoredContext,
  browserLocalStore,
  type KeyValueStore,
  type OnSurfacesRestore,
  type OnSurfacesSaved,
  type BroughtBack,
  type SurfaceKeeper,
  type SurfaceKeeperOptions,
  type ThreadTabGuard,
  type ThreadSupport,
  type TabChannel,
  type ThreadTabOptions,
} from './thread-support.js';
export { browserThreadSupport } from './browser-thread-support.js';
export {
  ThreadSurfaceKeeper,
  THREAD_SURFACES_KEY,
  THREAD_BIN_KEY,
  THREAD_SAVED_AT_KEY,
  forgetThreadSurfaces,
  type ThreadSurfaceKeeperOptions,
} from './thread-surfaces.js';
export { ThreadTab, THREAD_TAB_CHANNEL } from './thread-tab.js';

// Surface Manager
export type {
  Surface,
  SerializedSurface,
  CreateSurfaceOptions,
  SurfaceManagerEvents,
  SurfaceError,
} from './surface.js';
export { SurfaceManager, createSurfaceManager } from './surface.js';
export { surfaceTitle } from './surface-title.js';
export {
  boundPaths,
  checkMove,
  isMoveRequest,
  isMoveScope,
  listItem,
  matchesHolds,
  moveByRequest,
  moveChild,
  moveComponent,
  moveRequest,
  planMove,
  subtree,
  type HeldThing,
  type InstanceInfo,
  type InstanceLookup,
  type InstanceRef,
  type MoveRefusal,
  type MoveRequest,
  type MoveRequestError,
  type MoveScope,
  type MoveTarget,
  type MovingThing,
} from './move.js';
export { InstanceIndex, instanceKey, describeInstance, type DrawnInstance, type DrawingInstance, type MoveDeclarations } from './instance-index.js';
export { DragController, DRAG_ATTRS, DRAG_THRESHOLD, LONG_PRESS, LONG_PRESS_SLOP, type DragControllerOptions } from './drag.js';
export { FunctionRunner, type FunctionAnswer, type FunctionAnswerSink, type FunctionRunnerOptions } from './function-runner.js';
export { SurfaceShelf, BIN_LIMIT, type ShelfItem, type BinEntry, type SurfaceShelfOptions } from './surface-shelf.js';
export { SURFACE_WINDOW_CSS, SURFACE_WINDOW_STYLE_ID, ensureSurfaceWindowStyles, deletedWhen } from './surface-window-styles.js';

// Logger
export type { Logger, LogFn } from './logger.js';

// Data path resolution
export { getDataAtPath } from './data-path.js';

// Component metadata
export { ComponentMeta } from './component-meta.js';

// Generic component registry (shared by every renderer package)
export {
  ComponentRegistry,
  type ComponentMap,
  type FunctionLookup,
  type FunctionImplementation,
} from './registry.js';

// Framework-agnostic binding/evaluation engine (shared by every renderer package)
export {
  extractMeta,
  isDataBindingObject,
  resolveSingleBinding,
  resolveDataBindings,
  evaluateFunction,
  resolveActionContext,
  interpolateTemplate,
  type EvaluateOptions,
} from './binding-engine.js';

// Side effects (catalog function helpers)
export {
  type FreesailSideEffect,
  isFreesailSideEffect,
  dispatchAction,
  setComponentState,
} from './side-effects.js';

// Theming (framework-agnostic design tokens + CSS custom property conversion)
export {
  type FreesailThemeMode,
  type FreesailThemeTokens,
  type FreesailSurfaceTheme,
  type FreesailThemeProp,
  type CssVarMap,
  defaultLightTokens,
  defaultDarkTokens,
  resolveTokens,
  tokensToCssVars,
  surfaceThemeToCssVars,
} from './theme-utils.js';

// Shared renderer-context value shape
export type { FreesailContextValue } from './context-types.js';

// The spatial part of the protocol (wire format): the engine is @freesail/xr.
export * from './spatial-protocol.js';
