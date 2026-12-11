// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR — placement solver
 *
 * Turns an agent's intent (an anchor, primary or not, an orientation if asked) into a pose, using the room and the
 * device profile. Runs on the headset every time a surface is created, its
 * target changes, or the user drifts away from a following surface. Never
 * waits for the agent: a missing target falls back to the user at once.
 *
 * Surface convention: a surface is a 2D content plane whose front faces local
 * +Z. `upright` surfaces stand facing the user (user / wall); `flat` surfaces
 * lie face up on a horizontal surface (table / floor), top edge away from the
 * user.
 */

import {
  add,
  centroid,
  clamp,
  closestPointInPolygon,
  pointInPolygon,
  dot,
  horizontal,
  length,
  normalize,
  rad,
  rotateY,
  scale,
  sub,
  yawFacing,
  yawOfDirection,
  angleDelta,
  type Vec2,
  type Vec3,
} from './math.js';
import type { DeviceProfile } from './profiles.js';
import { placeBesidePoint, type PointTarget } from './points.js';
import type { AnchorKind, AnchorRequest, AnchorTarget, SurfaceOrientation } from './types.js';
import type { SurfaceFrame } from './shift.js';

/** The viewer's head, world space. `forward` is the gaze (or head) direction. */
export interface ViewerState {
  head: Vec3;
  forward: Vec3;
}

/** A detected horizontal surface (table top, floor), world space. */
export interface HorizontalSceneSurface {
  id: string;
  kind: AnchorKind | 'other';
  shape: 'horizontal';
  /** The device's own name for it ('desk', 'window'), only when the device labelled it. */
  label?: string;
  /** Where the platform tracks it, so things on it can move with it (see shift.ts). */
  frame?: SurfaceFrame;
  /** Height of the surface, metres. */
  y: number;
  /** Convex outline in world XZ. */
  footprint: Vec2[];
  /** Its real shape is not this flat top (a couch): see `VerticalSceneSurface.contour`. */
  contour?: boolean;
}

/** A detected vertical surface (wall), world space. */
export interface VerticalSceneSurface {
  id: string;
  kind: AnchorKind | 'other';
  shape: 'vertical';
  /** The device's own name for it ('desk', 'window'), only when the device labelled it. */
  label?: string;
  /** Where the platform tracks it, so things on it can move with it (see shift.ts). */
  frame?: SurfaceFrame;
  center: Vec3;
  /** Horizontal unit normal. Either sign; the solver faces it into the room. */
  normal: Vec3;
  /** Half the wall's horizontal extent, metres. */
  halfWidth: number;
  bottomY: number;
  topY: number;
  /** How thick it is, metres, when it is an object through whose middle the plane runs (a virtual screen). */
  thickness?: number;
  /**
   * One of a virtual room's walls given as a limit only (XRHostOptions.boundaries):
   * a surface the user moves is always brought back in front of it, even one
   * wholly behind it, as the user is always inside.
   */
  boundary?: boolean;
  /**
   * How far its face leans back from upright, radians (a sloping console, a
   * lectern): 0 or absent for a wall. `normal` is then the level direction
   * its face looks out in, and things on it lie along the slope.
   */
  lean?: number;
  /**
   * Its real shape is not this flat face (a couch, shelves, a curved
   * console): where the platform can feel the real thing, a surface put on
   * it is laid along what is really there (see `poseOnTangent`).
   */
  contour?: boolean;
}

export type SceneSurface = HorizontalSceneSurface | VerticalSceneSurface;

/**
 * How a surface sits: `upright` stands facing the user in the air or on a wall,
 * `flat` lies face up on a horizontal surface (cards on a table), and
 * `standing` stands upright on a horizontal surface with its base on it
 * (a tool such as a desk microphone).
 */
export type Presentation = 'upright' | 'flat' | 'standing';

/** Where a surface should be. Never sent to the agent. */
export interface SurfacePose {
  position: Vec3;
  /** Rotation about +Y, radians; local +Z faces the user. */
  yaw: number;
  presentation: Presentation;
  /**
   * An upright surface leaning back to lie along a slope, radians from
   * upright (0 or absent: upright; towards π/2: nearly lying down).
   */
  pitch?: number;
}

/** How the core realises an anchor (internal; the agent never sees modes). */
export type AnchorMode = 'lazy-follow' | 'surface' | 'relative' | 'hand' | 'world';

export interface PlacementResult {
  pose: SurfacePose;
  mode: AnchorMode;
  /** The scene surface or surface id the result is attached to. */
  targetId?: string;
  /** True when the requested target was unavailable and the core fell back. */
  fallback: boolean;
  /** For `beside`: which side of the other surface it went (1 right, -1 left). */
  side?: 1 | -1;
  /** With `fallback`: the target is there, in view, but has no room left for it (a full wall). */
  full?: true;
}

/** A surface already placed, for `beside` anchors and overlap avoidance. */
export interface PlacedSurface {
  pose: SurfacePose;
  /** Content width, metres. */
  width: number;
  /** Content height, metres: how far a surface lying flat reaches across its table. Default 0.3. */
  depth?: number;
}

export interface PlacementInput {
  anchor: AnchorRequest;
  /** The main surface on its anchor: the most central spot. Default false. */
  primary?: boolean;
  /** Asked for upright or lying down; left out, it follows what it is attached to. */
  orientation?: SurfaceOrientation;
  viewer: ViewerState;
  surfaces: readonly SceneSurface[];
  profile: DeviceProfile;
  /** Other surfaces' current placements, by surface id. */
  placed?: Readonly<Record<string, PlacedSurface>>;
  /** This surface's content width, metres (for `beside`). */
  width?: number;
  /** This surface's content height, metres (how far it reaches across a table when lying flat). */
  depth?: number;
  /**
   * Its content's height at the reference distance, metres, however it is
   * scaled where it goes: how many rows it has, for whether it may lie along
   * a nearby thing (see `liesAlong`). Default: `depth`.
   */
  contentDepth?: number;
  /** Points the user picked out in the room (`point-1`, ...), usable as anchor targets. */
  points?: readonly PointTarget[];
  /** For `beside`: the side it took when first placed (1 right, -1 left), kept as the user turns. */
  side?: 1 | -1;
  /**
   * The way the user's seat faces (level): things standing on the floor beside
   * them go either side of it, at hand, however the user happens to be looking
   * when they are placed. Default: where they look.
   */
  front?: Vec3;
  /**
   * Standing on the floor beside the user: how far from them, metres
   * (horizontally), and it goes on the diagonal, on the side away from other
   * things on the floor. Default: FLOOR_TOOL_DISTANCE, at the working area's ends.
   */
  floorReach?: number;
  /**
   * On a table: behind the far edge of what lies there, even where its own
   * spot is clear, then rows further back, before spots beside it along the
   * near edge (an app's surface meant to go behind the one in front, as the
   * welcome cards behind the game; addSurface's `behind`). Default: beside first.
   */
  behindFirst?: boolean;
}

/**
 * The spot in front of the user: distance, horizontal angle (+ = left), drop
 * below eye. The primary surface is straight ahead; the others start to one
 * side of it and take the nearest clear spot from there.
 */
const USER_SPOTS = {
  primary: { distance: 0.9, yawDeg: 0, drop: 0.15 },
  other: { distance: 0.95, yawDeg: 28, drop: 0.15 },
} as const;
/** Lying down in front of the user (asked for `horizontal`, with nothing under it): how far out and how far below the eyes, metres. */
const USER_TRAY = { distance: 0.6, drop: 0.45 };

/**
 * Where a surface's content is drawn. A standing surface's pose is its base,
 * on the table or floor; content laid out around its centre (all catalog
 * content) is lifted by half its height, so it stands on the table rather
 * than through it. Content built up from its base is drawn at the pose.
 */
export function drawnPose(pose: SurfacePose, height: number, origin: 'centre' | 'base' = 'centre'): SurfacePose {
  if (pose.presentation !== 'standing' || origin === 'base') return pose;
  return { ...pose, position: { ...pose.position, y: pose.position.y + height / 2 } };
}

/**
 * Comfort decides how a surface sits, when the agent did not say: on
 * something near (within reach of a hand, about), a surface of up to about
 * four rows of controls lies along it, flat on a level top and leaning on a
 * slope, to be used like things on a desk. Taller, or on something further
 * away, it stands upright, to be read like a page. An upright face (a wall,
 * a door) keeps it upright either way.
 */
