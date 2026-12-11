// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * invoke_catalog_function: the agent runs a catalog function that stands on
 * its own (allowedCallers rendererOrAgent), on a surface. The gateway checks it against
 * the catalog's schema, asks the client, and passes the answer back.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { DownstreamMessage, SurfaceId } from '@freesail/core';
import { SessionManager } from './session.js';
import { createMCPServer } from './mcp.js';
import { generateCatalogIndex, type Catalog } from './converter.js';

const CATALOG = {
  catalogId: 'https://example.com/catalogs/board-v1.json',
  title: 'Board',
  components: {
    Text: { type: 'object', properties: { component: { const: 'Text' }, text: { type: 'string' } }, required: ['component'] },
  },
  functions: {
    moveComponent: {
      type: 'object',
      allowedCallers: 'rendererOrAgent',
      description: 'Move a component into a slot.',
      properties: {
        call: { const: 'moveComponent' },
        args: { type: 'object', properties: { component: { type: 'string' }, to: { type: 'string' } }, required: ['to'], additionalProperties: false },
        returnType: { const: 'object' },
      },
      required: ['call', 'args'],
    },
    hide: {
      type: 'object',
      description: 'Hide a component.',
      properties: { call: { const: 'hide' }, args: { type: 'object', properties: { componentId: { type: 'string' } } } },
      required: ['call', 'args'],
    },
  },
} as unknown as Catalog;

let sessions: SessionManager;
let client: Client;
let written: string[];

function invocations(): Array<{ requestId: string; surfaceId: string; call: string; args?: Record<string, unknown> }> {
  return written
    .filter((w) => w.startsWith('data: '))
    .map((w) => JSON.parse(w.slice('data: '.length).trim()) as DownstreamMessage)
    .filter((m): m is Extract<DownstreamMessage, { invokeFunction: unknown }> => 'invokeFunction' in m)
    .map((m) => m.invokeFunction);
}

const text = (res: unknown) => JSON.parse(((res as { content: Array<{ text: string }> }).content)[0]!.text);

beforeEach(async () => {
  sessions = new SessionManager();
  written = [];
  sessions.createSession('s1', { write: (d) => { written.push(d); }, end: () => {} }, { catalogs: [CATALOG.catalogId] });
  sessions.registerCatalogs('s1', [CATALOG]);
  sessions.addSurface('s1', 'board' as SurfaceId, CATALOG.catalogId);
  const { server } = createMCPServer({ sessionManager: sessions });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: 'test-agent', version: '0.0.0' });
  await client.connect(clientSide);
});

afterEach(async () => {
  await client.close();
  sessions.dispose();
});

describe('invoke_catalog_function', () => {
  it('asks the client to run a function the agent may call and returns its value', async () => {
    const call = client.callTool({ name: 'invoke_catalog_function', arguments: { sessionId: 's1', surfaceId: 'board', call: 'moveComponent', args: { component: 'bike', to: 'tue' } } });
    for (let i = 0; i < 50 && invocations().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    const [asked] = invocations();
    expect(asked).toMatchObject({ surfaceId: 'board', call: 'moveComponent', args: { component: 'bike', to: 'tue' } });
    const move = { from: { surfaceId: 'board', parent: 'table' }, to: { surfaceId: 'board', parent: 'tue', index: 0 } };
    expect(sessions.resolveFunctionRequest('s1', asked!.requestId, { ok: true, value: move })).toBe(true);
    expect(text(await call)).toEqual({ success: true, value: move });
  });

  it('passes the client\'s refusal back as an error code', async () => {
    const call = client.callTool({ name: 'invoke_catalog_function', arguments: { sessionId: 's1', surfaceId: 'board', call: 'moveComponent', args: { to: 'tue' } } });
    for (let i = 0; i < 50 && invocations().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    sessions.resolveFunctionRequest('s1', invocations()[0]!.requestId, { ok: false, error: 'full' });
    const res = await call;
    expect(res.isError).toBe(true);
    expect(text(res)).toEqual({ success: false, error: 'full' });
  });

  it('refuses a function that is part of components, naming the ones that can be called, without asking the client', async () => {
    const res = await client.callTool({ name: 'invoke_catalog_function', arguments: { sessionId: 's1', surfaceId: 'board', call: 'hide', args: { componentId: 'x' } } });
    expect(res.isError).toBe(true);
    expect(text(res).error).toMatch(/Functions you can call: moveComponent/);
    expect(invocations()).toEqual([]);
  });

  it('checks the arguments against the catalog\'s schema', async () => {
    const res = await client.callTool({ name: 'invoke_catalog_function', arguments: { sessionId: 's1', surfaceId: 'board', call: 'moveComponent', args: { component: 'bike' } } });
    expect(res.isError).toBe(true);
    expect(text(res).error).toMatch(/Invalid arguments/);
    expect(invocations()).toEqual([]);
  });

  it('refuses a surface the session does not have', async () => {
    const res = await client.callTool({ name: 'invoke_catalog_function', arguments: { sessionId: 's1', surfaceId: 'nowhere', call: 'moveComponent', args: { to: 'tue' } } });
    expect(res.isError).toBe(true);
    expect(invocations()).toEqual([]);
  });

  it('tells the agent which functions stand on their own', () => {
    const index = generateCatalogIndex(CATALOG);
    expect(index).toMatch(/\*\*moveComponent\*\*.*invoke_catalog_function/);
    expect(index).not.toMatch(/\*\*hide\*\*.*invoke_catalog_function/);
  });
});
