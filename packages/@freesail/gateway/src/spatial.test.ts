// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Freesail XR gateway contract:
 * - the `spatial` block on create_surface is schema-checked and passed downstream unchanged;
 * - the `environment` block on upstream actions is passed to the agent untouched
 *   and never stored in the session.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { A2UI_VERSION, type DownstreamMessage } from '@freesail/core';
import type { Environment } from '@freesail/xr';
import { SessionManager } from './session.js';
import { createMCPServer } from './mcp.js';
import { createExpressServer } from './express.js';
import type { Catalog } from './converter.js';

const CATALOG: Catalog = {
  catalogId: 'freesail.ai/spatial-v1',
  title: 'Spatial',
  components: { Note: { properties: { text: { type: 'string' } } } },
};

const ENVIRONMENT: Environment = {
  device: { profile: 'quest-3s', input: ['hands', 'controllers'], voice: true },
  anchorTargets: [{ id: 'user' }, { id: 'hand' }, { id: 'table-1', kind: 'table' }, { id: 'wall-1', kind: 'wall' }],
  selected: 'card_boiler',
};

let sessions: SessionManager;
let client: Client;
let written: string[];

function downstream(): DownstreamMessage[] {
  return written
    .filter((w) => w.startsWith('data: '))
    .map((w) => JSON.parse(w.slice('data: '.length).trim()) as DownstreamMessage);
}

async function callTool(name: string, args: Record<string, unknown>) {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as Array<{ type: string; text: string }>)[0]!.text;
  return { isError: res.isError === true, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })() };
}

