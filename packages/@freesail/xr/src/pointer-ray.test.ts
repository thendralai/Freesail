// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { rayVisual, IDLE_LENGTH, MAX_LENGTH } from './pointer-ray.js';

const base = { active: true, suppressed: false, hitDistance: null, pressed: false };

describe('rayVisual', () => {
  it('reaches exactly to what the hand points at, bright, when over something interactive', () => {
    expect(rayVisual({ ...base, hitDistance: 1.37 })).toEqual({ visible: true, length: 1.37, opacity: 0.85, color: 'hover' });
  });

  it('shows a short dim beam for direction when nothing is under it', () => {
    expect(rayVisual(base)).toEqual({ visible: true, length: IDLE_LENGTH, opacity: 0.3, color: 'idle' });
  });

  it('turns blue and solid while pinched (e.g. dragging a card)', () => {
    const v = rayVisual({ ...base, hitDistance: 2.4, pressed: true });
    expect(v.color).toBe('pressed');
    expect(v.opacity).toBeGreaterThan(0.9);
  });

  it('hides while the hand pokes or grabs up close, and when the hand is not tracked', () => {
    expect(rayVisual({ ...base, suppressed: true, hitDistance: 0.3 }).visible).toBe(false);
    expect(rayVisual({ ...base, active: false, hitDistance: 1 }).visible).toBe(false);
  });

  it('caps very long rays', () => {
    expect(rayVisual({ ...base, hitDistance: 40 }).length).toBe(MAX_LENGTH);
  });
});
