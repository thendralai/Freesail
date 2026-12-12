// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The gateway's tools as LangChain tools
 *
 * The runtime gives the gateway's tools (create_surface, update_components
 * and the rest) in its neutral form, each bound to one session
 * (`gatewayTools`); here each becomes a LangChain tool, its JSON Schema as zod.
 */

import { tool, type DynamicStructuredTool } from '@langchain/core/tools';
import { gatewayTools, jsonSchemaToZod, type FreesailSessionClient, type ToolDefinition } from '@freesail/agent-runtime';

export function sessionTools(definitions: ToolDefinition[], session: FreesailSessionClient): DynamicStructuredTool[] {
  return gatewayTools(definitions, session).map((t) =>
    tool(async (args: Record<string, unknown>) => t.call(args), {
      name: t.name,
      description: t.description,
      schema: jsonSchemaToZod(t.inputSchema),
    }) as unknown as DynamicStructuredTool,
  );
}
