// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The room from scene understanding, for every renderer
 *
 * A renderer reads the headset's planes and meshes (WebXR's XRPlane and
 * XRMesh, or a native equivalent) in world space and hands them over as
 * readings; this turns them into the SceneSurfaces placement uses (tables,
 * walls, the floor) and the SceneObjects the spatial model describes (a
 * couch, shelves). Geometry stays on the headset; only target names
 * (`table-1`, `wall-2`) and descriptions relative to the user ever leave it.
 */

import { centroid, pointInPolygon, type Vec3 } from './math.js';
import type { AnchorKind } from './types.js';
import { targetPrefix, type HorizontalSceneSurface, type SceneSurface, type TargetIdAllocator, type VerticalSceneSurface } from './placement.js';
import type { SceneObject } from './model.js';
import type { SurfaceFrame } from './shift.js';

/** A face nearer upright than this is a wall: its lean is not followed. Radians from upright. */
const LEAN_MIN = (10 * Math.PI) / 180;
/** A face flatter than this is level: things lie on it as on a table. Radians from upright. */
const LEAN_MAX = (70 * Math.PI) / 180;

/** Height band (above the lowest horizontal plane) treated as a table when unlabelled, metres. */
export const TABLE_BAND = { min: 0.45, max: 1.15 };

/** One detected plane, world space. */
export interface PlaneReading {
  /** Stable identity across frames (the platform's plane object), for stable target ids. */
  key: unknown;
  orientation?: 'horizontal' | 'vertical' | string;
  /** Semantic label, e.g. 'table', 'wall'. */
  label?: string;
  /** The plane's own origin and heading, if the platform tracks one (it does not change as the outline grows). */
  frame?: SurfaceFrame;
  /** The plane's outline, world space. */
  points: Vec3[];
  /** The plane's normal (its local +Y), world space. Needed for vertical planes. */
  normal?: Vec3;
  /**
   * How thick the thing is, metres, when the plane runs through its middle
   * (a screen in a virtual scene): its faces are half this either side.
   * Detected walls are surfaces, and have none.
   */
  thickness?: number;
}

/** One detected mesh (a table, a couch), with its bounding box in world space. */
export interface MeshReading {
  key: unknown;
  label?: string;
  /** The mesh's own origin and heading, if the platform tracks one. */
  frame?: SurfaceFrame;
  /** The mesh has a 3D bounding box (not the global room mesh). */
  bounded: boolean;
  /** The box's top face corners, world space. */
  top: Vec3[];
  /** The box's centre, world space. */
  center: Vec3;
  /** The box's size, metres. */
  size: { width: number; height: number; depth: number };
}

/**
 * What a semantic label means here: a kind of surface surfaces can be
 * anchored to, the ceiling, the room as a whole (not an object), or an
 * object the spatial model describes (a couch, a lamp).
 */
export type LabelMeaning = AnchorKind | 'ceiling' | 'room' | 'object';

/**
 * WebXR semantic labels, as Meta Quest reports them, and what they mean.
 * Labels not listed are objects. A platform with other labels passes its own
 * table (usually spread over this one).
 */
export const WEBXR_LABELS: Readonly<Record<string, LabelMeaning>> = {
  table: 'table',
  desk: 'table',
  wall: 'wall',
  floor: 'floor',
  ceiling: 'ceiling',
  'global mesh': 'room',
};

function meaningOf(label: string | undefined | null, labels: Readonly<Record<string, LabelMeaning>>): LabelMeaning | null {
  const l = (label ?? '').toLowerCase();
  if (!l) return null;
  return labels[l] ?? 'object';
}

/**
 * Map a semantic label to an anchor kind: a table, wall or floor, 'other' for
 * anything real that is not an anchor target (a couch, a window, the
 * ceiling), or null with no label.
 */
export function kindFromLabel(label: string | undefined | null, labels: Readonly<Record<string, LabelMeaning>> = WEBXR_LABELS): AnchorKind | 'other' | null {
  const meaning = meaningOf(label, labels);
  if (meaning === null) return null;
  return meaning === 'table' || meaning === 'wall' || meaning === 'floor' ? meaning : 'other';
}

