// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail React - Public API
 */

// Provider
export { FreesailProvider, type FreesailProviderProps, type SurfaceInterceptorResult } from './FreesailProvider.js';

// Surface Component
export { FreesailSurface, type FreesailSurfaceProps } from './FreesailSurface.js';

// Context
export { FreesailContext, useFreesailContext, type FreesailContextValue } from './context.js';

// Hooks
export {
  useSurface,
  useSurfaceData,
  useAction,
  useConnectionStatus,
  useSurfaces,
  useVisibleSurfaces,
  useSessionId,
  useShelf,
  useThreadTab,
  type ShelfState,
} from './hooks.js';

// Windows, the Minimized tray and the recycle bin
export {
  SurfaceWindow,
  FreesailMinimized,
  FreesailRecycleBin,
  FreesailThreadElsewhere,
  type FreesailMinimizedProps,
  type FreesailRecycleBinProps,
  type FreesailThreadElsewhereProps,
} from './shelf.js';

// Registry
export {
  registry,
  withCatalog,
  registerCatalog,
  ComponentMeta,
  type FreesailComponent,
  type FreesailComponentProps,
} from './registry.js';

// Types
export {
  type CatalogDefinition,
  type FunctionImplementation,
  type FreesailSideEffect,
  isFreesailSideEffect,
  setComponentState,
  dispatchAction,
  moveRequest,
} from './types.js';

// Re-export core types for convenience
export type {
  SurfaceId,
  ComponentId,
  CatalogId,
  A2UIComponent,
  Surface,
  SurfaceManager,
  SurfaceShelf,
  ShelfItem,
} from '@freesail/core';

// Theme
export * from './theme.js';
