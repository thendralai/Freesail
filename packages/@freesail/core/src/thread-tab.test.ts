// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { ThreadTab, type TabChannel } from './thread-tab.js';

describe('ThreadTab', () => {
  /** Tabs of one browser: a channel each, joined. */
  function browser() {
    const all: Array<{ listeners: Set<(e: { data: unknown }) => void> }> = [];
    return (): TabChannel => {
      const me = { listeners: new Set<(e: { data: unknown }) => void>() };
      all.push(me);
      return {
        postMessage: (data) => { for (const other of all) if (other !== me) for (const l of other.listeners) l({ data }); },
        addEventListener: (_t, l) => { me.listeners.add(l); },
        removeEventListener: (_t, l) => { me.listeners.delete(l); },
        close: () => {},
      };
    };
  }

  it('a thread opened in another tab moves there; Use here takes it back', () => {
    const channel = browser();
    const told: string[] = [];
    const first = new ThreadTab('th_a', { onElsewhere: () => told.push('first'), channel: channel() });
    const second = new ThreadTab('th_a', { onElsewhere: () => told.push('second'), channel: channel() });
    const other = new ThreadTab('th_b', { onElsewhere: () => told.push('other'), channel: channel() });
    first.claim();
    other.claim();
    second.claim();
    expect(told).toEqual(['first']);
    expect(first.here).toBe(false);
    first.claim();
    expect(told).toEqual(['first', 'second']);
    expect(first.here).toBe(true);
    first.dispose(); second.dispose(); other.dispose();
  });

  it('without a channel, every tab carries on', () => {
    const tab = new ThreadTab('th_a', { onElsewhere: () => { throw new Error('never'); }, channel: null });
    tab.claim();
    expect(tab.here).toBe(true);
  });
});
