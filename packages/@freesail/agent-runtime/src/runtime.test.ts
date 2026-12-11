// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * The runtime survives the gateway going away: after a network drop it
 * catches up on the same MCP session and keeps its agents; after a gateway
 * restart (the gateway answers 404 for our MCP session) it connects afresh
 * and claims the sessions there now, with new agents.
 */

import { describe, it, expect, vi } from 'vitest';
import { FreesailAgentRuntime } from './runtime.js';
import type { FreesailAgent } from './types.js';
import type { FreesailSessionClient } from './session-client.js';
import type { AgentThread, ClaimedThread, ThreadProvider } from './thread-provider.js';

/** A gateway the fake clients talk to. */
class FakeGateway {
  sessions: string[] = ['s1'];
  /** Ping outcome: ok, unreachable (network error) or gone (404 for old MCP sessions). */
  state: 'ok' | 'unreachable' | 'restarted' = 'ok';
  generation = 0;
  claims: string[] = [];
  /** What claim_session says about the session's thread. */
  thread: { id: string; timeZone?: string } | undefined;

  client() {
    const born = this.generation;
    const gw = this;
    return {
      async subscribeResource() {},
      setNotificationHandler() {},
      async readResource({ uri }: { uri: string }) {
        const text = uri === 'mcp://freesail.ai/sessions' ? JSON.stringify(gw.sessions.map((id) => ({ id }))) : '[]';
        return { contents: [{ uri, text }] };
      },
      async callTool({ name, arguments: args }: { name: string; arguments: { sessionId: string } }) {
        if (name === 'claim_session') gw.claims.push(args.sessionId);
        return { content: [{ type: 'text', text: JSON.stringify(name === 'claim_session' && gw.thread ? { success: true, thread: gw.thread } : { success: true }) }] };
      },
      async ping() {
        if (gw.state === 'unreachable') throw new TypeError('fetch failed');
        if (born < gw.generation) throw Object.assign(new Error('Error POSTing to endpoint: Session not found'), { code: 404 });
      },
      async unsubscribeResource() {},
      async close() {},
    };
  }
}

function makeRuntime(gw: FakeGateway, extra: { threads?: ThreadProvider; agent?: (session: FreesailSessionClient) => Partial<FreesailAgent> } = {}) {
  const connected: string[] = [];
  const disconnected: string[] = [];
  let made = 0;
  const runtime = new FreesailAgentRuntime({
    gatewayUrl: 'http://127.0.0.1:1/mcp',
    gatewayCheckMs: 0,
    ...(extra.threads ? { threads: extra.threads } : {}),
    agentFactory: (_id, session): FreesailAgent => {
      made++;
      const own = extra.agent?.(session) ?? {};
      return {
        onSessionConnected: async (id) => { connected.push(id); await own.onSessionConnected?.(id); },
        onSessionDisconnected: async (id) => { disconnected.push(id); },
      } as FreesailAgent;
    },
  });
  (runtime as unknown as { createClient: () => Promise<unknown> }).createClient = async () => gw.client();
  const check = () => (runtime as unknown as { checkGateway: () => Promise<void> }).checkGateway();
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { runtime, connected, disconnected, check, settle, made: () => made };
}

