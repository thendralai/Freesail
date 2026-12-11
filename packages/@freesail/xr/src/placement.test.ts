// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import {
  DEVICE_PROFILES,
  TargetIdAllocator,
  anchorTargetsFromScene,
  angleDelta,
  bearingFromViewer,
  deg,
  distance,
  horizontal,
  followParamsFor,
  inputModesFor,
  needsRefollow,
  parseAnchor,
  placeInFrontOfUser,
  placeInFrontOfUserClear,
  surfacesConflict,
  TABLE_NEAREST,
  pointInPolygon,
  rotateY,
  closestPointInPolygon,
  deviceProfile,
  deviceTraits,
  solvePlacement,
  poseOnTangent,
  FLAT_MAX_DEPTH,
  stepTowards,
  sub,
  validateGestureContract,
  rad,
  yawFacing,
  yawOfDirection,
  type HorizontalSceneSurface,
  type SceneSurface,
  type VerticalSceneSurface,
  type ViewerState,
  aboveTables,
  SIGHT_DROP,
  sightFloor,
  wallRoomHeight,
  aboveFloor,
  type SurfacePose,
} from './index.js';

const quest = DEVICE_PROFILES['quest-3s'];

/** Seated user at the origin, eyes at 1.2 m, looking down -Z. */
const viewer: ViewerState = { head: { x: 0, y: 1.2, z: 0 }, forward: { x: 0, y: 0, z: -1 } };

/** A 1.2 × 0.6 m table top at 0.72 m, its near edge 0.4 m in front of the user. */
const table: HorizontalSceneSurface = {
  id: 'table-1',
  kind: 'table',
  shape: 'horizontal',
  y: 0.72,
  footprint: [
    { x: -0.6, z: -0.4 }, { x: 0.6, z: -0.4 }, { x: 0.6, z: -1.0 }, { x: -0.6, z: -1.0 },
  ],
};

/** A wall 2.5 m ahead, 4 m wide, 0–2.6 m tall. */
const wall: VerticalSceneSurface = {
  id: 'wall-1',
  kind: 'wall',
  shape: 'vertical',
  center: { x: 0, y: 1.3, z: -2.5 },
  normal: { x: 0, y: 0, z: -1 }, // deliberately pointing away from the room
  halfWidth: 2,
  bottomY: 0,
  topY: 2.6,
};

/** A wall behind the user. */
const backWall: VerticalSceneSurface = { ...wall, id: 'wall-2', center: { x: 0, y: 1.3, z: 2 }, normal: { x: 0, y: 0, z: -1 } };

const scene: SceneSurface[] = [table, wall, backWall];

// ---------------------------------------------------------------------------
// math sanity
// ---------------------------------------------------------------------------

describe('math', () => {
  it('rotateY turns forward to the left for positive angles', () => {
    const left = rotateY({ x: 0, y: 0, z: -1 }, Math.PI / 2);
    expect(left.x).toBeCloseTo(-1);
    expect(left.z).toBeCloseTo(0);
  });
  it('yawFacing makes local +Z point at the target', () => {
    const yaw = yawFacing({ x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 0 });
    expect(yaw).toBeCloseTo(0);
    expect(Math.abs(yawFacing({ x: 0, y: 0, z: 1 }, { x: 0, y: 0, z: 0 }))).toBeCloseTo(Math.PI);
  });
  it('angleDelta wraps', () => {
    expect(angleDelta(Math.PI - 0.1, -Math.PI + 0.1)).toBeCloseTo(0.2);
  });
});

// ---------------------------------------------------------------------------
// user anchor
// ---------------------------------------------------------------------------

describe('placeInFrontOfUser', () => {
  it('puts primary content straight ahead, within comfort distance, facing the user', () => {
    const pose = placeInFrontOfUser(viewer, true, quest);
    const d = distance({ ...pose.position, y: viewer.head.y }, viewer.head);
    expect(d).toBeGreaterThanOrEqual(quest.comfort.spawnMinDistance);
    expect(d).toBeLessThanOrEqual(quest.comfort.maxDistance);
    expect(pose.position.x).toBeCloseTo(0);
    expect(pose.position.z).toBeLessThan(0);
    expect(pose.position.y).toBeLessThan(viewer.head.y);
    expect(pose.yaw).toBeCloseTo(0);
    expect(pose.presentation).toBe('upright');
  });

  it('never spawns inside the no-spawn zone', () => {
    for (const primary of [true, false]) {
      const pose = placeInFrontOfUser(viewer, primary, quest);
      expect(distance(pose.position, viewer.head)).toBeGreaterThanOrEqual(quest.comfort.spawnMinDistance);
    }
  });

  it('puts the primary surface straight ahead and another to one side of it', () => {
    const main = placeInFrontOfUser(viewer, true, quest);
    const other = placeInFrontOfUser(viewer, false, quest);
    expect(main.position.x).toBeCloseTo(0);
    expect(Math.abs(other.position.x)).toBeGreaterThan(0.3);
    expect(other.position.z).toBeLessThan(0);
  });

  it('follows the gaze direction', () => {
    const turned: ViewerState = { head: viewer.head, forward: { x: 1, y: 0, z: 0 } };
    const pose = placeInFrontOfUser(turned, true, quest);
    expect(pose.position.x).toBeGreaterThan(0.5);
    expect(Math.abs(pose.position.z)).toBeLessThan(1e-6);
  });

  it('ignores gaze pitch when looking down', () => {
    const down: ViewerState = { head: viewer.head, forward: { x: 0, y: -0.9, z: -0.44 } };
    const pose = placeInFrontOfUser(down, true, quest);
    expect(pose.position.z).toBeCloseTo(-0.9);
  });
});

// ---------------------------------------------------------------------------
// surface anchors
// ---------------------------------------------------------------------------

