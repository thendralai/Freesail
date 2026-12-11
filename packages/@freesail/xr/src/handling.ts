// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR: where a surface lands when the user lets go
 *
 * The user can carry a whole surface (by its grab bar) and put it down. Let
 * go near a wall or a table and it snaps onto it, like putting a surface up or a
 * tray down; anywhere else it stays where it was let go, facing the user.
 * Only the target's id ever reaches the agent, never a pose.
 */

import { add, closestPointInPolygon, dot, horizontal, pointInPolygon, scale, sub, yawFacing, yawOfDirection, clamp, type Vec3 } from './math.js';
import { liesAlong, onFace, sightFloor, SIGHT_DROP, STANDING_DEPTH, TABLE_NEAREST, wallStandOff, type AnchorMode, type HorizontalSceneSurface, type SceneSurface, type SurfacePose, type VerticalSceneSurface, type ViewerState } from './placement.js';
import type { SurfaceOrientation } from './types.js';

/** How close to a wall a surface must be let go to snap onto it, metres. */
export const SNAP_WALL_DISTANCE = 0.4;
/** How far above a table a surface may be let go and still land on it, metres. */
export const SNAP_TABLE_HEIGHT = 0.4;
/**
 * Asked to lie down in the air (no table under it): it leans back like a
 * lectern by this much, radians from upright, below the eyes by at least
 * AIR_LEAN_DROP metres, so the user looks down onto it.
 */
export const AIR_LEAN = Math.PI / 4;
export const AIR_LEAN_DROP = 0.3;

export interface SnapOptions {
  /** Being pulled off this one: it doesn't snap straight back. */
  leaving?: string;
  /**
   * How close in front of a wall it must come to go onto it, metres (default
   * SNAP_WALL_DISTANCE, for letting go by hand). A step by thumb passes a small
   * one, so the surface goes onto the wall only when the step reaches it.
   */
  wallReach?: number;
  /**
   * The surface's size as drawn (metres): on a wall it is kept wholly on it,
   * slid along or up and down as needed, never hanging past an edge.
   */
  size?: { width: number; height: number };
}

export interface DropResult {
  pose: SurfacePose;
  /** The table or wall it landed on, if any. */
  targetId?: string;
  /** 'surface' on a table or wall; 'world' where it was let go. */
  mode: AnchorMode;
}

/** Where a surface lands when let go at `point`. */
export function snapDrop(point: Vec3, viewer: ViewerState, scene: readonly SceneSurface[], orientation?: SurfaceOrientation, contentDepth = 0.3, options: SnapOptions = {}): DropResult {
  const { leaving, wallReach = SNAP_WALL_DISTANCE, size } = options;
  let best: { gap: number; result: DropResult } | null = null;
  const consider = (gap: number, result: DropResult) => {
    if (!best || gap < best.gap) best = { gap, result };
  };

  for (const s of scene) {
    if (s.id === leaving) continue;
    if (s.shape === 'vertical') {
      // The wall's normal, facing into the room (towards the user).
      let normal = horizontal(s.normal);
      if (dot(sub(viewer.head, s.center), normal) < 0) normal = scale(normal, -1);
      const tangent = { x: -normal.z, y: 0, z: normal.x };
      const along = dot(sub(point, s.center), tangent);
      // On its face at the height it was let go: on a slope, where the slope is there, lying along it if near and small enough.
      const faceAt = (a: number, y: number): SurfacePose => {
        const onSlope = onFace(s, viewer, a, y);
        const { pitch: _pitch, ...upright } = onSlope;
        return onSlope.pitch !== undefined && (orientation === 'vertical' || (orientation === undefined && !liesAlong(onSlope.position, viewer, contentDepth))) ? upright : onSlope;
      };
      const face = faceAt(along, point.y);
      const gap = dot(sub(point, face.position), normal) + wallStandOff(s);
      // In front of it within reach, or just behind it (a step that went through).
      if (gap > wallReach || gap < -SNAP_WALL_DISTANCE || Math.abs(along) > s.halfWidth || point.y < s.bottomY || point.y > s.topY) continue;
      // Wholly on the wall: slid in from an edge it would hang past (centred where it is wider than the wall).
      const fit = (v: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : clamp(v, lo, hi));
      const placed = size
        ? faceAt(fit(along, -s.halfWidth + size.width / 2, s.halfWidth - size.width / 2), fit(point.y, s.bottomY + size.height / 2, s.topY - size.height / 2))
        : face;
      consider(Math.abs(gap), { pose: placed, targetId: s.id, mode: 'surface' });
    } else if (s.kind !== 'floor') {
      const above = point.y - s.y;
      if (above < -0.05 || above > SNAP_TABLE_HEIGHT || !pointInPolygon({ x: point.x, z: point.z }, s.footprint)) continue;
      const position = { x: point.x, y: s.y + 0.005, z: point.z };
      // It lies on the table if near and small enough to use there, or when asked to; else it stands.
      const presentation = orientation === 'vertical' || (orientation === undefined && !liesAlong(position, viewer, contentDepth)) ? 'standing' : 'flat';
      consider(Math.abs(above), { pose: { position, yaw: yawFacing(position, viewer.head), presentation }, targetId: s.id, mode: 'surface' });
    }
  }
  if (best) return (best as { result: DropResult }).result;
  return { pose: inTheAir(point, viewer, orientation), mode: 'world' };
}

