// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { LEVER_RELEASE_SETTLE, LEVER_THROW, LeverPull, leverRest, stepLever } from './lever.js';

/** A hand on the knob of a handle at `angle`, `r` metres from the hinge. */
const hand = (angle: number, r = 0.08) => [r * Math.sin(angle), r * Math.cos(angle)] as const;

describe('lever', () => {
  it('rests up when off and down when on', () => {
    expect(leverRest(false)).toBe(LEVER_THROW);
    expect(leverRest(true)).toBe(-LEVER_THROW);
  });

  it('turns with the hand around the hinge, between its stops', () => {
    const pull = new LeverPull(leverRest(false), ...hand(LEVER_THROW));
    expect(pull.move(...hand(0))).toBeCloseTo(0);
    expect(pull.move(...hand(-1.2))).toBeCloseTo(-LEVER_THROW); // held at the stop
  });

  it('follows how far the hand moved, not where it grabbed', () => {
    // Grabbed low on the arm, below the knob: a small move still turns it by as much.
    const pull = new LeverPull(leverRest(false), ...hand(0.2, 0.03));
    expect(pull.move(...hand(0.1, 0.03))).toBeCloseTo(LEVER_THROW - 0.1);
  });

  it('clicks over when let go past halfway, and falls back short of it', () => {
    const over = new LeverPull(leverRest(false), ...hand(LEVER_THROW));
    over.move(...hand(-0.05));
    expect(over.settle(false)).toBe(true);
    const short = new LeverPull(leverRest(false), ...hand(LEVER_THROW));
    short.move(...hand(0.2));
    expect(short.settle(false)).toBe(false);
    const back = new LeverPull(leverRest(true), ...hand(-LEVER_THROW));
    back.move(...hand(0.1));
    expect(back.settle(true)).toBe(false);
  });

  it('flips on a tap (a poke, or a pinch from afar) that hardly moves it', () => {
    const tap = new LeverPull(leverRest(false), ...hand(LEVER_THROW));
    tap.move(...hand(LEVER_THROW - 0.02));
    expect(tap.settle(false)).toBe(true);
    expect(new LeverPull(leverRest(true), ...hand(-LEVER_THROW)).settle(true)).toBe(false);
  });

  it('does not flip when pulled partway and brought back to where it started', () => {
    const pull = new LeverPull(leverRest(false), ...hand(LEVER_THROW));
    pull.move(...hand(0.2));
    pull.move(...hand(LEVER_THROW - 0.02));
    expect(pull.settle(false)).toBe(false);
  });

  it('within reach, a hand brushing it or passing by does nothing; only a tap from afar flips it', () => {
    const brush = new LeverPull(leverRest(false), ...hand(LEVER_THROW));
    brush.move(...hand(LEVER_THROW - 0.02));
    expect(brush.settle(false, { tap: false })).toBe(false);
    expect(new LeverPull(leverRest(true), ...hand(-LEVER_THROW)).settle(true, { tap: false })).toBe(true);
    // A real pull still flips it within reach.
    const pull = new LeverPull(leverRest(false), ...hand(LEVER_THROW));
    pull.move(...hand(-0.1));
    expect(pull.settle(false, { tap: false })).toBe(true);
  });

  it('a hand close to the hinge turns it as if at the tip, not wildly', () => {
    const reach = 0.06;
    // Two centimetres up, a centimetre off the surface: around the hinge that is more than 60 degrees.
    const near = new LeverPull(leverRest(false), 0, 0.01, reach);
    const angle = near.move(-0.02, 0.01);
    expect(LEVER_THROW - angle).toBeLessThan(0.4);
    expect(near.settle(false, { tap: false })).toBe(false);
  });

  it('what the hand does as it leaves is not a choice: it is taken where it was just before', () => {
    const pull = new LeverPull(leverRest(false), ...hand(LEVER_THROW));
    pull.move(...hand(0.15), 0.5);
    // The hand drops away as it lets go, sweeping the handle past halfway.
    pull.move(...hand(-0.2), 0.95);
    expect(pull.settle(false, { releasedAt: 1 })).toBe(false);
    // Held past halfway for a moment, then let go: it clicks over.
    const held = new LeverPull(leverRest(false), ...hand(LEVER_THROW));
    held.move(...hand(-0.2), 0.5);
    expect(held.settle(false, { releasedAt: 0.5 + LEVER_RELEASE_SETTLE + 0.1 })).toBe(true);
  });

  it('eases to where it was left, so a change made by the agent is seen', () => {
    let a = leverRest(false);
    a = stepLever(a, leverRest(true), 1 / 60);
    expect(a).toBeLessThan(LEVER_THROW);
    expect(a).toBeGreaterThan(0);
    for (let i = 0; i < 60; i++) a = stepLever(a, leverRest(true), 1 / 60);
    expect(a).toBeCloseTo(-LEVER_THROW, 2);
  });
});