describe('solvePlacement', () => {
  it('places a table surface flat on the table, near the user, inset from the edge', () => {
    const r = solvePlacement({ anchor: parseAnchor('table'), viewer, surfaces: scene, profile: quest });
    expect(r.fallback).toBe(false);
    expect(r.mode).toBe('surface');
    expect(r.targetId).toBe('table-1');
    expect(r.pose.presentation).toBe('flat');
    expect(r.pose.position.y).toBeCloseTo(0.725, 3);
    // Inset from the table's near edge (-0.58): further back than TABLE_NEAREST asks for here.
    expect(r.pose.position.z).toBeCloseTo(-0.58, 2);
    expect(r.pose.position.x).toBeCloseTo(0);
    expect(r.pose.yaw).toBeCloseTo(0); // faces the user
  });

  it('places a wall surface upright where the gaze meets the wall, facing into the room', () => {
    const r = solvePlacement({ anchor: parseAnchor('wall'), viewer, surfaces: scene, profile: quest });
    expect(r.targetId).toBe('wall-1'); // the wall in front, not the one behind
    expect(r.pose.presentation).toBe('upright');
    expect(r.pose.position.z).toBeCloseTo(-2.49, 2);
    expect(r.pose.position.x).toBeCloseTo(0);
    expect(r.pose.position.y).toBeCloseTo(1.1);
    expect(r.pose.yaw).toBeCloseTo(0); // +Z towards the user even though the wall normal pointed away
  });

  it('clamps wall placement inside the wall', () => {
    const narrow: VerticalSceneSurface = { ...wall, halfWidth: 0.5, center: { x: 2, y: 1.3, z: -2.5 } };
    const r = solvePlacement({ anchor: parseAnchor('wall'), viewer, surfaces: [narrow], profile: quest });
    expect(r.pose.position.x).toBeGreaterThanOrEqual(1.5 + 0.3 - 1e-6);
  });

  it('resolves a specific target id', () => {
    const r = solvePlacement({ anchor: parseAnchor('wall-1'), viewer, surfaces: scene, profile: quest });
    expect(r.targetId).toBe('wall-1');
    expect(r.pose.position.z).toBeCloseTo(-2.49, 2);
  });

  it('sets it down in front of the user when no table exists, and it stays put (only user anchors follow)', () => {
    const r = solvePlacement({ anchor: parseAnchor('table'), primary: true, viewer, surfaces: [wall], profile: quest });
    expect(r.fallback).toBe(true);
    expect(r.mode).toBe('world');
    expect(r.pose).toEqual(placeInFrontOfUser(viewer, true, quest));
  });

  it('falls back when a target id is unknown', () => {
    const r = solvePlacement({ anchor: parseAnchor('table-9'), viewer, surfaces: scene, profile: quest });
    expect(r.fallback).toBe(true);
  });

  it('ignores tables far out of reach', () => {
    const far: HorizontalSceneSurface = { ...table, footprint: table.footprint.map((p) => ({ x: p.x, z: p.z - 8 })) };
    expect(solvePlacement({ anchor: parseAnchor('table'), viewer, surfaces: [far], profile: quest }).fallback).toBe(true);
  });

  it('when the near edge of a narrow table is taken, puts a second surface further back rather than on top', () => {
    // 0.5 m wide and 1 m deep: no room beside the first, plenty behind it.
    const narrow: HorizontalSceneSurface = { ...table, footprint: [{ x: -0.25, z: -0.4 }, { x: 0.25, z: -0.4 }, { x: 0.25, z: -1.4 }, { x: -0.25, z: -1.4 }] };
    const first = solvePlacement({ anchor: parseAnchor('table'), viewer, surfaces: [narrow], profile: quest, width: 0.4 });
    const second = solvePlacement({
      anchor: parseAnchor('table'), viewer, surfaces: [narrow], profile: quest, width: 0.3,
      placed: { cards: { pose: first.pose, width: 0.4 } },
    });
    expect(second.pose.position.z).toBeLessThan(first.pose.position.z - 0.3);
    expect(Math.hypot(second.pose.position.x - first.pose.position.x, second.pose.position.z - first.pose.position.z)).toBeGreaterThanOrEqual(0.35);
  });

  it('places beside another surface, to its right, same orientation', () => {
    const cards = solvePlacement({ anchor: parseAnchor('table'), viewer, surfaces: scene, profile: quest });
    const r = solvePlacement({
      anchor: parseAnchor({ beside: 'cards' }), viewer, surfaces: scene, profile: quest,
      placed: { cards: { pose: cards.pose, width: 0.5 } }, width: 0.3,
    });
    expect(r.mode).toBe('relative');
    expect(r.pose.presentation).toBe('flat');
    expect(r.pose.position.x).toBeCloseTo(0.25 + 0.15 + 0.08);
    expect(r.pose.position.z).toBeCloseTo(cards.pose.position.z);
  });

  it('falls back when the beside surface is not placed', () => {
    expect(solvePlacement({ anchor: parseAnchor({ beside: 'nope' }), orientation: 'vertical', viewer, surfaces: [], profile: quest }).fallback).toBe(true);
  });

  it('follows what it is attached to unless asked: lying on a table, upright on a wall, and the other way when asked', () => {
    const on = (anchor: string, orientation?: 'vertical' | 'horizontal') =>
      solvePlacement({ anchor: parseAnchor(anchor), ...(orientation ? { orientation } : {}), viewer, surfaces: scene, profile: quest, width: 0.3, depth: 0.2 }).pose;
    expect(on('table').presentation).toBe('flat');
    expect(on('table', 'vertical').presentation).toBe('standing');
    expect(on('wall').presentation).toBe('upright');
    // Lying down on a wall, it reaches out from it like a shelf, below the eyes.
    const shelf = on('wall', 'horizontal');
    expect(shelf.presentation).toBe('flat');
    expect(shelf.position.y).toBeLessThan(viewer.head.y);
    expect(shelf.position.z).toBeGreaterThan(on('wall').position.z);
    // In the air it is upright; asked to lie down, it is a tray below the eyes, within reach.
    expect(on('user').presentation).toBe('upright');
    const tray = on('user', 'horizontal');
    expect(tray.presentation).toBe('flat');
    expect(tray.position.y).toBeLessThan(viewer.head.y - 0.3);
    expect(Math.hypot(tray.position.x - viewer.head.x, tray.position.z - viewer.head.z)).toBeLessThanOrEqual(quest.reach + 1e-9);
  });

  it('lays a surface along a sloping face: further back the higher up it is, leaning as the face does', () => {
    const lean = Math.PI / 6;
    const console_: VerticalSceneSurface = { ...wall, id: 'console-1', kind: 'other', label: 'console', center: { x: 0, y: 1, z: -1 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 0.6, bottomY: 0.8, topY: 1.2, lean };
    const r = solvePlacement({ anchor: parseAnchor('console-1'), viewer, surfaces: [console_], profile: quest, width: 0.3, depth: 0.2 });
    expect(r).toMatchObject({ targetId: 'console-1', fallback: false });
    expect(r.pose.presentation).toBe('upright');
    expect(r.pose.pitch).toBeCloseTo(lean);
    // On the slope: as far behind the face's middle as its height above it, times the slope.
    const back = (r.pose.position.y - 1) * Math.tan(lean);
    expect(r.pose.position.z).toBeCloseTo(-1 - back + 0.01, 3);
    // Asked for upright, it stands there without the lean... and a wall has none.
    expect(solvePlacement({ anchor: parseAnchor('wall'), viewer, surfaces: scene, profile: quest }).pose.pitch).toBeUndefined();
  });

  it('lays a surface along what is really there: lying on a level patch, hanging on an upright one, leaning on a slope', () => {
    const at = { x: 0, y: 1, z: -1 };
    expect(poseOnTangent(at, { x: 0, y: 1, z: 0 }, viewer).presentation).toBe('flat');
    const upright = poseOnTangent(at, { x: 0, y: 0, z: 1 }, viewer);
    expect(upright).toMatchObject({ presentation: 'upright', yaw: 0 });
    expect(upright.pitch).toBeUndefined();
    // The tangent of a curve where it touches: 45 degrees here, facing the user whichever way the normal was given.
    const slope = poseOnTangent(at, { x: 0, y: -1, z: -1 }, viewer);
    expect(slope.presentation).toBe('upright');
    expect(slope.pitch).toBeCloseTo(Math.PI / 4);
    expect(slope.yaw).toBeCloseTo(0);
  });

  it('decides lying or standing for comfort: on something near, up to about four rows lie along it; taller, or further off, it stands', () => {
    const near: HorizontalSceneSurface = { ...table, id: 'near', footprint: [{ x: -0.6, z: -0.3 }, { x: 0.6, z: -0.3 }, { x: 0.6, z: -1.0 }, { x: -0.6, z: -1.0 }] };
    const far: HorizontalSceneSurface = { ...table, id: 'far', footprint: [{ x: -0.6, z: -1.6 }, { x: 0.6, z: -1.6 }, { x: 0.6, z: -2.4 }, { x: -0.6, z: -2.4 }] };
    const on = (s: HorizontalSceneSurface, contentDepth: number) =>
      solvePlacement({ anchor: parseAnchor(s.id), viewer, surfaces: [s], profile: quest, width: 0.3, depth: Math.min(contentDepth, 0.3), contentDepth }).pose.presentation;
    expect(on(near, 0.3)).toBe('flat');
    expect(on(near, FLAT_MAX_DEPTH + 0.1)).toBe('standing');
    expect(on(far, 0.3)).toBe('standing');
    // Asked to lie down, it does, even far off.
    expect(solvePlacement({ anchor: parseAnchor('far'), orientation: 'horizontal', viewer, surfaces: [far], profile: quest, width: 0.3, depth: 0.2 }).pose.presentation).toBe('flat');
    // On a slope, only near and small enough does it lean.
    const slope: VerticalSceneSurface = { ...wall, id: 'slope', kind: 'other', center: { x: 0, y: 1, z: -0.8 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 0.6, bottomY: 0.8, topY: 1.2, lean: Math.PI / 6 };
    expect(solvePlacement({ anchor: parseAnchor('slope'), viewer, surfaces: [slope], profile: quest, width: 0.3, depth: 0.2 }).pose.pitch).toBeCloseTo(Math.PI / 6);
    expect(solvePlacement({ anchor: parseAnchor('slope'), viewer, surfaces: [slope], profile: quest, width: 0.3, depth: 0.2, contentDepth: 1 }).pose.pitch).toBeUndefined();
  });

  it('has hand anchors follow the user until hand anchors land', () => {
    const r = solvePlacement({ anchor: parseAnchor('hand'), viewer, surfaces: [], profile: quest });
    expect(r.mode).toBe('lazy-follow');
    // Not the primary: to the right of the middle first.
    expect(r.pose.position.x).toBeCloseTo(-placeInFrontOfUser(viewer, false, quest).position.x, 5);
    expect(r.pose.position.z).toBeCloseTo(placeInFrontOfUser(viewer, false, quest).position.z, 5);
  });
});

// ---------------------------------------------------------------------------
// lazy follow and motion
// ---------------------------------------------------------------------------

describe('needsRefollow', () => {
  const params = followParamsFor(quest);
  const pose = placeInFrontOfUser(viewer, true, quest);

  it('stays put for small head turns', () => {
    const turned = { head: viewer.head, forward: rotateY(viewer.forward, (20 * Math.PI) / 180) };
    expect(needsRefollow(pose, turned, params, true)).toBe(false);
  });

  it('catches up when the surface drifts past the threshold', () => {
    const turned = { head: viewer.head, forward: rotateY(viewer.forward, (60 * Math.PI) / 180) };
    expect(needsRefollow(pose, turned, params, true)).toBe(true);
  });

  it('catches up when the user walks away', () => {
    const moved = { head: { x: 0, y: 1.2, z: 3 }, forward: viewer.forward };
    expect(needsRefollow(pose, moved, params, true)).toBe(true);
  });

  it('catches up when the user stands up or the session starts at a new eye height', () => {
    const standing = { head: { x: 0, y: 1.2 + 1.0, z: 0 }, forward: viewer.forward };
    expect(needsRefollow(pose, standing, params, true)).toBe(true);
  });

  it('does not chase the gaze when the user looks down at the table', () => {
    const lookingDown = { head: viewer.head, forward: { x: 0, y: -0.8, z: -0.6 } };
    expect(needsRefollow(pose, lookingDown, params, true)).toBe(false);
  });

  it('gives the others, off-centre by design, more slack', () => {
    const tool = placeInFrontOfUser(viewer, false, quest);
    expect(needsRefollow(tool, viewer, params, false)).toBe(false);
  });
});

describe('stepTowards', () => {
  const from = { position: { x: 0, y: 1, z: -1 }, yaw: 0, presentation: 'upright' as const };
  const to = { position: { x: 2, y: 1, z: -1 }, yaw: 1, presentation: 'upright' as const };

  it('never exceeds the comfort speed', () => {
    const { pose, arrived } = stepTowards(from, to, 0.5, quest.comfort.maxSpeed);
    expect(arrived).toBe(false);
    expect(distance(pose.position, from.position)).toBeLessThanOrEqual(quest.comfort.maxSpeed * 0.5 + 1e-9);
  });

  it('arrives eventually', () => {
    let pose = from;
    let arrived = false;
    for (let i = 0; i < 2000 && !arrived; i++) ({ pose, arrived } = stepTowards(pose, to, 1 / 72, quest.comfort.maxSpeed));
    expect(arrived).toBe(true);
    expect(pose).toEqual(to);
  });

  it('moves along the straight line', () => {
    const { pose } = stepTowards(from, to, 0.1, 10);
    const d = sub(pose.position, from.position);
    expect(d.y).toBeCloseTo(0);
    expect(d.z).toBeCloseTo(0);
  });
});

// ---------------------------------------------------------------------------
// targets, profiles, gestures
// ---------------------------------------------------------------------------

describe('anchor targets', () => {
  it('lists everything read, by name only: what is not a table, wall or floor by the device\'s own word', () => {
    const targets = anchorTargetsFromScene([...scene, { ...table, id: 'couch-1', kind: 'other', label: 'couch' }, { ...wall, id: 'surface-1', kind: 'other' }]);
    expect(targets).toEqual([
      { id: 'user' }, { id: 'table-1', kind: 'table' }, { id: 'wall-1', kind: 'wall' }, { id: 'wall-2', kind: 'wall' },
      { id: 'couch-1', kind: 'couch' }, { id: 'surface-1', kind: 'surface' },
    ]);
  });

  it('puts a surface on a door or a couch when the agent names it, and marks a ceiling as nowhere to put things', () => {
    const door: VerticalSceneSurface = { ...wall, id: 'door-1', kind: 'other', label: 'door', halfWidth: 0.45, bottomY: 0, topY: 2 };
    const onDoor = solvePlacement({ anchor: parseAnchor('door-1'), viewer, surfaces: [door], profile: quest, width: 0.3, depth: 0.2 });
    expect(onDoor).toMatchObject({ targetId: 'door-1', mode: 'surface', fallback: false });
    expect(onDoor.pose.presentation).toBe('upright');
    const couch: HorizontalSceneSurface = { ...table, id: 'couch-1', kind: 'other', label: 'couch', y: 0.45 };
    expect(solvePlacement({ anchor: parseAnchor('couch-1'), viewer, surfaces: [couch], profile: quest }).pose.presentation).toBe('flat');
    const ceiling: HorizontalSceneSurface = { ...table, id: 'ceiling-1', kind: 'other', label: 'ceiling', y: 2.5 };
    expect(anchorTargetsFromScene([ceiling], { viewer, profile: quest })).toContainEqual({ id: 'ceiling-1', kind: 'ceiling', available: false });
    expect(solvePlacement({ anchor: parseAnchor('ceiling-1'), viewer, surfaces: [ceiling], profile: quest }).fallback).toBe(true);
  });

  it('tells the agent ahead which targets nothing new can go on now: the wall behind the user', () => {
    expect(anchorTargetsFromScene(scene, { viewer, profile: quest })).toEqual([
      { id: 'user' }, { id: 'table-1', kind: 'table' }, { id: 'wall-1', kind: 'wall' }, { id: 'wall-2', kind: 'wall', available: false },
    ]);
    // Turned round, it is the other way about.
    const turned: ViewerState = { ...viewer, forward: { x: 0, y: 0, z: 1 } };
    const after = anchorTargetsFromScene(scene, { viewer: turned, profile: quest });
    expect(after).toContainEqual({ id: 'wall-1', kind: 'wall', available: false });
    expect(after).toContainEqual({ id: 'wall-2', kind: 'wall' });
  });

  it('leaves those targets out when asked to, rather than marking them', () => {
    expect(anchorTargetsFromScene(scene, { viewer, profile: quest, omit: true })).toEqual([
      { id: 'user' }, { id: 'table-1', kind: 'table' }, { id: 'wall-1', kind: 'wall' },
    ]);
  });

  it('allocates stable ids per object', () => {
    const alloc = new TargetIdAllocator<object>();
    const a = {}, b = {}, c = {};
    expect(alloc.idFor(a, 'table')).toBe('table-1');
    expect(alloc.idFor(b, 'wall')).toBe('wall-1');
    expect(alloc.idFor(c, 'table')).toBe('table-2');
    expect(alloc.idFor(a, 'table')).toBe('table-1');
    alloc.release(a);
    expect(alloc.idFor(a, 'table')).toBe('table-3');
  });
});

describe('device profiles', () => {
  const base = { passthrough: true, eyeGaze: false, depthSensing: false, handTracking: true, controllers: false };
  it('makes a profile for a device without a preset, from generic', () => {
    const galaxy = deviceProfile({ id: 'galaxy-xr', fovH: 109, fovV: 100, sizeScale: 1.0, comfort: { maxYawDeg: 32 } });
    expect(galaxy.reach).toBe(DEVICE_PROFILES.generic.reach);
    expect(galaxy.comfort.maxYawDeg).toBe(32);
    expect(galaxy.comfort.maxDistance).toBe(DEVICE_PROFILES.generic.comfort.maxDistance);
  });
  it('gives the agent traits, not names: passthrough, and a narrow view', () => {
    expect(deviceTraits(DEVICE_PROFILES['quest-3s'], base)).toEqual(['passthrough']);
    expect(deviceTraits(DEVICE_PROFILES['meta-vr-glasses'], base)).toEqual(['passthrough', 'narrow-view']);
    expect(deviceTraits(DEVICE_PROFILES.generic, { ...base, passthrough: false })).toEqual([]);
  });
  it('gives the Glasses a narrower comfort angle', () => {
    expect(DEVICE_PROFILES['meta-vr-glasses'].comfort.maxYawDeg).toBeLessThan(DEVICE_PROFILES['quest-3s'].comfort.maxYawDeg);
    expect(DEVICE_PROFILES['meta-vr-glasses'].fovH).toBe(70);
  });
  it('reports input modes', () => {
    expect(inputModesFor({ ...base, controllers: true, eyeGaze: true })).toEqual(['hands', 'controllers', 'gaze']);
  });
  it('keeps primary content inside ±maxYaw on every profile', () => {
    for (const p of Object.values(DEVICE_PROFILES)) {
      const pose = placeInFrontOfUser(viewer, true, p);
      expect(Math.abs(deg(Math.atan2(-pose.position.x, -pose.position.z)))).toBeLessThanOrEqual(p.comfort.maxYawDeg);
    }
  });
});

describe('validateGestureContract', () => {
  it('accepts near + far and display-only', () => {
    expect(validateGestureContract('Note', { near: ['grab'], far: ['distance-grab', 'pinch'] })).toBeNull();
    expect(validateGestureContract('Slot', 'display-only')).toBeNull();
  });
  it('rejects a component without both a near and a far gesture', () => {
    expect(validateGestureContract('Dial', undefined)).toMatch(/missing/);
    expect(validateGestureContract('Dial', { near: ['grab'], far: [] })).toMatch(/far/);
    expect(validateGestureContract('Dial', { near: [], far: ['pinch'] })).toMatch(/near/);
  });
  it('rejects microgestures and wrist roll', () => {
    expect(validateGestureContract('Dial', { near: ['wrist-roll'], far: ['pinch'] })).toMatch(/unsupported near/);
    expect(validateGestureContract('Dial', { near: ['grab'], far: ['thumb-swipe'] })).toMatch(/unsupported far/);
  });
});

// ---------------------------------------------------------------------------
// overlap-free placement in front of the user
// ---------------------------------------------------------------------------

describe('placeInFrontOfUserClear', () => {
  const width = 0.6;
  const angleOf = (p: { x: number; z: number }) => Math.abs(deg(Math.atan2(p.x - viewer.head.x, -(p.z - viewer.head.z))));
  const gapBetween = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

  it('keeps the usual spot when it is free', () => {
    expect(placeInFrontOfUserClear(viewer, true, quest, {}, width)).toEqual(placeInFrontOfUser(viewer, true, quest));
  });

  it('never stacks two surfaces that both fell back to the user', () => {
    // The agent created "cards" and "week" without a spatial block (or the room has no table and wall).
    const first = solvePlacement({ anchor: parseAnchor(undefined), viewer, surfaces: [], profile: quest, width });
    const second = solvePlacement({
      anchor: parseAnchor(undefined), viewer, surfaces: [], profile: quest, width,
      placed: { cards: { pose: first.pose, width } },
    });
    expect(gapBetween(first.pose.position, second.pose.position)).toBeGreaterThanOrEqual(width);
    expect(surfacesConflict({ pose: second.pose, width }, { pose: first.pose, width }, viewer.head)).toBe(false);
    // Two 0.6 m panels don't both fit in the comfort angle without one hiding the other: the second
    // goes further round, but within the placement angle, facing the user, at a comfortable distance.
    expect(angleOf(second.pose.position)).toBeLessThanOrEqual(quest.comfort.maxPlaceYawDeg + 1e-6);
    expect(distance(second.pose.position, viewer.head)).toBeLessThanOrEqual(quest.comfort.maxDistance);
    expect(Math.abs(angleDelta(second.pose.yaw, yawFacing(second.pose.position, viewer.head)))).toBeLessThan(1e-9);
  });

  it('fits three primaries side by side, none hiding another, within the placement angle', () => {
    const placed: Record<string, { pose: ReturnType<typeof placeInFrontOfUser>; width: number }> = {};
    for (const id of ['a', 'b', 'c']) {
      placed[id] = { pose: placeInFrontOfUserClear(viewer, true, quest, placed, width), width };
    }
    const ps = Object.values(placed).map((p) => p.pose.position);
    const all = Object.values(placed);
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      expect(gapBetween(ps[i]!, ps[j]!)).toBeGreaterThanOrEqual(width);
      expect(surfacesConflict(all[i]!, all[j]!, viewer.head)).toBe(false);
    }
    for (const p of ps) expect(angleOf(p)).toBeLessThanOrEqual(quest.comfort.maxPlaceYawDeg + 1e-6);
  });

  it('leaves a surface off to the side and flat table surfaces alone', () => {
    const board = placeInFrontOfUser(viewer, true, quest);
    // The others' spot to the right of the middle (the usual one mirrored), clear of the surface.
    const side = placeInFrontOfUserClear(viewer, false, quest, { board: { pose: board, width: 0.5 } }, 0.24);
    expect(side.position.x).toBeCloseTo(-placeInFrontOfUser(viewer, false, quest).position.x, 5);
    expect(side.position.z).toBeCloseTo(placeInFrontOfUser(viewer, false, quest).position.z, 5);
    // Cards lying on a table below don't stop a surface going up in front.
    const flat = { pose: { ...board, position: { ...board.position, y: 0.72 }, presentation: 'flat' as const }, width: 0.5 };
    expect(placeInFrontOfUserClear(viewer, true, quest, { cards: flat }, width)).toEqual(board);
  });
});

// ---------------------------------------------------------------------------
// tools standing on a table, beside what is already there
// ---------------------------------------------------------------------------

describe('tools on a table', () => {
  it('stands a tool upright on the table, base on the top, facing the user', () => {
    const r = solvePlacement({ anchor: parseAnchor('table'), orientation: 'vertical', viewer, surfaces: scene, profile: quest, width: 0.2 });
    expect(r.pose.presentation).toBe('standing');
    expect(r.pose.position.y).toBeCloseTo(table.y + 0.005, 3);
    expect(Math.abs(angleDelta(r.pose.yaw, yawFacing(r.pose.position, viewer.head)))).toBeLessThan(1e-9);
  });

  it('puts the microphone beside the cards, to the right, still on the table', () => {
    const cards = solvePlacement({ anchor: parseAnchor('table'), viewer, surfaces: scene, profile: quest, width: 0.5 });
    const mic = solvePlacement({
      anchor: parseAnchor('table'), orientation: 'vertical', viewer, surfaces: scene, profile: quest, width: 0.2,
      placed: { cards: { pose: cards.pose, width: 0.5 } },
    });
    const gap = Math.hypot(mic.pose.position.x - cards.pose.position.x, mic.pose.position.z - cards.pose.position.z);
    expect(gap).toBeGreaterThanOrEqual(0.35);
    expect(mic.pose.position.x).toBeGreaterThan(cards.pose.position.x); // the user's right
    expect(mic.pose.position.y).toBeCloseTo(table.y + 0.005, 3);
    expect(pointInPolygon({ x: mic.pose.position.x, z: mic.pose.position.z }, table.footprint)).toBe(true);
  });

  it('keeps primary content flat on the table', () => {
    expect(solvePlacement({ anchor: parseAnchor('table'), viewer, surfaces: scene, profile: quest }).pose.presentation).toBe('flat');
  });
});

// ---------------------------------------------------------------------------
// a tool standing on the floor (the birdhouse) goes beside the user
// ---------------------------------------------------------------------------

describe('tools on the floor', () => {
  const floor: HorizontalSceneSurface = {
    id: 'floor-1', kind: 'floor', shape: 'horizontal', y: 0,
    footprint: [{ x: -3, z: 3 }, { x: 3, z: 3 }, { x: 3, z: -3 }, { x: -3, z: -3 }],
  };

  it('stands beside the user at a little more than arm\'s length, to the right, on the floor', () => {
    const r = solvePlacement({ anchor: parseAnchor('floor'), orientation: 'vertical', viewer, surfaces: [floor], profile: quest, width: 0.4 });
    expect(r.pose.presentation).toBe('standing');
    expect(r.pose.position.y).toBe(0);
    const flat = Math.hypot(r.pose.position.x - viewer.head.x, r.pose.position.z - viewer.head.z);
    expect(flat).toBeCloseTo(0.95);
    expect(r.pose.position.x).toBeGreaterThan(0); // right
    expect(r.pose.position.z).toBeLessThan(0); // in front
    expect(Math.abs(angleDelta(r.pose.yaw, yawFacing(r.pose.position, viewer.head)))).toBeLessThan(1e-9);
  });

  it('stands at the right end of the working area, not in front', () => {
    const r = solvePlacement({ anchor: parseAnchor('floor'), orientation: 'vertical', viewer, surfaces: [floor], profile: quest, width: 0.4 });
    const bearing = angleDelta(yawFacing(viewer.head, r.pose.position), yawOfDirection(viewer.forward));
    expect(Math.abs(bearing)).toBeGreaterThanOrEqual(rad(55));
  });

  it('keeps out of the line of sight to content already placed further away', () => {
    // A wide surface on the far wall, slightly to the right, spanning the 60 degree bearing.
    const right = rotateY(horizontal(viewer.forward), rad(-55));
    const boardPos = { x: viewer.head.x + right.x * 2.5, y: 1.4, z: viewer.head.z + right.z * 2.5 };
    const placed = { board: { pose: { position: boardPos, yaw: 0, presentation: 'upright' as const }, width: 1.2 } };
    const r = solvePlacement({ anchor: parseAnchor('floor'), orientation: 'vertical', viewer, surfaces: [floor], profile: quest, width: 0.4, placed });
    const apart = Math.abs(angleDelta(yawFacing(viewer.head, r.pose.position), yawFacing(viewer.head, boardPos)));
    expect(apart).toBeGreaterThan(Math.atan2(0.2, 0.95) + Math.atan2(0.6, 2.5));
  });

  it('never stands inside a table: goes to the other side', () => {
    const rightTable: HorizontalSceneSurface = {
      id: 'table-9', kind: 'table', shape: 'horizontal', y: 0.72,
      footprint: [{ x: 0.3, z: -0.4 }, { x: 1.2, z: -0.4 }, { x: 1.2, z: -1.2 }, { x: 0.3, z: -1.2 }],
    };
    const r = solvePlacement({ anchor: parseAnchor('floor'), orientation: 'vertical', viewer, surfaces: [floor, rightTable], profile: quest, width: 0.4 });
    expect(r.pose.position.x).toBeLessThan(0);
  });

  it('keeps its whole width clear of a table, not just its middle (never half under one)', () => {
    // A table whose edge passes just beside where the tool would stand on the right (0.95 m out at 60 degrees).
    const right = rotateY(horizontal(viewer.forward), rad(-60));
    const spot = { x: viewer.head.x + right.x * 0.95, z: viewer.head.z + right.z * 0.95 };
    const table: HorizontalSceneSurface = {
      id: 'table-8', kind: 'table', shape: 'horizontal', y: 0.72,
      footprint: [{ x: spot.x + 0.1, z: spot.z + 0.6 }, { x: spot.x + 1, z: spot.z + 0.6 }, { x: spot.x + 1, z: spot.z - 0.6 }, { x: spot.x + 0.1, z: spot.z - 0.6 }],
    };
    for (const width of [0.4, 0.6]) {
      const r = solvePlacement({ anchor: parseAnchor('floor'), orientation: 'vertical', viewer, surfaces: [floor, table], profile: quest, width });
      const at = { x: r.pose.position.x, z: r.pose.position.z };
      const edge = closestPointInPolygon(at, table.footprint);
      expect(Math.hypot(edge.x - at.x, edge.z - at.z)).toBeGreaterThanOrEqual(width / 2);
    }
  });

  it('keeps the floor itself for primary content as before', () => {
    const r = solvePlacement({ anchor: parseAnchor('floor'), primary: true, viewer, surfaces: [floor], profile: quest });
    expect(r.pose.presentation).toBe('flat');
  });
});

// ---------------------------------------------------------------------------
// never beside or behind the user
// ---------------------------------------------------------------------------

describe('placing only where the user faces', () => {
  const bearing = (p: { x: number; z: number }) => deg(bearingFromViewer(viewer, { x: p.x, y: 0, z: p.z }));
  const limit = quest.comfort.maxPlaceYawDeg;
  /** A wall along the user's right, 1 m away, from 3 m behind to 3 m ahead. */
  const sideWall: VerticalSceneSurface = { ...wall, id: 'wall-3', center: { x: 1, y: 1.3, z: 0 }, normal: { x: 1, y: 0, z: 0 }, halfWidth: 3 };
  /** A wall just behind the user. */
  const closeBehind: VerticalSceneSurface = { ...wall, id: 'wall-4', center: { x: 0, y: 1.3, z: 0.8 } };

  it('allows 60 degrees either way on every profile', () => {
    for (const p of Object.values(DEVICE_PROFILES)) expect(p.comfort.maxPlaceYawDeg).toBe(60);
  });

  it('never puts content on the wall behind, even when it is nearer than the one ahead', () => {
    const r = solvePlacement({ anchor: parseAnchor('wall'), viewer, surfaces: [wall, closeBehind, sideWall], profile: quest });
    expect(r.targetId).toBe('wall-1');
    expect(bearing(r.pose.position)).toBeLessThanOrEqual(limit);
  });

  it('sets content down in front of the user when the wall it names is behind them', () => {
    const r = solvePlacement({ anchor: parseAnchor('wall-2'), primary: true, viewer, surfaces: scene, profile: quest });
    expect(r.fallback).toBe(true);
    expect(r.pose).toEqual(placeInFrontOfUser(viewer, true, quest));
  });

  it('uses the part of a side wall that is in view, not the part level with the user', () => {
    const r = solvePlacement({ anchor: parseAnchor('wall'), viewer, surfaces: [sideWall], profile: quest });
    expect(r.targetId).toBe('wall-3');
    expect(r.pose.position.z).toBeLessThan(0);
    expect(bearing(r.pose.position)).toBeLessThanOrEqual(limit + 1e-6);
  });

  it('on a table that reaches round beside the user, uses the part ahead', () => {
    // An L-shaped desk seen as one wide table: its nearest point is level with the user, to the right.
    const wide: HorizontalSceneSurface = { ...table, id: 'table-5', footprint: [{ x: 0.3, z: 0.6 }, { x: 1.2, z: 0.6 }, { x: 1.2, z: -1.4 }, { x: 0.3, z: -1.4 }] };
    const r = solvePlacement({ anchor: parseAnchor('table'), viewer, surfaces: [wide], profile: quest });
    expect(r.fallback).toBe(false);
    expect(bearing(r.pose.position)).toBeLessThanOrEqual(limit + 1e-6);
    expect(pointInPolygon({ x: r.pose.position.x, z: r.pose.position.z }, wide.footprint)).toBe(true);
  });

  it('ignores a table that is only beside or behind the user', () => {
    const behind: HorizontalSceneSurface = { ...table, footprint: table.footprint.map((p) => ({ x: p.x, z: -p.z })) };
    expect(solvePlacement({ anchor: parseAnchor('table'), viewer, surfaces: [behind], profile: quest }).fallback).toBe(true);
  });

  it('puts a surface beside another on its left when its right is too far round, and keeps that side', () => {
    const cardsPose = { position: { x: 1.2, y: 1.1, z: -0.8 }, yaw: yawFacing({ x: 1.2, y: 1.1, z: -0.8 }, viewer.head), presentation: 'upright' as const };
    const placed = { cards: { pose: cardsPose, width: 0.8 } };
    const r = solvePlacement({ anchor: parseAnchor({ beside: 'cards' }), viewer, surfaces: [], profile: quest, placed, width: 0.6 });
    expect(r.side).toBe(-1);
    expect(bearing(r.pose.position)).toBeLessThanOrEqual(limit);
    const turned: ViewerState = { ...viewer, forward: { x: 1, y: 0, z: 0 } };
    expect(solvePlacement({ anchor: parseAnchor({ beside: 'cards' }), viewer: turned, surfaces: [], profile: quest, placed, width: 0.6, side: -1 }).pose).toEqual(r.pose);
  });

  it('never stacks surfaces on a full wall: the next one goes in front of the user, clear of the others', () => {
    // A bulkhead 3.4 m wide, 3 m ahead (the cabin's), with a 1.9 m surface in its middle.
    const bulkhead: VerticalSceneSurface = { ...wall, id: 'wall-1', center: { x: 0, y: 1.3, z: -3.08 }, halfWidth: 1.7 };
    const first = solvePlacement({ anchor: parseAnchor('wall'), primary: true, viewer, surfaces: [bulkhead], profile: quest, width: 1.9 });
    const placed = { journal: { pose: first.pose, width: 1.9 } };
    const second = solvePlacement({ anchor: parseAnchor('wall'), viewer, surfaces: [bulkhead], profile: quest, placed, width: 1.8 });
    expect(second.targetId).not.toBe('wall-1');
    expect(second.full).toBe(true);
    expect(surfacesConflict({ pose: second.pose, width: 1.8 }, placed.journal, viewer.head)).toBe(false);
    // One that fits beside it stays on the wall, all of it.
    const small = solvePlacement({ anchor: parseAnchor('wall'), viewer, surfaces: [bulkhead], profile: quest, placed, width: 0.5 });
    expect(small.targetId).toBe('wall-1');
    expect(Math.abs(small.pose.position.x) + 0.25).toBeLessThanOrEqual(1.7 + 1e-6);
  });

  it('lays surfaces out from the way the seat faces, the same wherever the head is turned: centre, then right, then left', () => {
    const front = { x: 0, y: 0, z: -1 };
    const turned = (deg: number): ViewerState => ({ ...viewer, forward: { x: -Math.sin((deg * Math.PI) / 180), y: 0, z: -Math.cos((deg * Math.PI) / 180) } });
    const layout = (v: ViewerState) => {
      const placed: Record<string, { pose: SurfacePose; width: number }> = {};
      for (const [id, primary] of [['a', true], ['b', false], ['c', false]] as const) {
        const r = solvePlacement({ anchor: parseAnchor('wall'), primary, viewer: v, surfaces: [wall], profile: quest, placed, width: 0.8, front });
        placed[id] = { pose: r.pose, width: 0.8 };
      }
      return Object.values(placed).map((p) => +p.pose.position.x.toFixed(2));
    };
    const ahead = layout(viewer);
    expect(layout(turned(20))).toEqual(ahead);
    expect(layout(turned(-15))).toEqual(ahead);
    // The first in the middle, the next to its right, the one after to its left.
    expect(ahead[0]).toBeCloseTo(0, 2);
    expect(ahead[1]!).toBeGreaterThan(0);
    expect(ahead[2]!).toBeLessThan(0);
  });

  it('keeps a surface\'s lowest point clear of the floor: upright 45 cm, slanted 30 cm, lying on it at most', () => {
    const at = (y: number, presentation: 'upright' | 'flat', pitch?: number): SurfacePose => ({ position: { x: 0, y, z: -1 }, yaw: 0, presentation, ...(pitch !== undefined ? { pitch } : {}) });
    // 0.4 m tall, its middle 0.3 m up: upright, its bottom edge rises to 45 cm.
    expect(aboveFloor(at(0.3, 'upright'), 0.4, 0).position.y).toBeCloseTo(0.65, 5);
    // Slanted (45°): its low edge 30 cm up.
    expect(aboveFloor(at(0.1, 'upright', Math.PI / 4), 0.4, 0).position.y).toBeCloseTo(0.3 + 0.2 * Math.cos(Math.PI / 4), 5);
    // Lying face up: on the floor, not in it.
    expect(aboveFloor(at(-0.2, 'flat'), 0.4, 0).position.y).toBeCloseTo(0, 5);
    expect(aboveFloor(at(0.5, 'flat'), 0.4, 0).position.y).toBe(0.5);
    // A floor read a little higher (its own height): from there.
    expect(aboveFloor(at(0.3, 'upright'), 0.4, 0.05).position.y).toBeCloseTo(0.7, 5);
    // Standing on something: left as it is.
    const standing: SurfacePose = { position: { x: 0, y: 0, z: -1 }, yaw: 0, presentation: 'standing' };
    expect(aboveFloor(standing, 0.4, 0)).toBe(standing);
  });

  it('knows how tall a surface on a wall may be and stay above a table in front of it', () => {
    const bulkhead: VerticalSceneSurface = { ...wall, id: 'wall-1', center: { x: 0, y: 1.3, z: -3.08 }, halfWidth: 1.7, bottomY: 0.3, topY: 2.3 };
    const at = { x: 0, y: 1.3, z: -3.05 };
    // A chart table reaching 1.6 m out in front of the user.
    const chart: HorizontalSceneSurface = { ...table, id: 'table-2', y: 0.75, footprint: [{ x: -0.6, z: -0.4 }, { x: 0.6, z: -0.4 }, { x: 0.6, z: -1.6 }, { x: -0.6, z: -1.6 }] };
    const open = wallRoomHeight(bulkhead, at, viewer, [bulkhead]);
    const behindTable = wallRoomHeight(bulkhead, at, viewer, [bulkhead, chart]);
    expect(open).toBeCloseTo(2.3 - 0.3 - 0.3, 5);
    expect(behindTable).toBeLessThan(open);
    // What is left starts at the line of sight over the table's far edge.
    expect(2.3 - 0.3 - behindTable).toBeCloseTo(sightFloor(at, viewer, [chart]), 5);
  });

  it('puts a surface beside one on a wall on the side with room on that wall', () => {
    const bulkhead: VerticalSceneSurface = { ...wall, id: 'wall-1', center: { x: 0, y: 1.3, z: -3.08 }, halfWidth: 1.7 };
    // A surface left of the middle: room on its right only.
    const pose = { position: { x: -0.8, y: 1.1, z: -3.05 }, yaw: 0, presentation: 'upright' as const };
    const placed = { journal: { pose, width: 1.2 } };
    const r = solvePlacement({ anchor: parseAnchor({ beside: 'journal' }), viewer, surfaces: [bulkhead], profile: quest, placed, width: 0.9 });
    expect(r.side).toBe(1);
    expect(r.pose.position.x + 0.45).toBeLessThanOrEqual(1.7 + 1e-6);
    // No room on either side: in front of the user instead, not over the wall's end.
    const wide = solvePlacement({ anchor: parseAnchor({ beside: 'journal' }), viewer, surfaces: [bulkhead], profile: quest, placed, width: 2.2 });
    expect(wide.fallback).toBe(true);
    expect(wide.full).toBe(true);
  });

  it('never stands two things in one spot on the floor, even when tables leave no spot clear; low ones (mats) don\'t count', () => {
    const floor: HorizontalSceneSurface = { id: 'floor-1', kind: 'floor', shape: 'horizontal', y: 0.04, footprint: [{ x: -3, z: 3 }, { x: 3, z: 3 }, { x: 3, z: -3 }, { x: -3, z: -3 }] };
    // A desk all round in front of the user, and two floor-level "tables" (mats) beside.
    const desk: HorizontalSceneSurface = { id: 'table-2', kind: 'table', shape: 'horizontal', y: 0.75, footprint: [{ x: -2, z: 0.2 }, { x: 2, z: 0.2 }, { x: 2, z: -2 }, { x: -2, z: -2 }] };
    const mat: HorizontalSceneSurface = { id: 'table-4', kind: 'table', shape: 'horizontal', y: 0.04, footprint: [{ x: 0.3, z: 0.3 }, { x: 1.5, z: 0.3 }, { x: 1.5, z: -1 }, { x: 0.3, z: -1 }] };
    const placed: Record<string, { pose: SurfacePose; width: number }> = {};
    for (const [id, width] of [['bird', 0.42], ['chest', 0.56], ['basket', 0.38]] as const) {
      const r = solvePlacement({ anchor: parseAnchor('floor'), orientation: 'vertical', viewer, surfaces: [floor, desk, mat], profile: quest, placed, width });
      placed[id] = { pose: r.pose, width };
    }
    const ps = Object.values(placed);
    for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
      const d = Math.hypot(ps[i]!.pose.position.x - ps[j]!.pose.position.x, ps[i]!.pose.position.z - ps[j]!.pose.position.z);
      expect(d).toBeGreaterThanOrEqual((ps[i]!.width + ps[j]!.width) / 2);
    }
  });

  it('keeps tools that fall back to the user, and tools on the floor, within the angle', () => {
    const floor: HorizontalSceneSurface = { id: 'floor-1', kind: 'floor', shape: 'horizontal', y: 0, footprint: [{ x: -3, z: 3 }, { x: 3, z: 3 }, { x: 3, z: -3 }, { x: -3, z: -3 }] };
    const placed: Record<string, { pose: ReturnType<typeof placeInFrontOfUser>; width: number }> = {};
    for (let i = 0; i < 6; i++) {
      const r = solvePlacement({ anchor: parseAnchor('user'), orientation: 'vertical', viewer, surfaces: [], profile: quest, placed, width: 0.4 });
      expect(bearing(r.pose.position)).toBeLessThanOrEqual(limit + 1e-6);
      placed[`t${i}`] = { pose: r.pose, width: 0.4 };
    }
    const crowded = { a: { pose: { position: { x: 0.82, y: 0, z: -0.47 }, yaw: 0, presentation: 'standing' as const }, width: 0.4 }, b: { pose: { position: { x: -0.82, y: 0, z: -0.47 }, yaw: 0, presentation: 'standing' as const }, width: 0.4 } };
    const r = solvePlacement({ anchor: parseAnchor('floor'), orientation: 'vertical', viewer, surfaces: [floor], profile: quest, width: 0.4, placed: crowded });
    expect(bearing(r.pose.position)).toBeLessThanOrEqual(limit + 1e-6);
  });
});