/** A surface in the air facing the user: upright, or asked to lie down, leaning back below the eyes. */
export function inTheAir(point: Vec3, viewer: ViewerState, orientation?: SurfaceOrientation): SurfacePose {
  if (orientation !== 'horizontal') return { position: point, yaw: yawFacing(point, viewer.head), presentation: 'upright' };
  const position = { ...point, y: Math.min(point.y, viewer.head.y - AIR_LEAN_DROP) };
  return { position, yaw: yawFacing(position, viewer.head), presentation: 'upright', pitch: AIR_LEAN };
}

/**
 * Keep a carried surface within reach of comfort: never closer than `min` or
 * further than `max` from the eyes (horizontally), so it can't be lost behind
 * the user or pushed through them.
 */
export function clampCarry(point: Vec3, viewer: ViewerState, min: number, max: number): Vec3 {
  const flat = { x: point.x - viewer.head.x, y: 0, z: point.z - viewer.head.z };
  const d = Math.hypot(flat.x, flat.z);
  if (d < 1e-6) return point;
  const k = clamp(d, min, max) / d;
  return { x: viewer.head.x + flat.x * k, y: point.y, z: viewer.head.z + flat.z * k };
}

/** How the user turned a surface (the turn button cycles them): standing, leaning back, or lying down. */
export type Tilt = 'upright' | 'slanted' | 'flat';

/** The order the turn button goes through. */
export const TILTS: readonly Tilt[] = ['upright', 'slanted', 'flat'];

/** Leaning back this far when slanted, radians from upright. */
export const SLANT = Math.PI / 4;
/** Lying flat in the air, it is at least this far below the eyes, metres (slanted: AIR_LEAN_DROP). */
export const FLAT_DROP = 0.45;

/** How a surface sits now, as a tilt. */
export function tiltOf(pose: SurfacePose): Tilt {
  if (pose.presentation === 'flat') return 'flat';
  const pitch = pose.presentation === 'upright' ? pose.pitch ?? 0 : 0;
  if (pitch > (SLANT + Math.PI / 2) / 2) return 'flat';
  return pitch > SLANT / 2 ? 'slanted' : 'upright';
}

/** The next tilt the turn button gives. */
export function nextTilt(tilt: Tilt): Tilt {
  return TILTS[(TILTS.indexOf(tilt) + 1) % TILTS.length]!;
}