/** The device's label as a name ('desk', 'window'), or nothing: a guessed kind is not a name. */
function deviceName(label: string | undefined | null): { label?: string } {
  const l = (label ?? '').trim().toLowerCase();
  return l ? { label: l } : {};
}

function fromPlane(plane: PlaneReading, ids: TargetIdAllocator<unknown>, floorY: number, labels: Readonly<Record<string, LabelMeaning>>): SceneSurface | null {
  const pts = plane.points;
  if (pts.length < 3) return null;
  const labelled = kindFromLabel(plane.label, labels);
  const named = { ...deviceName(plane.label), ...(plane.frame ? { frame: plane.frame } : {}) };

  // How far its face is from upright, from its real normal: a slope leans, and past LEAN_MAX it is level.
  const rise = plane.normal ? Math.atan2(Math.abs(plane.normal.y), Math.hypot(plane.normal.x, plane.normal.z)) : 0;
  if (plane.orientation === 'horizontal' ? !(rise >= LEAN_MIN && rise <= LEAN_MAX) : rise > LEAN_MAX) {
    const y = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const kind = labelled ?? (y - floorY > TABLE_BAND.min && y - floorY < TABLE_BAND.max ? 'table' : y - floorY < 0.1 ? 'floor' : 'other');
    const surface: HorizontalSceneSurface = {
      id: ids.idFor(plane.key, targetPrefix(kind, plane.label)),
      kind,
      shape: 'horizontal',
      ...named,
      y,
      footprint: pts.map((p) => ({ x: p.x, z: p.z })),
    };
    return surface;
  }

  if (!plane.normal) return null;
  const nlen = Math.hypot(plane.normal.x, plane.normal.z) || 1;
  // The level direction its face looks out in: for a slope, the side that faces up.
  const up = rise >= LEAN_MIN && plane.normal.y < 0 ? -1 : 1;
  const normal = { x: (up * plane.normal.x) / nlen, y: 0, z: (up * plane.normal.z) / nlen };
  const tangent = { x: -normal.z, z: normal.x };
  const c = {
    x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
    z: pts.reduce((s, p) => s + p.z, 0) / pts.length,
  };
  let minA = Infinity, maxA = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of pts) {
    const a = (p.x - c.x) * tangent.x + (p.z - c.z) * tangent.z;
    minA = Math.min(minA, a);
    maxA = Math.max(maxA, a);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const kind = labelled ?? (maxY - minY > 1.5 ? 'wall' : 'other');
  const mid = (minA + maxA) / 2;
  const surface: VerticalSceneSurface = {
    id: ids.idFor(plane.key, targetPrefix(kind, plane.label)),
    kind,
    shape: 'vertical',
    ...named,
    center: { x: c.x + tangent.x * mid, y: (minY + maxY) / 2, z: c.z + tangent.z * mid },
    normal,
    halfWidth: (maxA - minA) / 2,
    bottomY: minY,
    topY: maxY,
    ...(plane.thickness && plane.thickness > 0 ? { thickness: plane.thickness } : {}),
    ...(rise >= LEAN_MIN ? { lean: rise } : {}),
  };
  return surface;
}

function tableFromMesh(mesh: MeshReading, ids: TargetIdAllocator<unknown>, labels: Readonly<Record<string, LabelMeaning>>): HorizontalSceneSurface | null {
  if (kindFromLabel(mesh.label, labels) !== 'table' || !mesh.bounded || mesh.top.length < 3) return null;
  return {
    id: ids.idFor(mesh.key, 'table'),
    kind: 'table',
    shape: 'horizontal',
    ...deviceName(mesh.label),
    ...(mesh.frame ? { frame: mesh.frame } : {}),
    y: mesh.top[0]!.y,
    footprint: mesh.top.map((p) => ({ x: p.x, z: p.z })),
  };
}

/** Lower than this above the floor, an object's top takes things like a table; taller, its face does like a wall. Metres. */
const OBJECT_TOP_REACH = 1.3;

