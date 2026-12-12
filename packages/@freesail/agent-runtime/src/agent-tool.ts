// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A tool in one form for every agent framework
 *
 * The gateway's tools and a skill's tools look the same to an agent: a name,
 * a description, a JSON Schema for the arguments, and a call that returns
 * text. An adapter binds them all for its framework the same way (for
 * LangChain, `jsonSchemaToZod` turns the schema into its form).
 */

import type { FreesailToolProvider, ToolDefinition } from './session-client.js';

export interface AgentTool {
  name: string;
  description: string;
  /** The arguments, as JSON Schema. */
  inputSchema: Record<string, unknown>;
  /** Run it; the text for the model. */
  call(args: Record<string, unknown>): Promise<string>;
}

/** The gateway's tools, each calling the gateway through `client` (a session's, for a session's tools). */
export function gatewayTools(definitions: ToolDefinition[], client: Pick<FreesailToolProvider, 'callTool'>): AgentTool[] {
  return definitions.map((d) => ({
    name: d.name,
    description: d.description || `Freesail tool: ${d.name}`,
    inputSchema: (d.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
    call: (args) => client.callTool(d.name, args),
  }));
}
