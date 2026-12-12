// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Timers: the agent sets a time, the gateway tells it when it comes
 *
 * The agent sets a timer at a local date and time in the user's time zone, or
 * after a while (turned into a date and time when set). When the time comes,
 * the gateway queues a `__timer` action for the session with the timer's
 * thread, as it queues `__session_connected`, and the agent acts on it.
 *
 * Timers belong to the session's thread, so they last between sessions: one
 * set on Friday for Monday goes off on Monday if the user is in then. One
 * that comes while no session has the thread is missed, and not sent later
 * (missed ones found when a session connects are marked so). A session
 * without a thread has timers of its own, which end with it.
 *
 * Where they are kept is a `TimerStore`: in memory by default (lost when the
 * gateway restarts), or a store plugged in (Freesail Pro keeps them in the
 * entity store with the thread). The gateway only schedules: it arms the
 * pending timers of each thread with a live session, and drops them from
 * memory when the thread's last session ends.
 */

import { randomUUID } from 'node:crypto';
import { A2UI_VERSION, type UpstreamMessage, type SurfaceId } from '@freesail/core';
import type { ThreadGrantClaims } from './identity.js';
import type { ClientSession, SessionManager } from './session.js';

export type TimerStatus = 'pending' | 'fired' | 'missed' | 'cancelled';

export interface Timer {
  id: string;
  /** When it goes off: an ISO time in UTC. */
  at: string;
  /** What the agent wrote for itself. */
  note: string;
  /** When it was set: an ISO time in UTC. */
  setAt: string;
  status: TimerStatus;
}

/** Whose timers: the thread and the session asking, as a thread grant names them. */
export type TimerOwner = ThreadGrantClaims;

/** Where timers are kept. Each call is for one thread (`owner.thread`). */
export interface TimerStore {
  /** The thread's pending timers. */
  pending(owner: TimerOwner): Promise<Timer[]>;
  /** Keep a new pending timer. */
  add(owner: TimerOwner, timer: { at: string; note: string }): Promise<Timer>;
  /** Mark a timer fired, missed or cancelled; false when there is no such pending timer. */
  mark(owner: TimerOwner, id: string, status: Exclude<TimerStatus, 'pending'>): Promise<boolean>;
  /** Everything of a thread (a session's own timers, when it ends). Optional. */
  forget?(owner: TimerOwner): Promise<void>;
}

/** Timers kept in the gateway's memory: lost when it restarts. */
export function memoryTimerStore(now: () => number = Date.now): TimerStore {
  const byThread = new Map<string, Timer[]>();
  const of = (thread: string) => byThread.get(thread) ?? [];
  return {
    async pending(owner) {
      return of(owner.thread).filter((t) => t.status === 'pending').map((t) => ({ ...t }));
    },
    async add(owner, { at, note }) {
      const timer: Timer = { id: randomUUID(), at, note, setAt: new Date(now()).toISOString(), status: 'pending' };
      byThread.set(owner.thread, [...of(owner.thread).filter((t) => t.status === 'pending'), timer]);
      return { ...timer };
    },
    async mark(owner, id, status) {
      const timer = of(owner.thread).find((t) => t.id === id && t.status === 'pending');
      if (!timer) return false;
      timer.status = status;
      return true;
    },
    async forget(owner) {
      byThread.delete(owner.thread);
    },
  };
}

/** The limits on timers. */
export const TIMER_LIMITS = {
  /** Pending timers per thread. */
  pending: 20,
  /** How far ahead, ms: 60 days. */
  ahead: 60 * 24 * 60 * 60 * 1000,
  /** How soon, ms: 10 seconds. */
  soonest: 10 * 1000,
  /** The note's length. */
  note: 200,
};

const DAY = 24 * 60 * 60 * 1000;
const UNAVAILABLE = 'Timers are not available just now: try again later.';
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

/** A time zone's offset from UTC at `ms`, in ms (positive east of Greenwich). */
function offsetAt(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(ms / 1000) * 1000;
}

/**
 * A local date and time (`2026-11-17T09:00`) in `timeZone`, as ms since the
 * epoch; a time with its own offset (`Z`, `+01:00`) is taken as it is. NaN
 * when it isn't one. A local time that doesn't exist (skipped when clocks go
 * forward) comes out an hour later.
 */
