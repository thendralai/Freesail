// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { DIAL_DRAG_SWEEP, DIAL_MAX_STEPS, DIAL_SWEEP, DialTurn, settledDialValue, dialAngle, dialRange, dialSteps, dialValueAt, formatDialValue, snapDialValue } from './dial.js';

/** A hand on the face, `angle` radians clockwise from up, `r` metres from the centre. */
const hand = (angle: number, r = 0.03) => [r * Math.sin(angle), r * Math.cos(angle)] as const;

describe('dial range', () => {
  it('is 0 to 10 in steps of 1 unless the agent says otherwise', () => {
    expect(dialRange()).toEqual({ min: 0, max: 10, step: 1 });
    expect(dialRange(1, 8, 0.5)).toEqual({ min: 1, max: 8, step: 0.5 });
  });

  it('picks a round step for a span with none, and mends a range that makes no sense', () => {
    expect(dialRange(0, 60).step).toBe(10);
    expect(dialRange(0, 8).step).toBe(1);
    expect(dialRange(5, 5, 1)).toEqual({ min: 5, max: 6, step: 1 });
    expect(dialRange(0, 10, -2).step).toBe(1);
    expect(dialSteps(dialRange(0, 1e6, 0.001))).toBeLessThanOrEqual(DIAL_MAX_STEPS);
  });

  it('coarsens a step too fine for a hand to a round one, at most 40 steps', () => {
    expect(DIAL_MAX_STEPS).toBe(40);
    expect(dialRange(0, 100, 1).step).toBe(2.5);
    expect(dialRange(0, 24, 0.25).step).toBe(1);
    expect(dialRange(0, 40, 1).step).toBe(1);
    expect(dialSteps(dialRange(0, 100, 1))).toBe(40);
  });
});

describe('dial values and angles', () => {
  const hours = dialRange(0, 8, 0.5);

  it('snaps a value onto a step, within the ends', () => {
    expect(snapDialValue(3.3, hours)).toBe(3.5);
    expect(snapDialValue(12, hours)).toBe(8);
    expect(snapDialValue(-1, hours)).toBe(0);
    expect(snapDialValue('four', hours)).toBe(0);
    expect(snapDialValue(0.3, dialRange(0, 1, 0.1))).toBe(0.3); // no 0.30000000000000004
  });

  it('sweeps from lower left over the top to lower right', () => {
    expect(dialAngle(0, hours)).toBeCloseTo(-DIAL_SWEEP / 2);
    expect(dialAngle(4, hours)).toBeCloseTo(0);
    expect(dialAngle(8, hours)).toBeCloseTo(DIAL_SWEEP / 2);
    expect(dialValueAt(dialAngle(5.5, hours) + 0.01, hours)).toBe(5.5);
  });

  it('shows a value to its step', () => {
    expect(formatDialValue(4, hours)).toBe('4.0');
    expect(formatDialValue(4, dialRange(0, 10, 1))).toBe('4');
    expect(formatDialValue(0.25, dialRange(0, 1, 0.25))).toBe('0.25');
  });
});

describe('turning a dial', () => {
  it('taken at the rim, turns by as much as the hand goes round the centre', () => {
    const turn = new DialTurn(0, ...hand(0.4), 0.03);
    expect(turn.mode).toBe('around');
    expect(turn.move(...hand(0.9))).toBeCloseTo(0.5);
    expect(turn.move(...hand(0.6))).toBeCloseTo(0.2); // back again
  });

  it('carries on round past the bottom without jumping, and stops at its ends', () => {
    const turn = new DialTurn(2, ...hand(Math.PI - 0.1), 0.03);
    expect(turn.move(...hand(-Math.PI + 0.1))).toBeCloseTo(2.2); // across the bottom, still clockwise
    expect(turn.move(...hand(-2))).toBeCloseTo(DIAL_SWEEP / 2); // held at the end
    // Turned back after reaching an end, it comes back at once.
    expect(turn.move(...hand(-2.3))).toBeCloseTo(DIAL_SWEEP / 2 - 0.3);
  });

  it('ignores a hand passing over the centre', () => {
    const turn = new DialTurn(0, ...hand(0), 0.03);
    expect(turn.move(0.001, -0.001)).toBe(0);
    expect(turn.move(...hand(0.3))).toBeCloseTo(0.3);
  });

  it('taken near the middle (a pinch from afar), turns as the point moves sideways', () => {
    const turn = new DialTurn(0, 0.002, 0, 0.03);
    expect(turn.mode).toBe('sideways');
    expect(turn.move(0.002 + DIAL_DRAG_SWEEP / 3, 0.05)).toBeCloseTo(DIAL_SWEEP / 3);
    expect(turn.move(-1, 0)).toBeCloseTo(-DIAL_SWEEP / 2);
  });
});

describe('letting go of a dial', () => {
  it('keeps the value it had a moment before release: the finger leaving does not turn it', () => {
    const steps = [{ at: 1.0, value: 5 }, { at: 1.5, value: 5.5 }, { at: 2.95, value: 6 }];
    expect(settledDialValue(steps, 3.0, 4)).toBe(5.5);
    expect(settledDialValue(steps, 3.2, 4)).toBe(6);
    expect(settledDialValue([{ at: 0.95, value: 7 }], 1.0, 4)).toBe(4); // a flick on release: back to where it was taken
  });
});
