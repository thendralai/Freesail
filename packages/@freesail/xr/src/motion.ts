// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR — comfort-limited motion
 *
 * Moves a surface towards its target pose no faster than the profile allows.
 * Applied every frame on the headset; grabbed surfaces are not moved.
 */

import { add, angleDelta, clamp, length, scale, sub } from './math.js';
import type { SurfacePose } from './placement.js';

/** Yaw speed limit, radians per second. */
const MAX_YAW_SPEED = Math.PI / 2;
/** Below this distance a surface is considered arrived, metres. */
const ARRIVE_EPSILON = 0.002;

/**
 * Step `current` towards `target` over `dt` seconds with smoothing, capped at
 * `maxSpeed` m/s. Presentation and pitch switch immediately (they are layout choices).
 * Returns the new pose and whether it has arrived.
 */
export function stepTowards(current: SurfacePose, target: SurfacePose, dt: number, maxSpeed: number): { pose: SurfacePose; arrived: boolean } {
  const delta = sub(target.position, current.position);
  const dist = length(delta);
  const yawDelta = angleDelta(current.yaw, target.yaw);
  if (dist < ARRIVE_EPSILON && Math.abs(yawDelta) < 1e-3) {
    return { pose: { ...target }, arrived: true };
  }
  // Ease out: cover a fraction of the remaining distance, but never exceed the speed cap.
  const eased = dist * (1 - Math.exp(-6 * dt));
  const step = Math.min(eased, maxSpeed * dt, dist);
  const position = dist > 0 ? add(current.position, scale(delta, step / dist)) : current.position;
  const yawStep = clamp(yawDelta * (1 - Math.exp(-6 * dt)), -MAX_YAW_SPEED * dt, MAX_YAW_SPEED * dt);
  return {
    pose: { position, yaw: current.yaw + yawStep, presentation: target.presentation, ...(target.pitch !== undefined ? { pitch: target.pitch } : {}) },
    arrived: false,
  };
}
