// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR: the spatial model an agent can read
 *
 * The agent decides what to show and the headset decides where. To help well
 * the agent sometimes needs to know the room: the furniture, where the user is
 * and which way they face, what they are looking at, and (if allowed) what
 * the cameras see. The spatial model is that
 * snapshot, the room's counterpart of get_component_tree: built on the headset
 * when the agent asks, never streamed, and limited to the senses the user
 * allows. The gateway passes it through and keeps nothing.
 *
 * Everything is described relative to the user (distance, bearing, plain
 * words) so a model can reason about it. The agent still never sends a
 * position back: it names anchors, and the headset places.
 */

import { centroid, dot, horizontal, normalize, pointInPolygon, sub, type Vec3 } from './math.js';
import { targetKind, type AnchorMode, type SceneSurface, type ViewerState } from './placement.js';
import type { DeviceProfileId, InputMode } from './types.js';

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

/**
 * What the agent may read, each allowed or not by the user:
 * - room: the furniture and room layout the headset detected;
 * - position: where the user is, their posture and which way they face;
 * - gaze: what they are looking at, and what they looked at recently;
 * - view: a photo from the headset's cameras.
 */
export const SPATIAL_SENSES = ['room', 'position', 'gaze', 'view'] as const;
export type SpatialSense = (typeof SPATIAL_SENSES)[number];
export type SpatialPermissions = Readonly<Record<SpatialSense, boolean>>;

export const NO_SPATIAL_PERMISSIONS: SpatialPermissions = { room: false, position: false, gaze: false, view: false };

/** Until the user chooses: the room and their position, nothing that watches them. */
export const DEFAULT_SPATIAL_PERMISSIONS: SpatialPermissions = { room: true, position: true, gaze: false, view: false };

/** Read permissions from storage or config; anything missing or malformed falls back. */
export function parseSpatialPermissions(value: unknown, fallback: SpatialPermissions = DEFAULT_SPATIAL_PERMISSIONS): SpatialPermissions {
  const out = { ...fallback };
  if (value && typeof value === 'object') {
    for (const sense of SPATIAL_SENSES) {
      const v = (value as Record<string, unknown>)[sense];
      if (typeof v === 'boolean') out[sense] = v;
    }
  }
  return out;
}

