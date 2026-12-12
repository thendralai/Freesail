// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { SessionManager } from './session.js';
import { TimerScheduler, describeTime, localTime, memoryTimerStore, type Timer, type TimerStore } from './timers.js';

const response = { write: () => {}, end: () => {} };
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const disposers: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
});
afterEach(() => {
  for (const d of disposers.splice(0)) d();
  vi.useRealTimers();
});

function setup(store: TimerStore = memoryTimerStore()) {
  const sessions = new SessionManager({ reconnectGracePeriod: 1000 });
  const timers = new TimerScheduler(sessions, store);
  disposers.push(() => { timers.dispose(); sessions.dispose(); });
  /** A session continuing `thread` (in London), with its connect action taken away. */
  const connect = (id: string, thread: string | null = 'thread-abc123') => {
    sessions.createSession(id, response);
    sessions.setThread(id, thread ? { id: thread, timeZone: 'Europe/London', locale: 'en-GB' } : null);
    sessions.dequeueActions(id);
  };
  const timerActions = (id: string) => sessions.dequeueActions(id).filter((m) => 'action' in m && m.action.name === '__timer').map((m) => ('action' in m ? m.action.context : {}));
  return { sessions, timers, connect, timerActions, store };
}

/** Let the store's promises settle. */
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe('timers: local times', () => {
  it('reads a local date and time in the user\'s time zone, across a change of the clocks', () => {
    // London is on GMT in November, BST in July.
    expect(new Date(localTime('2026-11-17T09:00', 'Europe/London')).toISOString()).toBe('2026-11-17T09:00:00.000Z');
    expect(new Date(localTime('2026-07-17T09:00', 'Europe/London')).toISOString()).toBe('2026-07-17T08:00:00.000Z');
    expect(new Date(localTime('2026-11-17T09:00', 'Asia/Kolkata')).toISOString()).toBe('2026-11-17T03:30:00.000Z');
    // The morning the clocks go forward (29 Mar 2026), either side of the change.
    expect(new Date(localTime('2026-03-29T00:30', 'Europe/London')).toISOString()).toBe('2026-03-29T00:30:00.000Z');
    expect(new Date(localTime('2026-03-29T03:00', 'Europe/London')).toISOString()).toBe('2026-03-29T02:00:00.000Z');
    expect(new Date(localTime('2026-11-17T09:00Z')).toISOString()).toBe('2026-11-17T09:00:00.000Z');
    expect(localTime('next Monday')).toBeNaN();
  });

  it('says a time in the user\'s words', () => {
    expect(describeTime(Date.parse('2026-11-17T09:00:00Z'), 'Europe/London')).toBe('Tuesday 17 Nov, 09:00');
  });
});

describe('timers: set, listed, cancelled, and coming', () => {
  it('queues __timer for the session when it comes, with the note and the time in the user\'s words', async () => {
    const { timers, connect, timerActions } = setup();
    connect('s1');
    const set = await timers.set('s1', { note: 'The tea is ready: say so.', inMinutes: 20 });
    expect(set).toMatchObject({ ok: true, timer: { note: 'The tea is ready: say so.', at: '2026-11-13T12:20', when: 'Friday 13 Nov, 12:20', timeZone: 'Europe/London' } });
    await vi.advanceTimersByTimeAsync(19 * MIN);
    expect(timerActions('s1')).toEqual([]);
    await vi.advanceTimersByTimeAsync(MIN);
    expect(timerActions('s1')).toEqual([expect.objectContaining({ sessionId: 's1', note: 'The tea is ready: say so.', when: 'Friday 13 Nov, 12:20', setAt: '2026-11-13T12:00' })]);
    expect(await timers.list('s1')).toEqual([]);
  });

  it('lists the pending ones soonest first, and cancels one', async () => {
    const { timers, connect, timerActions } = setup();
    connect('s1');
    await timers.set('s1', { note: 'Monday plan', at: '2026-11-16T09:00' });
    const soon = await timers.set('s1', { note: 'Stretch', inMinutes: 30 });
    const list = await timers.list('s1');
    expect(list?.map((t) => t.note)).toEqual(['Stretch', 'Monday plan']);
    expect(await timers.cancel('s1', soon.ok ? soon.timer.timerId : '')).toBe(true);
    expect(await timers.cancel('s1', 'nope')).toBe(false);
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(timerActions('s1')).toEqual([]);
    expect((await timers.list('s1'))?.map((t) => t.note)).toEqual(['Monday plan']);
  });

  it('keeps to the limits: a note, a time to come, not too soon or far, at most 20', async () => {
    const { timers, connect } = setup();
    connect('s1');
    const error = async (input: Parameters<TimerScheduler['set']>[1]) => {
      const r = await timers.set('s1', input);
      return r.ok ? '' : r.error;
    };
    expect(await error({ note: ' ', inMinutes: 5 })).toMatch(/note/);
    expect(await error({ note: 'x'.repeat(201), inMinutes: 5 })).toMatch(/too long/);
    expect(await error({ note: 'x' })).toMatch(/at .* or inMinutes/);
    expect(await error({ note: 'x', at: '2026-11-13T12:30', inMinutes: 5 })).toMatch(/either/);
    expect(await error({ note: 'x', at: 'tomorrow' })).toMatch(/not a local date/);
    expect(await error({ note: 'x', at: '2026-11-13T11:00' })).toMatch(/past or too soon/);
    expect(await error({ note: 'x', inMinutes: 61 * 24 * 60 })).toMatch(/too far/);
    expect(await timers.set('nobody', { note: 'x', inMinutes: 5 })).toEqual({ ok: false, error: 'Session nobody not found.' });
    for (let i = 0; i < 20; i++) expect((await timers.set('s1', { note: `n${i}`, inMinutes: 5 + i })).ok).toBe(true);
    expect(await error({ note: 'one more', inMinutes: 50 })).toMatch(/20 timers already/);
  });

  it('waits more than 24.8 days, a day at a time', async () => {
    const { timers, connect, timerActions } = setup();
    connect('s1');
    await timers.set('s1', { note: 'Far ahead', inMinutes: 40 * 24 * 60 });
    await vi.advanceTimersByTimeAsync(39 * DAY);
    expect(timerActions('s1')).toEqual([]);
    await vi.advanceTimersByTimeAsync(DAY);
    expect(timerActions('s1')).toHaveLength(1);
  });
});