export function localTime(text: string, timeZone = 'UTC'): number {
  const m = LOCAL.exec(text);
  if (!m) return /[zZ]$|[+-]\d{2}:\d{2}$/.test(text) ? Date.parse(text) : NaN;
  const wall = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +(m[6] ?? 0));
  let ms = wall - offsetAt(wall, timeZone);
  // Across a change of offset, once more with the offset at the first guess.
  ms = wall - offsetAt(ms, timeZone);
  return ms;
}

/** A time in the user's words: "Monday 17 Nov, 09:00". */
export function describeTime(ms: number, timeZone = 'UTC', locale = 'en-GB'): string {
  const options: Intl.DateTimeFormatOptions = { timeZone, weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };
  try {
    return new Intl.DateTimeFormat(locale, options).format(new Date(ms));
  } catch {
    return new Intl.DateTimeFormat('en-GB', options).format(new Date(ms));
  }
}

/** The local date and time, as the agent writes them: `2026-11-17T09:00`. */
export function localText(ms: number, timeZone = 'UTC'): string {
  return new Date(ms + offsetAt(ms, timeZone)).toISOString().slice(0, 16);
}

/** A timer as the agent is shown it: its time in the user's words and local time. */
export interface TimerView {
  timerId: string;
  note: string;
  /** In the user's words: "Monday 17 Nov, 09:00". */
  when: string;
  /** The local date and time: `2026-11-17T09:00`. */
  at: string;
  timeZone: string;
}

export type SetTimerResult = { ok: true; timer: TimerView } | { ok: false; error: string };

export interface TimerSchedulerOptions {
  /** Clock (tests). */
  now?: () => number;
  /** Something went wrong with the store. */
  onError?: (error: unknown) => void;
}

interface Armed {
  timer: Timer;
  handle: ReturnType<typeof setTimeout>;
}

interface ThreadTimers {
  owner: TimerOwner;
  /** The thread's own store (a session's own timers are in memory, whatever the store). */
  store: TimerStore;
  armed: Map<string, Armed>;
  /** Loaded: its pending timers are armed. */
  ready: Promise<void>;
}

/**
 * Schedules the timers of every thread with a live session, and queues
 * `__timer` for the session when one comes.
 */
export class TimerScheduler {
  private readonly threads = new Map<string, ThreadTimers>();
  /** The thread key each live session has. */
  private readonly sessionKeys = new Map<string, string>();
  private readonly ownTimers: TimerStore;
  private readonly now: () => number;
  private readonly stops: Array<() => void> = [];

  constructor(
    private readonly sessions: SessionManager,
    private readonly store: TimerStore = memoryTimerStore(),
    private readonly options: TimerSchedulerOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.ownTimers = memoryTimerStore(this.now);
    this.stops.push(
      sessions.onSessionEvent('sessionThread', (session) => { void this.load(session); }),
      sessions.onSessionEvent('sessionRemoved', (id) => this.sessionEnded(id)),
    );
  }

  /** Set a timer for the session's thread: at a local time (`at`), or in `inMinutes`. */
  async set(sessionId: string, input: { note: string; at?: string; inMinutes?: number }): Promise<SetTimerResult> {
    const session = this.sessions.getSession(sessionId);
    if (!session) return { ok: false, error: `Session ${sessionId} not found.` };
    const note = input.note.trim();
    if (!note) return { ok: false, error: 'Give a note: what to do when it comes.' };
    if (note.length > TIMER_LIMITS.note) return { ok: false, error: `The note is too long: at most ${TIMER_LIMITS.note} characters.` };
    const zone = this.zoneOf(session);
    let at: number;
    if (input.at !== undefined && input.inMinutes !== undefined) return { ok: false, error: 'Give either at or inMinutes, not both.' };
    if (input.at !== undefined) {
      at = localTime(input.at, zone);
      if (Number.isNaN(at)) return { ok: false, error: `"${input.at}" is not a local date and time such as 2026-11-17T09:00.` };
    } else if (input.inMinutes !== undefined && Number.isFinite(input.inMinutes)) {
      at = this.now() + input.inMinutes * 60 * 1000;
    } else {
      return { ok: false, error: 'Give at (a local date and time) or inMinutes.' };
    }
    const from = this.now();
    if (at - from < TIMER_LIMITS.soonest) return { ok: false, error: 'That time is past or too soon: at least 10 seconds from now.' };
    if (at - from > TIMER_LIMITS.ahead) return { ok: false, error: 'That is too far ahead: at most 60 days.' };

    const thread = await this.tryThread(session);
    if (!thread) return { ok: false, error: UNAVAILABLE };
    if (thread.armed.size >= TIMER_LIMITS.pending) {
      return { ok: false, error: `There are ${TIMER_LIMITS.pending} timers already: cancel one first.` };
    }
    let timer: Timer;
    try {
      timer = await thread.store.add(this.ownerFor(session, thread.owner), { at: new Date(at).toISOString(), note });
    } catch (error) {
      this.options.onError?.(error);
      return { ok: false, error: UNAVAILABLE };
    }
    this.arm(this.keyOf(session), timer);
    return { ok: true, timer: this.view(timer, session) };
  }

