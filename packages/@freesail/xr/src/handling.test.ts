// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { AIR_LEAN, AIR_LEAN_DROP, FLAT_DROP, SLANT, TABLE_NEAREST, clampCarry, clearInAir, cornersOf, fitOnTable, nextTilt, outOfWalls, settle, sightFloor, snapDrop, tilted, tiltOf, yawFacing, type HorizontalSceneSurface, type SurfacePose, type VerticalSceneSurface, type ViewerState } from './index.js';
import { pointInPolygon } from './math.js';

const viewer: ViewerState = { head: { x: 0, y: 1.2, z: 0 }, forward: { x: 0, y: 0, z: -1 } };
const wall: VerticalSceneSurface = {
  id: 'wall-1', kind: 'wall', shape: 'vertical',
  center: { x: 0, y: 1.3, z: -2.4 }, normal: { x: 0, y: 0, z: -1 }, halfWidth: 1.5, bottomY: 0, topY: 2.6,
};
const table: HorizontalSceneSurface = {
  id: 'table-1', kind: 'table', shape: 'horizontal', y: 0.72,
  footprint: [{ x: -0.6, z: -0.5 }, { x: 0.6, z: -0.5 }, { x: 0.6, z: -1.2 }, { x: -0.6, z: -1.2 }],
};
const floor: HorizontalSceneSurface = {
  id: 'floor-1', kind: 'floor', shape: 'horizontal', y: 0,
  footprint: [{ x: -3, z: 3 }, { x: 3, z: 3 }, { x: 3, z: -3 }, { x: -3, z: -3 }],
};
const scene = [wall, table, floor];

describe('snapDrop', () => {
  it('let go near a wall: snaps flat against it, facing the room', () => {
    const r = snapDrop({ x: 0.3, y: 1.4, z: -2.1 }, viewer, scene);
    expect(r.targetId).toBe('wall-1');
    expect(r.mode).toBe('surface');
    expect(r.pose.presentation).toBe('upright');
    expect(r.pose.position.z).toBeCloseTo(-2.39, 2);
    expect(r.pose.position.x).toBeCloseTo(0.3);
    expect(Math.cos(r.pose.yaw)).toBeCloseTo(1); // facing +z, into the room
  });

  it('let go just above a table: it lies on it, unless it was asked for upright', () => {
    const flat = snapDrop({ x: 0.1, y: 0.9, z: -0.8 }, viewer, scene);
    expect(flat.targetId).toBe('table-1');
    expect(flat.pose.presentation).toBe('flat');
    expect(flat.pose.position.y).toBeCloseTo(0.725);
    expect(snapDrop({ x: 0.1, y: 0.9, z: -0.8 }, viewer, scene, 'vertical').pose.presentation).toBe('standing');
  });

  it('never snaps a surface onto the floor; anywhere else it stays where it was let go, facing the user', () => {
    const r = snapDrop({ x: 1.5, y: 1.3, z: -1 }, viewer, scene);
    expect(r.mode).toBe('world');
    expect(r.targetId).toBeUndefined();
    expect(r.pose.position).toEqual({ x: 1.5, y: 1.3, z: -1 });
    expect(snapDrop({ x: 1.5, y: 0.1, z: -1 }, viewer, scene).mode).toBe('world');
  });

  it('a smaller wall reach (a step by thumb) goes onto the wall only when it comes that close, or passes it', () => {
    const near = { x: 0, y: 1.4, z: -2.1 };
    expect(snapDrop(near, viewer, scene, undefined, 0.3, { wallReach: 0.05 }).mode).toBe('world');
    expect(snapDrop({ ...near, z: -2.36 }, viewer, scene, undefined, 0.3, { wallReach: 0.05 }).targetId).toBe('wall-1');
    // A step that went through the wall lands on it, not behind it.
    expect(snapDrop({ ...near, z: -2.6 }, viewer, scene, undefined, 0.3, { wallReach: 0.05 }).targetId).toBe('wall-1');
    // Being pulled off it, it doesn't go back.
    expect(snapDrop(near, viewer, scene, undefined, 0.3, { leaving: 'wall-1' }).mode).toBe('world');
  });

  it('asked to lie down in the air, it leans back below the eyes', () => {
    const r = snapDrop({ x: 1.5, y: 1.3, z: -1 }, viewer, scene, 'horizontal');
    expect(r.mode).toBe('world');
    expect(r.pose.pitch).toBeCloseTo(AIR_LEAN);
    expect(r.pose.position.y).toBeCloseTo(viewer.head.y - AIR_LEAN_DROP);
  });

  it('let go near the end of a wall, it slides in so none of it hangs past the edge', () => {
    // The wall runs from x -1.5 to 1.5, 0 to 2.6 m high. A surface 0.8 wide let go 1.3 along, and low down.
    const r = snapDrop({ x: 1.3, y: 0.2, z: -2.1 }, viewer, scene, undefined, 0.3, { size: { width: 0.8, height: 0.5 } });
    expect(r.targetId).toBe('wall-1');
    expect(r.pose.position.x).toBeCloseTo(1.5 - 0.4, 3);
    expect(r.pose.position.y).toBeCloseTo(0.25, 3);
    // Wider than the wall: centred on it.
    expect(snapDrop({ x: 1.3, y: 1.3, z: -2.1 }, viewer, scene, undefined, 0.3, { size: { width: 4, height: 0.5 } }).pose.position.x).toBeCloseTo(0, 3);
    // Without a size, as before.
    expect(snapDrop({ x: 1.3, y: 1.3, z: -2.1 }, viewer, scene).pose.position.x).toBeCloseTo(1.3, 3);
  });

  it('picks the nearer of a wall and a table', () => {
    const nearTable = { ...table, footprint: [{ x: -0.6, z: -2.0 }, { x: 0.6, z: -2.0 }, { x: 0.6, z: -2.35 }, { x: -0.6, z: -2.35 }] };
    expect(snapDrop({ x: 0, y: 0.8, z: -2.2 }, viewer, [wall, nearTable]).targetId).toBe(nearTable.id);
  });
});