describe('a thing asked to stand further off on the floor (floorReach)', () => {
  const floor: HorizontalSceneSurface = { id: 'floor-1', kind: 'floor', shape: 'horizontal', y: 0, footprint: [{ x: -4, z: 4 }, { x: 4, z: 4 }, { x: 4, z: -4 }, { x: -4, z: -4 }] };
  // The birdhouse, already on the user's right (seen from above, -Z ahead; +x is right).
  const birdhouse = { pose: { position: { x: 0.82, y: 0, z: -0.47 }, yaw: 0, presentation: 'standing' as const }, width: 0.4 };
  const flat = (p: { x: number; z: number }) => Math.hypot(p.x - viewer.head.x, p.z - viewer.head.z);

  it('stands that far off, on the diagonal, on the side away from the other thing on the floor', () => {
    const r = solvePlacement({ anchor: parseAnchor('floor'), orientation: 'vertical', viewer, surfaces: [floor], profile: quest, width: 0.56, placed: { birdhouse }, floorReach: 1.5 });
    expect(flat(r.pose.position)).toBeCloseTo(1.5, 2);
    expect(r.pose.position.x).toBeLessThan(0);
    expect(Math.abs(Math.atan2(-r.pose.position.x, -r.pose.position.z) * 180 / Math.PI)).toBeCloseTo(45, 0);
  });

  it('never behind a table or a nearer surface: it moves round to where it can be seen', () => {
    // A table on the left diagonal, between the user and where it would go.
    const table: HorizontalSceneSurface = { id: 'side', kind: 'table', shape: 'horizontal', y: 0.72, footprint: [{ x: -0.95, z: -0.45 }, { x: -0.45, z: -0.45 }, { x: -0.45, z: -0.95 }, { x: -0.95, z: -0.95 }] };
    const r = solvePlacement({ anchor: parseAnchor('floor'), orientation: 'vertical', viewer, surfaces: [floor, table], profile: quest, width: 0.56, placed: { birdhouse }, floorReach: 1.5 });
    const head = viewer.head;
    for (let i = 1; i < 20; i++) {
      const t = i / 20;
      expect(pointInPolygon({ x: head.x + (r.pose.position.x - head.x) * t, z: head.z + (r.pose.position.z - head.z) * t }, table.footprint)).toBe(false);
    }
  });
});