export const NEAR_ANCHOR = 1.0;
/** About four rows of controls, metres at the reference distance (a row of controls with its captions is about 0.15 m, plus the gaps). */
export const FLAT_MAX_DEPTH = 0.72;

/** Whether a surface lies along what it is on (else it stands): see NEAR_ANCHOR. `at` is where it would go. */
export function liesAlong(at: Vec3, viewer: ViewerState, contentDepth: number): boolean {
  return Math.hypot(at.x - viewer.head.x, at.z - viewer.head.z) <= NEAR_ANCHOR && contentDepth <= FLAT_MAX_DEPTH;
}

/** Inset from a table edge for a flat surface, metres. */
const TABLE_INSET = 0.18;
/**
 * Nothing placed on a table comes nearer the user than this, metres from the
 * eyes, measured flat to its near edge, however close the table is (0.45
 * until 15 Nov 2026, when the user asked for 30 cm: things to handle within
 * easy reach).
 */
export const TABLE_NEAREST = 0.3;
/** Margin from a wall's sides, top and bottom, metres. */
const WALL_MARGIN = 0.3;
/** Gap off a wall's face, metres, to avoid z-fighting. */
const WALL_OFFSET = 0.01;

/** How far off a wall's plane things on it go: clear of its front face (a screen has some thickness). */
export function wallStandOff(surface: VerticalSceneSurface): number {
  return (surface.thickness ?? 0) / 2 + WALL_OFFSET;
}
/** Gap between side-by-side surfaces, metres. */
const BESIDE_GAP = 0.08;
/** How deep a standing surface's base is on its table, metres. */
export const STANDING_DEPTH = 0.05;
/** Content height when it is not known yet, metres. */
const DEFAULT_DEPTH = 0.3;
/** How far apart the spots tried along a table are, metres. */
const TABLE_STEP = 0.05;
/** Clear angle kept between surfaces as the user sees them, radians. */
const SIGHT_GAP = rad(1.5);
/** Closer than this (horizontally) a spot is under the user's head: in view whatever its bearing, metres. */
const UNDER_HEAD = 0.2;

/**
 * How far a spot is to the side of where the user faces, radians: 0 straight
 * ahead, π behind. Up and down do not count.
 */
export function bearingFromViewer(viewer: ViewerState, at: Vec3): number {
  const dx = at.x - viewer.head.x;
  const dz = at.z - viewer.head.z;
  if (Math.hypot(dx, dz) < UNDER_HEAD) return 0;
  return Math.abs(angleDelta(yawOfDirection(horizontal(viewer.forward)), Math.atan2(dx, dz)));
}

/** Whether a spot is somewhere new content may go: no further to the side than the profile allows. */
export function inPlacementView(viewer: ViewerState, at: Vec3, profile: DeviceProfile): boolean {
  return bearingFromViewer(viewer, at) <= rad(profile.comfort.maxPlaceYawDeg) + 1e-6;
}

/** Place in front of the user, within the profile's comfort limits: the primary surface straight ahead, another to one side. */
export function placeInFrontOfUser(viewer: ViewerState, primary: boolean, profile: DeviceProfile): SurfacePose {
  const spot = primary ? USER_SPOTS.primary : USER_SPOTS.other;
  const { comfort } = profile;
  // Comfort distances are from the head in 3D; the spot is a horizontal distance plus a drop.
  const minFlat = Math.sqrt(Math.max(0, Math.max(comfort.minDistance, comfort.spawnMinDistance) ** 2 - spot.drop ** 2));
  const distance = clamp(spot.distance, minFlat, comfort.maxDistance);
  // The primary surface must stay inside the profile's angle; the others may sit outside it.
  const yawDeg = primary ? clamp(spot.yawDeg, -comfort.maxYawDeg, comfort.maxYawDeg) : spot.yawDeg;
  const dir = rotateY(horizontal(viewer.forward), rad(yawDeg));
  const flat = add(viewer.head, scale(dir, distance));
  const position = { x: flat.x, y: viewer.head.y - spot.drop, z: flat.z };
  return { position, yaw: yawFacing(position, viewer.head), presentation: 'upright' };
}

/**
 * Place in front of the user without covering surfaces already there or being
 * covered by them: turn to either side by the angle the widths need, stepping
 * back a little if that helps; within the comfort angle for primary content
 * first, then anywhere within the placement angle (rule 1's 60°). When even
 * that is full, the spot that overlaps least, never simply on top.
 */
export function placeInFrontOfUserClear(
  viewer: ViewerState,
  primary: boolean,
  profile: DeviceProfile,
  placed: Readonly<Record<string, PlacedSurface>> | undefined,
  width: number,
  depth = DEFAULT_DEPTH
): SurfacePose {
  const base = placeInFrontOfUser(viewer, primary, profile);
  const others = Object.values(placed ?? {});
  const cost = (pose: SurfacePose) => overlapCost({ pose, width, depth }, others, viewer.head);
  // The others: to the right of the middle first, then the left (as on a wall or a table), then
  // further out either side.
  if (!primary) {
    const rightDir = rotateY(horizontal(viewer.forward), -rad(USER_SPOTS.other.yawDeg));
    const flatAt = Math.hypot(base.position.x - viewer.head.x, base.position.z - viewer.head.z);
    const position = { x: viewer.head.x + rightDir.x * flatAt, y: base.position.y, z: viewer.head.z + rightDir.z * flatAt };
    const right: SurfacePose = { position, yaw: yawFacing(position, viewer.head), presentation: 'upright' };
    if (cost(right) === 0) return right;
  }
  let best = { pose: base, cost: cost(base) };
  if (best.cost === 0) return base;

  const { comfort } = profile;
  const toBase = sub(base.position, viewer.head);
  const baseDir = horizontal(toBase);
  const baseFlat = Math.hypot(toBase.x, toBase.z);
  const spotYaw = rad((primary ? USER_SPOTS.primary : USER_SPOTS.other).yawDeg);
  const widest = Math.max(width, ...others.map((o) => o.width));
  const limits = primary ? [comfort.maxYawDeg, comfort.maxPlaceYawDeg] : [comfort.maxPlaceYawDeg];
  for (const limit of limits) {
    for (const stretch of [1, 1.3, 1.6, 2]) {
      const flat = Math.min(baseFlat * stretch, comfort.maxDistance);
      // Half the angle the widest needs, so a surface starting off to one side still finds the gaps.
      const step = Math.atan((widest + BESIDE_GAP) / 2 / flat);
      for (let k = 1; k <= 12; k++) {
        for (const sign of [-1, 1]) {
          const offset = sign * k * step;
          if (Math.abs(spotYaw + offset) > rad(limit)) continue;
          const dir = rotateY(baseDir, offset);
          const pos = { x: viewer.head.x + dir.x * flat, y: base.position.y, z: viewer.head.z + dir.z * flat };
          const pose: SurfacePose = { position: pos, yaw: yawFacing(pos, viewer.head), presentation: 'upright' };
          const c = cost(pose);
          if (c === 0) return pose;
          if (c < best.cost) best = { pose, cost: c };
        }
      }
    }
  }
  return best.pose;
}

/** Place lying on a horizontal surface, at the spot nearest the user, inset from the edge. */
export function placeOnHorizontal(surface: HorizontalSceneSurface, viewer: ViewerState): SurfacePose {
  const headXZ = { x: viewer.head.x, z: viewer.head.z };
  const near = closestPointInPolygon(headXZ, surface.footprint);
  const c = centroid(surface.footprint);
  const toCentre = { x: c.x - near.x, z: c.z - near.z };
  const toCentreLen = Math.hypot(toCentre.x, toCentre.z);
  const inset = Math.min(TABLE_INSET, toCentreLen);
  const p = toCentreLen > 1e-6
    ? { x: near.x + (toCentre.x / toCentreLen) * inset, z: near.z + (toCentre.z / toCentreLen) * inset }
    : near;
  const position = { x: p.x, y: surface.y + 0.005, z: p.z };
  return { position, yaw: yawFacing(position, viewer.head), presentation: 'flat' };
}

