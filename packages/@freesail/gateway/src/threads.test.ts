// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, afterEach } from 'vitest';
import type { ThreadGrants } from './identity.js';
import { SessionManager } from './session.js';
import { parseThread } from './express.js';

const response = { write: () => {}, end: () => {} };
const managers: SessionManager[] = [];
/** Signs a grant as its claims in JSON, so the test can read them back. */
const plainGrants: ThreadGrants = { sign: (claims) => JSON.stringify(claims) };
const manager = (threadGrants?: ThreadGrants) => {
  const m = new SessionManager({ ...(threadGrants ? { threadGrants } : {}) });
  managers.push(m);
  return m;
};

afterEach(() => { for (const m of managers.splice(0)) m.dispose(); });

describe('threads: a session that continues a conversation', () => {
  it('reads the thread, its time zone and locale from the connect URL', () => {
    expect(parseThread({ thread: 'thread-abc123', tz: 'Europe/London', locale: 'en-GB' })).toEqual({ id: 'thread-abc123', timeZone: 'Europe/London', locale: 'en-GB' });
    expect(parseThread({ thread: 'short' })).toBeNull();
    expect(parseThread({ thread: 'thread-abc123', tz: 'x"; drop', locale: '<b>' })).toEqual({ id: 'thread-abc123' });
    expect(parseThread({})).toBeNull();
  });

  it('tells the claiming agent the thread, with a grant for that thread and session', () => {
    const m = manager(plainGrants);
    m.createSession('sess-1', response);
    m.setThread('sess-1', { id: 'thread-abc123', timeZone: 'Europe/London' });
    const result = m.claimSession('agent-1', 'sess-1');
    expect(result).toMatchObject({ success: true, thread: { id: 'thread-abc123', timeZone: 'Europe/London' } });
    expect(JSON.parse(result.thread!.grant!)).toEqual({ thread: 'thread-abc123', session: 'sess-1', timeZone: 'Europe/London' });
  });

  it('gives no grant without a signer, and no thread when the client named none', () => {
    const m = manager();
    m.createSession('sess-1', response);
    m.createSession('sess-2', response);
    m.setThread('sess-1', { id: 'thread-abc123' });
    expect(m.claimSession('agent-1', 'sess-1').thread).toEqual({ id: 'thread-abc123' });
    expect(m.claimSession('agent-2', 'sess-2')).toEqual({ success: true });
  });
});

describe('sessions that stay connected, and surfaces brought back', () => {
  it('never times out a session whose connection is live, however quiet; one that dropped does', () => {
    const m = new SessionManager({ sessionTimeout: 1000, reconnectGracePeriod: 60_000 });
    managers.push(m);
    m.createSession('live', response);
    m.createSession('gone', response);
    m.suspendSession('gone');
    for (const id of ['live', 'gone']) m.getSession(id)!.lastActivity = Date.now() - 5000;
    (m as unknown as { cleanupStaleSessions: () => void }).cleanupStaleSessions();
    expect(m.getSession('live')).toBeDefined();
    expect(m.getSession('gone')).toBeUndefined();
  });

  it('remembers a restored surface\'s catalog, but never replaces the one the agent created it with', () => {
    const m = manager();
    m.createSession('s', response);
    m.addSurface('s', 'cards', 'agent-catalog');
    m.addSurface('s', 'week');
    m.rememberCatalog('s', 'cards', 'other-catalog');
    m.rememberCatalog('s', 'week', 'xr-catalog');
    const catalogs = m.getSession('s')!.surfaceCatalogs;
    expect(catalogs.get('cards')).toBe('agent-catalog');
    expect(catalogs.get('week')).toBe('xr-catalog');
  });
});
