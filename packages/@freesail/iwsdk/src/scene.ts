// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail IWSDK — reading the room
 *
 * Reads IWSDK's XRPlane and XRMesh entities in world space (mixed reality),
 * and the nodes of a virtual scene marked with FreesailAnchor (VR), and hands
 * them to @freesail/xr's `roomFromReadings`, which makes the SceneSurfaces placement
 * uses and the SceneObjects the spatial model describes. Geometry stays on
 * the headset; only target names (`table-1`, `wall-2`) ever leave it.
 */

import { Box3, Matrix4, Vector3, XRMesh, XRPlane, type Entity, type Mesh, type Object3D } from '@iwsdk/core';
import { FreesailAnchor } from './ecs.js';
import {
  WEBXR_LABELS,
  roomFromReadings,
  type LabelMeaning,
  type MeshReading,
  type PlaneReading,
  type SceneObject,
  type SceneSurface,
  type SurfaceFrame,
  type TargetIdAllocator,
  type Vec3,
} from '@freesail/xr';

export { kindFromLabel } from '@freesail/xr';

const axis = new Vector3();

function worldPoints(entity: Entity, local: ReadonlyArray<{ x: number; y: number; z: number }>): Vec3[] {
  const obj = entity.object3D!;
  obj.updateWorldMatrix(true, false);
  return local.map((p) => {
    const v = new Vector3(p.x, p.y, p.z).applyMatrix4(obj.matrixWorld);
    return { x: v.x, y: v.y, z: v.z };
  });
}

const heading = new Vector3();

/**
 * Where the platform tracks an entity: its origin and the heading of a level
 * axis of its frame. It survives the outline growing, so things on a plane can
 * move with it when the coordinates move (waking from sleep).
 */
function trackedFrame(entity: Entity): SurfaceFrame {
  const m = entity.object3D!.matrixWorld;
  const origin = new Vector3().setFromMatrixPosition(m);
  heading.set(1, 0, 0).transformDirection(m);
  // On an upright plane local X may point up; then local Z is the level one.
  if (Math.hypot(heading.x, heading.z) < 0.5) heading.set(0, 0, 1).transformDirection(m);
  return { origin: { x: origin.x, y: origin.y, z: origin.z }, yaw: Math.atan2(heading.x, heading.z) };
}

function planeReading(entity: Entity): PlaneReading | null {
  const plane = entity.getValue(XRPlane, '_plane') as unknown as {
    orientation?: string;
    semanticLabel?: string;
    polygon?: Array<{ x: number; y: number; z: number }>;
  } | undefined;
  if (!plane || !entity.object3D || !plane.polygon || plane.polygon.length < 3) return null;
  // The normal is the plane's local +Y in world space.
  axis.set(0, 1, 0).transformDirection(entity.object3D.matrixWorld);
  return {
    key: plane,
    orientation: plane.orientation,
    label: plane.semanticLabel,
    points: worldPoints(entity, plane.polygon),
    normal: { x: axis.x, y: axis.y, z: axis.z },
    frame: trackedFrame(entity),
  };
}

function meshReading(entity: Entity): MeshReading | null {
  if (!entity.object3D) return null;
  const label = String(entity.getValue(XRMesh, 'semanticLabel') ?? '');
  const bounded = !!entity.getValue(XRMesh, 'isBounded3D');
  if (!label || !bounded) return { key: entity, label, bounded, top: [], center: { x: 0, y: 0, z: 0 }, size: { width: 0, height: 0, depth: 0 } };
  const min = entity.getVectorView(XRMesh, 'min');
  const max = entity.getVectorView(XRMesh, 'max');
  const top = max[1]!;
  const [lo, hi, ...corners] = worldPoints(entity, [
    { x: min[0]!, y: min[1]!, z: min[2]! },
    { x: max[0]!, y: max[1]!, z: max[2]! },
    { x: min[0]!, y: top, z: min[2]! },
    { x: max[0]!, y: top, z: min[2]! },
    { x: max[0]!, y: top, z: max[2]! },
    { x: min[0]!, y: top, z: max[2]! },
  ]);
  return {
    key: entity.getValue(XRMesh, '_mesh') ?? entity,
    label,
    bounded,
    frame: trackedFrame(entity),
    top: corners,
    center: { x: (lo!.x + hi!.x) / 2, y: (lo!.y + hi!.y) / 2, z: (lo!.z + hi!.z) / 2 },
    size: { width: Math.abs(max[0]! - min[0]!), height: Math.abs(max[1]! - min[1]!), depth: Math.abs(max[2]! - min[2]!) },
  };
}

/** The box around an object's meshes, in the object's own frame (empty when it has none). */
function ownBox(obj: Object3D): Box3 {
  obj.updateWorldMatrix(true, true);
  const toOwn = new Matrix4().copy(obj.matrixWorld).invert();
  const box = new Box3();
  obj.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const b = mesh.geometry.boundingBox!.clone().applyMatrix4(new Matrix4().multiplyMatrices(toOwn, mesh.matrixWorld));
    box.union(b);
  });
  return box;
}

/** A top whose normal rises less than this above level slopes too much to be a table, radians (70 degrees). */
const SLOPING_TOP = (70 * Math.PI) / 180;

/**
 * A marked node of a virtual scene as a reading, the way the headset reports
 * real furniture: a table as a bounded mesh (its top face), the floor as a
 * level plane, a wall (a screen) as an upright plane through its middle,
 * facing along its thinnest side, with that side's thickness.
 */
