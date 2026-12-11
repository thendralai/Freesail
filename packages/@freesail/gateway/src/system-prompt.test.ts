// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * The system prompt by kind of client: the base and the part for the
 * session's renderer, or every part when the gateway can't tell.
 */
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { SessionManager } from './session.js';
import { createMCPServer } from './mcp.js';
import { composeSystemPrompt, loadSystemPrompt } from './system-prompt.js';

const here = dirname(fileURLToPath(import.meta.url));
const shipped = loadSystemPrompt(here);
const PAGE = 'There is no room: never say a surface is on or beside anything';
const HEADSET = 'Pass `spatial: { anchor }` to `create_surface`';

describe('composeSystemPrompt', () => {
  it('gives the base and the part for the client\'s kind, headed for it', () => {
    const page = composeSystemPrompt(shipped, 'page');
    expect(page).toContain('## This client: a page in a browser');
    expect(page).toContain(PAGE);
    expect(page).toContain('### Responsive layout');
    expect(page).not.toContain(HEADSET);
    const headset = composeSystemPrompt(shipped, 'spatial');
    expect(headset).toContain('## This client: a headset');
    expect(headset).toContain(HEADSET);
    expect(headset).not.toContain(PAGE);
    expect(headset).not.toContain('flexBasis');
  });

  it('gives every part, each headed by when it applies, when the kind is unknown or not given', () => {
    for (const kind of [undefined, 'voice']) {
      const all = composeSystemPrompt(shipped, kind);
      expect(all).toContain('## If the client is a page in a browser');
      expect(all).toContain('## If the client is a headset');
      expect(all).toContain(PAGE);
      expect(all).toContain(HEADSET);
      expect(all).not.toContain('## This client');
    }
  });

  it('lets an app add a kind or replace the base', () => {
    const parts = loadSystemPrompt(here, { base: 'Base.', kinds: { voice: { title: 'a voice-only device', text: 'Speak briefly.' } } });
    expect(composeSystemPrompt(parts, 'voice')).toBe('Base.\n\n## This client: a voice-only device\nSpeak briefly.\n');
    expect(composeSystemPrompt(parts, 'page')).toContain(PAGE);
  });
});

describe('a2ui_system by session', () => {
  let client: Client;
  afterEach(async () => { await client?.close(); });

  async function connect(sessions: SessionManager) {
    const { server } = createMCPServer({ sessionManager: sessions });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    client = new Client({ name: 'test-agent', version: '1.0.0' });
    await client.connect(clientSide);
  }
  const prompt = async (args?: Record<string, string>) => {
    const r = await client.getPrompt({ name: 'a2ui_system', ...(args ? { arguments: args } : {}) });
    return (r.messages[0]!.content as { text: string }).text;
  };

  it('gives each session the prompt for the renderer its client declared', async () => {
    const sessions = new SessionManager();
    const sink = { write: () => {}, end: () => {} };
    sessions.createSession('page', sink, { catalogs: [], renderer: { name: 'react', kind: 'page' } });
    sessions.createSession('headset', sink, { catalogs: [], renderer: { name: 'iwsdk', kind: 'spatial' } });
    sessions.createSession('older', sink, { catalogs: [] });
    await connect(sessions);
    expect(sessions.rendererOf('headset')).toEqual({ name: 'iwsdk', kind: 'spatial' });
    expect(await prompt({ sessionId: 'page' })).toContain('## This client: a page in a browser');
    expect(await prompt({ sessionId: 'headset' })).toContain('## This client: a headset');
    // A client that declared no renderer, or no session given: every part, as before.
    expect(await prompt({ sessionId: 'older' })).toContain('## If the client is a headset');
    expect(await prompt()).toContain('## If the client is a page in a browser');
  });
});
