// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { World } from '@iwsdk/core';
import { PinchingHands, STUCK_PINCH_MS } from './pinching-hands.js';

/** A session with a right hand whose pinch button we set, and its select events. */
function fakeSession() {
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const button = { pressed: false };
  const right = { handedness: 'right', gamepad: { buttons: [button] } };
  const session = {
    inputSources: [right] as unknown[],
    addEventListener: (type: string, fn: (e: unknown) => void) => { (listeners[type] ??= []).push(fn); },
    removeEventListener: () => {},
  };
  const emit = (type: string, e: unknown) => { for (const fn of listeners[type] ?? []) fn(e); };
  return { session, right, button, emit };
}

afterEach(() => vi.restoreAllMocks());

describe('PinchingHands', () => {
  it('a pinch whose end never came is ended once the hand\'s own button has been up longer than a flicker', () => {
    const s = fakeSession();
    const hands = new PinchingHands({ session: s.session } as unknown as World);
    hands.watch();
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    s.button.pressed = true;
    s.emit('selectstart', { inputSource: s.right });
    expect(hands.pinching('right')).toBe(true);
    // The button flickers up for a moment: still pinching.
    s.button.pressed = false;
    now += 100;
    expect(hands.pinching('right')).toBe(true);
    s.button.pressed = true;
    now += 50;
    expect(hands.pinching('right')).toBe(true);
    // Up, and no selectend: after STUCK_PINCH_MS it is let go.
    s.button.pressed = false;
    expect(hands.pinching('right')).toBe(true);
    now += STUCK_PINCH_MS + 10;
    expect(hands.pinching('right')).toBe(false);
  });

  it('a hand that goes while pinching stops pinching at once', () => {
    const s = fakeSession();
    const hands = new PinchingHands({ session: s.session } as unknown as World);
    hands.watch();
    s.button.pressed = true;
    s.emit('selectstart', { inputSource: s.right });
    expect(hands.pinching('right')).toBe(true);
    s.session.inputSources = [];
    s.emit('inputsourceschange', { added: [], removed: [s.right] });
    expect(hands.pinching('right')).toBe(false);
  });
});
