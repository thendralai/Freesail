// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { ChatMirror } from './chat-mirror.js';

/** The `__chat` data model as the client holds it after the writes. */
function client(options: { missing?: boolean } = {}) {
  const model: Record<string, unknown> = {};
  const session = {
    updateDataModel: async (surfaceId: string, path?: string, value?: unknown) => {
      if (options.missing) throw new Error(`Surface ${surfaceId} not found`);
      if (path === '/stream/token') (model['stream'] as Record<string, unknown>)['token'] = value;
      else model[path!.slice(1)] = value;
    },
  };
  return { model, session };
}

const now = () => new Date('2026-11-29T10:00:00Z');

describe('ChatMirror', () => {
  it('shows the user\'s words and the reply as it streams, then keeps the reply', async () => {
    const { model, session } = client();
    const chat = new ChatMirror(session, { now });
    await chat.start('Plan my week');
    expect(model).toEqual({
      messages: [{ role: 'user', content: 'Plan my week', timestamp: '2026-11-29T10:00:00.000Z' }],
      isTyping: true,
      stream: { token: '', active: true },
    });
    await chat.token('Sure');
    expect(model['stream']).toEqual({ token: 'Sure', active: true });
    await chat.finish('Sure, here it is.');
    expect(model).toEqual({
      messages: [
        { role: 'user', content: 'Plan my week', timestamp: '2026-11-29T10:00:00.000Z' },
        { role: 'assistant', content: 'Sure, here it is.', timestamp: '2026-11-29T10:00:00.000Z' },
      ],
      isTyping: false,
      stream: { token: '', active: false },
    });
  });

  it('starts a turn the user did not start without a message of theirs, and keeps no empty reply', async () => {
    const { model, session } = client();
    const chat = new ChatMirror(session, { now });
    await chat.start();
    await chat.finish('   ');
    expect(model['messages']).toEqual([]);
    expect(model['isTyping']).toBe(false);
  });

  it('says a failed turn failed', async () => {
    const { model, session } = client();
    const chat = new ChatMirror(session, { now });
    await chat.start('Hello');
    await chat.fail();
    expect((model['messages'] as Array<{ content: string }>).map((m) => m.content)).toEqual(['Hello', 'An error occurred.']);
    expect(model['stream']).toEqual({ token: '', active: false });
  });

  it('never fails a turn on a client without the chat, and says so once', async () => {
    const { session } = client({ missing: true });
    const skipped: string[] = [];
    const chat = new ChatMirror(session, { now, onSkipped: (path) => skipped.push(path) });
    await chat.start('Hello');
    await chat.token('Hi');
    await chat.finish('Hi there');
    expect(skipped).toHaveLength(1);
    expect(chat.history.map((m) => m.content)).toEqual(['Hello', 'Hi there']);
  });

  it('carries on from a chat already shown, so the first reply adds to it', async () => {
    const { model, session } = client();
    const chat = new ChatMirror(session, { now });
    chat.load([{ role: 'assistant', content: 'Welcome back.', timestamp: '2026-11-28T09:00:00.000Z' }]);
    await chat.start('Thanks');
    expect((model['messages'] as Array<{ content: string }>).map((m) => m.content)).toEqual(['Welcome back.', 'Thanks']);
    chat.clear();
    expect(chat.history).toEqual([]);
  });
});
