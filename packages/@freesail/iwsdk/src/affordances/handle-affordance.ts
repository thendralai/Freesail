// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A grab bar's affordance: the surface handler's own drawing
 * and input
 *
 * The grab bar takes a pinch and reports the hand; a surface handler (see
 * @freesail/xr's surface-handler.ts) may draw more and listen to the hands
 * on it, as Freesail Pro's helm draws its wheel and tells the rim from the
 * hub. The app gives FreesailXR a factory (`handleAffordance`); each bar
 * makes one affordance with it, and the handler finds it as the bar's
 * `affordance`.
 */

import type { World } from '@iwsdk/core';
import type { HandleState, Vec3 } from '@freesail/xr';
import type { PinchingHands } from './pinching-hands.js';

export type Hand = 'left' | 'right';

/** What a bar gives its affordance. */
export interface HandleAffordanceContext {
  readonly world: World;
  readonly hands: PinchingHands;
  /** The hand holding the bar's surface now (taken at the bar or at the affordance), or null. */
  holder(): Hand | null;
}

/** The surface handler's own drawing and input for one grab bar. */
export interface HandleAffordance {
  /** Whether a pinch beginning at `at` (world) takes the surface at the affordance (while it shows), when no hand holds it. */
  takes?(at: Vec3): boolean;
  /** A hand took the surface: at the bar (`atBar`), or at the affordance (just after `takes` said yes). */
  taken?(hand: Hand, atBar: boolean): void;
  /** Whether a pinch that flickers off still holds (another hand is on the affordance too). */
  steadies?(): boolean;
  /** The bar's state: held, hovered (or lingering after a let-go), or idle. */
  setState?(state: HandleState): void;
  dispose(): void;
}

export type HandleAffordanceFactory = (context: HandleAffordanceContext) => HandleAffordance;