/** Bearings tried when the nearest spot on a table is too far to the side, degrees either way. */
const VIEW_BEARING_STEP = 5;
/** Step along a bearing when looking for a table, metres. */
const VIEW_MARCH_STEP = 0.02;

/**
 * Lying on a horizontal surface, as near the user as possible but no further
 * to the side than the profile allows: the nearest spot when that is in view,
 * else where the bearing closest to straight ahead first meets it, inset from
 * the edge. Null when no part of it is in view within `reachLimit`.
 */
function placeOnHorizontalInView(surface: HorizontalSceneSurface, viewer: ViewerState, profile: DeviceProfile, reachLimit: number): SurfacePose | null {
  const nearest = placeOnHorizontal(surface, viewer);
  if (inPlacementView(viewer, nearest.position, profile)) return nearest;
  const forward = horizontal(viewer.forward);
  const limit = profile.comfort.maxPlaceYawDeg;
  const inside = (r: number, dir: Vec3) => pointInPolygon({ x: viewer.head.x + dir.x * r, z: viewer.head.z + dir.z * r }, surface.footprint);
  for (let b = 0; b <= limit + 1e-6; b += VIEW_BEARING_STEP) {
    for (const sign of b === 0 ? [1] : [-1, 1]) {
      const dir = rotateY(forward, rad(sign * Math.min(b, limit)));
      let entry = -1;
      for (let r = UNDER_HEAD; r <= reachLimit; r += VIEW_MARCH_STEP) if (inside(r, dir)) { entry = r; break; }
      if (entry < 0) continue;
      let exit = entry;
      while (exit + VIEW_MARCH_STEP <= reachLimit + 1 && inside(exit + VIEW_MARCH_STEP, dir)) exit += VIEW_MARCH_STEP;
      const r = entry + Math.min(TABLE_INSET, (exit - entry) / 2);
      const position = { x: viewer.head.x + dir.x * r, y: surface.y + 0.005, z: viewer.head.z + dir.z * r };
      return { position, yaw: yawFacing(position, viewer.head), presentation: 'flat' };
    }
  }
  return null;
}

/** A wall's facing into the room (towards the viewer), its direction along, the part of it content may use, and how it leans as seen from there. */
function wallFrame(surface: VerticalSceneSurface, viewer: ViewerState) {
  let normal = horizontal(surface.normal);
  let lean = surface.lean ?? 0;
  // Seen from behind, a face that leans back leans towards the viewer.
  if (dot(sub(viewer.head, surface.center), normal) < 0) {
    normal = scale(normal, -1);
    lean = -lean;
  }
  const tangent = { x: -normal.z, y: 0, z: normal.x };
  const margin = Math.min(WALL_MARGIN, surface.halfWidth);
  return { normal, tangent, lean, min: -surface.halfWidth + margin, max: surface.halfWidth - margin };
}

/**
 * A spot on a wall's face at height `y`, `along` metres from its centre,
 * standing off the face; on a leaning face, where the slope is at that
 * height, with the pitch that lays a surface along it.
 */
export function onFace(surface: VerticalSceneSurface, viewer: ViewerState, along: number, y: number): SurfacePose {
  const { normal, tangent, lean } = wallFrame(surface, viewer);
  const base = add(surface.center, scale(tangent, along));
  // Up a slope that leans back, the face is further back.
  const back = (y - surface.center.y) * Math.tan(lean);
  const position = add({ x: base.x, y, z: base.z }, scale(normal, wallStandOff(surface) - back));
  return { position, yaw: yawOfDirection(normal), presentation: 'upright', ...(lean !== 0 ? { pitch: lean } : {}) };
}

/** Upright on a wall, `along` metres from its centre, at seated eye level. */
function wallPoseAt(surface: VerticalSceneSurface, viewer: ViewerState, along: number): SurfacePose {
  const lo = surface.bottomY + Math.min(WALL_MARGIN, (surface.topY - surface.bottomY) / 2);
  const hi = surface.topY - Math.min(WALL_MARGIN, (surface.topY - surface.bottomY) / 2);
  return onFace(surface, viewer, along, clamp(viewer.head.y - 0.1, lo, hi));
}

/** Flatter than this from level, a real surface takes things lying on it, radians. */
const TANGENT_FLAT = rad(20);
/** Nearer upright than this, its lean is not worth following, radians. */
const TANGENT_UPRIGHT = rad(10);

/**
 * A surface laid along what is really there: at `point` on a real thing whose
 * face looks out along `normal` (from a hit test or a ray at its mesh), it
 * lies on a level patch, hangs on an upright one, and leans with a slope; on
 * a curve that is the tangent where it touches.
 */
export function poseOnTangent(point: Vec3, normal: Vec3, viewer: ViewerState): SurfacePose {
  let n = normalize(normal);
  if (dot(sub(viewer.head, point), n) < 0) n = scale(n, -1);
  const level = Math.hypot(n.x, n.z);
  const rise = Math.atan2(n.y, level);
  if (rise > Math.PI / 2 - TANGENT_FLAT || level < 1e-6) {
    const position = { x: point.x, y: point.y + 0.005, z: point.z };
    return { position, yaw: yawFacing(position, viewer.head), presentation: 'flat' };
  }
  const position = add(point, scale(n, WALL_OFFSET));
  const out = { x: n.x / level, y: 0, z: n.z / level };
  return { position, yaw: yawOfDirection(out), presentation: 'upright', ...(Math.abs(rise) > TANGENT_UPRIGHT ? { pitch: rise } : {}) };
}

/** Place upright on a wall where the user's gaze meets it, at seated eye level. */
export function placeOnVertical(surface: VerticalSceneSurface, viewer: ViewerState): SurfacePose {
  const { normal, tangent, min, max } = wallFrame(surface, viewer);
  // Where the horizontal gaze ray meets the wall plane, else the nearest point.
  const fwd = horizontal(viewer.forward);
  const denom = dot(fwd, normal);
  let hit: Vec3;
  const t = denom < -1e-3 ? dot(sub(surface.center, viewer.head), normal) / denom : -1;
  if (t > 0) {
    hit = add(viewer.head, scale(fwd, t));
  } else {
    hit = sub(viewer.head, scale(normal, dot(sub(viewer.head, surface.center), normal)));
  }
  return wallPoseAt(surface, viewer, clamp(dot(sub(hit, surface.center), tangent), min, max));
}

/** Spots tried along a wall when the gaze spot is too far to the side. */
const WALL_SAMPLES = 48;

/**
 * Upright on a wall where the gaze meets it, or, when that is too far to the
 * side, at the part of the wall closest to straight ahead. Null when no part
 * of it is in view.
 */
function placeOnVerticalInView(surface: VerticalSceneSurface, viewer: ViewerState, profile: DeviceProfile): SurfacePose | null {
  const gaze = placeOnVertical(surface, viewer);
  if (inPlacementView(viewer, gaze.position, profile)) return gaze;
  const { min, max } = wallFrame(surface, viewer);
  let best: SurfacePose | null = null;
  let bestBearing = Infinity;
  for (let i = 0; i <= WALL_SAMPLES; i++) {
    const pose = wallPoseAt(surface, viewer, min + ((max - min) * i) / WALL_SAMPLES);
    const bearing = bearingFromViewer(viewer, pose.position);
    if (bearing < bestBearing) {
      best = pose;
      bestBearing = bearing;
    }
  }
  return best && inPlacementView(viewer, best.position, profile) ? best : null;
}


/**
 * A surface's footprint on a horizontal surface: a rectangle in the floor
 * plane (x, z). Lying flat, it is as wide as its content and as deep as its
 * content is tall (its top edge away from the user); standing, as wide and
 * only its base deep.
 */
function footprintOf(pose: SurfacePose, width: number, depth: number) {
  const right = rotateY({ x: 1, y: 0, z: 0 }, pose.yaw);
  const away = rotateY({ x: 0, y: 0, z: 1 }, pose.yaw);
  const deep = pose.presentation === 'standing' ? STANDING_DEPTH : depth;
  return { at: { x: pose.position.x, z: pose.position.z }, axes: [{ x: right.x, z: right.z }, { x: away.x, z: away.z }], half: [width / 2, deep / 2] };
}

/**
 * True when two things on the same horizontal surface would overlap: their
 * footprints (each kept BESIDE_GAP / 4 clear) cross, by the separating axis
 * test on the two rectangles.
 */