/**
 * The pose for a surface turned to `tilt` where it is (`pose`), on `on` (its
 * table or wall) or in the air. `height` is its content's height, metres
 * (scaled), so a slanted one rests its bottom edge on a table, or its top edge
 * on a wall.
 * - in the air: standing facing the user; leaning back below the eyes like a
 *   lectern; lying face up, lower still;
 * - on a table: standing on it; leaning back on its bottom edge; lying on it;
 * - on a wall: on it; leaning out from it, its top edge at the wall; reaching
 *   out like a shelf;
 * - on a slope: standing; along the slope (slanted or flat alike).
 */
export function tilted(pose: SurfacePose, tilt: Tilt, viewer: ViewerState, height: number, on?: SceneSurface): SurfacePose {
  const at = pose.position;
  if (on && on.shape === 'horizontal' && on.kind !== 'floor') {
    const base = { x: at.x, y: on.y + 0.005, z: at.z };
    const yaw = yawFacing(base, viewer.head);
    if (tilt === 'upright') return { position: base, yaw, presentation: 'standing' };
    if (tilt === 'flat') return { position: base, yaw, presentation: 'flat' };
    return { position: { ...base, y: base.y + (height / 2) * Math.cos(SLANT) }, yaw, presentation: 'upright', pitch: SLANT };
  }
  if (on && on.shape === 'vertical') {
    // Its face at this height (from wherever it is now: on the wall, leaning out, or a shelf).
    const normalIn = (() => {
      const n = horizontal(on.normal);
      return dot(sub(viewer.head, on.center), n) < 0 ? scale(n, -1) : n;
    })();
    const along = dot(sub(at, on.center), { x: -normalIn.z, y: 0, z: normalIn.x });
    const y = clamp(tiltOf(pose) === 'upright' ? at.y : at.y + (tiltOf(pose) === 'flat' ? 0 : (height / 2) * Math.cos(SLANT)), on.bottomY, on.topY);
    const face = onFace(on, viewer, along, y);
    const { pitch: slope, ...upright } = face;
    if (slope !== undefined) return tilt === 'upright' ? upright : face;
    if (tilt === 'upright') return upright;
    const out = { x: Math.sin(face.yaw), y: 0, z: Math.cos(face.yaw) };
    if (tilt === 'slanted') {
      // Leaning out from the wall: the top edge stays at the wall, the bottom comes towards the user.
      const reach = (height / 2) * Math.sin(SLANT);
      const position = { x: face.position.x + out.x * reach, y: face.position.y - (height / 2) * Math.cos(SLANT), z: face.position.z + out.z * reach };
      return { position, yaw: face.yaw, presentation: 'upright', pitch: SLANT };
    }
    // A shelf: reaching out from the wall, low enough to look down on.
    const reach = height / 2;
    return { position: { x: face.position.x + out.x * reach, y: Math.min(face.position.y, viewer.head.y - AIR_LEAN_DROP), z: face.position.z + out.z * reach }, yaw: face.yaw, presentation: 'flat' };
  }
  if (tilt === 'upright') return { position: at, yaw: yawFacing(at, viewer.head), presentation: 'upright' };
  const drop = tilt === 'slanted' ? AIR_LEAN_DROP : FLAT_DROP;
  const position = { ...at, y: Math.min(at.y, viewer.head.y - drop) };
  return { position, yaw: yawFacing(position, viewer.head), presentation: 'upright', pitch: tilt === 'slanted' ? SLANT : Math.PI / 2 };
}

// =============================================================================
// Settling: wholly on what it is on, clear of everything else
// =============================================================================

/** How far apart the spots tried when fitting a surface on a table are, metres. */
const FIT_STEP = 0.02;
/** At most this many spots tried along each side of a big table. */
const FIT_CELLS = 60;
/** Kept this far in from a table's edges, metres. */
const TABLE_MARGIN = 0.01;
/** Kept this far clear of a table's top when lifted over it, metres. */
const TABLE_CLEAR = 0.01;