describe('clampCarry', () => {
  it('keeps a carried surface between the comfort distances', () => {
    expect(clampCarry({ x: 0, y: 1, z: -0.1 }, viewer, 0.5, 3).z).toBeCloseTo(-0.5);
    expect(clampCarry({ x: 0, y: 1, z: -5 }, viewer, 0.5, 3).z).toBeCloseTo(-3);
    expect(clampCarry({ x: 0, y: 1, z: -1 }, viewer, 0.5, 3).z).toBeCloseTo(-1);
  });
});

describe('walls with thickness', () => {
  it('let go near a screen 4 cm thick: it rests off its front face, not inside it', () => {
    const screen: VerticalSceneSurface = { ...wall, thickness: 0.04 };
    const r = snapDrop({ x: 0.3, y: 1.4, z: -2.1 }, viewer, [screen]);
    expect(r.pose.position.z).toBeCloseTo(-2.4 + 0.02 + 0.01, 3);
  });
});

describe('turning a surface: upright, slanted, flat', () => {
  it('goes round the three in order, and reads how a pose sits', () => {
    expect(nextTilt('upright')).toBe('slanted');
    expect(nextTilt('slanted')).toBe('flat');
    expect(nextTilt('flat')).toBe('upright');
    expect(tiltOf({ position: { x: 0, y: 1, z: -1 }, yaw: 0, presentation: 'upright' })).toBe('upright');
    expect(tiltOf({ position: { x: 0, y: 1, z: -1 }, yaw: 0, presentation: 'upright', pitch: SLANT })).toBe('slanted');
    expect(tiltOf({ position: { x: 0, y: 1, z: -1 }, yaw: 0, presentation: 'upright', pitch: Math.PI / 2 })).toBe('flat');
    expect(tiltOf({ position: { x: 0, y: 0.7, z: -1 }, yaw: 0, presentation: 'flat' })).toBe('flat');
    expect(tiltOf({ position: { x: 0, y: 0.7, z: -1 }, yaw: 0, presentation: 'standing' })).toBe('upright');
  });

  it('on a table: stands on it, leans back on its bottom edge, or lies on it, where it was', () => {
    const at = { position: { x: 0.1, y: 0.725, z: -0.8 }, yaw: 0, presentation: 'flat' as const };
    expect(tilted(at, 'upright', viewer, 0.3, table)).toMatchObject({ presentation: 'standing', position: { x: 0.1, z: -0.8 } });
    const slanted = tilted(at, 'slanted', viewer, 0.3, table);
    expect(slanted.pitch).toBeCloseTo(SLANT);
    expect(slanted.position.y - 0.15 * Math.cos(SLANT)).toBeCloseTo(0.725, 3);
    expect(tilted(slanted, 'flat', viewer, 0.3, table).presentation).toBe('flat');
  });

  it('in the air: leans back below the eyes, or lies face up lower still', () => {
    const at = { position: { x: 0, y: 1.2, z: -1 }, yaw: 0, presentation: 'upright' as const };
    expect(tilted(at, 'slanted', viewer, 0.3).position.y).toBeCloseTo(viewer.head.y - AIR_LEAN_DROP);
    expect(tilted(at, 'flat', viewer, 0.3)).toMatchObject({ pitch: Math.PI / 2, position: { y: viewer.head.y - FLAT_DROP } });
    expect(AIR_LEAN).toBeCloseTo(SLANT);
  });

  it('on a wall: leans out with its top edge at the wall, makes a shelf, and goes back onto the wall', () => {
    const onWall = snapDrop({ x: 0.2, y: 1.3, z: -2.3 }, viewer, [wall]).pose;
    const out = tilted(onWall, 'slanted', viewer, 0.4, wall);
    expect(out.pitch).toBeCloseTo(SLANT);
    expect(out.position.z).toBeGreaterThan(onWall.position.z);
    // Its top edge is at the wall's face, where its middle was.
    expect(out.position.y + 0.2 * Math.cos(SLANT)).toBeCloseTo(onWall.position.y, 3);
    const shelf = tilted(out, 'flat', viewer, 0.4, wall);
    expect(shelf.presentation).toBe('flat');
    const back = tilted(shelf, 'upright', viewer, 0.4, wall);
    expect(back.presentation).toBe('upright');
    expect(back.position.z).toBeCloseTo(onWall.position.z, 3);
  });
});