export function isSpatialSense(value: unknown): value is SpatialSense {
  return typeof value === 'string' && (SPATIAL_SENSES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// What the model says
// ---------------------------------------------------------------------------

/** Where something is, as the user would describe it. */
export interface Whereabouts {
  /** Horizontal distance from the user's eyes, metres. */
  distance: number;
  /** Degrees from where the user faces: positive to their right, negative to their left. */
  bearing: number;
  /** 'ahead', 'ahead-left', 'left', 'behind-left', 'behind', 'behind-right', 'right', 'ahead-right'. */
  direction: string;
  /** Height above the floor, metres. */
  height: number;
}

export interface RoomSurface extends Whereabouts {
  id: string;
  kind: string;
  /** Width and depth for tables and the floor; width and height for walls. Metres. */
  size: { width: number; depth?: number; height?: number };
}

export interface RoomObject extends Whereabouts {
  /** What the headset recognised: 'couch', 'bed', 'storage', 'screen', 'lamp', ... */
  label: string;
  /** Its anchor target id, when things can be put on it ('couch-1'). */
  id?: string;
  size: { width: number; height: number; depth: number };
}

export interface SurfaceReport extends Whereabouts {
  surfaceId: string;
  /** The table or wall it is on, 'user' if it follows the user, or 'free' if left in mid-air. */
  on: string;
  /** Who put it there: the headset's placement, or the user by hand. */
  placedBy: 'headset' | 'user';
  /** Within the user's field of view right now. */
  inView: boolean;
}

export interface SpatialModel {
  takenAt: string;
  /** The user's permissions when it was taken: what the agent may and may not see. */
  allowed: SpatialPermissions;
  /** Senses the agent asked for that the user does not allow. */
  withheld: SpatialSense[];
  device: { profile: DeviceProfileId; input: InputMode[] };
  /** The agent's own surfaces: always included. */
  surfaces: SurfaceReport[];
  room?: {
    floor?: { width: number; depth: number; area: number };
    surfaces: RoomSurface[];
    objects: RoomObject[];
  };
  user?: {
    posture: 'seated' | 'standing';
    eyeHeight: number;
    /** What is straight ahead of them: an id, an object label, or 'open space'. */
    facing: string;
    nearestWall?: { id: string; distance: number };
  };
  gaze?: {
    /** 'eyes' with eye tracking, else 'head' (where the head points). */
    mode: 'eyes' | 'head';
    /** What they are looking at now. */
    target?: string;
    /** Recent things they looked at for a while, newest first. */
    recent: Array<{ target: string; seconds: number; secondsAgo: number }>;
  };
  /** Spots the user picked out by pinching at the room (anchor targets point-1, ...), newest last. */
  points?: Array<Whereabouts & { id: string; on?: string; label?: string; secondsAgo: number; photo: boolean }>;
  /**
   * A photo from the headset's cameras comes alongside the model when allowed
   * and asked for: of a picked point (`focus`, taken when the user pinched,
   * with the spot marked) or of the current view.
   */
  view?: { attached: boolean; focus?: string; secondsAgo?: number; unavailable?: string };
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

/** A labelled object the headset recognised (a couch, a bed, a shelf): not an anchor target. */
export interface SceneObject {
  label: string;
  /** Its anchor target id, when things can be put on it ('couch-1'). */
  id?: string;
  center: Vec3;
  size: { width: number; height: number; depth: number };
}

/** One of the agent's surfaces, as the renderer has placed it. */
export interface PlacedSurfaceInfo {
  surfaceId: string;
  position: Vec3;
  targetId?: string;
  mode: AnchorMode;
  userPlaced: boolean;
  /** Radius around its centre that counts as looking at it, metres. */
  radius: number;
}

export interface GazeSample {
  mode: 'eyes' | 'head';
  target?: string;
  /** Dwell spans: what was looked at, from when to when (ms). */
  spans: Array<{ target: string; from: number; to: number }>;
}

export interface SpatialModelInput {
  now: number;
  /** Senses the agent asked for (default: all). */
  include?: readonly SpatialSense[];
  permissions: SpatialPermissions;
  profile: DeviceProfileId;
  input: InputMode[];
  /** Horizontal field of view, degrees (from the device profile). */
  fovH: number;
  viewer: ViewerState;
  scene: readonly SceneSurface[];
  objects: readonly SceneObject[];
  surfaces: readonly PlacedSurfaceInfo[];
  gaze?: GazeSample;
  /** What became of a requested photo. */
  view?: { attached: boolean; focus?: string; secondsAgo?: number; unavailable?: string };
  /** Points the user picked out, with whether a photo was taken at the time. */
  points?: ReadonlyArray<{ id: string; position: Vec3; on?: string; label?: string; createdAt: number; photo: boolean }>;
}

// ---------------------------------------------------------------------------
// Building it
// ---------------------------------------------------------------------------

const round = (v: number, digits = 1): number => Number(v.toFixed(digits));

/** Eye height above the floor that counts as standing, metres. */
const STANDING_EYE_HEIGHT = 1.35;
/** How far off straight ahead something can be and still be "what they face", degrees. */
const FACING_CONE = 25;
/** Shorter looks are glances, not looking at something, ms. */
const GLANCE_MS = 600;
/** Gaze spans and gestures older than this are forgotten, seconds. */
const RECENT_SECONDS = 120;

function directionWord(bearing: number): string {
  const b = Math.abs(bearing);
  const side = bearing >= 0 ? 'right' : 'left';
  if (b < 22.5) return 'ahead';
  if (b < 67.5) return `ahead-${side}`;
  if (b < 112.5) return side;
  if (b < 157.5) return `behind-${side}`;
  return 'behind';
}

/** Where `point` is relative to the viewer, as the user would describe it. */
export function whereabouts(point: Vec3, viewer: ViewerState, floorY: number): Whereabouts {
  const to = { x: point.x - viewer.head.x, y: 0, z: point.z - viewer.head.z };
  const fwd = horizontal(viewer.forward);
  const distance = Math.hypot(to.x, to.z);
  // Positive to the right: the cross product's sign (y up, -z forward).
  const bearingRad = distance < 1e-6 ? 0 : Math.atan2(fwd.x * to.z - fwd.z * to.x, fwd.x * to.x + fwd.z * to.z);
  const bearing = Math.round((bearingRad * 180) / Math.PI);
  return { distance: round(distance), bearing, direction: directionWord(bearing), height: round(point.y - floorY, 2) };
}

function polygonArea(poly: readonly { x: number; z: number }[]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    a += p.x * q.z - q.x * p.z;
  }
  return Math.abs(a) / 2;
}

function extent(poly: readonly { x: number; z: number }[]): { width: number; depth: number } {
  const xs = poly.map((p) => p.x);
  const zs = poly.map((p) => p.z);
  const w = Math.max(...xs) - Math.min(...xs);
  const d = Math.max(...zs) - Math.min(...zs);
  return { width: round(Math.max(w, d), 2), depth: round(Math.min(w, d), 2) };
}

function surfaceCentre(s: SceneSurface): Vec3 {
  if (s.shape === 'vertical') return s.center;
  const c = centroid(s.footprint);
  return { x: c.x, y: s.y, z: c.z };
}

/** Where a ray lands: what it hit (an id or label) and the point, metres along the ray. */
export interface RayHit {
  /** A surface id, a room surface id, or an object label. */
  name: string;
  /** 'surface' (the agent's), 'room' (a table, wall, floor) or 'object' (a couch, shelves...). */
  kind: 'surface' | 'room' | 'object';
  /** The device's name for what was hit: a room object's label, or a room surface's ('desk', 'window'). */
  label?: string;
  point: Vec3;
  distance: number;
}

/**
 * The first thing a ray meets: the agent's surfaces (unless `includeSurfaces`
 * is false), the room's surfaces (tables, walls, floor) and recognised
 * objects. Undefined for open space.
 */
export function rayHit(
  origin: Vec3,
  direction: Vec3,
  scene: readonly SceneSurface[],
  objects: readonly SceneObject[],
  surfaces: readonly PlacedSurfaceInfo[] = [],
  maxDistance = 8,
): RayHit | undefined {
  const dir = normalize(direction);
  const o = origin;
  let best: { t: number; name: string; kind: RayHit['kind']; label?: string } | null = null;
  const consider = (t: number, name: string, kind: RayHit['kind'], label?: string) => {
    if (t > 0.05 && t < maxDistance && (!best || t < best.t)) best = { t, name, kind, ...(label ? { label } : {}) };
  };
  // Spheres: the agent's surfaces (preferred: they are what the agent made) and room objects.
  const sphere = (centre: Vec3, radius: number): number | null => {
    const oc = sub(centre, o);
    const t = dot(oc, dir);
    const d2 = dot(oc, oc) - t * t;
    return d2 <= radius * radius ? t - Math.sqrt(radius * radius - d2) * 0.5 : null;
  };
  for (const s of surfaces) {
    const t = sphere(s.position, s.radius);
    if (t !== null) consider(t - 0.05, s.surfaceId, 'surface');
  }
  for (const obj of objects) {
    const t = sphere(obj.center, Math.max(obj.size.width, obj.size.depth, obj.size.height) / 2);
    if (t !== null) consider(t, obj.label, 'object', obj.label);
  }
  for (const s of scene) {
    if (s.shape === 'vertical') {
      const n = s.normal;
      const denom = dot(dir, n);
      if (Math.abs(denom) < 1e-4) continue;
      const t = dot(sub(s.center, o), n) / denom;
      const hit = { x: o.x + dir.x * t, y: o.y + dir.y * t, z: o.z + dir.z * t };
      const tangent = { x: -n.z, y: 0, z: n.x };
      const along = dot(sub(hit, s.center), tangent) / Math.hypot(tangent.x, tangent.z);
      if (Math.abs(along) <= s.halfWidth && hit.y >= s.bottomY && hit.y <= s.topY) consider(t, s.id, 'room', s.label);
    } else {
      if (Math.abs(dir.y) < 1e-4) continue;
      const t = (s.y - o.y) / dir.y;
      const hit = { x: o.x + dir.x * t, z: o.z + dir.z * t };
      if (pointInPolygon(hit, s.footprint)) consider(t, s.id, 'room', s.label);
    }
  }
  const b = best as { t: number; name: string; kind: RayHit['kind']; label?: string } | null;
  if (!b) return undefined;
  return {
    name: b.name,
    kind: b.kind,
    ...(b.label ? { label: b.label } : {}),
    point: { x: o.x + dir.x * b.t, y: o.y + dir.y * b.t, z: o.z + dir.z * b.t },
    distance: b.t,
  };
}

/**
 * Where the user is looking: the nearest of the agent's surfaces, the room's
 * surfaces and objects that the gaze ray (from the eyes, along `viewer.forward`)
 * meets. Returns an id or label, or undefined for open space.
 */
export function gazeTarget(
  viewer: ViewerState,
  scene: readonly SceneSurface[],
  objects: readonly SceneObject[],
  surfaces: readonly PlacedSurfaceInfo[],
  maxDistance = 8,
): string | undefined {
  return rayHit(viewer.head, viewer.forward, scene, objects, surfaces, maxDistance)?.name;
}

/** Build the spatial model for the agent, keeping to what the user allows. */
export function buildSpatialModel(input: SpatialModelInput): SpatialModel {
  const { now, viewer, permissions } = input;
  const asked = new Set<SpatialSense>(input.include ?? SPATIAL_SENSES);
  const may = (sense: SpatialSense) => asked.has(sense) && permissions[sense];
  const withheld = [...asked].filter((s) => !permissions[s]);
  const floor = input.scene.find((s) => s.shape === 'horizontal' && s.kind === 'floor');
  const floorY = floor && floor.shape === 'horizontal' ? floor.y : 0;
  const where = (p: Vec3) => whereabouts(p, viewer, floorY);
  const fovHalf = input.fovH / 2;

  const model: SpatialModel = {
    takenAt: new Date(now).toISOString(),
    allowed: { ...permissions },
    withheld,
    device: { profile: input.profile, input: input.input },
    // The agent's own surfaces: where its content is, relative to the user. Always included.
    surfaces: input.surfaces.map((s) => {
      const w = where(s.position);
      return {
        surfaceId: s.surfaceId,
        on: s.targetId ?? (s.mode === 'world' ? 'free' : 'user'),
        placedBy: s.userPlaced ? 'user' : 'headset',
        inView: Math.abs(w.bearing) <= fovHalf,
        ...w,
      };
    }),
  };

  if (may('room')) {
    model.room = {
      ...(floor && floor.shape === 'horizontal'
        ? { floor: { ...extent(floor.footprint), area: round(polygonArea(floor.footprint)) } }
        : {}),
      surfaces: input.scene
        .filter((s) => s.kind !== 'floor')
        .map((s) => ({
          id: s.id,
          kind: targetKind(s),
          size: s.shape === 'vertical'
            ? { width: round(s.halfWidth * 2, 2), height: round(s.topY - s.bottomY, 2) }
            : extent(s.footprint),
          ...where(surfaceCentre(s)),
        }))
        .sort((a, b) => a.distance - b.distance),
      objects: input.objects
        .map((o) => ({ label: o.label, ...(o.id ? { id: o.id } : {}), size: { width: round(o.size.width, 2), height: round(o.size.height, 2), depth: round(o.size.depth, 2) }, ...where(o.center) }))
        .sort((a, b) => a.distance - b.distance),
    };
  }

  if (may('position')) {
    const eyeHeight = round(viewer.head.y - floorY, 2);
    // What is straight ahead: the nearest room surface or object within the facing cone.
    const ahead = [
      ...input.scene.filter((s) => s.kind !== 'floor').map((s) => ({ name: s.id, w: where(surfaceCentre(s)) })),
      ...input.objects.map((o) => ({ name: o.label, w: where(o.center) })),
    ].filter((c) => Math.abs(c.w.bearing) <= FACING_CONE).sort((a, b) => a.w.distance - b.w.distance)[0];
    const walls = input.scene
      .filter((s): s is Extract<SceneSurface, { shape: 'vertical' }> => s.shape === 'vertical' && s.kind === 'wall')
      .map((s) => {
        const n = normalize({ x: s.normal.x, y: 0, z: s.normal.z });
        return { id: s.id, distance: round(Math.abs(dot(sub(viewer.head, s.center), n))) };
      })
      .sort((a, b) => a.distance - b.distance);
    model.user = {
      posture: eyeHeight >= STANDING_EYE_HEIGHT ? 'standing' : 'seated',
      eyeHeight,
      facing: ahead?.name ?? 'open space',
      ...(walls[0] ? { nearestWall: walls[0] } : {}),
    };
  }

  if (may('gaze') && input.gaze) {
    model.gaze = {
      mode: input.gaze.mode,
      ...(input.gaze.target ? { target: input.gaze.target } : {}),
      recent: input.gaze.spans
        .filter((s) => (now - s.to) / 1000 <= RECENT_SECONDS && s.to - s.from >= GLANCE_MS)
        .sort((a, b) => b.to - a.to)
        .slice(0, 8)
        .map((s) => ({ target: s.target, seconds: round((s.to - s.from) / 1000), secondsAgo: Math.round((now - s.to) / 1000) })),
    };
  }

  // Points the user picked out: they chose to show them, so they are always listed.
  // What the thing is called (a couch, a desk) comes from the room scan, so only with the room.
  if (input.points && input.points.length > 0) {
    model.points = input.points.map((p) => ({
      id: p.id,
      ...(p.on ? { on: p.on } : {}),
      ...(p.label && permissions.room ? { label: p.label } : {}),
      secondsAgo: Math.round((now - p.createdAt) / 1000),
      photo: p.photo && permissions.view,
      ...where(p.position),
    }));
  }
  if (asked.has('view')) {
    model.view = may('view') && input.view ? { ...input.view } : { attached: false, ...(permissions.view ? {} : { unavailable: 'not allowed' }) };
  }
  return model;
}

/** Keep gaze dwell spans tidy: extend the current one, or start a new one when the target changes. */
export function trackGaze(spans: Array<{ target: string; from: number; to: number }>, target: string | undefined, now: number, keep = 16): void {
  const last = spans[spans.length - 1];
  if (target && last && last.target === target && now - last.to < 500) {
    last.to = now;
  } else if (target) {
    spans.push({ target, from: now, to: now });
  }
  // Glances (under 0.6 s) are not "looking at"; drop them once they are over.
  for (let i = spans.length - 2; i >= 0; i--) if (spans[i]!.to - spans[i]!.from < GLANCE_MS) spans.splice(i, 1);
  if (spans.length > keep) spans.splice(0, spans.length - keep);
}
