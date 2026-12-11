// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview How a hand's pointer ray looks, for every renderer
 *
 * A visible beam from each hand (or controller) to exactly the point its ray
 * hits (the same intersection a pinch would select), brightening over
 * something interactive and turning blue while pinched. With nothing under
 * it, a short dim beam still shows the direction. It hides while that hand
 * is poking or grabbing up close. A renderer reads the inputs from its own
 * input system and draws the beam.
 */

export type Handedness = 'left' | 'right';

/** Inputs for one hand's ray visual, read from the platform's input each frame. */
export interface RayInputs {
  /** The hand or controller is tracked and its ray pointer is enabled. */
  active: boolean;
  /** The platform wants the ray hidden (the hand is poking or grabbing near). */
  suppressed: boolean;
  /** Distance to what the ray pointer hits, metres; null for nothing. */
  hitDistance: number | null;
  /** The user is pinching (select held). */
  pressed: boolean;
}

export interface RayVisual {
  visible: boolean;
  /** Beam length, metres. */
  length: number;
  /** Target opacity, 0–1. */
  opacity: number;
  color: 'idle' | 'hover' | 'pressed';
}

/** Beam length with nothing under the ray, metres. */
export const IDLE_LENGTH = 0.6;
/** Longest beam drawn, metres. */
export const MAX_LENGTH = 8;

/** Decide how one hand's ray should look. Pure, so it is easy to test. */
export function rayVisual(input: RayInputs): RayVisual {
  if (!input.active || input.suppressed) return { visible: false, length: 0, opacity: 0, color: 'idle' };
  const hit = input.hitDistance !== null && input.hitDistance > 0;
  return {
    visible: true,
    length: hit ? Math.min(input.hitDistance!, MAX_LENGTH) : IDLE_LENGTH,
    opacity: input.pressed ? 0.95 : hit ? 0.85 : 0.3,
    color: input.pressed ? 'pressed' : hit ? 'hover' : 'idle',
  };
}