describe('timers: belonging to the thread', () => {
  it('last between sessions: set in one, they come in the next with the same thread', async () => {
    const { sessions, timers, connect, timerActions, store } = setup();
    connect('s1');
    await timers.set('s1', { note: 'Water the plants', at: '2026-11-16T09:00' });
    sessions.removeSession('s1');
    // In the store, still pending; nothing waits in the gateway.
    expect(await store.pending({ thread: 'thread-abc123', session: 's2' })).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(DAY);
    connect('s2');
    await settle();
    await vi.advanceTimersByTimeAsync(2 * DAY);
    expect(timerActions('s2')).toEqual([expect.objectContaining({ note: 'Water the plants', when: 'Monday 16 Nov, 09:00' })]);
  });

  it('one that came while no one was in is missed, and not sent later', async () => {
    const store = memoryTimerStore();
    const mark = vi.spyOn(store, 'mark');
    const { sessions, timers, connect, timerActions } = setup(store);
    connect('s1');
    await timers.set('s1', { note: 'Missed', inMinutes: 60 });
    sessions.removeSession('s1');
    await vi.advanceTimersByTimeAsync(2 * 60 * MIN);
    connect('s2');
    await settle();
    await vi.advanceTimersByTimeAsync(DAY);
    expect(timerActions('s2')).toEqual([]);
    expect(mark).toHaveBeenCalledWith(expect.objectContaining({ thread: 'thread-abc123' }), expect.any(String), 'missed');
    expect(await store.pending({ thread: 'thread-abc123', session: 's2' })).toEqual([]);
  });

  it('goes to one session when two have the thread, and stays while either does', async () => {
    const { sessions, timers, connect, timerActions } = setup();
    connect('s1');
    connect('s2');
    await settle();
    await timers.set('s1', { note: 'Once', inMinutes: 10 });
    sessions.removeSession('s1');
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(timerActions('s2')).toHaveLength(1);
  });

  it('a session without a thread has its own, which end with it', async () => {
    const store = memoryTimerStore();
    const pending = vi.spyOn(store, 'pending');
    const { sessions, timers, connect, timerActions } = setup(store);
    connect('s1', null);
    connect('s2', null);
    await timers.set('s1', { note: 'Mine', inMinutes: 10 });
    expect(await timers.list('s2')).toEqual([]);
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(timerActions('s1')).toHaveLength(1);
    expect(timerActions('s2')).toEqual([]);
    // Kept in the gateway, never in the thread store.
    expect(pending).not.toHaveBeenCalled();
    await timers.set('s1', { note: 'Gone with it', inMinutes: 10 });
    sessions.removeSession('s1');
    connect('s1', null);
    expect(await timers.list('s1')).toEqual([]);
  });

  it('says when the store is unreachable, and tries again next time', async () => {
    let down = true;
    const inner = memoryTimerStore();
    const store: TimerStore = {
      pending: (o) => (down ? Promise.reject(new Error('down')) : inner.pending(o)),
      add: (o, t) => inner.add(o, t),
      mark: (o, id, s) => inner.mark(o, id, s),
    };
    const { timers, connect } = setup(store);
    connect('s1');
    await settle();
    expect(await timers.set('s1', { note: 'x', inMinutes: 5 })).toEqual({ ok: false, error: expect.stringMatching(/not available/) });
    down = false;
    expect((await timers.set('s1', { note: 'x', inMinutes: 5 })).ok).toBe(true);
  });

  it('marks it fired in the store', async () => {
    const fired: Timer[] = [];
    const inner = memoryTimerStore();
    const store: TimerStore = { ...inner, mark: async (o, id, s) => { if (s === 'fired') fired.push(...(await inner.pending(o)).filter((t) => t.id === id)); return inner.mark(o, id, s); } };
    const { timers, connect } = setup(store);
    connect('s1');
    await timers.set('s1', { note: 'Fire', inMinutes: 1 });
    await vi.advanceTimersByTimeAsync(MIN);
    expect(fired.map((t) => t.note)).toEqual(['Fire']);
  });
});