describe('FreesailAgentRuntime and the gateway going away', () => {
  it('after a network drop, catches up on the same MCP session and keeps its agents', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const gw = new FakeGateway();
      const { runtime, connected, disconnected, check, made } = makeRuntime(gw);
      await runtime.start();
      await vi.runAllTimersAsync();
      expect(connected).toEqual(['s1']);

      gw.state = 'unreachable';
      const recovering = check();
      await vi.advanceTimersByTimeAsync(1000);
      gw.state = 'ok';
      await vi.advanceTimersByTimeAsync(2000);
      await recovering;
      expect(disconnected).toEqual([]);
      expect(made()).toBe(1);
      expect(gw.claims).toEqual(['s1']);
      await runtime.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports itself connected only while the gateway answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const gw = new FakeGateway();
      const { runtime, check } = makeRuntime(gw);
      expect(runtime.connected).toBe(false);
      await runtime.start();
      await vi.runAllTimersAsync();
      expect(runtime.connected).toBe(true);

      gw.state = 'unreachable';
      const recovering = check();
      await vi.advanceTimersByTimeAsync(1000);
      expect(runtime.connected).toBe(false);
      gw.state = 'ok';
      await vi.advanceTimersByTimeAsync(2000);
      await recovering;
      expect(runtime.connected).toBe(true);

      await runtime.stop();
      expect(runtime.connected).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('after a gateway restart, lets the old sessions go and claims the new ones with new agents', async () => {
    const gw = new FakeGateway();
    const { runtime, connected, disconnected, check, settle } = makeRuntime(gw);
    await runtime.start();
    await settle();
    expect(connected).toEqual(['s1']);

    // Restarted: our MCP sessions are unknown (404) and the browser came back as a new session.
    gw.generation++;
    gw.sessions = ['s2'];
    await check();
    await settle();
    expect(disconnected).toEqual(['s1']);
    expect(connected).toEqual(['s1', 's2']);
    expect(gw.claims).toEqual(['s1', 's2']);
    await runtime.stop();
  });
});

describe('FreesailAgentRuntime with a ThreadProvider of the app\'s own', () => {
  it('opens the claimed session\'s thread with the provider, gives it to the agent, and closes it when the session goes', async () => {
    const opened: Array<{ claimed: ClaimedThread; by: string }> = [];
    const closed: string[] = [];
    const threads: ThreadProvider = {
      open: (claimed, by) => {
        opened.push({ claimed, by });
        return { threadId: claimed.id, close: async () => { closed.push(claimed.id); } };
      },
    };
    const gw = new FakeGateway();
    gw.thread = { id: 'thread-xyz789', timeZone: 'Asia/Kolkata' };
    const given: Array<AgentThread | undefined> = [];
    const { runtime, settle } = makeRuntime(gw, { threads, agent: (session) => ({ onSessionConnected: async () => { given.push(session.thread); } }) });
    await runtime.start();
    for (let i = 0; i < 50 && given.length === 0; i++) await settle();
    expect(opened).toEqual([{ claimed: { id: 'thread-xyz789', timeZone: 'Asia/Kolkata' }, by: 'freesail-agent' }]);
    expect(given[0]?.threadId).toBe('thread-xyz789');
    gw.sessions = [];
    await (runtime as unknown as { handleSessionsUpdate: () => Promise<void> }).handleSessionsUpdate();
    for (let i = 0; i < 50 && closed.length === 0; i++) await settle();
    expect(closed).toEqual(['thread-xyz789']);
    await runtime.stop();
  });

  it('without a provider, a session has no thread', async () => {
    const gw = new FakeGateway();
    gw.thread = { id: 'thread-xyz789' };
    const given: Array<AgentThread | undefined | 'none'> = [];
    const { runtime, settle } = makeRuntime(gw, { agent: (session) => ({ onSessionConnected: async () => { given.push(session.thread ?? 'none'); } }) });
    await runtime.start();
    for (let i = 0; i < 50 && given.length === 0; i++) await settle();
    expect(given).toEqual(['none']);
    await runtime.stop();
  });

  it('reports the provider\'s store in health', async () => {
    let up = true;
    const r = new FreesailAgentRuntime({ gatewayUrl: 'http://127.0.0.1:1/mcp', agentFactory: () => ({}) as FreesailAgent, threads: { open: () => undefined, healthy: async () => up } });
    Object.defineProperty(r, 'connected', { get: () => true });
    expect(await r.health()).toEqual({ status: 'ok', gateway: true, store: true });
    up = false;
    expect(await r.health()).toEqual({ status: 'down', gateway: true, store: false });
  });
});

describe('health', () => {
  const runtime = () => new FreesailAgentRuntime({ gatewayUrl: 'http://127.0.0.1:1/mcp', agentFactory: () => ({}) as FreesailAgent });
  const answers = (ok: boolean | 'throws') => (async () => {
    if (ok === 'throws') throw new Error('connection refused');
    return { ok } as Response;
  }) as unknown as typeof fetch;

  it('is down while the gateway is not answering the agent, whatever the store says', async () => {
    expect(await runtime().health()).toEqual({ status: 'down', gateway: false });
    expect(await runtime().health({ storeUrl: 'http://store', fetch: answers(true) })).toEqual({ status: 'down', gateway: false, store: true });
  });

  it('is ok with the gateway and the store answering, and down when the store does not', async () => {
    const r = runtime();
    Object.defineProperty(r, 'connected', { get: () => true });
    expect(await r.health()).toEqual({ status: 'ok', gateway: true });
    expect(await r.health({ storeUrl: 'http://store', fetch: answers(true) })).toEqual({ status: 'ok', gateway: true, store: true });
    expect(await r.health({ storeUrl: 'http://store', fetch: answers(false) })).toEqual({ status: 'down', gateway: true, store: false });
    expect(await r.health({ storeUrl: 'http://store', fetch: answers('throws') })).toEqual({ status: 'down', gateway: true, store: false });
  });
});

describe('the system prompt per session', () => {
  it('is fetched again for a session whose client declared new capabilities', () => {
    const runtime = new FreesailAgentRuntime({ gatewayUrl: 'http://127.0.0.1:1/mcp', agentFactory: () => ({}) as FreesailAgent });
    let refreshed = 0;
    const internals = runtime as unknown as {
      sessionClients: Map<string, { refreshSystemPrompt(): void }>;
      dispatchNotification(id: string, agent: FreesailAgent, n: unknown): void;
    };
    internals.sessionClients.set('s1', { refreshSystemPrompt: () => { refreshed++; } });
    const agent = { onSessionNotification: async () => {} } as FreesailAgent;
    const action = (name: string) => ({ type: 'action', event: { name, surfaceId: '__system', sourceComponentId: '__gateway', context: {} } });
    internals.dispatchNotification('s1', agent, action('pressed'));
    expect(refreshed).toBe(0);
    internals.dispatchNotification('s1', agent, action('__capabilities_set'));
    expect(refreshed).toBe(1);
  });
});