export function overlapsOnSurface(a: SurfacePose, aWidth: number, b: PlacedSurface, aDepth = DEFAULT_DEPTH): boolean {
  if (b.pose.presentation === 'upright' || a.presentation === 'upright') return false;
  if (Math.abs(a.position.y - b.pose.position.y) >= 0.1) return false;
  const margin = BESIDE_GAP / 4;
  const fa = footprintOf(a, aWidth, aDepth);
  const fb = footprintOf(b.pose, b.width, b.depth ?? DEFAULT_DEPTH);
  const d = { x: fb.at.x - fa.at.x, z: fb.at.z - fa.at.z };
  const reach = (f: typeof fa, axis: { x: number; z: number }) =>
    f.axes.reduce((sum, u, i) => sum + Math.abs(u.x * axis.x + u.z * axis.z) * (f.half[i]! + margin), 0);
  for (const axis of [...fa.axes, ...fb.axes]) {
    if (Math.abs(d.x * axis.x + d.z * axis.z) > reach(fa, axis) + reach(fb, axis)) return false;
  }
  return true;
}

/**
 * Place on a scene surface. A surface follows what it is on: it lies on a
 * table and is upright on a wall, unless it was asked for the other way
 * (`orientation`). On a table it steps sideways along the near edge (right
 * first, where most people reach) past things already there, and when the
 * edge is full, further back across the table.
 */
/** How far from the user a floor-standing tool goes (e.g. a birdhouse on a post), metres. */
const FLOOR_TOOL_DISTANCE = 0.95;
/** Further out, tried when nothing is clear at FLOOR_TOOL_DISTANCE (a table in the way on both sides), metres. */
const FLOOR_TOOL_FURTHER = 1.3;
/** Nearer and further still, tried in a crowded room before two things are ever stood in one spot, metres. */
const FLOOR_TOOL_NEARER = 0.7;
const FLOOR_TOOL_FURTHEST = 1.6;
/**
 * Something the headset calls a table but lower than this above the floor (a
 * mat, a low box) doesn't keep floor-standing things away, metres (16 Nov
 * 2026: a room read with two "tables" at floor level and one 12 cm up left no
 * spot clear, and the birdhouse, chest and basket were stood in one place).
 */
const LOW_TABLE = 0.25;
/** How far a floor-standing tool's edge keeps from a table's, metres. */
const TABLE_CLEARANCE = 0.08;
/**
 * Bearings tried for a floor-standing tool, degrees (negative is the user's
 * right): out at the ends of the working area, right first; further in only
 * when the room leaves no other space. Never further round than the profile's
 * placement angle.
 */
const FLOOR_TOOL_BEARINGS = [-60, 60, -52, 52, -45, 45, -38, 38, -30, 30];
/** Bearings for one asked to stand further off (`floorReach`): on the diagonal first, then either side of it, degrees. */
const FLOOR_DIAGONAL_BEARINGS = [45, 38, 52, 30, 60];
/** Extra angular clearance between a floor tool and content behind it, radians. */
const SIGHT_MARGIN = rad(5);

/**
 * A tool standing on the floor goes beside the user, not under them or in
 * the way: at arm's length plus a little, at the right or left end of the
 * working area, on the floor, never inside a table, clear of things already
 * placed and out of the line of sight to anything placed further away.
 */
function besideUserOnFloor(
  floor: HorizontalSceneSurface,
  viewer: ViewerState,
  surfaces: readonly SceneSurface[],
  placed: Readonly<Record<string, PlacedSurface>> | undefined,
  width: number,
  profile: DeviceProfile,
  floorReach?: number
): SurfacePose {
  const forward = horizontal(viewer.forward);
  const limit = profile.comfort.maxPlaceYawDeg;
  const tables = surfaces.filter((x): x is HorizontalSceneSurface => x.shape === 'horizontal' && x.kind === 'table' && x.y - floor.y >= LOW_TABLE);
  const others = Object.values(placed ?? {});
  // Asked to stand further off: on the diagonal, on the side away from the other things on the floor
  // (16 Nov 2026: the chest, opposite the birdhouse, so neither hides the other).
  const sideOf = (at: Vec3) => Math.sign(cross2(forward, { x: at.x - viewer.head.x, z: at.z - viewer.head.z }));
  const taken = others.filter((o) => Math.abs(o.pose.position.y - floor.y) < 0.05).map((o) => sideOf(o.pose.position));
  const away = taken.length && taken.every((s) => s === taken[0]) ? -taken[0]! : 1;
  const reaches = floorReach !== undefined ? [floorReach, floorReach + 0.3, floorReach - 0.3] : [FLOOR_TOOL_DISTANCE, FLOOR_TOOL_FURTHER, FLOOR_TOOL_NEARER, FLOOR_TOOL_FURTHEST];
  const bearings = floorReach !== undefined ? FLOOR_DIAGONAL_BEARINGS.flatMap((deg) => [deg * away, -deg * away]) : FLOOR_TOOL_BEARINGS;
  const candidates = reaches.flatMap((reach) => bearings.map((deg) => {
    const flat = add(viewer.head, scale(rotateY(forward, rad(clamp(deg, -limit, limit))), reach));
    const position = { x: flat.x, y: floor.y, z: flat.z };
    return { position, yaw: yawFacing(position, viewer.head), presentation: 'standing' as const };
  }));
  // Its whole width clear of every table, not just its middle (else it stands half under one).
  const offTables = (p: SurfacePose) => tables.every((t) => {
    const at = { x: p.position.x, z: p.position.z };
    if (pointInPolygon(at, t.footprint)) return false;
    const edge = closestPointInPolygon(at, t.footprint);
    return Math.hypot(edge.x - at.x, edge.z - at.z) >= width / 2 + TABLE_CLEARANCE;
  });
  const apart = (p: SurfacePose) => !others.some((o) => Math.hypot(p.position.x - o.pose.position.x, p.position.z - o.pose.position.z) < (width + o.width) / 2 + BESIDE_GAP);
  const clear = (p: SurfacePose) => offTables(p) && apart(p);
  const unobstructing = (p: SurfacePose) => !others.some((o) => blocksView(viewer.head, p.position, width, o));
  // Nothing hides it: no nearer surface in front of it, and no table between it and the user.
  const inView = (p: SurfacePose) => !others.some((o) => blocksView(viewer.head, o.pose.position, o.width, { pose: p, width } as PlacedSurface))
    && !tables.some((t) => crossesFootprint(viewer.head, p.position, t.footprint));
  // Never two in one spot: apart from the others before clear of tables, when not both can be had.
  return candidates.find((p) => clear(p) && unobstructing(p) && inView(p)) ?? candidates.find((p) => clear(p) && unobstructing(p))
    ?? candidates.find(clear) ?? candidates.find(apart) ?? candidates.find(offTables) ?? candidates[0]!;
}

/** The z of the cross product of two level directions: positive when `b` is to the left of `a` (seen from above, -Z forward). */
function cross2(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return a.z * b.x - a.x * b.z;
}

/** Whether the level line from `from` to `to` passes over a footprint (a table between them). */
function crossesFootprint(from: Vec3, to: Vec3, footprint: ReadonlyArray<{ x: number; z: number }>): boolean {
  for (let i = 1; i < 20; i++) {
    const t = i / 20;
    if (pointInPolygon({ x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t }, footprint)) return true;
  }
  return false;
}

/** Whether something `width` wide standing at `at` hides part of `other` (further away) from `head`. */
function blocksView(head: Vec3, at: Vec3, width: number, other: PlacedSurface): boolean {
  const near = Math.hypot(at.x - head.x, at.z - head.z);
  const far = Math.hypot(other.pose.position.x - head.x, other.pose.position.z - head.z);
  if (far <= near) return false;
  const apart = Math.abs(angleDelta(yawFacing(head, at), yawFacing(head, other.pose.position)));
  return apart < Math.atan2(width / 2, near) + Math.atan2(other.width / 2, far) + SIGHT_MARGIN;
}