describe('on a table close to the user', () => {
  /** A table whose near edge is 25 cm away, 70 cm deep (the garden's tea table). */
  const nearTable: HorizontalSceneSurface = {
    id: 'tea', kind: 'table', shape: 'horizontal', y: 0.73,
    footprint: [{ x: -0.6, z: -0.25 }, { x: 0.6, z: -0.25 }, { x: 0.6, z: -0.95 }, { x: -0.6, z: -0.95 }],
  };
  const flatReach = (p: { position: { x: number; z: number } }, depth: number) => Math.hypot(p.position.x, p.position.z) - depth / 2;

  it('keeps a card lying on it out of the chest: its near edge at least TABLE_NEAREST away', () => {
    const r = solvePlacement({ anchor: parseAnchor('table'), viewer, surfaces: [nearTable], profile: quest, width: 0.4, depth: 0.3 });
    expect(r.pose.presentation).toBe('flat');
    expect(flatReach(r.pose, 0.3)).toBeGreaterThanOrEqual(TABLE_NEAREST - 0.02);
    expect(pointInPolygon({ x: r.pose.position.x, z: r.pose.position.z - 0.15 }, nearTable.footprint)).toBe(true);
  });

  it('stands up something too deep to lie on the table without hanging off its near edge', () => {
    const r = solvePlacement({ anchor: parseAnchor('table'), viewer, surfaces: [nearTable], profile: quest, width: 0.5, depth: 0.8 });
    expect(r.pose.presentation).toBe('standing');
    expect(pointInPolygon({ x: r.pose.position.x, z: r.pose.position.z }, nearTable.footprint)).toBe(true);
    expect(Math.hypot(r.pose.position.x, r.pose.position.z)).toBeGreaterThanOrEqual(TABLE_NEAREST);
  });

  it('asked to lie down (by the agent or the user), something that deep lies down, further back, never off the near edge', () => {
    const r = solvePlacement({ anchor: parseAnchor('table'), orientation: 'horizontal', viewer, surfaces: [nearTable], profile: quest, width: 0.5, depth: 0.8 });
    expect(r.pose.presentation).toBe('flat');
    expect(flatReach(r.pose, 0.8)).toBeGreaterThanOrEqual(TABLE_NEAREST - 0.02);
  });

  it('stands a tool back from the edge too', () => {
    const r = solvePlacement({ anchor: parseAnchor('table'), orientation: 'vertical', viewer, surfaces: [nearTable], profile: quest, width: 0.2, depth: 0.2 });
    expect(r.pose.presentation).toBe('standing');
    expect(Math.hypot(r.pose.position.x, r.pose.position.z)).toBeGreaterThanOrEqual(TABLE_NEAREST);
  });

  it('on a narrow table, as far back as the table goes', () => {
    const narrow: HorizontalSceneSurface = { ...nearTable, footprint: [{ x: -0.6, z: -0.25 }, { x: 0.6, z: -0.25 }, { x: 0.6, z: -0.6 }, { x: -0.6, z: -0.6 }] };
    const r = solvePlacement({ anchor: parseAnchor('table'), viewer, surfaces: [narrow], profile: quest, width: 0.4, depth: 0.3 });
    expect(-r.pose.position.z + 0.15).toBeLessThanOrEqual(0.6 + 1e-6);
    expect(-r.pose.position.z).toBeGreaterThan(0.25 + 0.18 - 1e-6);
  });

  it('stands off a thick screen\'s face', () => {
    const screen: VerticalSceneSurface = { ...wall, thickness: 0.04 };
    const r = solvePlacement({ anchor: parseAnchor('wall'), viewer, surfaces: [screen], profile: quest, width: 0.4, depth: 0.3 });
    expect(r.pose.position.z).toBeCloseTo(-2.5 + 0.02 + 0.01, 3);
  });
});