  /** The pending timers of the session's thread, soonest first. */
  async list(sessionId: string): Promise<TimerView[] | null> {
    const session = this.sessions.getSession(sessionId);
    if (!session) return null;
    const thread = await this.tryThread(session);
    if (!thread) return null;
    return [...thread.armed.values()]
      .map((a) => a.timer)
      .sort((a, b) => a.at.localeCompare(b.at))
      .map((t) => this.view(t, session));
  }

  /** Cancel one of the session's thread's timers; false when there is no such pending timer. */
  async cancel(sessionId: string, timerId: string): Promise<boolean> {
    const session = this.sessions.getSession(sessionId);
    if (!session) return false;
    const thread = await this.tryThread(session);
    if (!thread) return false;
    const armed = thread.armed.get(timerId);
    if (!armed) return false;
    clearTimeout(armed.handle);
    thread.armed.delete(timerId);
    return thread.store.mark(this.ownerFor(session, thread.owner), timerId, 'cancelled').catch((error: unknown) => {
      this.options.onError?.(error);
      return true;
    });
  }

  /** Stop every timer (the gateway is stopping); what is pending stays pending in the store. */
  dispose(): void {
    for (const stop of this.stops) stop();
    for (const thread of this.threads.values()) for (const a of thread.armed.values()) clearTimeout(a.handle);
    this.threads.clear();
    this.sessionKeys.clear();
  }

  // ---------------------------------------------------------------------------

  /** The thread a session's timers belong to; a session without a thread has its own. */
  private keyOf(session: ClientSession): string {
    return session.thread ? `thread:${session.thread.id}` : `session:${session.id}`;
  }