beforeEach(async () => {
  sessions = new SessionManager();
  written = [];
  sessions.createSession('s1', { write: (d) => { written.push(d); }, end: () => {} });
  sessions.registerCatalogs('s1', [CATALOG]);
  sessions.dequeueActions('s1'); // drop __session_connected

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

// ---------------------------------------------------------------------------
// spatial on create_surface
// ---------------------------------------------------------------------------

describe('create_surface spatial block', () => {
  it('passes anchor, primary and orientation downstream unchanged', async () => {
    const r = await callTool('create_surface', {
      surfaceId: 'cards', catalogId: CATALOG.catalogId, sessionId: 's1',
      spatial: { anchor: 'table', primary: true, orientation: 'vertical' },
    });
    expect(r.isError).toBe(false);
    const msg = downstream().find((m) => 'createSurface' in m);
    expect(msg).toEqual({
      version: A2UI_VERSION,
      createSurface: { surfaceId: 'cards', catalogId: CATALOG.catalogId, sendDataModel: false, spatial: { anchor: 'table', primary: true, orientation: 'vertical' } },
    });
  });

  it('passes a beside anchor through', async () => {
    await callTool('create_surface', {
      surfaceId: 'waiting', catalogId: CATALOG.catalogId, sessionId: 's1',
      spatial: { anchor: { beside: 'cards' } },
    });
    const msg = downstream().find((m) => 'createSurface' in m) as Extract<DownstreamMessage, { createSurface: unknown }>;
    expect(msg.createSurface.spatial).toEqual({ anchor: { beside: 'cards' } });
  });

  it('omits spatial for 2D surfaces', async () => {
    await callTool('create_surface', { surfaceId: 'main', catalogId: CATALOG.catalogId, sessionId: 's1' });
    const msg = downstream().find((m) => 'createSurface' in m) as Extract<DownstreamMessage, { createSurface: unknown }>;
    expect('spatial' in msg.createSurface).toBe(false);
  });

  it('treats null optional fields as absent', async () => {
    const r = await callTool('create_surface', {
      surfaceId: 'cards', catalogId: CATALOG.catalogId, sessionId: 's1',
      spatial: { anchor: 'wall', primary: null, orientation: null },
    });
    expect(r.isError).toBe(false);
    const msg = downstream().find((m) => 'createSurface' in m) as Extract<DownstreamMessage, { createSurface: unknown }>;
    expect(msg.createSurface.spatial).toEqual({ anchor: 'wall' });
  });

  it('rejects positions and sends nothing downstream', async () => {
    const r = await callTool('create_surface', {
      surfaceId: 'cards', catalogId: CATALOG.catalogId, sessionId: 's1',
      spatial: { anchor: 'table', position: [0, 1, -1] },
    });
    expect(r.isError).toBe(true);
    expect(r.json.error).toMatch(/position/);
    expect(downstream()).toEqual([]);
  });

  it('refuses the old role and an unknown orientation', async () => {
    const r = await callTool('create_surface', {
      surfaceId: 'cards', catalogId: CATALOG.catalogId, sessionId: 's1',
      spatial: { role: 'primary' },
    });
    expect(r.isError).toBe(true);
    expect(r.json.error).toMatch(/"primary": true/);
    const sideways = await callTool('create_surface', {
      surfaceId: 'cards', catalogId: CATALOG.catalogId, sessionId: 's1',
      spatial: { orientation: 'sideways' },
    });
    expect(sideways.isError).toBe(true);
    expect(downstream()).toEqual([]);
  });

  it('stores no spatial data in the session', async () => {
    await callTool('create_surface', {
      surfaceId: 'cards', catalogId: CATALOG.catalogId, sessionId: 's1',
      spatial: { anchor: 'table-1' },
    });
    const session = sessions.getSession('s1')!;
    const { response: _response, ...state } = session;
    const dump = JSON.stringify(state, (_k, v) => (v instanceof Set ? [...v] : v));
    expect(dump).not.toContain('table-1');
    expect(dump).not.toContain('anchor');
  });
});

// ---------------------------------------------------------------------------
// environment on upstream actions
// ---------------------------------------------------------------------------

describe('environment on upstream actions', () => {
  let http: Server;
  let base: string;

  beforeEach(async () => {
    const app = createExpressServer({ sessionManager: sessions });
    http = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => http.close(() => resolve()));
  });

  async function postAction(extra: Record<string, unknown>) {
    const body = {
      version: A2UI_VERSION,
      action: {
        name: 'cardDropped',
        surfaceId: 'cards',
        sourceComponentId: 'card_boiler',
        timestamp: new Date().toISOString(),
        context: { slot: 'day_thu' },
        ...extra,
      },
    };
    const res = await fetch(`${base}/message`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: 'freesail-gateway-token=test',
        'X-Freesail-Session': 's1',
        'X-A2UI-Capabilities': JSON.stringify({ catalogs: [CATALOG.catalogId] }),
      },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(200);
  }

  it('reaches the agent untouched', async () => {
    await postAction({ environment: ENVIRONMENT });
    const r = await callTool('get_pending_actions', { sessionId: 's1' });
    const actions = JSON.parse(r.text).filter((a: { action?: { name: string } }) => a.action?.name === 'cardDropped');
    expect(actions).toHaveLength(1);
    expect(actions[0].action.environment).toEqual(ENVIRONMENT);
    expect(actions[0].action.context).toEqual({ slot: 'day_thu' });
  });

  it('is never stored in the session', async () => {
    await postAction({ environment: ENVIRONMENT });
    await callTool('get_pending_actions', { sessionId: 's1' });

    const session = sessions.getSession('s1')!;
    const { response: _response, ...state } = session;
    const dump = JSON.stringify(state, (_k, v) => (v instanceof Set ? [...v] : v));
    expect(dump).not.toContain('anchorTargets');
    expect(dump).not.toContain('quest-3s');
    expect(dump).not.toContain('table-1');
    // The only thing kept from the request is the declared catalogs.
    expect(session.capabilities).toEqual({ catalogs: [CATALOG.catalogId] });

    const summaries = JSON.stringify(sessions.getSessionSummaries());
    expect(summaries).not.toContain('anchorTargets');
    expect(sessions.dequeueActions('s1')).toEqual([]);

    const listed = await callTool('list_sessions', {});
    expect(listed.text).not.toContain('anchorTargets');
  });

  it('a later action carries its own environment, not a cached one', async () => {
    await postAction({ environment: ENVIRONMENT });
    await callTool('get_pending_actions', { sessionId: 's1' });
    await postAction({});
    const actions = JSON.parse((await callTool('get_pending_actions', { sessionId: 's1' })).text)
      .filter((a: { action?: { name: string } }) => a.action?.name === 'cardDropped');
    expect(actions).toHaveLength(1);
    expect(actions[0].action.environment).toBeUndefined();
  });
});
