// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail MCP Server - Public API
 */

// Converter
export type {
  CatalogProperty,
  CatalogComponent,
  Catalog,
  MCPTool,
} from './converter.js';
export {
  catalogToMCPTools,
  generateCatalogPrompt,
  validateComponent,
  parseCatalog,
  catalogSchema,
} from './converter.js';

// Session Manager
export type {
  ClientSession,
  AgentBinding,
  SessionManagerOptions,
  SessionManagerEvents,
} from './session.js';
export { SessionManager, createSessionManager } from './session.js';

// MCP Server
export type { MCPServerOptions } from './mcp.js';
export { composeSystemPrompt, loadSystemPrompt, type SystemPromptOptions, type SystemPromptParts } from './system-prompt.js';
export { createMCPServer, runMCPServer, timersFor } from './mcp.js';

// Timers: the agent's own, queued as __timer when they come
export {
  TimerScheduler,
  memoryTimerStore,
  localTime,
  describeTime,
  TIMER_LIMITS,
  type Timer,
  type TimerStatus,
  type TimerOwner,
  type TimerStore,
  type TimerView,
  type SetTimerResult,
} from './timers.js';

// Express Server
export type { ExpressServerOptions } from './express.js';
export type { GatewayIdentity, RequestUser, ThreadGrants, ThreadGrantClaims } from './identity.js';
export { createExpressServer, startExpressServer } from './express.js';

// Gateway CLI entry point — used by `freesail run gateway`
export { run as startGateway, type GatewayHooks } from './cli.js';
