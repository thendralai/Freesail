// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Identity at the gateway: with an identity hook, a session belongs to the
 * user the hook recognises and continues their thread; with none, the
 * gateway is open. (The entity store's hook is tested in Freesail Pro.)
 */
import { describe, it, expect, afterEach } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SessionManager } from './session.js';
import { createExpressServer } from './express.js';
import type { GatewayIdentity, ThreadGrantClaims, ThreadGrants } from './identity.js';

let server: Server | null = null;
const open: AbortController[] = [];

afterEach(() => {
  for (const a of open.splice(0)) a.abort();
  server?.close();
  server = null;
});

/** Open the SSE stream and read the session id from its first message. */
async function connect(url: string, query: string, cookie?: string): Promise<{ status: number; sessionId?: string }> {
  const abort = new AbortController();
  open.push(abort);
  const res = await fetch(`${url}/sse?${query}`, { headers: cookie ? { Cookie: cookie } : {}, signal: abort.signal });
  if (res.status !== 200) return { status: res.status };
  const reader = res.body!.getReader();
  let text = '';
  while (!text.includes('\n\n')) text += new TextDecoder().decode((await reader.read()).value);
  const first = JSON.parse(text.slice(text.indexOf('data: ') + 6, text.indexOf('\n\n'))) as { sessionId: string };
  return { status: 200, sessionId: first.sessionId };
}

describe('the identity hook and grant signer, the app\'s own', () => {
  /** A hook that recognises a user by a plain cookie (as a test stands in for any sign-in). */
  const plainIdentity: GatewayIdentity = {
    whoIs(headers) {
      const user = /(?:^|; )who=([^;]+)/.exec(headers.cookie ?? '')?.[1];
      if (!user) return null;
      return { user, org: `or_${user}`, sid: `se_${user}`, threadFor: (app) => (app ? `th_${user}_${app}` : undefined) };
    },
  };

  async function startWith(identity: GatewayIdentity | null, threadGrants: ThreadGrants | null) {
    const sessions = new SessionManager({ threadGrants });
    const app = createExpressServer({ sessionManager: sessions, identity });
    server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server!.once('listening', r));
    return { sessions, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  }

  it('a session belongs to the user the hook recognises, continues the thread it names, and the grant is the signer\'s', async () => {
    const signed: ThreadGrantClaims[] = [];
    const { url, sessions } = await startWith(plainIdentity, { sign: (claims) => { signed.push(claims); return 'grant-for-test'; } });
    expect((await connect(url, 'app=harbour')).status).toBe(401);
    const c = await connect(url, 'app=harbour&thread=someone-elses', 'who=us_b');
    expect(c.status).toBe(200);
    expect(sessions.getIdentity(c.sessionId!)).toEqual({ user: 'us_b', org: 'or_us_b', sid: 'se_us_b' });
    const claimed = sessions.claimSession('agent-1', c.sessionId!);
    expect(claimed.thread).toEqual({ id: 'th_us_b_harbour', grant: 'grant-for-test' });
    expect(signed).toEqual([{ thread: 'th_us_b_harbour', session: c.sessionId, user: 'us_b', org: 'or_us_b' }]);
  });

  it('with no hook the gateway is open, and with no signer no grant is given', async () => {
    const { url, sessions } = await startWith(null, null);
    const c = await connect(url, 'thread=th_named_123');
    expect(c.status).toBe(200);
    expect(sessions.getIdentity(c.sessionId!)).toBeNull();
    expect(sessions.claimSession('agent-1', c.sessionId!).thread).toEqual({ id: 'th_named_123' });
  });
});