/** Its content's size as drawn, metres. */
export interface DrawnSize {
  width: number;
  height: number;
}

/** Across its face (right), up its face (top edge), and out of it (towards the user), at `pose`. */
function faceFrame(pose: SurfacePose) {
  const out = { x: Math.sin(pose.yaw), y: 0, z: Math.cos(pose.yaw) };
  const right = { x: Math.cos(pose.yaw), y: 0, z: -Math.sin(pose.yaw) };
  const pitch = pose.presentation === 'flat' ? Math.PI / 2 : pose.presentation === 'upright' ? pose.pitch ?? 0 : 0;
  // Leaning back, its top edge goes away from the user.
  const up = { x: -out.x * Math.sin(pitch), y: Math.cos(pitch), z: -out.z * Math.sin(pitch) };
  return { right, up, out, pitch };
}

/** The four corners of a surface's content at `pose` (standing: drawn up from its base). */
export function cornersOf(pose: SurfacePose, size: DrawnSize): Vec3[] {
  const { right, up } = faceFrame(pose);
  const centre = pose.presentation === 'standing' ? add(pose.position, scale(up, size.height / 2)) : pose.position;
  const corners: Vec3[] = [];
  for (const a of [-1, 1]) for (const b of [-1, 1]) corners.push(add(centre, add(scale(right, (a * size.width) / 2), scale(up, (b * size.height) / 2))));
  return corners;
}

/** How far it reaches towards the user and away from where it stands, flat on the floor plan, metres. */
function halfDepthOf(pose: SurfacePose, height: number): number {
  if (pose.presentation === 'standing') return STANDING_DEPTH / 2;
  return (height / 2) * Math.abs(Math.sin(faceFrame(pose).pitch));
}

/** A wall's normal facing the user, and its direction along. */
function wallAxes(wall: VerticalSceneSurface, viewer: ViewerState) {
  let normal = horizontal(wall.normal);
  if (dot(sub(viewer.head, wall.center), normal) < 0) normal = scale(normal, -1);
  return { normal, tangent: { x: -normal.z, y: 0, z: normal.x } };
}

/**
 * How far the furthest of `points` is through a wall's face, metres (0: none
 * is), for a surface `centre` in front of it; one behind the wall is on its
 * other side, and the wall is no business of it.
 */
function throughWall(points: readonly Vec3[], centre: Vec3, wall: VerticalSceneSurface, viewer: ViewerState): number {
  const { normal, tangent } = wallAxes(wall, viewer);
  const standOff = wallStandOff(wall);
  // Its middle behind a wall: meant to be beyond it (a wall seen across the room); never beyond a room's own walls.
  if (!wall.boundary && dot(sub(centre, wall.center), normal) < standOff - 0.01) return 0;
  let worst = 0;
  for (const p of points) {
    const rel = sub(p, wall.center);
    if (Math.abs(dot(rel, tangent)) > wall.halfWidth || p.y < wall.bottomY || p.y > wall.topY) continue;
    worst = Math.max(worst, standOff - dot(rel, normal));
  }
  return worst;
}

/**
 * How far a surface at `pose` (drawn `size`) must move to be out of every
 * wall it goes into, towards the user (zero when it is in none): what keeps
 * one turned by hand from going half through a wall, however it got there.
 */
export function outOfWalls(pose: SurfacePose, size: DrawnSize, viewer: ViewerState, scene: readonly SceneSurface[]): Vec3 {
  let push: Vec3 = { x: 0, y: 0, z: 0 };
  for (const s of scene) {
    if (s.shape !== 'vertical') continue;
    const moved = { ...pose, position: add(pose.position, push) };
    const through = throughWall(cornersOf(moved, size), moved.position, s, viewer);
    if (through > 0) push = add(push, scale(wallAxes(s, viewer).normal, through));
  }
  return push;
}

