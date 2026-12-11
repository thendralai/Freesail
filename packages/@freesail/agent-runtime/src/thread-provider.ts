// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The thread a claimed session continues
 *
 * When a client continues a thread (one conversation over many sessions),
 * `claim_session` tells the agent which, with a grant to use a thread store
 * when the gateway signs one. A ThreadProvider opens it for the session: the
 * agent reads it at the start and adds each turn (`session.thread`, as the
 * provider's own type), and the runtime closes it when the session goes.
 * Without a provider, a session has no thread: each starts afresh.
 */

/** What `claim_session` says about the session's thread. */
export interface ClaimedThread {
  id: string;
  timeZone?: string;
  locale?: string;
  /** Signed by the gateway, for the thread store to check (see the gateway's ThreadGrants). */
  grant?: string;
}

/** A session's thread, as the runtime needs it: closed when the session goes (a store may then compact it). */
export interface AgentThread {
  readonly threadId: string;
  close(): Promise<void>;
}

/** Opens the thread a claimed session continues. */
export interface ThreadProvider {
  /** The thread for a claimed session, or undefined for none. `by`: the agent's name. */
  open(claimed: ClaimedThread, by: string): AgentThread | undefined;
  /** Whether the provider's store answers, for `health()`; leave out when it has none to check. */
  healthy?(): Promise<boolean>;
}