/**
 * A recognised object (a couch, shelves, a fridge) as something to put
 * things on: its top when that is low enough to look down on, else its
 * broad face, a plane through its middle with the object's thickness (so
 * things go on whichever side the user is). Null when its box is unknown.
 */
function surfaceFromObject(mesh: MeshReading, ids: TargetIdAllocator<unknown>, floorY: number): SceneSurface | null {
  if (!mesh.bounded || mesh.top.length < 4) return null;
  const label = (mesh.label ?? '').trim().toLowerCase();
  const named = { ...deviceName(mesh.label), ...(mesh.frame ? { frame: mesh.frame } : {}) };
  const id = ids.idFor(mesh.key, targetPrefix('other', label));
  const topY = mesh.top[0]!.y;
  if (topY - floorY <= OBJECT_TOP_REACH) {
    return { id, kind: 'other', shape: 'horizontal', ...named, y: topY, footprint: mesh.top.map((p) => ({ x: p.x, z: p.z })), contour: true };
  }
  // The box's two horizontal edges: the face runs along the longer one.
  const [a, b, , d] = mesh.top as [Vec3, Vec3, Vec3, Vec3];
  const ab = { x: b.x - a.x, z: b.z - a.z };
  const ad = { x: d.x - a.x, z: d.z - a.z };
  const lab = Math.hypot(ab.x, ab.z);
  const lad = Math.hypot(ad.x, ad.z);
  const [along, alongLen, across, acrossLen] = lab >= lad ? [ab, lab, ad, lad] : [ad, lad, ab, lab];
  if (alongLen < 1e-6 || acrossLen < 1e-6) return null;
  return {
    id,
    kind: 'other',
    shape: 'vertical',
    ...named,
    center: { ...mesh.center },
    normal: { x: across.x / acrossLen, y: 0, z: across.z / acrossLen },
    halfWidth: alongLen / 2,
    bottomY: mesh.center.y - mesh.size.height / 2,
    topY,
    thickness: acrossLen,
    contour: true,
  };
}

/**
 * The room from planes and meshes. Planes win; a table mesh is added only if
 * no table plane already covers it. Everything read is something to put
 * things on: recognised objects (a couch, a bed, shelves, a screen) too, by
 * their top or their face, as well as being described in the spatial model.
 * `labels` says what the platform's semantic labels mean (default: WebXR's).
 */
export function roomFromReadings(
  planes: readonly PlaneReading[],
  meshes: readonly MeshReading[],
  ids: TargetIdAllocator<unknown>,
  labels: Readonly<Record<string, LabelMeaning>> = WEBXR_LABELS,
): { surfaces: SceneSurface[]; objects: SceneObject[] } {
  let floorY = Infinity;
  for (const p of planes) {
    if (p.orientation !== 'horizontal' || p.points.length === 0) continue;
    floorY = Math.min(floorY, p.points.reduce((s, q) => s + q.y, 0) / p.points.length);
  }
  if (!Number.isFinite(floorY)) floorY = 0;

  const surfaces: SceneSurface[] = [];
  for (const p of planes) {
    const s = fromPlane(p, ids, floorY, labels);
    if (s) surfaces.push(s);
  }
  const tables = surfaces.filter((s): s is HorizontalSceneSurface => s.shape === 'horizontal' && s.kind === 'table');
  for (const m of meshes) {
    const s = tableFromMesh(m, ids, labels);
    if (!s) continue;
    const c = centroid(s.footprint);
    if (tables.some((t) => pointInPolygon(c, t.footprint))) continue;
    surfaces.push(s);
  }

  const objects: SceneObject[] = [];
  for (const m of meshes) {
    const label = (m.label ?? '').toLowerCase();
    if (meaningOf(label, labels) !== 'object' || !m.bounded) continue;
    const surface = surfaceFromObject(m, ids, floorY);
    if (surface) surfaces.push(surface);
    objects.push({ label, ...(surface ? { id: surface.id } : {}), center: { ...m.center }, size: { ...m.size } });
  }
  return { surfaces, objects };
}
