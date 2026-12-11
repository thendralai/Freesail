// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * update_surface with `hidden`: the agent puts a surface away, or brings it
 * back, when the user asks. Only clients that can (headsets) get the message;
 * the gateway passes it on and keeps nothing.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { DownstreamMessage, SurfaceId } from '@freesail/core';
import { SessionManager } from './session.js';
import { createMCPServer } from './mcp.js';

let sessions: SessionManager;
let client: Client;
let written: string[];

function sent(): DownstreamMessage[] {
  return written
    .filter((w) => w.startsWith('data: '))
    .map((w) => JSON.parse(w.slice('data: '.length).trim()) as DownstreamMessage);
}

const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
const errorOf = (res: Awaited<ReturnType<typeof call>>) => JSON.parse((res.content as Array<{ text: string }>)[0]!.text).error as string;

beforeEach(async () => {
  sessions = new SessionManager();
  written = [];
  sessions.createSession('s1', { write: (d) => { written.push(d); }, end: () => {} }, { catalogs: [], hiddenSurfaces: true, spatialModel: true });
  sessions.createSession('flat', { write: () => {}, end: () => {} }, { catalogs: [] });
  sessions.addSurface('s1', 'week' as SurfaceId);
  sessions.addSurface('flat', 'week2' as SurfaceId);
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

const updates = () => sent().filter((m): m is Extract<DownstreamMessage, { updateSurface: unknown }> => 'updateSurface' in m).map((m) => m.updateSurface);

describe('update_surface: hidden', () => {
  it('passes updateSurface on to a headset, and keeps the surface registered', async () => {
    expect((await call('update_surface', { sessionId: 's1', surfaceId: 'week', hidden: true })).isError).toBeFalsy();
    expect((await call('update_surface', { sessionId: 's1', surfaceId: 'week', hidden: false })).isError).toBeFalsy();
    expect(updates()).toEqual([{ surfaceId: 'week', hidden: true }, { surfaceId: 'week', hidden: false }]);
    expect(sessions.validateSurfaceForSession('s1', 'week')).toBeNull();
  });

  it('passes primary on to a headset, and refuses it for other clients', async () => {
    expect((await call('update_surface', { sessionId: 's1', surfaceId: 'week', primary: true })).isError).toBeFalsy();
    expect(updates()).toEqual([{ surfaceId: 'week', primary: true }]);
    const flat = await call('update_surface', { sessionId: 'flat', surfaceId: 'week2', primary: true });
    expect(flat.isError).toBe(true);
    expect(errorOf(flat)).toMatch(/no primary surfaces/);
  });

  it('passes anchor and orientation on to a headset (a move), checks them, and refuses them for other clients', async () => {
    expect((await call('update_surface', { sessionId: 's1', surfaceId: 'week', anchor: 'window-1' })).isError).toBeFalsy();
    expect((await call('update_surface', { sessionId: 's1', surfaceId: 'week', anchor: { beside: 'cards' }, orientation: 'vertical' })).isError).toBeFalsy();
    expect(updates()).toEqual([{ surfaceId: 'week', anchor: 'window-1' }, { surfaceId: 'week', anchor: { beside: 'cards' }, orientation: 'vertical' }]);
    const bad = await call('update_surface', { sessionId: 's1', surfaceId: 'week', anchor: '' });
    expect(bad.isError).toBe(true);
    const flat = await call('update_surface', { sessionId: 'flat', surfaceId: 'week2', anchor: 'table' });
    expect(flat.isError).toBe(true);
    expect(errorOf(flat)).toMatch(/no anchors/);
    expect(updates()).toHaveLength(2);
  });

  it('refuses clients that cannot put surfaces away, surfaces that are not there or not the agent\'s, and an empty update', async () => {
    const flat = await call('update_surface', { sessionId: 'flat', surfaceId: 'week2', hidden: true });
    expect(flat.isError).toBe(true);
    expect(errorOf(flat)).toMatch(/cannot put surfaces away/);
    const missing = await call('update_surface', { sessionId: 's1', surfaceId: 'nope', hidden: false });
    expect(missing.isError).toBe(true);
    expect(errorOf(missing)).toMatch(/does not exist/);
    const own = await call('update_surface', { sessionId: 's1', surfaceId: '__assistant', hidden: true });
    expect(own.isError).toBe(true);
    const empty = await call('update_surface', { sessionId: 's1', surfaceId: 'week' });
    expect(empty.isError).toBe(true);
    expect(errorOf(empty)).toMatch(/Nothing to update/);
    expect(updates()).toEqual([]);
  });
});
