// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview One live tab per thread
 *
 * A thread is continued in one tab at a time: opening it in another tab
 * moves it there, and the first is told (`onElsewhere`), stops, and offers
 * to take it back ("Use here": `claim()` again), as chat web apps do. Tabs
 * of one browser tell each other over a `BroadcastChannel`; where there is
 * none, every tab carries on as before.
 */

import type { TabChannel, ThreadTabGuard, ThreadTabOptions } from './thread-support.js';

export type { TabChannel, ThreadTabOptions } from './thread-support.js';

/** The channel the tabs of a browser talk on. */
export const THREAD_TAB_CHANNEL = 'freesail-thread-tab';

interface Claim {
  type: 'claim';
  thread: string;
  tab: string;
}

const isClaim = (m: unknown): m is Claim =>
  !!m && typeof m === 'object' && (m as Claim).type === 'claim' && typeof (m as Claim).thread === 'string' && typeof (m as Claim).tab === 'string';

function browserChannel(): TabChannel | null {
  try {
    return typeof BroadcastChannel !== 'undefined' ? (new BroadcastChannel(THREAD_TAB_CHANNEL) as unknown as TabChannel) : null;
  } catch {
    return null;
  }
}

export class ThreadTab implements ThreadTabGuard {
  /** This tab, among the browser's. */
  readonly tab = globalThis.crypto?.randomUUID?.() ?? `tab-${Math.random().toString(36).slice(2)}`;
  private readonly channel: TabChannel | null;
  private holding = false;
  private readonly listener = (event: { data: unknown }) => {
    const m = event.data;
    if (!isClaim(m) || m.thread !== this.threadId || m.tab === this.tab || !this.holding) return;
    this.holding = false;
    this.options.onElsewhere();
  };

  constructor(readonly threadId: string, private readonly options: ThreadTabOptions) {
    this.channel = options.channel !== undefined ? options.channel : browserChannel();
    this.channel?.addEventListener('message', this.listener);
  }

  /** Whether this tab has the thread. */
  get here(): boolean {
    return this.holding;
  }

  /** This tab continues the thread now: any other tab on it stops. */
  claim(): void {
    this.holding = true;
    const claim: Claim = { type: 'claim', thread: this.threadId, tab: this.tab };
    try { this.channel?.postMessage(claim); } catch { /* closed */ }
  }

  dispose(): void {
    this.holding = false;
    this.channel?.removeEventListener('message', this.listener);
    try { this.channel?.close(); } catch { /* closed */ }
  }
}