/** How far a surface at `pose` goes through the walls (other than `skip`), metres, summed. */
function throughWalls(pose: SurfacePose, size: DrawnSize, viewer: ViewerState, scene: readonly SceneSurface[], skip?: string): number {
  const corners = cornersOf(pose, size);
  let total = 0;
  for (const s of scene) if (s.shape === 'vertical' && s.id !== skip) total += throughWall(corners, pose.position, s, viewer);
  return total;
}

/**
 * A surface on a table moved to the nearest spot where it lies (or stands)
 * wholly on it: every edge on the table, its near edge no nearer the eyes than
 * TABLE_NEAREST (flat, not at the chest), and nothing of it through a wall. A
 * table too small for it gets the spot that hangs over least.
 */
export function fitOnTable(pose: SurfacePose, table: HorizontalSceneSurface, viewer: ViewerState, size: DrawnSize, scene: readonly SceneSurface[] = []): SurfacePose {
  const halfDepth = halfDepthOf(pose, size.height);
  const at = (x: number, z: number): SurfacePose => {
    const position = { x, y: pose.position.y, z };
    return { ...pose, position, yaw: yawFacing(position, viewer.head) };
  };
  // How badly a spot misses: corners off the table, nearness to the chest, depth through a wall (0: it fits).
  const miss = (p: SurfacePose): number => {
    const { right, out } = faceFrame(p);
    let cost = 0;
    for (const a of [-1, 1]) {
      for (const b of [-1, 1]) {
        // A little in from each edge, not on it.
        const w = size.width / 2 + TABLE_MARGIN;
        const h = halfDepth + TABLE_MARGIN;
        const c = { x: p.position.x + right.x * a * w + out.x * b * h, z: p.position.z + right.z * a * w + out.z * b * h };
        if (pointInPolygon(c, table.footprint)) continue;
        const edge = closestPointInPolygon(c, table.footprint);
        cost += Math.hypot(c.x - edge.x, c.z - edge.z);
      }
    }
    const near = Math.hypot(p.position.x - viewer.head.x, p.position.z - viewer.head.z) - halfDepth;
    cost += Math.max(0, TABLE_NEAREST - near);
    return cost + throughWalls(p, size, viewer, scene);
  };
  const start = at(pose.position.x, pose.position.z);
  if (miss(start) < 1e-4) return start;
  // A spot that fits has its middle on the table: spots across the table, the nearest that fits; else the least bad.
  const xs = table.footprint.map((p) => p.x);
  const zs = table.footprint.map((p) => p.z);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const step = Math.max(FIT_STEP, (x1 - x0) / FIT_CELLS, (z1 - z0) / FIT_CELLS);
  let fit: { pose: SurfacePose; d: number } | null = null;
  let best = { pose: start, cost: miss(start), d: 0 };
  for (let x = x0; x <= x1 + 1e-9; x += step) {
    for (let z = z0; z <= z1 + 1e-9; z += step) {
      if (!pointInPolygon({ x, z }, table.footprint)) continue;
      const d = Math.hypot(x - pose.position.x, z - pose.position.z);
      if (fit && d >= fit.d) continue;
      const p = at(x, z);
      const cost = miss(p);
      if (cost < 1e-4) fit = { pose: p, d };
      else if (cost < best.cost - 1e-4 || (Math.abs(cost - best.cost) <= 1e-4 && d < best.d)) best = { pose: p, cost, d };
    }
  }
  return (fit ?? best).pose;
}

/**
 * A surface in the air kept clear of what is there: its near edge no nearer
 * the eyes than `minDistance` (flat), out of the walls, and not through or
 * under a table's top. Where it would go through or under a table it lands on it (`land`:
 * standing, leaning back or lying, as it was, wholly on it) or, while carried,
 * rides over it.
 */
