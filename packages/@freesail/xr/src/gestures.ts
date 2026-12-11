// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR — gesture contract for spatial components
 *
 * Every interactive spatial component must be fully usable both within reach
 * (near) and from a distance (far), using only gestures Quest recognises
 * reliably. Thumb microgestures are not available on the web and are never
 * part of a contract. Rotation is driven by hand position, never wrist roll.
 */

/** Gestures within reach (about 0.6 m seated). */
export const NEAR_GESTURES = ['poke', 'grab'] as const;
export type NearGesture = (typeof NEAR_GESTURES)[number];

/**
 * Gestures from a distance. `pinch` is a select by hand ray, controller ray
 * or gaze + pinch (Meta VR Glasses); IWSDK routes them through one path.
 */
export const FAR_GESTURES = ['pinch', 'pinch-drag', 'distance-grab'] as const;
export type FarGesture = (typeof FAR_GESTURES)[number];

/**
 * What a spatial component declares. Components the user never operates
 * directly (layout groups, drop targets, read-only displays) declare
 * `'display-only'`.
 */
export type GestureContract =
  | { near: readonly NearGesture[]; far: readonly FarGesture[] }
  | 'display-only';

/**
 * Check a component's gesture contract. Returns an error string, or null when
 * the contract is valid.
 */
export function validateGestureContract(componentName: string, contract: unknown): string | null {
  if (contract === 'display-only') return null;
  if (typeof contract !== 'object' || contract === null) {
    return `${componentName}: missing gesture contract (declare { near, far } or 'display-only')`;
  }
  const { near, far } = contract as { near?: unknown; far?: unknown };
  if (!Array.isArray(near) || near.length === 0) {
    return `${componentName}: needs at least one near gesture (${NEAR_GESTURES.join(', ')})`;
  }
  if (!Array.isArray(far) || far.length === 0) {
    return `${componentName}: needs at least one far gesture (${FAR_GESTURES.join(', ')})`;
  }
  const badNear = near.filter((g) => !(NEAR_GESTURES as readonly string[]).includes(g));
  if (badNear.length > 0) return `${componentName}: unsupported near gesture(s): ${badNear.join(', ')}`;
  const badFar = far.filter((g) => !(FAR_GESTURES as readonly string[]).includes(g));
  if (badFar.length > 0) return `${componentName}: unsupported far gesture(s): ${badFar.join(', ')}`;
  return null;
}
