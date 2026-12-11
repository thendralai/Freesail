// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * get_spatial_model and get_photo: the agent reads a snapshot of the user's
 * surroundings, or a photo, from a headset client. The gateway asks the
 * client, passes the answer through (a photo as image content), and keeps nothing.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { DownstreamMessage } from '@freesail/core';
import { SessionManager } from './session.js';
import { createMCPServer } from './mcp.js';

let sessions: SessionManager;
let client: Client;
let written: string[];

function requests(): Array<{ requestId: string; include?: string[]; focus?: string }> {
  return written
    .filter((w) => w.startsWith('data: '))
    .map((w) => JSON.parse(w.slice('data: '.length).trim()) as DownstreamMessage)
    .filter((m): m is Extract<DownstreamMessage, { getSpatialModel: unknown }> => 'getSpatialModel' in m)
    .map((m) => m.getSpatialModel);
}

/** Wait until the gateway has asked the client, then answer as the headset would. */
async function answer(response: Parameters<SessionManager['resolveSpatialModelRequest']>[2]) {
  for (let i = 0; i < 50 && requests().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
  const { requestId } = requests().at(-1)!;
  expect(sessions.resolveSpatialModelRequest('s1', requestId, response)).toBe(true);
}

beforeEach(async () => {
  sessions = new SessionManager();
  written = [];
  sessions.createSession('s1', { write: (d) => { written.push(d); }, end: () => {} }, { catalogs: [], spatialModel: true });
  sessions.createSession('flat', { write: () => {}, end: () => {} }, { catalogs: [] });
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

describe('get_spatial_model', () => {
  const MODEL = { allowed: { room: true, view: true }, withheld: [], room: { surfaces: [{ id: 'table-1', kind: 'table', distance: 0.9 }] } };

  it('asks the headset for the senses wanted and returns its snapshot', async () => {
    const call = client.callTool({ name: 'get_spatial_model', arguments: { sessionId: 's1', include: ['room'] } });
    await answer({ model: MODEL });
    const res = await call;
    expect(requests()[0]!.include).toEqual(['room']);
    const content = res.content as Array<{ type: string; text?: string }>;
    expect(JSON.parse(content[0]!.text!)).toEqual({ success: true, model: MODEL });
  });

  it('never asks for a photo: not by default, and "view" is refused', async () => {
    const call = client.callTool({ name: 'get_spatial_model', arguments: { sessionId: 's1' } });
    await answer({ model: MODEL, image: { mimeType: 'image/jpeg', data: 'AAAA' } });
    const res = await call;
    expect(requests()[0]!.include).toEqual(['room', 'position', 'gaze']);
    expect((res.content as unknown[]).length).toBe(1);
    const refused = await client.callTool({ name: 'get_spatial_model', arguments: { sessionId: 's1', include: ['view'] } });
    expect(refused.isError).toBe(true);
  });

  it('refuses clients that are not headsets, without asking them', async () => {
    const res = await client.callTool({ name: 'get_spatial_model', arguments: { sessionId: 'flat' } });
    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0]!.text).toMatch(/no spatial model/);
  });

  it('passes the client\'s refusal back as an error', async () => {
    const call = client.callTool({ name: 'get_spatial_model', arguments: { sessionId: 's1' } });
    await answer({ error: 'Not in XR yet' });
    const res = await call;
    expect(res.isError).toBe(true);
    expect((res.content as Array<{ text: string }>)[0]!.text).toMatch(/Not in XR yet/);
  });

  it('keeps nothing of the snapshot in the session', async () => {
    const call = client.callTool({ name: 'get_spatial_model', arguments: { sessionId: 's1' } });
    await answer({ model: MODEL, image: { mimeType: 'image/jpeg', data: 'SECRETPHOTO' } });
    await call;
    const { response: _response, ...state } = sessions.getSession('s1')!;
    const dump = JSON.stringify(state, (_k, v) => (v instanceof Set ? [...v] : v));
    expect(dump).not.toContain('table-1');
    expect(dump).not.toContain('SECRETPHOTO');
  });

  it('ignores an answer from another session', async () => {
    const call = client.callTool({ name: 'get_spatial_model', arguments: { sessionId: 's1' } });
    for (let i = 0; i < 50 && requests().length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(sessions.resolveSpatialModelRequest('flat', requests()[0]!.requestId, { model: MODEL })).toBe(false);
    await answer({ model: MODEL });
    expect((await call).isError).toBeFalsy();
  });
});

describe('get_photo', () => {
  const VIEW = { allowed: { view: true }, withheld: [], view: { attached: true, focus: 'point-1', secondsAgo: 3 } };

  it('asks for the photo of a picked point, and returns it as image content with what it is', async () => {
    const call = client.callTool({ name: 'get_photo', arguments: { sessionId: 's1', of: 'point-1', reason: 'they asked what this is' } });
    await answer({ model: VIEW, image: { mimeType: 'image/jpeg', data: 'BBBB' } });
    const res = await call;
    expect(requests()[0]).toMatchObject({ include: ['view'], focus: 'point-1' });
    const content = res.content as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
    expect(JSON.parse(content[0]!.text!)).toEqual({ success: true, photo: VIEW.view });
    expect(content[1]).toEqual({ type: 'image', data: 'BBBB', mimeType: 'image/jpeg' });
  });

  it('without "of", asks for a photo of where the user looks; a reason is required', async () => {
    const call = client.callTool({ name: 'get_photo', arguments: { sessionId: 's1', reason: 'they asked what I see' } });
    await answer({ model: { allowed: { view: false }, withheld: ['view'], view: { attached: false, unavailable: 'not allowed' } } });
    const res = await call;
    expect(requests()[0]!.focus).toBeUndefined();
    expect(JSON.parse((res.content as Array<{ text: string }>)[0]!.text).photo).toEqual({ attached: false, unavailable: 'not allowed' });
    const noReason = await client.callTool({ name: 'get_photo', arguments: { sessionId: 's1' } });
    expect(noReason.isError).toBe(true);
  });

  it('refuses clients that are not headsets, without asking them', async () => {
    const res = await client.callTool({ name: 'get_photo', arguments: { sessionId: 'flat', reason: 'test' } });
    expect(res.isError).toBe(true);
    expect(requests()).toEqual([]);
  });
});
