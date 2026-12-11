// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The gateway's tools as LangChain tools
 *
 * Each tool the gateway offers (create_surface, update_components and the
 * rest) becomes a LangChain tool bound to one session: calling it calls the
 * gateway through that session's own MCP client.
 */

import { tool, type DynamicStructuredTool } from '@langchain/core/tools';
import { jsonSchemaToZod, type FreesailSessionClient, type ToolDefinition } from '@freesail/agent-runtime';

export function sessionTools(definitions: ToolDefinition[], session: FreesailSessionClient): DynamicStructuredTool[] {
  return definitions.map((definition) =>
    tool(async (args: Record<string, unknown>) => session.callTool(definition.name, args), {
      name: definition.name,
      description: definition.description || `Freesail tool: ${definition.name}`,
      schema: jsonSchemaToZod(definition.inputSchema as Record<string, unknown>),
    }) as unknown as DynamicStructuredTool,
  );
}
