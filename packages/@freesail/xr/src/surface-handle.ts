// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The grab bar on a surface: where it sits
 *
 * Like a window's bar in Horizon OS: a slim bar below an upright surface (at
 * the near edge of one lying on a table). On one too tall to reach over or
 * under comfortably, it stands at the side nearer the middle of the user's
 * view, half way up. Pinched, it brings up the helm the surface is moved by
 * (helm.ts). It brightens on hover and is blue while pinched. The host
 * decides where the bar goes and what state it shows; a renderer draws it.
 */

import type { Vec3 } from './math.js';
import type { Presentation, SurfacePose } from './placement.js';

/**
 * Gap between the surface's edge and the bar, metres (before the surface's
 * view scale): close enough to be plainly its own (20 Nov 2026: at 3.5 cm, on
 * a far wall the journal's bar was as near a card beside it as the journal).
 */
export const HANDLE_GAP = 0.022;
/** Half the bar's length as drawn, metres (before its scale): its ends are checked too. */
export const HANDLE_HALF_LENGTH = 0.065;

export type HandleState = 'idle' | 'hover' | 'held';

/**
 * Which side the bar is on: 0 its usual place (below, or above a standing
 * surface's top), 1 right, -1 left, 2 above an upright one's top.
 */
export type HandleSide = 0 | 1 | -1 | 2;

/**
 * Where a surface's bar may go, in order of preference: its usual place, then
 * the side nearer the middle of the user's view (a surface to their right has
 * it on its left), then the other side, then above an upright one. The host
 * takes the first that is plainly the surface's own as the user sees it (no
 * table or other surface over it, none nearer it). Lying flat, only its near
 * edge. `towardsUser` is how far the surface is to the user's right (+) or
 * left (-), along its own right.
 */
export function barSides(presentation: Presentation, towardsUser: number): HandleSide[] {
  if (presentation === 'flat') return [0];
  const near: HandleSide = towardsUser > 0 ? -1 : 1;
  const far: HandleSide = near === 1 ? -1 : 1;
  return presentation === 'standing' ? [0, near, far] : [0, near, far, 2];
}

/**
 * Whether the line from `eye` through `point` passes through the rectangle
 * with `corners` (as cornersOf gives them: -x-y, -x+y, +x-y, +x+y), grown by
 * `margin` metres each way, in front of the eye: something there covers the
 * point, or is beside it as the user sees it, or the point is over it.
 */
export function sightCrosses(eye: Vec3, point: Vec3, corners: readonly Vec3[], margin: number): boolean {
  const [a, b, c] = corners as [Vec3, Vec3, Vec3, Vec3];
  const sub = (p: Vec3, q: Vec3) => ({ x: p.x - q.x, y: p.y - q.y, z: p.z - q.z });
  const dot = (p: Vec3, q: Vec3) => p.x * q.x + p.y * q.y + p.z * q.z;
  const u = sub(c, a); // along its width
  const v = sub(b, a); // along its height
  const n = { x: u.y * v.z - u.z * v.y, y: u.z * v.x - u.x * v.z, z: u.x * v.y - u.y * v.x };
  const d = sub(point, eye);
  const facing = dot(n, d);
  if (Math.abs(facing) < 1e-9) return false;
  const t = dot(n, sub(a, eye)) / facing;
  if (t <= 0) return false;
  const hit = { x: eye.x + d.x * t - a.x, y: eye.y + d.y * t - a.y, z: eye.z + d.z * t - a.z };
  const uu = dot(u, u);
  const vv = dot(v, v);
  if (uu < 1e-12 || vv < 1e-12) return false;
  const along = dot(hit, u) / uu;
  const up = dot(hit, v) / vv;
  const mu = margin / Math.sqrt(uu);
  const mv = margin / Math.sqrt(vv);
  return along >= -mu && along <= 1 + mu && up >= -mv && up <= 1 + mv;
}

/**
 * Where the bar sits in the surface root's frame (x right, y up, +z towards
 * the user): below an upright surface, at the near edge of one lying flat,
 * just above the top of one standing on a table (its pose is its base).
 * `height` is the content's height in metres, already scaled.
 */
export function handleOffset(presentation: Presentation, height: number, gap: number, width = 0, side: HandleSide = 0): Vec3 {
  // Above an upright one's top.
  if (side === 2 && presentation === 'upright') return { x: 0, y: height / 2 + gap, z: 0.01 };
  // At the side, half way up.
  if ((side === 1 || side === -1) && presentation !== 'flat') return { x: side * (width / 2 + gap), y: presentation === 'standing' ? height / 2 : 0, z: presentation === 'standing' ? 0.02 : 0.01 };
  if (presentation === 'flat') return { x: 0, y: 0.012, z: height / 2 + gap };
  if (presentation === 'standing') return { x: 0, y: height + gap, z: 0.02 };
  return { x: 0, y: -height / 2 - gap, z: 0.01 };
}

/** Where the bar goes in the world for a surface at `pose` whose content is `height` metres tall (scaled). */
export function handlePosition(pose: SurfacePose, height: number, gap: number, width = 0, side: HandleSide = 0): Vec3 {
  const local = leant(handleOffset(pose.presentation, height, gap, width, side), pose);
  const cos = Math.cos(pose.yaw);
  const sin = Math.sin(pose.yaw);
  return {
    x: pose.position.x + local.x * cos + local.z * sin,
    y: pose.position.y + local.y,
    z: pose.position.z - local.x * sin + local.z * cos,
  };
}

/** A point in an upright surface's own frame, leant back with it (on a slope, or lying down in the air). */
function leant(local: Vec3, pose: SurfacePose): Vec3 {
  const pitch = pose.presentation === 'upright' ? pose.pitch ?? 0 : 0;
  if (pitch === 0) return local;
  // Turned about its x axis by -pitch: the top goes away from the user, the bottom comes towards them.
  const cos = Math.cos(pitch);
  const sin = Math.sin(pitch);
  return { x: local.x, y: local.y * cos + local.z * sin, z: -local.y * sin + local.z * cos };
}
