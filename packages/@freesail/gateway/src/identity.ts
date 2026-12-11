// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Who a session belongs to: the gateway's identity hook
 *
 * Without an identity hook the gateway is open: anyone with a session id may
 * use it, and a session continues the thread its URL names. With one, every
 * browser request must come from a user the hook recognises, a session
 * belongs to that user, and it continues their thread for the app, whatever
 * the URL names. Separately, a thread grant signer gives the agent that claims
 * a session with a thread a signed grant to use a thread store. The gateway
 * stores none of it beyond the live session.
 */

import type { SessionIdentity } from './session.js';

/** The user a browser request comes from, as the identity hook recognised them. */
export interface RequestUser extends SessionIdentity {
  /**
   * The thread a session of theirs continues for `app`: the one `ticket` names
   * (when it is theirs, for that app), else theirs for the app; undefined for none.
   */
  threadFor(app: string | undefined, ticket: string | undefined): string | undefined;
}

/** Recognises the user a browser request comes from. */
export interface GatewayIdentity {
  /** Who sent a request, from its headers (a signed cookie, say), or null when it names no one. */
  whoIs(headers: { cookie?: string | undefined }): RequestUser | null;
}

/** What a thread grant says: the thread, the session it was granted for, and who the session belongs to. */
export interface ThreadGrantClaims {
  thread: string;
  session: string;
  user?: string;
  org?: string;
  userKind?: 'anonymous' | 'passkey';
  timeZone?: string;
  locale?: string;
}

/** Signs the grant given to the agent that claims a session with a thread. */
export interface ThreadGrants {
  sign(claims: ThreadGrantClaims): string;
}