/** The angles a surface covers as seen from `head`: across (azimuth) and up and down (elevation), radians. */
function angularBox(p: PlacedSurface, head: Vec3) {
  const { pose } = p;
  const height = p.depth ?? DEFAULT_DEPTH;
  const right = rotateY({ x: 1, y: 0, z: 0 }, pose.yaw);
  // Upright and standing content rises; flat content reaches across its table.
  const up = pose.presentation === 'flat' ? rotateY({ x: 0, y: 0, z: 1 }, pose.yaw) : { x: 0, y: 1, z: 0 };
  const centre = pose.presentation === 'standing' ? { ...pose.position, y: pose.position.y + height / 2 } : pose.position;
  const mid = Math.atan2(centre.x - head.x, -(centre.z - head.z));
  let az0 = Infinity, az1 = -Infinity, el0 = Infinity, el1 = -Infinity;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const c = add(add(centre, scale(right, (sx * p.width) / 2)), scale(up, (sy * height) / 2));
      const flat = Math.hypot(c.x - head.x, c.z - head.z);
      const az = mid + angleDelta(mid, Math.atan2(c.x - head.x, -(c.z - head.z)));
      const el = Math.atan2(c.y - head.y, Math.max(flat, 1e-3));
      az0 = Math.min(az0, az); az1 = Math.max(az1, az);
      el0 = Math.min(el0, el); el1 = Math.max(el1, el);
    }
  }
  return { az0, az1, el0, el1, mid };
}

/**
 * Whether two surfaces get in each other's way: on the same table, their
 * footprints overlap; or one covers part of the other as the user sees it
 * (upright in the air or on a wall, or standing on a table). Surfaces lying
 * flat on a table only clash where they touch, and something standing on
 * the table hides a flat one only from in front of it. No surface may
 * overlap another.
 */
export function surfacesConflict(a: PlacedSurface, b: PlacedSurface, head: Vec3): boolean {
  const aDepth = a.depth ?? DEFAULT_DEPTH;
  if (a.pose.presentation !== 'upright' && b.pose.presentation !== 'upright' && overlapsOnSurface(a.pose, a.width, b, aDepth)) return true;
  if (a.pose.presentation === 'flat' && b.pose.presentation === 'flat') return false;
  // Something standing on the same table as a flat surface hides it only from in front of it
  // (nearer the user than its near edge); beside or behind it, it hides nothing.
  const flat = a.pose.presentation === 'flat' ? a : b.pose.presentation === 'flat' ? b : null;
  const other = flat === a ? b : a;
  if (flat && other.pose.presentation === 'standing' && Math.abs(flat.pose.position.y - other.pose.position.y) < 0.1) {
    const reach = (p: PlacedSurface) => Math.hypot(p.pose.position.x - head.x, p.pose.position.z - head.z);
    if (reach(other) >= reach(flat) - (flat.depth ?? DEFAULT_DEPTH) / 2) return false;
  }
  const x = angularBox(a, head);
  const y = angularBox(b, head);
  // Azimuths about a's centre, so the two boxes compare across the ±π seam.
  const shift = angleDelta(x.mid, y.mid) - (y.mid - x.mid);
  const y0 = y.az0 + shift;
  const y1 = y.az1 + shift;
  return x.az0 < y1 + SIGHT_GAP && y0 < x.az1 + SIGHT_GAP && x.el0 < y.el1 + SIGHT_GAP && y.el0 < x.el1 + SIGHT_GAP;
}

/** Whether a surface at `pose` would get in the way of any of `others`. */
function conflictsAny(pose: SurfacePose, width: number, depth: number, others: readonly PlacedSurface[], head: Vec3): boolean {
  const me: PlacedSurface = { pose, width, depth };
  return others.some((o) => surfacesConflict(me, o, head));
}

/**
 * How badly a surface would overlap others: 0 when it gets in nobody's way;
 * otherwise the angle it shares with them as the user sees it (plus a little
 * for each one it clashes with), so the least-bad spot can be chosen.
 */
export function overlapCost(me: PlacedSurface, others: readonly PlacedSurface[], head: Vec3): number {
  let total = 0;
  for (const o of others) {
    if (!surfacesConflict(me, o, head)) continue;
    const x = angularBox(me, head);
    const y = angularBox(o, head);
    const shift = angleDelta(x.mid, y.mid) - (y.mid - x.mid);
    const across = Math.max(0, Math.min(x.az1, y.az1 + shift) - Math.max(x.az0, y.az0 + shift));
    const upDown = Math.max(0, Math.min(x.el1, y.el1) - Math.max(x.el0, y.el0));
    total += across * upDown + 1e-4;
  }
  return total;
}

/**
 * On a wall: the spot where the gaze meets it, or, if something is already
 * there (on the wall, or in front of it as the user sees it), the nearest
 * clear spot along the wall that is still in view, nearest the gaze first.
 */
/** How finely a clear spot is looked for along a wall, metres. */
const WALL_SEARCH_STEP = 0.05;

function clearOnWall(
  surface: VerticalSceneSurface,
  viewer: ViewerState,
  base: SurfacePose,
  width: number,
  depth: number,
  others: readonly PlacedSurface[],
  profile: DeviceProfile
): SurfacePose | null {
  if (!conflictsAny(base, width, depth, others, viewer.head)) return base;
  const { tangent, min, max } = wallFrame(surface, viewer);
  const along = dot(sub(base.position, surface.center), tangent);
  // Every 5 cm along the wall, nearest first, so a narrow gap beside another is found.
  const step = WALL_SEARCH_STEP;
  const steps = Math.ceil((max - min) / step);
  // Right first (as the user sees it: most people reach with their right), then left.
  const facing = horizontal(sub(base.position, viewer.head));
  const rightward = dot(tangent, { x: -facing.z, y: 0, z: facing.x }) >= 0 ? 1 : -1;
  for (let k = 1; k <= steps; k++) {
    for (const sign of [rightward, -rightward]) {
      const at = along + sign * k * step;
      // All of it on the wall, not over its end (into the next wall, or the air beside it).
      if (at < min || at > max || Math.abs(at) + width / 2 > surface.halfWidth) continue;
      const onWall = wallPoseAt(surface, viewer, at);
      // At the height the first spot had: along the wall, not up or down it.
      const pose: SurfacePose = { ...onWall, position: { ...onWall.position, y: base.position.y } };
      if (!inPlacementView(viewer, pose.position, profile)) continue;
      if (!conflictsAny(pose, width, depth, others, viewer.head)) return pose;
    }
  }
  // The wall is full: nowhere on it, rather than over another.
  return null;
}

