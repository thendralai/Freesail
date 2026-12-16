// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Surface ids are unique only within a session: two sessions with a surface of
 * the same name each keep their own, with its own catalog, and neither is
 * touched by what happens to the other's.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { SurfaceId, UpstreamMessage } from '@freesail/core';
import { SessionManager } from './session.js';
import { createMCPServer } from './mcp.js';
import { createExpressServer } from './express.js';
import type { GatewayIdentity } from './identity.js';
import type { Catalog } from './converter.js';

const MAIN = 'main' as SurfaceId;

/** A catalog with one component, so that a component of one is unknown in the other. */
const catalogWith = (name: string) => ({
  catalogId: `https://example.com/catalogs/${name}.json`,
  title: name,
  components: { [name]: { type: 'object', properties: { component: { const: name } }, required: ['component'] } },
}) as unknown as Catalog;
const APPLE = catalogWith('Apple');
const BANANA = catalogWith('Banana');

const press = (surfaceId: string) => ({
  version: 'v0.9',
  action: { name: 'press', surfaceId, sourceComponentId: 'b', timestamp: '2026-12-15T09:00:00Z', context: {} },
}) as unknown as UpstreamMessage;

let sessions: SessionManager;
let client: Client;
let server: Server | null = null;

beforeEach(async () => {
  sessions = new SessionManager();
  for (const [id, catalog] of [['a', APPLE], ['b', BANANA]] as const) {
    sessions.createSession(id, { write: () => {}, end: () => {} }, { catalogs: [catalog.catalogId] });
    sessions.registerCatalogs(id, [catalog]);
    sessions.dequeueActions(id);
  }
  const { server: mcp } = createMCPServer({ sessionManager: sessions });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverSide);
  client = new Client({ name: 'test-agent', version: '0.0.0' });
  await client.connect(clientSide);
});

afterEach(async () => {
  await client.close();
  server?.close();
  server = null;
  sessions.dispose();
});

const tool = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })).isError !== true;
const create = (sessionId: string, catalog: Catalog) => tool('create_surface', { sessionId, surfaceId: 'main', catalogId: catalog.catalogId });
const draw = (sessionId: string, component: string) => tool('update_components', { sessionId, surfaceId: 'main', components: [{ id: 'root', component }] });

describe('two sessions with a surface of the same name', () => {
  beforeEach(async () => {
    expect(await create('a', APPLE)).toBe(true);
    expect(await create('b', BANANA)).toBe(true);
  });

  it('checks each against its own catalog', async () => {
    expect(await draw('a', 'Apple')).toBe(true);
    expect(await draw('a', 'Banana')).toBe(false);
    expect(await draw('b', 'Banana')).toBe(true);
    expect(await draw('b', 'Apple')).toBe(false);
  });

  it('keeps one whole when the other\'s session ends', async () => {
    sessions.removeSession('a');
    expect(await draw('b', 'Banana')).toBe(true);
  });

  it('deletes only the one named, and its actions with it', async () => {
    sessions.enqueueAction('b', press('main'));
    expect(await tool('delete_surface', { sessionId: 'a', surfaceId: 'main' })).toBe(true);
    expect(sessions.getSession('a')!.surfaces.has(MAIN)).toBe(false);
    expect(sessions.getSession('b')!.surfaces.has(MAIN)).toBe(true);
    expect(sessions.dequeueActions('b')).toHaveLength(1);
    expect(await draw('b', 'Banana')).toBe(true);
  });

  it('lists each with its own catalog', () => {
    const catalogs = Object.fromEntries(sessions.getSessionSummaries().map((s) => [s.id, s.surfaces[0]!.surfaceCatalog]));
    expect(catalogs).toEqual({ a: APPLE.catalogId, b: BANANA.catalogId });
  });
});

describe('a surface the client brings back', () => {
  it('names its catalog for its own session only', () => {
    for (const [id, catalog] of [['a', APPLE], ['b', BANANA]] as const) {
      sessions.addSurface(id, MAIN);
      sessions.rememberCatalog(id, MAIN, catalog.catalogId);
    }
    expect(sessions.getCatalogForSurface('a', 'main')?.title).toBe('Apple');
    expect(sessions.getCatalogForSurface('b', 'main')?.title).toBe('Banana');
  });
});

describe('a message that names no session', () => {
  async function post(path: string, body: unknown, headers: Record<string, string> = {}, identity: GatewayIdentity | null = null) {
    server = createExpressServer({ sessionManager: sessions, identity }).listen(0, '127.0.0.1');
    await new Promise((r) => server!.once('listening', r));
    return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'freesail-gateway-token=t; who=us_b', ...headers },
      body: JSON.stringify(body),
    });
  }
  const queued = () => [sessions.getActionCount('a'), sessions.getActionCount('b')];

  it('goes to the only session that has its surface', async () => {
    sessions.addSurface('b', MAIN);
    expect((await post('/message', press('main'))).status).toBe(200);
    expect(queued()).toEqual([0, 1]);
  });

  it('is refused when several have it, and delivered when it names one', async () => {
    sessions.addSurface('a', MAIN);
    sessions.addSurface('b', MAIN);
    expect((await post('/message', press('main'))).status).toBe(400);
    expect(queued()).toEqual([0, 0]);
    server!.close();
    expect((await post('/message', press('main'), { 'X-Freesail-Session': 'a' })).status).toBe(200);
    expect(queued()).toEqual([1, 0]);
  });

  it('is refused when the surface is another user\'s', async () => {
    const identity: GatewayIdentity = { whoIs: () => ({ user: 'us_b', org: 'o', sid: 's', threadFor: () => undefined }) };
    sessions.setIdentity('a', { user: 'us_a', org: 'o', sid: 's' });
    sessions.addSurface('a', MAIN);
    expect((await post('/message', press('main'), {}, identity)).status).toBe(403);
    expect(queued()).toEqual([0, 0]);
  });

  it('is not delivered once its surface is deleted', async () => {
    sessions.addSurface('a', MAIN);
    sessions.removeSurface('a', MAIN);
    expect((await post('/message', press('main'))).status).toBe(200);
    expect(queued()).toEqual([0, 0]);
  });

  it('cannot be pushed to a client: there is no /send', async () => {
    sessions.addSurface('a', MAIN);
    expect((await post('/send', { sessionId: 'a', message: { version: 'v0.9', deleteSurface: { surfaceId: 'main' } } })).status).toBe(404);
  });
});
