// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { GRAB_RANGE, POINTING_BEYOND, POINTING_NEAR_RANGE, TOUCH_RANGE, nearRanges } from './near-far.js';

const usual = { touch: TOUCH_RANGE, grab: GRAB_RANGE };
const pointing = { touch: POINTING_NEAR_RANGE, grab: POINTING_NEAR_RANGE };

describe('nearRanges', () => {
  it('keeps the usual reach when the ray is on nothing', () => {
    expect(nearRanges({ rayHitDistance: null, nearActive: null })).toEqual(usual);
  });

  it('pulls the near pointers in while the hand points at something out of reach', () => {
    // A Switch 1.1 m away: a dial beside the resting hand must not take the pinch.
    expect(nearRanges({ rayHitDistance: 1.1, nearActive: null })).toEqual(pointing);
    expect(POINTING_NEAR_RANGE).toBeLessThan(TOUCH_RANGE);
  });

  it('keeps the usual reach when the ray is on something in reach (the hand is reaching for it)', () => {
    expect(nearRanges({ rayHitDistance: 0.2, nearActive: null })).toEqual(usual);
    expect(nearRanges({ rayHitDistance: POINTING_BEYOND, nearActive: null })).toEqual(usual);
  });

  it('keeps a near pointer that has taken over until the hand pulls back out of its usual reach', () => {
    expect(nearRanges({ rayHitDistance: 1.1, nearActive: 'touch' })).toEqual({ touch: TOUCH_RANGE, grab: POINTING_NEAR_RANGE });
    expect(nearRanges({ rayHitDistance: 1.1, nearActive: 'grab' })).toEqual({ touch: POINTING_NEAR_RANGE, grab: GRAB_RANGE });
  });
});
