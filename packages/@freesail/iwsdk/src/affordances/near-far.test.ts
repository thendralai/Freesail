// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { GRAB_RANGE, POINTING_NEAR_RANGE, TOUCH_RANGE } from '@freesail/xr';
import { applyNearRanges } from './near-far.js';

/** A hand's IWSDK pointers, as far as the system reads them. */
function hand(rayHit: { distance: number; isVoidObject?: boolean } | null, active: 'ray' | 'touch' | 'grab' | null = null) {
  const touch = { options: { hoverRadius: 0.2 } as { hoverRadius?: number } };
  const grab = { options: {} as { radius?: number } };
  const ray = { getIntersection: () => (rayHit ? { distance: rayHit.distance, object: { isVoidObject: rayHit.isVoidObject } } : undefined) };
  const pointers = {
    getPointer: (kind: 'ray' | 'touch' | 'grab') => ({ ray, touch, grab })[kind],
    getActiveKind: () => active,
  };
  return { pointers, touch, grab };
}

describe('applyNearRanges', () => {
  it('pulls the fingertip and palm in while the ray is on something out of reach', () => {
    const h = hand({ distance: 1.1 });
    applyNearRanges(h.pointers);
    expect(h.touch.options.hoverRadius).toBe(POINTING_NEAR_RANGE);
    expect(h.grab.options.radius).toBe(POINTING_NEAR_RANGE);
  });

  it('gives them their usual reach when the ray is on nothing (IWSDK reports a far void hit)', () => {
    const h = hand({ distance: 1e7, isVoidObject: true });
    applyNearRanges(h.pointers);
    expect(h.touch.options.hoverRadius).toBe(TOUCH_RANGE);
    expect(h.grab.options.radius).toBe(GRAB_RANGE);
  });

  it('lets a fingertip that has taken over keep its reach until the hand pulls back', () => {
    const h = hand({ distance: 1.1 }, 'touch');
    applyNearRanges(h.pointers);
    expect(h.touch.options.hoverRadius).toBe(TOUCH_RANGE);
  });

  it('leaves IWSDK alone when its pointers are not where expected', () => {
    expect(() => applyNearRanges(undefined)).not.toThrow();
    expect(() => applyNearRanges({ getPointer: () => undefined })).not.toThrow();
  });
});
