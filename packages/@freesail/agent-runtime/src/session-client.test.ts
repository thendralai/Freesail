// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { FreesailSessionClientImpl } from './session-client.js';

const photo = 'A'.repeat(200_000);
const client = {
  callTool: async () => ({
    content: [
      { type: 'text', text: '{"success":true}' },
      { type: 'image', data: photo, mimeType: 'image/jpeg' },
    ],
  }),
} as unknown as Client;

describe('tool results with images', () => {
  it('keeps image data out of the text a model reads', async () => {
    const text = await new FreesailSessionClientImpl('s1', client).callTool('get_spatial_model', {});
    expect(text).toBe('{"success":true}\n[image: image/jpeg]');
  });

  it('returns the images separately', async () => {
    const { text, images } = await new FreesailSessionClientImpl('s1', client).callToolWithMedia('get_spatial_model', {});
    expect(text).not.toContain(photo);
    expect(images).toEqual([{ mimeType: 'image/jpeg', data: photo }]);
  });
});

/** A gateway that records the calls and answers each tool as told. */
function gateway(answer: (name: string, args: Record<string, unknown>) => { text: string; isError?: boolean }) {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const client = {
    callTool: async (req: { name: string; arguments: Record<string, unknown> }) => {
      calls.push(req);
      const { text, isError } = answer(req.name, req.arguments);
      return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
    },
  } as unknown as Client;
  return { calls, session: new FreesailSessionClientImpl('s1', client) };
}

describe('updateSurface', () => {
  it('sends only the settings given, for this session', async () => {
    const { calls, session } = gateway(() => ({ text: '{"success":true}' }));
    await session.updateSurface('week', { hidden: true });
    expect(calls).toEqual([{ name: 'update_surface', arguments: { surfaceId: 'week', sessionId: 's1', hidden: true } }]);
  });

  it('throws with the gateway\'s reason when it refuses', async () => {
    const { session } = gateway(() => ({ text: '{"success":false,"error":"This client cannot put surfaces away"}', isError: true }));
    await expect(session.updateSurface('week', { hidden: true })).rejects.toThrow('This client cannot put surfaces away');
  });
});

describe('invokeCatalogFunction', () => {
  it('sends the call and its arguments, and gives back the value', async () => {
    const { calls, session } = gateway(() => ({ text: '{"success":true,"value":{"to":{"index":2}}}' }));
    expect(await session.invokeCatalogFunction('week', 'moveComponent', { item: '/mon/0', to: 'tue' })).toEqual({ ok: true, value: { to: { index: 2 } } });
    expect(calls[0]).toEqual({ name: 'invoke_catalog_function', arguments: { surfaceId: 'week', sessionId: 's1', call: 'moveComponent', args: { item: '/mon/0', to: 'tue' } } });
  });

  it('gives the client\'s or the gateway\'s reason when it could not run', async () => {
    const { session } = gateway(() => ({ text: '{"success":false,"error":"not-accepted"}', isError: true }));
    expect(await session.invokeCatalogFunction('week', 'moveComponent', { item: '/mon/0', to: 'tue' })).toEqual({ ok: false, error: 'not-accepted' });
  });

  it('leaves out args when there are none, and a null value stays null', async () => {
    const { calls, session } = gateway(() => ({ text: '{"success":true}' }));
    expect(await session.invokeCatalogFunction('week', 'refresh')).toEqual({ ok: true, value: null });
    expect(calls[0]!.arguments).toEqual({ surfaceId: 'week', sessionId: 's1', call: 'refresh' });
  });
});

describe('the system prompt', () => {
  it('asks for the prompt of this session, keeps it, and asks again once the client\'s capabilities changed', async () => {
    const asked: unknown[] = [];
    const client = {
      getPrompt: async (req: unknown) => {
        asked.push(req);
        return { messages: [{ role: 'assistant', content: { type: 'text', text: `prompt ${asked.length}` } }] };
      },
    } as unknown as Client;
    const session = new FreesailSessionClientImpl('s1', client);
    expect(await session.getSystemPrompt()).toBe('prompt 1');
    expect(await session.getSystemPrompt()).toBe('prompt 1');
    expect(asked).toEqual([{ name: 'a2ui_system', arguments: { sessionId: 's1' } }]);
    session.refreshSystemPrompt();
    expect(await session.getSystemPrompt()).toBe('prompt 2');
  });
});
