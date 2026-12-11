// @vitest-environment happy-dom
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * <freesail-provider> and threads: the app's ThreadSupport keeps and brings
 * back a thread's surfaces; with none (null), each session starts afresh.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SerializedSurface, ThreadSupport } from '@freesail/core';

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

const { FreesailProviderElement } = await import('./FreesailProviderElement.js');
type Provider = InstanceType<typeof FreesailProviderElement>;

let el: Provider;

function mount(threadSupport: ThreadSupport | null | undefined): void {
  transport = new FakeTransport();
  el = document.createElement('freesail-provider') as Provider;
  el.transportOptions = { thread: { id: 'thread-1' } };
  if (threadSupport !== undefined) el.threadSupport = threadSupport;
  document.body.appendChild(el);
}

async function startSession(id: string): Promise<void> {
  transport.sessionId = id;
  transport.emit('stateChange', 'connected');
  transport.emit('sessionStart', id, {});
  await vi.runAllTimersAsync();
}

function addSurface(): void {
  el.surfaceManager.createSurface({ surfaceId: 'cards' as never, catalogId: 'c' as never });
  vi.advanceTimersByTime(400);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  el?.remove();
  vi.useRealTimers();
});

describe('<freesail-provider> with a ThreadSupport', () => {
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
    mount(support);
    expect(calls).toContain('claim thread-1');
    await startSession('s1');
    addSurface();
    expect(kept.map((s) => s.id)).toEqual(['cards']);
    expect(Object.keys(localStorage).filter((k) => k.startsWith('freesail_thread_'))).toEqual([]);
    el.remove();
    expect(calls).toContain('dispose');

    mount(support);
    await startSession('s2');
    expect(calls).toContain('back thread-1');
    expect(el.surfaceManager.getSurface('cards' as never)).toBeDefined();
    expect(transport.sent.filter((a) => a.name === '__surfaces_restored').map((a) => a.context)).toEqual([{ surfaces: ['cards'] }]);
  });

  it('with none (null), nothing is kept between sessions', async () => {
    mount(null);
    await startSession('s1');
    addSurface();
    expect(Object.keys(localStorage).filter((k) => k.startsWith('freesail_thread_'))).toEqual([]);
    el.remove();
    mount(null);
    await startSession('s2');
    expect(el.surfaceManager.getSurface('cards' as never)).toBeUndefined();
    expect(transport.sent.filter((a) => a.name === '__surfaces_restored')).toEqual([]);
  });

  it('by default, keeps the thread in this browser', async () => {
    mount(undefined);
    await startSession('s1');
    addSurface();
    expect(localStorage.getItem('freesail_thread_surfaces_thread-1')).toContain('cards');
  });
});