function placeOnFor(
  surface: SceneSurface,
  viewer: ViewerState,
  primary: boolean,
  orientation: SurfaceOrientation | undefined,
  placed: Readonly<Record<string, PlacedSurface>> | undefined,
  width: number,
  surfaces: readonly SceneSurface[],
  profile: DeviceProfile,
  depth = DEFAULT_DEPTH,
  contentDepth = depth,
  front?: Vec3,
  floorReach?: number,
  behindFirst = false
): SurfacePose | null {
  // On the floor, only the primary surface (or one asked to lie down) goes in front; the others stand beside the user.
  if (surface.shape === 'horizontal' && surface.kind === 'floor' && !primary && orientation !== 'horizontal') {
    return besideUserOnFloor(surface, front ? { ...viewer, forward: front } : viewer, surfaces, placed, width, profile, floorReach);
  }
  const base = placeOnInView(surface, viewer, profile, front);
  if (!base) return null;
  if (surface.shape === 'vertical') {
    const onWall = clearOnWall(surface, viewer, base, width, depth, Object.values(placed ?? {}), profile);
    if (!onWall) return null;
    if (orientation === 'horizontal') return shelfOnWall(onWall, viewer, depth);
    // Upright: high enough that a table between the user and the wall doesn't hide its lower part.
    const lifted = aboveTables(onWall, depth, viewer, surfaces, surface.topY);
    if (lifted !== onWall) return lifted;
    // On a slope it leans with it only when near and small enough to use there; else it stands upright.
    if (onWall.pitch !== undefined && (orientation === 'vertical' || (orientation === undefined && !liesAlong(onWall.position, viewer, contentDepth)))) {
      const { pitch: _pitch, ...upright } = onWall;
      return upright;
    }
    return onWall;
  }
  if (surface.shape !== 'horizontal') return base;
  // Lying on the table, unless asked to stand, or too tall or too far off to use lying down.
  const stands = orientation === 'vertical' || (orientation === undefined && !liesAlong(base.position, viewer, contentDepth));
  let pose = awayFromChest(stands ? { ...base, presentation: 'standing' } : base, surface, viewer, depth);
  // Too deep to lie on the table without hanging off its near edge towards the user: it stands up on
  // it instead, unless lying down was asked for (by the agent or the user): then it lies further back.
  if (pose.presentation === 'flat' && orientation !== 'horizontal' && hangsOffNearEdge(pose, surface, viewer, depth)) {
    pose = awayFromChest({ ...base, presentation: 'standing' }, surface, viewer, depth);
  }
  // Asked to lie down but deeper than the table: its near edge out of the chest, its far edge over the back.
  if (pose.presentation === 'flat' && orientation === 'horizontal') pose = nearEdgeClear(pose, viewer, depth);
  const others = Object.values(placed ?? {});
  const right = rotateY({ x: 1, y: 0, z: 0 }, pose.yaw);
  // Away from the user, across the table.
  const back = rotateY({ x: 0, y: 0, z: -1 }, pose.yaw);
  // Rows back are sized by what is on this table, not by things on a wall behind it.
  const onTable = others.filter((o) => o.pose.presentation !== 'upright' && Math.abs(o.pose.position.y - pose.position.y) < 0.1);
  // Asked to go behind: behind the far edge of what lies on the table, even where its own spot is
  // clear (22 Nov 2026: the welcome cards, smaller than the game in front, missed it and stayed in front).
  // (Standing, a surface takes only a strip of the table.)
  const across = (p: SurfacePose, d: number) => (p.presentation === 'standing' ? STANDING_DEPTH : d) / 2;
  const behind = behindFirst && onTable.length > 0
    ? Math.max(0, ...onTable.map((o) => dot(sub(o.pose.position, pose.position), back) + across(o.pose, o.depth ?? DEFAULT_DEPTH) + across(pose, depth) + BESIDE_GAP))
    : 0;
  if (behind === 0 && !conflictsAny(pose, width, depth, others, viewer.head)) return pose;
  const deepest = Math.max(depth, ...onTable.map((o) => o.depth ?? DEFAULT_DEPTH));
  const stepBack = deepest / 2 + depth / 2 + BESIDE_GAP;
  // Along the near edge first, a little at a time outwards (right, then left: most people reach
  // with their right), then the same in rows further back (asked to go behind: behind what is
  // there first). The first clear spot; else the least bad.
  let best = { pose, cost: behind > 0 ? Infinity : overlapCost({ pose, width, depth }, others, viewer.head) };
  const rows = behind > 0 ? [behind, behind + stepBack, 0, stepBack, 2 * stepBack] : [0, stepBack, 2 * stepBack];
  for (const offset of rows) {
    for (let k = offset === 0 ? 1 : 0; k <= 30; k++) {
      for (const sign of k === 0 ? [1] : [1, -1]) {
        const position = add(add(pose.position, scale(right, sign * k * TABLE_STEP)), scale(back, offset));
        if (!pointInPolygon({ x: position.x, z: position.z }, surface.footprint)) continue;
        const candidate: SurfacePose = { ...pose, position, yaw: yawFacing(position, viewer.head) };
        if (!inPlacementView(viewer, position, profile)) continue;
        const cost = overlapCost({ pose: candidate, width, depth }, others, viewer.head);
        if (cost === 0) return candidate;
        if (cost < best.cost) best = { pose: candidate, cost };
      }
    }
  }
  return best.pose;
}

/**
 * How high above the floor a surface's lowest point stays, metres, by how it
 * is turned (16 Nov 2026): upright, slanted, or lying face up (on the floor
 * at most, never into it).
 */
export const FLOOR_CLEARANCE = { upright: 0.45, slanted: 0.3, flat: 0 } as const;

/**
 * A surface `height` metres tall (as drawn) at `pose`, raised so its lowest
 * point is no lower than FLOOR_CLEARANCE above the floor at `floorY`. Things
 * standing on something (a tool on a table, the birdhouse) stand where they
 * are.
 */
export function aboveFloor(pose: SurfacePose, height: number, floorY: number): SurfacePose {
  if (pose.presentation === 'standing') return pose;
  const pitch = pose.presentation === 'flat' ? Math.PI / 2 : pose.pitch ?? 0;
  const clearance = pitch < Math.PI / 8 ? FLOOR_CLEARANCE.upright : pitch < (3 * Math.PI) / 8 ? FLOOR_CLEARANCE.slanted : FLOOR_CLEARANCE.flat;
  // Its lowest point: the bottom edge, as far below its middle as it leans away from lying flat.
  const lowest = pose.position.y - (height / 2) * Math.cos(pitch);
  const least = floorY + clearance;
  return lowest >= least ? pose : { ...pose, position: { ...pose.position, y: pose.position.y + (least - lowest) } };
}

/** How far above the eyes the top of a surface in front of the user may be lifted (to clear a table), metres. */
const IN_FRONT_TOP = 0.4;
/** How much lower than the head, as placed, the eyes may be later (sitting back, slouching), metres. */
export const SIGHT_DROP = 0.08;
/** Clear of a table's edge as the user sees it, metres. */
const TABLE_SIGHT_MARGIN = 0.03;

/**
 * An upright surface `height` metres tall (as drawn) at `pose`, raised where a
 * table between the user and it would hide its lower part: its bottom edge
 * just above the line from the eyes (a little lower than the head, see
 * SIGHT_DROP) over the table's far edge, as far as `top` allows (14 Nov
 * 2026: a weather surface's forecast on the cabin's bulkhead was hidden behind
 * the chart table, and showed and hid as the head moved).
 */
export function aboveTables(pose: SurfacePose, height: number, viewer: ViewerState, surfaces: readonly SceneSurface[], top: number): SurfacePose {
  const to = pose.position;
  const need = sightFloor(to, viewer, surfaces);
  const bottom = to.y - height / 2;
  if (bottom >= need) return pose;
  const y = Math.max(to.y, Math.min(need + height / 2, top - WALL_MARGIN - height / 2));
  return y === to.y ? pose : { ...pose, position: { ...to, y } };
}

/**
 * How tall an upright surface at `at` on `wall` may be and stay wholly in
 * sight: from the line of sight over any table in front of it (or the wall's
 * foot) up to the wall's top margin, metres.
 */
export function wallRoomHeight(wall: VerticalSceneSurface, at: Vec3, viewer: ViewerState, surfaces: readonly SceneSurface[]): number {
  return wall.topY - WALL_MARGIN - Math.max(wall.bottomY, sightFloor(at, viewer, surfaces));
}

/**
 * The lowest an upright surface at `at` may reach and not be hidden by a table
 * in between, as the user sees it (from eyes a little below the head): over
 * the table, its top; beyond it, the line over its far edge. -Infinity when
 * no table is in between.
 */
export function sightFloor(at: Vec3, viewer: ViewerState, surfaces: readonly SceneSurface[]): number {
  const eye = { ...viewer.head, y: viewer.head.y - SIGHT_DROP };
  const to = at;
  const span = Math.hypot(to.x - eye.x, to.z - eye.z);
  if (span < 0.3) return -Infinity;
  let need = -Infinity;
  for (const s of surfaces) {
    if (s.shape !== 'horizontal' || s.kind === 'floor' || s.y >= eye.y) continue;
    // How far along the line to the surface the table's far edge is (sampled), if the line crosses it.
    let far = -1;
    for (let i = 1; i < 60; i++) {
      const t = i / 60;
      if (pointInPolygon({ x: eye.x + (to.x - eye.x) * t, z: eye.z + (to.z - eye.z) * t }, s.footprint)) far = t;
    }
    if (far <= 0) continue;
    // Over the table itself: its bottom edge above the tabletop, not in it.
    if (far * span > span - 0.05) need = Math.max(need, s.y + TABLE_SIGHT_MARGIN);
    // The line from the eyes over the table's far edge, where it reaches the surface.
    else need = Math.max(need, eye.y + (s.y - eye.y) / far + TABLE_SIGHT_MARGIN);
  }
  return need;
}

/**
 * Asked to lie down on a wall: it reaches out from the wall like a shelf, its
 * far edge on the wall, low enough to look down on.
 */
