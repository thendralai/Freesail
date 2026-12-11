// @vitest-environment happy-dom
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * FreesailProvider and threads: the app's ThreadSupport keeps and brings back
 * a thread's surfaces; with none (null), each session starts afresh.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SerializedSurface, SurfaceManager, ThreadSupport } from '@freesail/core';

type Listener = (...args: unknown[]) => void;

/** A transport that only records and lets the test emit. */
class FakeTransport {
  sessionId: string | null = null;
  sent: Array<{ name: string; context: Record<string, unknown> }> = [];
  private listeners = new Map<string, Listener[]>();
  on(event: string, fn: Listener) {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), fn]);
    return () => {};
  }
  emit(event: string, ...args: unknown[]) {
    for (const fn of this.listeners.get(event) ?? []) fn(...args);
  }
  connect() {}
  disconnect() {}
  registerSurface() {}
  async registerCatalogs() { return true; }
  async sendAction(_s: string, name: string, _c: string, context: Record<string, unknown>) { this.sent.push({ name, context }); }
  sendError() {}
  updateCapabilities() {}
}

let transport: FakeTransport;
vi.mock('@freesail/core', async (original) => ({
  ...(await original<typeof import('@freesail/core')>()),
  createTransport: () => transport,
}));

const { FreesailProvider } = await import('./FreesailProvider.js');
const { useFreesailContext } = await import('./context.js');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;
let manager: SurfaceManager;

function Grab() {
  manager = useFreesailContext().surfaceManager;
  return null;
}

async function mount(threadSupport: ThreadSupport | null) {
  transport = new FakeTransport();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <FreesailProvider transportOptions={{ thread: { id: 'thread-1' } }} threadSupport={threadSupport}>
        <Grab />
      </FreesailProvider>,
    );
  });
}

async function startSession(id: string) {
  transport.sessionId = id;
  await act(async () => {
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', id, {});
  });
}

async function unmount() {
  await act(async () => root.unmount());
  host.remove();
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('FreesailProvider with a ThreadSupport', () => {
  it('saves through the app\'s keeper and brings the surfaces back in a new session; its tab guard is claimed and let go', async () => {
    const kept: SerializedSurface[] = [];
    const calls: string[] = [];
    const support: ThreadSupport = {
      keeper: ({ threadId }) => ({
        bringBack: (m) => {
          calls.push(`back ${threadId}`);
          if (kept.length) m.restore(kept);
          return { surfaces: kept.map((s) => s.id), hidden: [], notes: [] };
        },
        save: (snapshot) => { kept.splice(0, kept.length, ...snapshot.filter((s) => !s.id.startsWith('__'))); },
      }),
      tab: (threadId) => ({ claim: () => calls.push(`claim ${threadId}`), dispose: () => calls.push('dispose') }),
    };
    await mount(support);
    expect(calls).toContain('claim thread-1');
    await startSession('s1');
    await act(async () => {
      manager.createSurface({ surfaceId: 'cards' as never, catalogId: 'c' as never });
      vi.advanceTimersByTime(400);
    });
    expect(kept.map((s) => s.id)).toEqual(['cards']);
    expect(Object.keys(localStorage).filter((k) => k.startsWith('freesail_thread_'))).toEqual([]);
    await unmount();
    expect(calls).toContain('dispose');

    await mount(support);
    await startSession('s2');
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(calls).toContain('back thread-1');
    expect(manager.getSurface('cards' as never)).toBeDefined();
    expect(transport.sent.filter((a) => a.name === '__surfaces_restored').map((a) => a.context)).toEqual([{ surfaces: ['cards'] }]);
    await unmount();
  });

  it('with none (null), nothing is kept between sessions', async () => {
    await mount(null);
    await startSession('s1');
    await act(async () => {
      manager.createSurface({ surfaceId: 'cards' as never, catalogId: 'c' as never });
      vi.advanceTimersByTime(400);
    });
    expect(Object.keys(localStorage).filter((k) => k.startsWith('freesail_thread_'))).toEqual([]);
    await unmount();
    await mount(null);
    await startSession('s2');
    expect(manager.getSurface('cards' as never)).toBeUndefined();
    expect(transport.sent.filter((a) => a.name === '__surfaces_restored')).toEqual([]);
    await unmount();
  });

  it('by default, keeps the thread in this browser', async () => {
    await mount(undefined as unknown as null);
    await startSession('s1');
    await act(async () => {
      manager.createSurface({ surfaceId: 'cards' as never, catalogId: 'c' as never });
      vi.advanceTimersByTime(400);
    });
    expect(localStorage.getItem('freesail_thread_surfaces_thread-1')).toContain('cards');
    await unmount();
  });
});
