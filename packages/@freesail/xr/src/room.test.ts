// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { roomFromReadings, kindFromLabel, WEBXR_LABELS, type MeshReading, type PlaneReading } from './room.js';
import { TargetIdAllocator } from './placement.js';

const square = (y: number, z0: number, z1: number) => [
  { x: -0.5, y, z: z0 }, { x: 0.5, y, z: z0 }, { x: 0.5, y, z: z1 }, { x: -0.5, y, z: z1 },
];

const floor: PlaneReading = { key: 'floor', orientation: 'horizontal', label: 'floor', points: square(0, 1, -3) };
const desk: PlaneReading = { key: 'desk', orientation: 'horizontal', label: 'desk', points: square(0.74, -0.4, -1) };
const wall: PlaneReading = {
  key: 'wall', orientation: 'vertical', label: 'wall', normal: { x: 0, y: 0, z: 1 },
  points: [{ x: -2, y: 0, z: -3 }, { x: 2, y: 0, z: -3 }, { x: 2, y: 2.5, z: -3 }, { x: -2, y: 2.5, z: -3 }],
};
const box = (label: string): MeshReading => ({
  key: label, label, bounded: true,
  top: square(0.45, 0.5, 1), center: { x: 0, y: 0.25, z: 0.75 }, size: { width: 1, height: 0.5, depth: 0.5 },
});

describe('roomFromReadings', () => {
  it('turns WebXR planes into a floor, a table (a desk is a table) and a wall', () => {
    const { surfaces } = roomFromReadings([floor, desk, wall], [], new TargetIdAllocator());
    expect(surfaces.map((s) => `${s.id}:${s.shape}`)).toEqual(['floor-1:horizontal', 'table-1:horizontal', 'wall-1:vertical']);
  });

  it('treats unlabelled planes by their shape: at table height a table, tall and upright a wall', () => {
    const { surfaces } = roomFromReadings(
      [floor, { ...desk, key: 'a', label: undefined }, { ...wall, key: 'b', label: undefined }],
      [],
      new TargetIdAllocator(),
    );
    expect(surfaces.map((s) => s.kind)).toEqual(['floor', 'table', 'wall']);
    // A guessed kind is not a name.
    expect(surfaces.map((s) => s.label)).toEqual(['floor', undefined, undefined]);
  });

  it('keeps the device\'s own name for a surface: a desk, a window', () => {
    const window: PlaneReading = { ...wall, key: 'window', label: 'Window' };
    const { surfaces } = roomFromReadings([floor, desk, window], [], new TargetIdAllocator());
    // What is not a table, wall or floor is named by the device's own word.
    expect(surfaces.map((s) => `${s.id}:${s.label}`)).toEqual(['floor-1:floor', 'table-1:desk', 'window-1:window']);
  });

  it('makes a recognised object something to put things on: a low one by its top, a tall one by its face', () => {
    const fridge: MeshReading = {
      key: 'fridge', label: 'Fridge', bounded: true,
      top: [{ x: 1, y: 1.8, z: -2 }, { x: 1.7, y: 1.8, z: -2 }, { x: 1.7, y: 1.8, z: -2.6 }, { x: 1, y: 1.8, z: -2.6 }],
      center: { x: 1.35, y: 0.9, z: -2.3 }, size: { width: 0.7, height: 1.8, depth: 0.6 },
    };
    const { surfaces, objects } = roomFromReadings([floor], [box('couch'), fridge, box('global mesh')], new TargetIdAllocator());
    const couch = surfaces.find((s) => s.id === 'couch-1')!;
    expect(couch).toMatchObject({ kind: 'other', shape: 'horizontal', label: 'couch', y: 0.45 });
    const face = surfaces.find((s) => s.id === 'fridge-1')!;
    // Its broad face (0.7 m, along x), as thick as the fridge is deep, standing from the floor to its top.
    expect(face).toMatchObject({ kind: 'other', shape: 'vertical', label: 'fridge', halfWidth: 0.35, bottomY: 0, topY: 1.8 });
    expect(face.shape === 'vertical' && face.thickness).toBeCloseTo(0.6);
    expect(face.shape === 'vertical' && Math.abs(face.normal.z)).toBeCloseTo(1);
    // Still described as objects, now with the id to name them by; the room mesh is neither.
    expect(objects.map((o) => `${o.label}:${o.id}`)).toEqual(['couch:couch-1', 'fridge:fridge-1']);
    expect(surfaces.map((s) => s.id)).toEqual(['floor-1', 'couch-1', 'fridge-1']);
  });

  it('describes labelled meshes that are not surfaces as objects, and never the room mesh', () => {
    const { objects } = roomFromReadings([floor], [box('couch'), box('global mesh'), box('ceiling')], new TargetIdAllocator());
    expect(objects.map((o) => o.label)).toEqual(['couch']);
  });

  it('reads a sloping face (a console, a lectern) as one that leans, and one past 70 degrees as level', () => {
    const slope = (deg: number): PlaneReading => {
      const r = (deg * Math.PI) / 180;
      // A face 1 m wide and 0.5 m up its slope, looking out towards +z and up.
      const up = { y: Math.cos(r) * 0.5, z: -Math.sin(r) * 0.5 };
      return {
        key: `slope-${deg}`, orientation: 'vertical', label: 'console', normal: { x: 0, y: Math.sin(r), z: Math.cos(r) },
        points: [{ x: -0.5, y: 0.8, z: -1 }, { x: 0.5, y: 0.8, z: -1 }, { x: 0.5, y: 0.8 + up.y, z: -1 + up.z }, { x: -0.5, y: 0.8 + up.y, z: -1 + up.z }],
      };
    };
    const { surfaces } = roomFromReadings([floor, slope(30), slope(4), slope(80)], [], new TargetIdAllocator());
    const [, leaning, upright, level] = surfaces;
    expect(leaning).toMatchObject({ id: 'console-1', shape: 'vertical', label: 'console' });
    expect(leaning!.shape === 'vertical' && leaning!.lean).toBeCloseTo(Math.PI / 6);
    expect(leaning!.shape === 'vertical' && leaning!.normal).toEqual({ x: 0, y: 0, z: 1 });
    // Nearly upright, its lean is not followed; nearly level, things lie on it.
    expect(upright!.shape === 'vertical' && upright!.lean).toBeUndefined();
    expect(level!.shape).toBe('horizontal');
  });

  it('takes another platform\'s labels', () => {
    const labels = { ...WEBXR_LABELS, worktop: 'table' as const, 'room shell': 'room' as const };
    expect(kindFromLabel('worktop', labels)).toBe('table');
    expect(kindFromLabel('worktop')).toBe('other');
    const { surfaces, objects } = roomFromReadings([floor, { ...desk, label: 'worktop' }], [box('room shell'), box('sofa')], new TargetIdAllocator(), labels);
    expect(surfaces.some((s) => s.kind === 'table')).toBe(true);
    expect(objects.map((o) => o.label)).toEqual(['sofa']);
  });
});