describe('settling a moved or turned surface', () => {
  const big = { width: 0.9, height: 0.6 };
  const flatAt = (x: number, z: number): SurfacePose => ({ position: { x, y: 0.725, z }, yaw: 0, presentation: 'flat' });
  /** Its outline on the floor plan, lying flat facing the user. */
  const onTable = (p: SurfacePose, size = big) => cornersOf(p, size).every((c) => pointInPolygon({ x: c.x, z: c.z }, table.footprint));
  const nearEdge = (p: SurfacePose, size = big) => Math.min(...cornersOf(p, size).map((c) => Math.hypot(c.x - viewer.head.x, c.z - viewer.head.z)));

  it('pulled to the near edge of a table, a big flat surface stays wholly on it and out of the chest', () => {
    // Its centre is on the table, but half its depth hangs off towards the user (the headset photo).
    const p = fitOnTable(flatAt(0, -0.55), table, viewer, big, scene);
    expect(onTable(p)).toBe(true);
    expect(nearEdge(p)).toBeGreaterThanOrEqual(TABLE_NEAREST - 0.01);
    expect(p.position.y).toBeCloseTo(0.725);
    // As near as it can be: its near edge at the table's.
    expect(p.position.z).toBeCloseTo(-0.81, 1);
  });

  it('slid past a side of the table, it comes back onto it; where it fits it stays put', () => {
    const p = fitOnTable(flatAt(0.5, -0.85), table, viewer, big, scene);
    expect(onTable(p)).toBe(true);
    const fits = fitOnTable(flatAt(0, -0.85), table, viewer, { width: 0.4, height: 0.3 }, scene);
    expect(fits.position.x).toBeCloseTo(0);
    expect(fits.position.z).toBeCloseTo(-0.85);
  });

  it('a table too small for it gets the spot that hangs over least, still clear of the chest', () => {
    const huge = { width: 1.6, height: 1.0 };
    const p = fitOnTable(flatAt(0.4, -0.6), table, viewer, huge, scene);
    expect(Math.abs(p.position.x)).toBeLessThan(0.05);
    expect(nearEdge(p, huge)).toBeGreaterThanOrEqual(TABLE_NEAREST - 0.03);
  });

  it('on a table against a wall, leaning back it does not go into the wall', () => {
    const backWall: VerticalSceneSurface = { ...wall, id: 'wall-2', center: { x: 0, y: 1.3, z: -1.25 } };
    const leaning = tilted(flatAt(0, -1.0), 'slanted', viewer, 0.6, table);
    const p = fitOnTable(leaning, table, viewer, big, [table, backWall]);
    const furthest = Math.min(...cornersOf(p, big).map((c) => c.z));
    expect(furthest).toBeGreaterThanOrEqual(-1.25 + 0.005);
  });

  it('turned to lie down in the air over a table, it lands on the table rather than going through it', () => {
    const air: SurfacePose = { position: { x: 0, y: 0.75, z: -0.9 }, yaw: 0, presentation: 'upright', pitch: SLANT };
    const r = clearInAir(air, viewer, scene, big, 0.5, true);
    expect(r.targetId).toBe('table-1');
    expect(r.mode).toBe('surface');
    expect(tiltOf(r.pose)).toBe('slanted');
    expect(Math.min(...cornersOf(r.pose, big).map((c) => c.y))).toBeGreaterThanOrEqual(0.72 - 1e-6);
  });

  it('carried through a table, it rides over it', () => {
    const air: SurfacePose = { position: { x: 0, y: 0.8, z: -0.9 }, yaw: 0, presentation: 'upright' };
    const r = clearInAir(air, viewer, scene, big, 0.5, false);
    expect(r.mode).toBe('world');
    expect(Math.min(...cornersOf(r.pose, big).map((c) => c.y))).toBeGreaterThanOrEqual(0.72);
  });

  it('carried or let go wholly under a table, it comes up over it, or lands on it (never left out of sight below)', () => {
    const flatUnder: SurfacePose = { position: { x: 0, y: 0.1, z: -0.9 }, yaw: 0, presentation: 'upright', pitch: Math.PI / 2 };
    const carried = clearInAir(flatUnder, viewer, scene, big, 0.5, false);
    expect(carried.mode).toBe('world');
    expect(Math.min(...cornersOf(carried.pose, big).map((c) => c.y))).toBeGreaterThanOrEqual(0.72);
    const dropped = settle({ pose: flatUnder, mode: 'world' }, viewer, scene, big, 0.5);
    expect(dropped.targetId).toBe('table-1');
    expect(Math.min(...cornersOf(dropped.pose, big).map((c) => c.y))).toBeGreaterThanOrEqual(0.72 - 1e-6);
    // Low beside the table (not under it), it stays where it is.
    const beside: SurfacePose = { ...flatUnder, position: { x: 1.4, y: 0.1, z: -0.9 } };
    expect(clearInAir(beside, viewer, scene, { width: 0.3, height: 0.3 }, 0.5, false).pose.position.y).toBeCloseTo(0.1);
  });

  it('in the air it comes out of a wall, and lying down its near edge stays off the chest', () => {
    const lying: SurfacePose = { position: { x: 1.5, y: 1.3, z: -2.3 }, yaw: 0, presentation: 'upright', pitch: Math.PI / 2 };
    const out = clearInAir(lying, viewer, scene, big, 0.5, true).pose;
    expect(Math.min(...cornersOf(out, big).map((c) => c.z))).toBeGreaterThanOrEqual(-2.4 + 0.01 - 1e-6);
    const close: SurfacePose = { position: { x: 1.0, y: 0.75, z: -0.2 }, yaw: Math.atan2(-1.0, 0.2), presentation: 'upright', pitch: Math.PI / 2 };
    const r = clearInAir(close, viewer, scene, big, 0.5, true).pose;
    expect(Math.hypot(r.position.x, r.position.z) - big.height / 2).toBeGreaterThanOrEqual(0.5 - 1e-6);
  });

  it('stays in sight: low behind a table, or beside it but hidden by it from the eyes, it comes up into view; low and in view, it stays', () => {
    const small = { width: 0.3, height: 0.3 };
    const visibleFrom = (p: SurfacePose) => cornersOf(p, small).every((c) => c.y >= sightFloor(c, viewer, scene) - 1e-6);
    for (const at of [{ x: 0, y: 0.3, z: -1.6 }, { x: 0.9, y: 0.3, z: -1.6 }]) {
      const low: SurfacePose = { position: at, yaw: yawFacing(at, viewer.head), presentation: 'upright', pitch: Math.PI / 2 };
      expect(visibleFrom(low)).toBe(false);
      const carried = clearInAir(low, viewer, scene, small, 0.5, false).pose;
      expect(visibleFrom(carried)).toBe(true);
      expect(carried.position.y).toBeLessThan(viewer.head.y);
    }
    const inView: SurfacePose = { position: { x: 1.4, y: 0.3, z: -0.9 }, yaw: 0, presentation: 'upright', pitch: Math.PI / 2 };
    expect(clearInAir(inView, viewer, scene, small, 0.5, false).pose.position.y).toBeCloseTo(0.3);
  });

  it('let go low on a wall behind a table, it goes up the wall into view', () => {
    const low = snapDrop({ x: 0, y: 0.35, z: -2.2 }, viewer, scene);
    expect(low.targetId).toBe('wall-1');
    const placed = settle(low, viewer, scene, big, 0.5);
    expect(placed.targetId).toBe('wall-1');
    expect(cornersOf(placed.pose, big).every((c) => c.y >= sightFloor(c, viewer, scene) - 1e-6)).toBe(true);
    expect(placed.pose.position.z).toBeCloseTo(low.pose.position.z);
  });

  it('a surface turned so a side goes into a wall is pushed out of it, towards the user; one clear of walls is not moved', () => {
    const turned: SurfacePose = { position: { x: 0, y: 1.3, z: -2.25 }, yaw: 0.8, presentation: 'upright' };
    const push = outOfWalls(turned, big, viewer, scene);
    expect(push.z).toBeGreaterThan(0);
    const out = { ...turned, position: { ...turned.position, z: turned.position.z + push.z } };
    expect(Math.min(...cornersOf(out, big).map((c) => c.z))).toBeGreaterThanOrEqual(-2.4 - 1e-6);
    expect(outOfWalls({ ...turned, position: { x: 0, y: 1.3, z: -1.2 } }, big, viewer, scene)).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('settle leaves a surface on a wall as the wall placed it', () => {
    const onWall = snapDrop({ x: 0.3, y: 1.4, z: -2.1 }, viewer, scene);
    expect(settle(onWall, viewer, scene, big, 0.5)).toEqual(onWall);
  });
});
