// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR: points the user picked out in the room
 *
 * When the user pinches at something in the room (a toy, a pile of
 * magazines), the headset makes a temporary anchor target for that spot,
 * `point-1`, `point-2`, ... The agent can name it like any anchor
 * (`spatial: { anchor: "point-1" }` puts a surface beside it), ask for the
 * photo taken at that moment (`get_photo` with `of`), or refer to
 * it later. Points expire after a while; only their ids and descriptions ever
 * reach the agent, never the coordinates.
 */

import { add, horizontal, normalize, scale, sub, yawFacing, type Vec3 } from './math.js';
import type { SurfacePose, ViewerState } from './placement.js';

export interface PointTarget {
  /** 'point-1', 'point-2', ... */
  id: string;
  position: Vec3;
  /** What it is on or is, if the headset recognised it: a table id, a wall id, an object label. */
  on?: string;
  label?: string;
  createdAt: number;
}

/** How long a point stays usable, ms. */
export const POINT_TTL_MS = 10 * 60_000;
/** How many points are kept at once (the oldest goes first). */
export const MAX_POINTS = 5;

export class PointTargets {
  private readonly points: PointTarget[] = [];
  private counter = 0;

  /** `inUse(id)`: something is anchored to that point, so it is kept however old it is. */
  constructor(private readonly inUse: (id: string) => boolean = () => false) {}

  /** Add a point the user picked out; returns it. */
  add(position: Vec3, now: number, info: { on?: string; label?: string } = {}): PointTarget {
    this.prune(now);
    const point: PointTarget = { id: `point-${++this.counter}`, position, createdAt: now, ...info };
    this.points.push(point);
    // Too many: the oldest go first, but never one something is anchored to.
    for (let i = 0; i < this.points.length && this.points.length > MAX_POINTS; ) {
      if (this.points[i] !== point && !this.inUse(this.points[i]!.id)) this.points.splice(i, 1);
      else i++;
    }
    return point;
  }

  get(id: string, now: number): PointTarget | undefined {
    this.prune(now);
    return this.points.find((p) => p.id === id);
  }

  /** Move points whose coordinates changed under them (see shift.ts); `move` returns the new position, or undefined to leave one. */
  move(move: (point: PointTarget) => Vec3 | undefined): void {
    for (const p of this.points) {
      const to = move(p);
      if (to) p.position = to;
    }
  }

  /** The live points, oldest first. */
  list(now: number): PointTarget[] {
    this.prune(now);
    return this.points.slice();
  }

  private prune(now: number): void {
    for (let i = this.points.length - 1; i >= 0; i--) {
      const p = this.points[i]!;
      if (now - p.createdAt > POINT_TTL_MS && !this.inUse(p.id)) this.points.splice(i, 1);
    }
  }
}

/**
 * A pinch counts as pointing at the room only along roughly where the user
 * is looking, degrees off their gaze. People look at what they point at; a
 * pinch towards themselves (Quest's system menu) or off to the side is
 * something else.
 */
export const POINTABLE_DEG = 55;

/** Whether a pinch ray in `direction` is roughly where the user is looking. */
export function isPointingWhereLooking(viewer: ViewerState, direction: Vec3): boolean {
  const len = Math.hypot(direction.x, direction.y, direction.z);
  const flen = Math.hypot(viewer.forward.x, viewer.forward.y, viewer.forward.z);
  if (len === 0 || flen === 0) return false;
  const cos = (direction.x * viewer.forward.x + direction.y * viewer.forward.y + direction.z * viewer.forward.z) / (len * flen);
  return cos >= Math.cos((POINTABLE_DEG * Math.PI) / 180);
}

/** Gap between a point and a surface placed beside it, metres. */
const POINT_GAP = 0.08;

/**
 * Place a surface beside a point the user picked out: upright, facing the
 * user, a little above it and to their right of it (as they see it), so it
 * labels the thing without covering it.
 */
export function placeBesidePoint(point: PointTarget, viewer: ViewerState, width: number, side: 1 | -1 = 1): SurfacePose {
  const toPoint = horizontal(sub(point.position, viewer.head));
  const right = normalize({ x: -toPoint.z, y: 0, z: toPoint.x });
  const position = add(add(point.position, scale(right, side * (width / 2 + POINT_GAP))), { x: 0, y: 0.12, z: 0 });
  return { position, yaw: yawFacing(position, viewer.head), presentation: 'upright' };
}
