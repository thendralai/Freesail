// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview When a hand's near pointers take over from its ray
 *
 * Each hand has a ray for things out of reach and near pointers for things in
 * reach: the fingertip (poke) and the palm (grab). The one in charge gets the
 * pinch, and while a near one is in charge the ray is hidden. Meta's hands
 * guidance: "As the user moves their hand toward the panel, switch to direct
 * touch. As the user pulls back, fall back to ray casting." Reaching decides,
 * not merely being near something.
 *
 * So the near pointers reach out only a little while the ray is on something
 * out of reach (the hand is pointing at it), and their usual distance
 * otherwise: when the ray is on nothing, or on something in reach (the hand
 * is reaching for it). Once a near pointer has taken over, it keeps its usual
 * distance until the hand pulls back out of it, so the handoff doesn't flicker.
 * A renderer reads the inputs from its own input system each frame and sets
 * its near pointers' ranges from the result.
 */

/** Beyond this, what the ray is on is out of reach: the hand is pointing, not reaching (m). */
export const POINTING_BEYOND = 0.3;
/** How far the fingertip's poke hover reaches, usually (m). */
export const TOUCH_RANGE = 0.07;
/** How far the palm's grab reaches, usually (m). */
export const GRAB_RANGE = 0.07;
/** How far either reaches while the hand points at something out of reach: only a real reach (m). */
export const POINTING_NEAR_RANGE = 0.03;

export type NearPointer = 'touch' | 'grab';

/** One hand's input this frame. */
export interface NearFarInputs {
  /** Distance from the hand to what its ray is on, metres; null for nothing. */
  rayHitDistance: number | null;
  /** The near pointer in charge of this hand now, if any. */
  nearActive: NearPointer | null;
}

export interface NearRanges {
  touch: number;
  grab: number;
}

/** How far each near pointer of one hand reaches this frame. Pure, so it is easy to test. */
export function nearRanges(input: NearFarInputs): NearRanges {
  const pointing = input.rayHitDistance !== null && input.rayHitDistance > POINTING_BEYOND;
  return {
    touch: pointing && input.nearActive !== 'touch' ? POINTING_NEAR_RANGE : TOUCH_RANGE,
    grab: pointing && input.nearActive !== 'grab' ? POINTING_NEAR_RANGE : GRAB_RANGE,
  };
}