export function shelfOnWall(onWall: SurfacePose, viewer: ViewerState, depth: number): SurfacePose {
  const out = rotateY({ x: 0, y: 0, z: 1 }, onWall.yaw);
  const at = add(onWall.position, scale(out, depth / 2));
  return { position: { x: at.x, y: Math.min(onWall.position.y, viewer.head.y - USER_TRAY.drop), z: at.z }, yaw: onWall.yaw, presentation: 'flat' };
}

/** Whether a surface lying flat at `pose` would reach past its table's near edge, towards the user. */
function hangsOffNearEdge(pose: SurfacePose, table: HorizontalSceneSurface, viewer: ViewerState, depth: number): boolean {
  const dx = pose.position.x - viewer.head.x;
  const dz = pose.position.z - viewer.head.z;
  const flat = Math.hypot(dx, dz);
  if (flat < 1e-6) return false;
  const near = Math.max(0, flat - depth / 2 + 0.01);
  return !pointInPolygon({ x: viewer.head.x + (dx / flat) * near, z: viewer.head.z + (dz / flat) * near }, table.footprint);
}

/** A surface lying flat moved back, away from the user, until its near edge is TABLE_NEAREST from the eyes (whatever the table's depth). */
function nearEdgeClear(pose: SurfacePose, viewer: ViewerState, depth: number): SurfacePose {
  const dx = pose.position.x - viewer.head.x;
  const dz = pose.position.z - viewer.head.z;
  const flat = Math.hypot(dx, dz);
  const wanted = TABLE_NEAREST + depth / 2;
  if (flat < 1e-6 || flat >= wanted) return pose;
  const position = { x: viewer.head.x + (dx / flat) * wanted, y: pose.position.y, z: viewer.head.z + (dz / flat) * wanted };
  return { ...pose, position, yaw: yawFacing(position, viewer.head) };
}

/** How far apart the spots tried when moving back across a table are, metres. */
const TABLE_BACK_STEP = 0.02;

/**
 * A spot on a table moved back across it, away from the user, until the
 * surface's near edge is `TABLE_NEAREST` from the eyes; only as far as the
 * table goes (a narrow table keeps it as far back as it can).
 */
function awayFromChest(pose: SurfacePose, table: HorizontalSceneSurface, viewer: ViewerState, depth: number): SurfacePose {
  const dx = pose.position.x - viewer.head.x;
  const dz = pose.position.z - viewer.head.z;
  const flat = Math.hypot(dx, dz);
  if (flat < 1e-6) return pose;
  const reach = pose.presentation === 'flat' ? depth / 2 : STANDING_DEPTH / 2;
  const wanted = TABLE_NEAREST + reach;
  if (flat >= wanted) return pose;
  const at = (r: number) => ({ x: viewer.head.x + (dx / flat) * r, y: pose.position.y, z: viewer.head.z + (dz / flat) * r });
  // The far edge of the surface stays on the table.
  let best = flat;
  for (let r = flat + TABLE_BACK_STEP; r <= wanted + 1e-9; r += TABLE_BACK_STEP) {
    const far = at(r + reach);
    if (!pointInPolygon({ x: far.x, z: far.z }, table.footprint)) break;
    best = r;
  }
  if (best === flat) return pose;
  const position = at(best);
  return { ...pose, position, yaw: yawFacing(position, viewer.head) };
}

/** Where content goes on a scene surface, no further to the side than the profile allows; null if none of it is. */
function placeOnInView(surface: SceneSurface, viewer: ViewerState, profile: DeviceProfile, front?: Vec3): SurfacePose | null {
  // Nothing lies on what is above the eyes (a ceiling, the top of tall shelves): it could not be seen or reached.
  if (surface.shape === 'horizontal' && surface.y > viewer.head.y) return null;
  const at = (v: ViewerState) => surface.shape === 'horizontal'
    ? placeOnHorizontalInView(surface, v, profile, profile.comfort.maxDistance * 1.5)
    : placeOnVerticalInView(surface, v, profile);
  // From the way the seat faces, not wherever the head is turned, so the same surfaces land in the
  // same places each time (centre, then right, then left); from the gaze only when that spot is
  // out of view now.
  if (front) {
    const fromSeat = at({ ...viewer, forward: front });
    if (fromSeat && inPlacementView(viewer, fromSeat.position, profile)) return fromSeat;
  }
  return at(viewer);
}

/** How well a spot suits the viewer: lower is better. */
function poseCost(pose: SurfacePose, viewer: ViewerState): number {
  const toPose = sub(pose.position, viewer.head);
  const dist = length(toPose);
  const ahead = dot(horizontal(toPose), horizontal(viewer.forward)); // 1 = straight ahead
  // Prefer surfaces in front of the user and within reach of comfort distances.
  return dist * (2 - ahead);
}

/**
 * Choose the best scene surface of a kind for the viewer, or null: one with
 * a spot in view (never beside or behind the user) and within reach of the
 * comfort distances, preferring near and straight ahead.
 */
export function chooseSurface(kind: AnchorKind, surfaces: readonly SceneSurface[], viewer: ViewerState, profile: DeviceProfile, front?: Vec3): SceneSurface | null {
  let best: SceneSurface | null = null;
  let bestCost = Infinity;
  // The same table or wall each time: the one ahead of the seat, when it is in view.
  const seat = front ? { ...viewer, forward: front } : viewer;
  for (const s of surfaces) {
    if (s.kind !== kind) continue;
    const pose = placeOnInView(s, viewer, profile, front);
    if (!pose || length(sub(pose.position, viewer.head)) > profile.comfort.maxDistance * 1.5) continue;
    const cost = poseCost(pose, seat);
    if (cost < bestCost) {
      bestCost = cost;
      best = s;
    }
  }
  return best;
}

/** The wall an upright surface is on (its face within a hand's breadth of the wall's, inside its ends), if any. */
function wallUnder(pose: SurfacePose, surfaces: readonly SceneSurface[]): VerticalSceneSurface | undefined {
  if (pose.presentation !== 'upright') return undefined;
  return surfaces.find((w): w is VerticalSceneSurface => {
    if (w.shape !== 'vertical') return false;
    const off = sub(pose.position, w.center);
    const n = normalize(horizontal(w.normal));
    const along = Math.abs(off.x * -n.z + off.z * n.x);
    return Math.abs(dot(off, n)) < 0.15 && along <= w.halfWidth;
  });
}

/**
 * Resolve an anchor into a pose. When its table, wall or point is missing, it
 * is set down in front of the user and stays there (it does not follow: only
 * `user` anchors follow), and is placed again when the room changes. Nothing
 * new goes beside or behind the user: a target with no part in view counts
 * as missing.
 */