describe('on a wall behind a table', () => {
  const table: SceneSurface = { id: 'table-1', kind: 'table', shape: 'horizontal', y: 0.73, footprint: [{ x: -0.6, z: -0.4 }, { x: 0.6, z: -0.4 }, { x: 0.6, z: -1.1 }, { x: -0.6, z: -1.1 }] };
  const viewer = { head: { x: 0, y: 1.0, z: 0 }, forward: { x: 0, y: 0, z: -1 } };
  const tall = { position: { x: 0, y: 0.9, z: -3.05 }, yaw: 0, presentation: 'upright' as const };

  it('is lifted until its bottom edge shows over the table, from eyes a little lower than the head', () => {
    const lifted = aboveTables(tall, 1.5, viewer, [table], 2.6);
    const bottom = lifted.position.y - 0.75;
    // The line from the eyes (8 cm below the head) over the table's far edge, at the wall.
    const eye = viewer.head.y - SIGHT_DROP;
    const sight = eye + (table.y - eye) / (1.1 / 3.05);
    expect(bottom).toBeGreaterThan(sight);
    expect(lifted.position.y).toBeGreaterThan(tall.position.y);
  });

  it('stays where it is when nothing is in the way, and never goes above the top of the wall', () => {
    expect(aboveTables(tall, 1.5, viewer, [], 2.6)).toBe(tall);
    const high = aboveTables(tall, 1.5, { ...viewer, head: { ...viewer.head, y: 1.6 } }, [table], 2.6);
    expect(high).toBe(tall);
    const capped = aboveTables(tall, 2.2, viewer, [table], 2.6);
    expect(capped.position.y + 1.1).toBeLessThanOrEqual(2.6 - 0.3 + 1e-9);
  });

  it('over the table itself, its bottom edge is above the tabletop, not in it', () => {
    const over = { position: { x: 0, y: 0.8, z: -0.9 }, yaw: 0, presentation: 'upright' as const };
    const lifted = aboveTables(over, 0.4, viewer, [table], 1.9);
    expect(lifted.position.y - 0.2).toBeGreaterThan(table.y);
  });
});


