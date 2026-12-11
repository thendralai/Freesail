// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR: keeping things where they were put when the
 * headset's coordinates move
 *
 * A headset can move its tracking origin (Quest does on waking from sleep),
 * and it refines where a plane is as it learns the room. The real table has
 * not moved, but its coordinates have. Surfaces on it and points picked out
 * on it must move with it, by the same rigid shift (a turn about +Y and a
 * move), so that in the room nothing moves at all.
 */

import { add, angleDelta, centroid, deg, distance, rotateY, sub, yawOfDirection, type Vec3 } from './math.js';
import type { SceneSurface, SurfacePose } from './placement.js';

/** Where a surface is and which way it is turned, as the platform tracks it. */
export interface SurfaceFrame {
  origin: Vec3;
  /** Rotation about +Y, radians. */
  yaw: number;
}

/**
 * A rigid change of coordinates: a point `p` in the old coordinates is
 * `to + rotateY(p - from, yaw)` in the new ones.
 */
export interface Shift {
  from: Vec3;
  to: Vec3;
  yaw: number;
}

/** Below this a surface has not moved (tracking jitter, small refinements). */
export const SHIFT_MIN_METRES = 0.02;
export const SHIFT_MIN_DEG = 2;

/**
 * The surface's frame: the platform's own when it gives one (it survives the
 * outline growing), otherwise one made from the outline.
 */
export function frameOf(surface: SceneSurface): SurfaceFrame {
  if (surface.frame) return surface.frame;
  if (surface.shape === 'vertical') return { origin: surface.center, yaw: yawOfDirection(surface.normal) };
  const c = centroid(surface.footprint);
  return { origin: { x: c.x, y: surface.y, z: c.z }, yaw: 0 };
}

/** The shift that takes a surface from `before` to `after`, or null if it has not really moved. */
export function shiftBetween(before: SurfaceFrame, after: SurfaceFrame): Shift | null {
  const yaw = angleDelta(before.yaw, after.yaw);
  if (distance(before.origin, after.origin) < SHIFT_MIN_METRES && Math.abs(deg(yaw)) < SHIFT_MIN_DEG) return null;
  return { from: before.origin, to: after.origin, yaw };
}

/**
 * The shift for a new tracking origin, given where the new origin is (and how
 * it is turned) in the old coordinates, as WebXR's reference-space `reset`
 * event reports it.
 */
export function shiftForNewOrigin(origin: Vec3, yaw: number): Shift {
  return { from: origin, to: { x: 0, y: 0, z: 0 }, yaw: -yaw };
}

export function shiftPoint(p: Vec3, shift: Shift): Vec3 {
  return add(shift.to, rotateY(sub(p, shift.from), shift.yaw));
}

export function shiftPose(pose: SurfacePose, shift: Shift): SurfacePose {
  return { ...pose, position: shiftPoint(pose.position, shift), yaw: pose.yaw + shift.yaw };
}

export function shiftFrame(frame: SurfaceFrame, shift: Shift): SurfaceFrame {
  return { origin: shiftPoint(frame.origin, shift), yaw: frame.yaw + shift.yaw };
}

/** A shift big enough that it can only be the origin moving, not a plane being refined. */
export function isOriginMove(shift: Shift): boolean {
  return distance(shift.from, shift.to) > 0.1 || Math.abs(deg(shift.yaw)) > 5;
}
