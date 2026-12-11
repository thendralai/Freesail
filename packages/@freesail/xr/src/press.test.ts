// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { PressGate, SESSION_SETTLE_MS, stepButtonTravel } from './press.js';

describe('PressGate', () => {
  it('ignores presses just after a session starts (the pinch that pressed Enter XR), then accepts them', () => {
    const gate = new PressGate();
    expect(gate.accepts(0)).toBe(true);
    gate.quiet(SESSION_SETTLE_MS, 1000);
    expect(gate.accepts(1500)).toBe(false);
    expect(gate.accepts(2000)).toBe(true);
    gate.quiet(SESSION_SETTLE_MS, 3000);
    gate.quiet(0, 3100);
    expect(gate.accepts(3100)).toBe(true);
  });
});

describe('push button travel', () => {
  it('goes down fast while pressed and springs back slower when let go', () => {
    let d = 0;
    for (let i = 0; i < 6; i++) d = stepButtonTravel(d, true, 1 / 60);
    expect(d).toBeGreaterThan(0.9);
    let up = d;
    up = stepButtonTravel(up, false, 1 / 60);
    expect(d - up).toBeLessThan(stepButtonTravel(0, true, 1 / 60)); // the spring is slower than the push
    for (let i = 0; i < 60; i++) up = stepButtonTravel(up, false, 1 / 60);
    expect(up).toBeLessThan(0.01);
  });
});