describe('a surface asked to lie behind (addSurface behind)', () => {
  const table: SceneSurface = { id: 'table-1', kind: 'table', shape: 'horizontal', y: 0.73, footprint: [{ x: -0.7, z: -0.4 }, { x: 0.7, z: -0.4 }, { x: 0.7, z: -1.3 }, { x: -0.7, z: -1.3 }] };
  const viewer = { head: { x: 0, y: 1.2, z: 0 }, forward: { x: 0, y: 0, z: -1 } };

  it('goes into the row behind what lies in front, not beside it; without it, beside', () => {
    const cards = solvePlacement({ anchor: parseAnchor('table'), primary: true, orientation: 'horizontal', viewer, surfaces: [table], profile: quest, width: 0.5, depth: 0.25 });
    expect(cards.pose.presentation).toBe('flat');
    const placed = { cards: { pose: cards.pose, width: 0.5, depth: 0.25 } };
    const game = solvePlacement({ anchor: parseAnchor('table'), orientation: 'horizontal', viewer, surfaces: [table], profile: quest, width: 0.3, depth: 0.2, placed, behindFirst: true });
    expect(game.fallback).toBe(false);
    expect(game.pose.position.z).toBeLessThan(cards.pose.position.z - 0.2);
    expect(Math.abs(game.pose.position.x - cards.pose.position.x)).toBeLessThan(0.05);
    const beside = solvePlacement({ anchor: parseAnchor('table'), orientation: 'horizontal', viewer, surfaces: [table], profile: quest, width: 0.3, depth: 0.2, placed });
    expect(Math.abs(beside.pose.position.x - cards.pose.position.x)).toBeGreaterThan(0.2);
  });

  it('stands behind what lies in front even where its own spot is clear (the welcome cards behind the game)', () => {
    const game = solvePlacement({ anchor: parseAnchor('table'), orientation: 'horizontal', viewer, surfaces: [table], profile: quest, width: 0.3, depth: 0.15 });
    const placed = { game: { pose: game.pose, width: 0.3, depth: 0.15 } };
    const cards = solvePlacement({ anchor: parseAnchor('table'), primary: true, orientation: 'vertical', viewer, surfaces: [table], profile: quest, width: 0.6, depth: 0.3, placed, behindFirst: true });
    expect(cards.fallback).toBe(false);
    expect(cards.pose.presentation).toBe('standing');
    // Behind the game's far edge, in line with it.
    expect(cards.pose.position.z).toBeLessThan(game.pose.position.z - 0.075);
    expect(Math.abs(cards.pose.position.x - game.pose.position.x)).toBeLessThan(0.05);
    // Without it, nearer the user than that.
    const free = solvePlacement({ anchor: parseAnchor('table'), primary: true, orientation: 'vertical', viewer, surfaces: [table], profile: quest, width: 0.6, depth: 0.3, placed });
    expect(free.pose.position.z).toBeGreaterThan(cards.pose.position.z);
  });
});
