// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR — minimal vector maths
 *
 * Plain objects and pure functions so the spatial core stays free of three.js.
 * Coordinates are right-handed, metres, +Y up (WebXR convention).
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Vec2 {
  x: number;
  z: number;
}

export const vec3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const scale = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
export const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
export const distance = (a: Vec3, b: Vec3): number => length(sub(a, b));
export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function normalize(a: Vec3): Vec3 {
  const len = length(a);
  return len > 1e-9 ? scale(a, 1 / len) : { x: 0, y: 0, z: -1 };
}

/** The horizontal (XZ) part of a direction, normalised; -Z if degenerate. */
export function horizontal(a: Vec3): Vec3 {
  return normalize({ x: a.x, y: 0, z: a.z });
}

/** Rotate a vector about +Y by `angle` radians (positive turns -Z towards -X, i.e. left). */
export function rotateY(a: Vec3, angle: number): Vec3 {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return { x: a.x * c + a.z * s, y: a.y, z: -a.x * s + a.z * c };
}

/**
 * Yaw (rotation about +Y, radians) that turns an object's local +Z towards
 * `to` when standing at `from`. Panels face +Z, so this makes them face `to`.
 */
export function yawFacing(from: Vec3, to: Vec3): number {
  return Math.atan2(to.x - from.x, to.z - from.z);
}

/** Yaw that turns local +Z to point along direction `dir`. */
export function yawOfDirection(dir: Vec3): number {
  return Math.atan2(dir.x, dir.z);
}

/** Smallest signed difference between two angles, radians, in (-π, π]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

export const deg = (radians: number): number => (radians * 180) / Math.PI;
export const rad = (degrees: number): number => (degrees * Math.PI) / 180;

/** Closest point to `p` on segment ab (XZ plane). */
function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const abx = b.x - a.x;
  const abz = b.z - a.z;
  const len2 = abx * abx + abz * abz;
  const t = len2 > 0 ? clamp(((p.x - a.x) * abx + (p.z - a.z) * abz) / len2, 0, 1) : 0;
  return { x: a.x + abx * t, z: a.z + abz * t };
}

/** Whether `p` lies inside polygon `poly` (XZ plane, any winding). */
export function pointInPolygon(p: Vec2, poly: readonly Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if ((a.z > p.z) !== (b.z > p.z) && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Closest point to `p` within polygon `poly` (XZ plane). */
export function closestPointInPolygon(p: Vec2, poly: readonly Vec2[]): Vec2 {
  if (poly.length === 0) return p;
  if (pointInPolygon(p, poly)) return p;
  let best = poly[0]!;
  let bestD = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const c = closestOnSegment(p, poly[j]!, poly[i]!);
    const d = Math.hypot(c.x - p.x, c.z - p.z);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

/** Vertex average of a polygon (XZ plane). */
export function centroid(poly: readonly Vec2[]): Vec2 {
  if (poly.length === 0) return { x: 0, z: 0 };
  let x = 0;
  let z = 0;
  for (const v of poly) {
    x += v.x;
    z += v.z;
  }
  return { x: x / poly.length, z: z / poly.length };
}