  private zoneOf(session: ClientSession): string {
    const zone = session.thread?.timeZone;
    if (!zone) return 'UTC';
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: zone });
      return zone;
    } catch {
      return 'UTC';
    }
  }

  private ownerFor(session: ClientSession, base?: TimerOwner): TimerOwner {
    const who = session.identity;
    return {
      ...(base ?? {}),
      thread: session.thread?.id ?? session.id,
      session: session.id,
      ...(who ? { user: who.user, org: who.org, ...(who.kind ? { userKind: who.kind } : {}) } : {}),
      ...(session.thread?.timeZone ? { timeZone: session.thread.timeZone } : {}),
      ...(session.thread?.locale ? { locale: session.thread.locale } : {}),
    };
  }

  /** The session's thread's timers, loaded (and armed) the first time. */
  private threadOf(session: ClientSession): Promise<ThreadTimers> {
    const key = this.keyOf(session);
    this.sessionKeys.set(session.id, key);
    let thread = this.threads.get(key);
    if (!thread) {
      const store = session.thread ? this.store : this.ownTimers;
      const owner = this.ownerFor(session);
      const created: ThreadTimers = { owner, store, armed: new Map(), ready: Promise.resolve() };
      created.ready = this.loadPending(key, created);
      this.threads.set(key, created);
      thread = created;
    }
    const found = thread;
    return found.ready.then(() => found);
  }

  /** The session's thread's timers, or null when the store can't be reached. */
  private async tryThread(session: ClientSession): Promise<ThreadTimers | null> {
    try {
      return await this.threadOf(session);
    } catch (error) {
      this.options.onError?.(error);
      return null;
    }
  }

  /** A session with a thread connected: arm its thread's pending timers. */
  private async load(session: ClientSession): Promise<void> {
    await this.tryThread(session);
  }

  private async loadPending(key: string, thread: ThreadTimers): Promise<void> {
    let pending: Timer[];
    try {
      pending = await thread.store.pending(thread.owner);
    } catch (error) {
      // The store is unreachable: no timers for now; the next call tries again.
      this.threads.delete(key);
      throw error;
    }
    for (const timer of pending) {
      if (Date.parse(timer.at) <= this.now()) {
        // It came while no session had the thread: missed, not sent later.
        void thread.store.mark(thread.owner, timer.id, 'missed').catch((e) => this.options.onError?.(e));
      } else {
        this.arm(key, timer);
      }
    }
  }

  /** Wait for `timer`: in steps of at most a day (setTimeout can't wait more than about 24.8 days). */
  private arm(key: string, timer: Timer): void {
    const thread = this.threads.get(key);
    if (!thread) return;
    const old = thread.armed.get(timer.id);
    if (old) clearTimeout(old.handle);
    const wait = Math.max(0, Date.parse(timer.at) - this.now());
    const handle = setTimeout(() => {
      if (Date.parse(timer.at) > this.now()) this.arm(key, timer);
      else void this.fire(key, timer.id);
    }, Math.min(wait, DAY));
    (handle as { unref?: () => void }).unref?.();
    thread.armed.set(timer.id, { timer, handle });
  }

  /** A timer came: queue `__timer` for a live session with its thread, or mark it missed. */
  private async fire(key: string, timerId: string): Promise<void> {
    const thread = this.threads.get(key);
    const armed = thread?.armed.get(timerId);
    if (!thread || !armed) return;
    thread.armed.delete(timerId);
    const session = this.liveSession(key);
    const owner = session ? this.ownerFor(session, thread.owner) : thread.owner;
    const sent = session ? this.sessions.enqueueAction(session.id, this.action(session, armed.timer)) : false;
    try {
      await thread.store.mark(owner, timerId, sent ? 'fired' : 'missed');
    } catch (error) {
      this.options.onError?.(error);
    }
  }

  /** The live session with this thread key: connected first, then the most recently active. */
  private liveSession(key: string): ClientSession | undefined {
    const candidates = [...this.sessionKeys]
      .filter(([, k]) => k === key)
      .map(([id]) => this.sessions.getSession(id))
      .filter((s): s is ClientSession => !!s);
    candidates.sort((a, b) => (a.state === b.state ? b.lastActivity - a.lastActivity : a.state === 'connected' ? -1 : 1));
    return candidates[0];
  }

  private action(session: ClientSession, timer: Timer): UpstreamMessage {
    const view = this.view(timer, session);
    const zone = this.zoneOf(session);
    return {
      version: A2UI_VERSION,
      action: {
        name: '__timer',
        surfaceId: '__system' as SurfaceId,
        sourceComponentId: '__gateway',
        timestamp: new Date(this.now()).toISOString(),
        context: {
          sessionId: session.id,
          timerId: timer.id,
          note: timer.note,
          when: view.when,
          at: view.at,
          setAt: localText(Date.parse(timer.setAt), zone),
          timeZone: zone,
        },
      },
    };
  }

  private view(timer: Timer, session: ClientSession): TimerView {
    const zone = this.zoneOf(session);
    const ms = Date.parse(timer.at);
    return { timerId: timer.id, note: timer.note, when: describeTime(ms, zone, session.thread?.locale), at: localText(ms, zone), timeZone: zone };
  }

  /** A session ended: when no other has its thread, its timers stop waiting here (they stay pending in the store). */
  private sessionEnded(sessionId: string): void {
    const key = this.sessionKeys.get(sessionId);
    this.sessionKeys.delete(sessionId);
    if (!key || [...this.sessionKeys.values()].includes(key)) return;
    const thread = this.threads.get(key);
    if (!thread) return;
    for (const a of thread.armed.values()) clearTimeout(a.handle);
    this.threads.delete(key);
    // A session's own timers end with it.
    if (key.startsWith('session:')) void thread.store.forget?.(thread.owner);
  }
}