export function clearInAir(pose: SurfacePose, viewer: ViewerState, scene: readonly SceneSurface[], size: DrawnSize, minDistance: number, land: boolean): DropResult {
  let position = { ...pose.position };
  // Leaning back or lying, its near edge comes towards the user.
  const dx = position.x - viewer.head.x;
  const dz = position.z - viewer.head.z;
  const flat = Math.hypot(dx, dz);
  const reach = halfDepthOf(pose, size.height);
  if (flat > 1e-6 && flat - reach < minDistance) {
    const r = minDistance + reach;
    position = { x: viewer.head.x + (dx / flat) * r, y: position.y, z: viewer.head.z + (dz / flat) * r };
  }
  let placed: SurfacePose = { ...pose, position };
  // Out of each wall it goes into, towards the user.
  for (const s of scene) {
    if (s.shape !== 'vertical') continue;
    const through = throughWall(cornersOf(placed, size), placed.position, s, viewer);
    if (through > 0) placed = { ...placed, position: add(placed.position, scale(wallAxes(s, viewer).normal, through)) };
  }
  // Not through a table's top (nor a ledge's), below the eyes, nor under it: one wholly
  // below the top is out of sight and out of reach (20 Nov 2026: a recipe card carried
  // down went under the table and couldn't be got back), so it comes up too.
  for (const s of scene) {
    if (s.shape !== 'horizontal' || s.kind === 'floor' || s.y > viewer.head.y) continue;
    const corners = cornersOf(placed, size);
    const over = [placed.position, ...corners].some((p) => pointInPolygon({ x: p.x, z: p.z }, s.footprint));
    const low = Math.min(...corners.map((c) => c.y));
    if (!over || low >= s.y) continue;
    if (land) {
      const on = tilted(placed, tiltOf(placed), viewer, size.height, s);
      return { pose: fitOnTable(on, s, viewer, size, scene), targetId: s.id, mode: 'surface' };
    }
    placed = { ...placed, position: { ...placed.position, y: placed.position.y + (s.y + TABLE_CLEAR - low) } };
  }
  // In sight: no part hidden from the eyes by a table, as there would be no seeing it to take it
  // again (20 Nov 2026). Beside a table and in view, it stays where it is.
  placed = keepInSight(placed, size, viewer, scene, viewer.head.y - SIGHT_DROP);
  return { pose: placed, mode: 'world' };
}

/**
 * `pose` raised, if need be, so that every corner of the surface (drawn
 * `size`, as tilted) is in sight from the eyes: none below the line of sight
 * over a table in between, nor in a table it is over (see sightFloor). Its
 * middle is raised no higher than `highest`. A surface no table hides is left
 * as it is, however low.
 */
export function keepInSight(pose: SurfacePose, size: DrawnSize, viewer: ViewerState, scene: readonly SceneSurface[], highest: number): SurfacePose {
  let lift = 0;
  for (const c of cornersOf(pose, size)) {
    const need = sightFloor(c, viewer, scene);
    if (need > c.y) lift = Math.max(lift, need - c.y);
  }
  if (lift <= 0) return pose;
  const y = Math.min(pose.position.y + lift, Math.max(pose.position.y, highest));
  return { ...pose, position: { ...pose.position, y } };
}

/**
 * Where a surface the user moved or turned comes to rest: on a table, wholly
 * on it and out of the chest; in the air, clear of walls and tables (landing
 * on a table it would go through) and its near edge not at the chest; on a
 * wall, as it is (the wall placed it).
 */
export function settle(drop: DropResult, viewer: ViewerState, scene: readonly SceneSurface[], size: DrawnSize, minDistance: number): DropResult {
  const on = drop.targetId ? scene.find((s) => s.id === drop.targetId) : undefined;
  if (on?.shape === 'horizontal' && on.kind !== 'floor') return { ...drop, pose: fitOnTable(drop.pose, on, viewer, size, scene) };
  // On a wall, up it as far as needed to be seen over a table in front.
  if (on?.shape === 'vertical') return { ...drop, pose: keepInSight(drop.pose, size, viewer, scene, on.topY - size.height / 2) };
  if (on) return drop;
  return clearInAir(drop.pose, viewer, scene, size, minDistance, true);
}