export function solvePlacement(input: PlacementInput): PlacementResult {
  const { anchor, viewer, surfaces, profile, orientation } = input;
  const primary = input.primary === true;
  // In the air it is upright, facing the user; asked to lie down, it is a tray below their eyes.
  const inFront = (fromSeat = false): SurfacePose => {
    // Set down to stay (not following): from the way the seat faces, when that is in view now.
    const seat = fromSeat && input.front ? { ...viewer, forward: input.front } : null;
    const seatSpot = seat ? placeInFrontOfUserClear(seat, primary, profile, input.placed, input.width ?? 0.4, input.depth) : null;
    const placed = seatSpot && inPlacementView(viewer, seatSpot.position, profile) ? seatSpot : placeInFrontOfUserClear(viewer, primary, profile, input.placed, input.width ?? 0.4, input.depth);
    // Clear of a table below it as the user sees it (its top no higher than a little above the eyes).
    const pose = input.depth ? aboveTables(placed, input.depth, viewer, surfaces, viewer.head.y + IN_FRONT_TOP + WALL_MARGIN) : placed;
    if (orientation !== 'horizontal') return pose;
    const dir = normalize(horizontal(sub(pose.position, viewer.head)));
    const at = add(viewer.head, scale(dir, USER_TRAY.distance));
    const position = { x: at.x, y: viewer.head.y - USER_TRAY.drop, z: at.z };
    return { position, yaw: yawFacing(position, viewer.head), presentation: 'flat' };
  };
  const fallback = (): PlacementResult => ({ pose: inFront(true), mode: 'world', fallback: true });
  /** In front of the user because the target, though in view, has no room left. */
  const noRoom = (): PlacementResult => ({ ...fallback(), full: true });
  /** Placed on a scene surface, or why not: missing (out of view) or full. */
  const onTarget = (s: SceneSurface): PlacementResult => {
    const pose = placeOnFor(s, viewer, primary, orientation, input.placed, input.width ?? 0.4, surfaces, profile, input.depth, input.contentDepth ?? input.depth, input.front, input.floorReach, input.behindFirst);
    if (pose) return { pose, mode: 'surface', targetId: s.id, fallback: false };
    return placeOnInView(s, viewer, profile) ? noRoom() : fallback();
  };

  switch (anchor.type) {
    case 'user':
      return { pose: inFront(), mode: 'lazy-follow', fallback: false };
    case 'hand':
      // Hand anchors are deferred; follow the user meanwhile.
      return { pose: inFront(), mode: 'lazy-follow', fallback: true };
    case 'kind': {
      const s = chooseSurface(anchor.kind, surfaces, viewer, profile, input.front);
      return s ? onTarget(s) : fallback();
    }
    case 'target': {
      const s = surfaces.find((x) => x.id === anchor.id);
      if (s) return onTarget(s);
      // A point the user picked out: beside it, fixed in the room.
      const p = input.points?.find((x) => x.id === anchor.id);
      if (!p) return fallback();
      // To the right of it, or the left when the right would cover something; the less bad if both would.
      const width = input.width ?? 0.4;
      const others = Object.values(input.placed ?? {});
      const sides = ([1, -1] as const).map((side) => placeBesidePoint(p, viewer, width, side));
      const pose = sides.map((pose) => ({ pose, cost: overlapCost({ pose, width, depth: input.depth ?? DEFAULT_DEPTH }, others, viewer.head) }))
        .reduce((a, b) => (b.cost < a.cost ? b : a)).pose;
      return { pose, mode: 'world', targetId: p.id, fallback: false };
    }
    case 'beside': {
      const other = input.placed?.[anchor.surfaceId];
      if (!other) return fallback();
      const right = rotateY({ x: 1, y: 0, z: 0 }, other.pose.yaw);
      const offset = other.width / 2 + (input.width ?? other.width) / 2 + BESIDE_GAP;
      const at = (side: 1 | -1): SurfacePose => ({ position: add(other.pose.position, scale(right, side * offset)), yaw: other.pose.yaw, presentation: other.pose.presentation });
      // To the right, or the left when the right is too far round; once placed it keeps its side.
      // Clear of everything else too, when either side is.
      const others = Object.entries(input.placed ?? {}).filter(([id]) => id !== anchor.surfaceId).map(([, o]) => o);
      const width = input.width ?? other.width;
      const clear = (s: 1 | -1) => !conflictsAny(at(s), width, input.depth ?? DEFAULT_DEPTH, others, viewer.head);
      // Beside one on a wall, it stays on that wall: a side that would run over the wall's end is not taken.
      const wall = wallUnder(other.pose, surfaces);
      const onWall = (s: 1 | -1) => !wall || Math.abs(dot(sub(at(s).position, wall.center), wallFrame(wall, viewer).tangent)) + width / 2 <= wall.halfWidth;
      const seen = ([1, -1] as const).filter((s) => inPlacementView(viewer, at(s).position, profile));
      const inView = seen.filter(onWall);
      // Once placed it keeps its side as the user turns (still on the wall).
      const side = input.side !== undefined && onWall(input.side) ? input.side : inView.find(clear) ?? inView[0];
      if (side === undefined) return seen.length ? noRoom() : fallback();
      return { pose: at(side), mode: 'relative', targetId: anchor.surfaceId, fallback: false, side };
    }
  }
}

/**
 * Whether new content can go on a scene surface now: some of it is in view
 * (not beside or behind the user) and within reach of the comfort distances.
 */
export function placeableNow(surface: SceneSurface, viewer: ViewerState, profile: DeviceProfile): boolean {
  const pose = placeOnInView(surface, viewer, profile);
  return pose !== null && length(sub(pose.position, viewer.head)) <= profile.comfort.maxDistance * 1.5;
}

/**
 * Build anchor targets (names only) from the scene, for the environment
 * block. Given where the user is, each one nothing new can go on now is
 * marked `available: false`, so the agent knows before it asks; with `omit`
 * it is left out instead (when the agent may not know which way the user
 * faces, which the marks would show).
 */
export function anchorTargetsFromScene(
  surfaces: readonly SceneSurface[],
  now?: { viewer: ViewerState; profile: DeviceProfile; omit?: boolean },
): AnchorTarget[] {
  const targets: AnchorTarget[] = [{ id: 'user' }];
  // Everything the headset read is listed, by the device's own word for it: nothing is left out.
  for (const s of surfaces) {
    const kind = targetKind(s);
    if (now && !placeableNow(s, now.viewer, now.profile)) {
      if (!now.omit) targets.push({ id: s.id, kind, available: false });
    } else {
      targets.push({ id: s.id, kind });
    }
  }
  return targets;
}

/** What a scene surface is, for the agent: a table, wall or floor, or the device's own word for anything else ('door', 'couch'; 'surface' when it gave none). */
export function targetKind(surface: SceneSurface): string {
  return surface.kind === 'other' ? surface.label ?? 'surface' : surface.kind;
}

/** The id prefix for a scene surface that is not a table, wall or floor: the device's word as an id ('door', 'wall-art'), or 'surface'. */
export function targetPrefix(kind: AnchorKind | 'other', label?: string): string {
  if (kind !== 'other') return kind;
  const word = (label ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return word || 'surface';
}

/**
 * Stable, human-readable ids for scene surfaces (`table-1`, `wall-2`), keyed
 * by whatever object identifies a surface on the platform (e.g. an XRPlane).
 */
export class TargetIdAllocator<K = unknown> {
  private ids = new Map<K, string>();
  private counters = new Map<string, number>();

  idFor(key: K, kind: string): string {
    const existing = this.ids.get(key);
    if (existing) return existing;
    const n = (this.counters.get(kind) ?? 0) + 1;
    this.counters.set(kind, n);
    const id = `${kind}-${n}`;
    this.ids.set(key, id);
    return id;
  }

  release(key: K): void {
    this.ids.delete(key);
  }

  /** What an id was given to (the platform's own object for that surface), if it is still known. */
  keyOf(id: string): K | undefined {
    for (const [key, known] of this.ids) if (known === id) return key;
    return undefined;
  }
}

/** Parameters for lazy-follow, derived from the profile. */
export interface FollowParams {
  /** Re-follow when the surface is more than this far off gaze, radians. */
  maxYaw: number;
  /** Re-follow when the surface is further above / below eye level than this, radians. */
  maxPitchUp: number;
  maxPitchDown: number;
  minDistance: number;
  maxDistance: number;
}

export function followParamsFor(profile: DeviceProfile): FollowParams {
  return {
    maxYaw: rad(profile.comfort.maxYawDeg + 5),
    maxPitchUp: rad(profile.comfort.maxPitchUpDeg + 10),
    maxPitchDown: rad(profile.comfort.maxPitchDownDeg + 10),
    minDistance: profile.comfort.minDistance,
    maxDistance: profile.comfort.maxDistance,
  };
}

/**
 * Lazy-follow: true when a following surface has drifted out of view or out
 * of comfortable range and should move to a fresh spot.
 */
export function needsRefollow(pose: SurfacePose, viewer: ViewerState, params: FollowParams, primary: boolean): boolean {
  const toSurface = sub(pose.position, viewer.head);
  const dist = length(toSurface);
  if (dist < params.minDistance * 0.8 || dist > params.maxDistance) return true;
  // Elevation relative to eye level (not gaze pitch), so looking down at a table never drags content down.
  const elevation = Math.atan2(toSurface.y, Math.hypot(toSurface.x, toSurface.z));
  if (elevation > params.maxPitchUp || elevation < -params.maxPitchDown) return true;
  const surfaceYaw = yawOfDirection(horizontal(toSurface));
  const gazeYaw = yawOfDirection(horizontal(viewer.forward));
  const off = Math.abs(angleDelta(gazeYaw, surfaceYaw));
  // Only the primary surface is straight ahead; the others sit off-centre by design, so they get more slack.
  const slack = primary ? 0 : rad(25);
  return off > params.maxYaw + slack;
}