export function anchorReading(entity: Entity): { plane?: PlaneReading; mesh?: MeshReading } {
  const obj = entity.object3D;
  if (!obj) return {};
  const box = ownBox(obj);
  if (box.isEmpty()) return {};
  const kind = String(entity.getValue(FreesailAnchor, 'kind') ?? 'table');
  // The scene's own word for it, as a device's label, else its kind.
  const name = String(entity.getValue(FreesailAnchor, 'name') ?? '').trim().toLowerCase();
  const { min, max } = box;
  const frame = trackedFrame(entity);
  // Its top's real normal: a top that slopes (a console, a lectern) is read as a sloping face, not a table.
  axis.set(0, 1, 0).transformDirection(obj.matrixWorld);
  const topRise = Math.atan2(Math.abs(axis.y), Math.hypot(axis.x, axis.z));
  if (kind !== 'floor' && kind !== 'wall' && topRise < SLOPING_TOP) {
    return {
      plane: {
        key: entity,
        orientation: 'vertical',
        label: name || kind,
        frame,
        normal: { x: axis.x, y: axis.y, z: axis.z },
        points: worldPoints(entity, [
          { x: min.x, y: max.y, z: min.z },
          { x: max.x, y: max.y, z: min.z },
          { x: max.x, y: max.y, z: max.z },
          { x: min.x, y: max.y, z: max.z },
        ]),
      },
    };
  }
  if (kind === 'table') {
    const [lo, hi, ...top] = worldPoints(entity, [
      { x: min.x, y: min.y, z: min.z },
      { x: max.x, y: max.y, z: max.z },
      { x: min.x, y: max.y, z: min.z },
      { x: max.x, y: max.y, z: min.z },
      { x: max.x, y: max.y, z: max.z },
      { x: min.x, y: max.y, z: max.z },
    ]);
    return {
      mesh: {
        key: entity,
        label: name || 'table',
        bounded: true,
        frame,
        top,
        center: { x: (lo!.x + hi!.x) / 2, y: (lo!.y + hi!.y) / 2, z: (lo!.z + hi!.z) / 2 },
        size: { width: max.x - min.x, height: max.y - min.y, depth: max.z - min.z },
      },
    };
  }
  if (kind === 'floor') {
    axis.set(0, 1, 0).transformDirection(obj.matrixWorld);
    return {
      plane: {
        key: entity,
        orientation: 'horizontal',
        label: name || 'floor',
        frame,
        normal: { x: axis.x, y: axis.y, z: axis.z },
        points: worldPoints(entity, [
          { x: min.x, y: max.y, z: min.z },
          { x: max.x, y: max.y, z: min.z },
          { x: max.x, y: max.y, z: max.z },
          { x: min.x, y: max.y, z: max.z },
        ]),
      },
    };
  }
  // A wall: the plane through the middle of its thinnest side.
  const thinX = max.x - min.x < max.z - min.z;
  const mid = thinX ? (min.x + max.x) / 2 : (min.z + max.z) / 2;
  const corners = thinX
    ? [{ x: mid, y: min.y, z: min.z }, { x: mid, y: min.y, z: max.z }, { x: mid, y: max.y, z: max.z }, { x: mid, y: max.y, z: min.z }]
    : [{ x: min.x, y: min.y, z: mid }, { x: max.x, y: min.y, z: mid }, { x: max.x, y: max.y, z: mid }, { x: min.x, y: max.y, z: mid }];
  axis.set(thinX ? 1 : 0, 0, thinX ? 0 : 1).transformDirection(obj.matrixWorld);
  // How thick it is in the world, so things put on it stand off its face, not inside it.
  const [back, front] = worldPoints(entity, thinX ? [{ x: min.x, y: min.y, z: min.z }, { x: max.x, y: min.y, z: min.z }] : [{ x: min.x, y: min.y, z: min.z }, { x: min.x, y: min.y, z: max.z }]);
  const thickness = Math.hypot(front!.x - back!.x, front!.y - back!.y, front!.z - back!.z);
  return { plane: { key: entity, orientation: 'vertical', label: name || 'wall', frame, normal: { x: axis.x, y: axis.y, z: axis.z }, points: worldPoints(entity, corners), thickness } };
}

/**
 * The room from IWSDK's plane and mesh entities, and from a virtual scene's
 * nodes marked with FreesailAnchor. `labels` says what semantic labels mean.
 */
export function readRoom(
  planes: Iterable<Entity>,
  meshes: Iterable<Entity>,
  ids: TargetIdAllocator<unknown>,
  labels: Readonly<Record<string, LabelMeaning>> = WEBXR_LABELS,
  anchors: Iterable<Entity> = [],
  /** Filled with the entity each reading came from, by the reading's key, to find a target's real geometry later. */
  sources?: Map<unknown, Entity>,
): { surfaces: SceneSurface[]; objects: SceneObject[] } {
  sources?.clear();
  const planeReadings: PlaneReading[] = [];
  for (const e of planes) {
    const r = planeReading(e);
    if (!r) continue;
    planeReadings.push(r);
    sources?.set(r.key, e);
  }
  const meshReadings: MeshReading[] = [];
  for (const e of meshes) {
    const r = meshReading(e);
    if (!r) continue;
    meshReadings.push(r);
    sources?.set(r.key, e);
  }
  for (const e of anchors) {
    const { plane, mesh } = anchorReading(e);
    if (plane) planeReadings.push(plane);
    if (mesh) meshReadings.push(mesh);
    if (plane ?? mesh) sources?.set((plane ?? mesh)!.key, e);
  }
  return roomFromReadings(planeReadings, meshReadings, ids, labels);
}
