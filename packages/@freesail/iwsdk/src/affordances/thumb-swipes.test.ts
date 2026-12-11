// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { ThumbSwipes, SWIPE_BUTTONS } from './thumb-swipes.js';

const hand = (pressed: number[], handedness = 'right', tracked = true) => ({
  handedness,
  hand: tracked ? {} : undefined,
  gamepad: { buttons: Array.from({ length: 10 }, (_, i) => ({ pressed: pressed.includes(i) })) },
});

describe('ThumbSwipes', () => {
  it('reports a swipe once, when its button goes down, with the hand that made it', () => {
    const swipes = new ThumbSwipes();
    expect(swipes.read([hand([])])).toEqual([]);
    expect(swipes.read([hand([SWIPE_BUTTONS.forward])])).toEqual([{ hand: 'right', direction: 'forward' }]);
    expect(swipes.read([hand([SWIPE_BUTTONS.forward])])).toEqual([]);
    expect(swipes.read([hand([])])).toEqual([]);
    expect(swipes.read([hand([SWIPE_BUTTONS.back], 'left')])).toEqual([{ hand: 'left', direction: 'back' }]);
    expect(swipes.read([hand([SWIPE_BUTTONS.left, SWIPE_BUTTONS.right])])).toEqual([{ hand: 'right', direction: 'left' }, { hand: 'right', direction: 'right' }]);
  });

  it('only from tracked hands (a controller is not a hand)', () => {
    const swipes = new ThumbSwipes();
    expect(swipes.read([hand([SWIPE_BUTTONS.forward], 'right', false)])).toEqual([]);
  });
});
