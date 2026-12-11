// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { frameOf, isOriginMove, shiftBetween, shiftForNewOrigin, shiftPoint, shiftPose } from './shift.js';
import type { SceneSurface } from './placement.js';

const close = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
  expect(a.z).toBeCloseTo(b.z, 6);
};

describe('shift', () => {
  it('moves a spot on a surface with the surface: same place on it after a turn and a move', () => {
    const shift = shiftBetween({ origin: { x: 0, y: 0.75, z: -1 }, yaw: 0 }, { origin: { x: 2, y: 0.75, z: 0 }, yaw: Math.PI / 2 })!;
    // 20 cm in front of the table's origin (towards -Z) ends up 20 cm along the turned direction.
    close(shiftPoint({ x: 0, y: 0.75, z: -1.2 }, shift), { x: 1.8, y: 0.75, z: 0 });
    expect(shiftPose({ position: { x: 0, y: 0.75, z: -1 }, yaw: 0.3, presentation: 'flat' }, shift).yaw).toBeCloseTo(0.3 + Math.PI / 2);
    expect(isOriginMove(shift)).toBe(true);
  });

  it('ignores jitter and small refinements', () => {
    expect(shiftBetween({ origin: { x: 0, y: 0, z: 0 }, yaw: 0 }, { origin: { x: 0.01, y: 0, z: 0 }, yaw: 0.01 })).toBeNull();
    const refined = shiftBetween({ origin: { x: 0, y: 0, z: 0 }, yaw: 0 }, { origin: { x: 0.04, y: 0, z: 0 }, yaw: 0 })!;
    expect(refined).not.toBeNull();
    expect(isOriginMove(refined)).toBe(false);
  });

  it('maps old coordinates to a new origin as WebXR reports it (the new origin in the old coordinates)', () => {
    // The new origin is 1 m to the right, turned a quarter to the left.
    const shift = shiftForNewOrigin({ x: 1, y: 0, z: 0 }, Math.PI / 2);
    close(shiftPoint({ x: 1, y: 0, z: 0 }, shift), { x: 0, y: 0, z: 0 });
    // What was straight ahead of the new origin (its -Z) is straight ahead in the new coordinates.
    const ahead = { x: 1 - Math.sin(Math.PI / 2), y: 0, z: -Math.cos(Math.PI / 2) };
    close(shiftPoint(ahead, shift), { x: 0, y: 0, z: -1 });
  });

  it('frames a surface from the platform when it can, else from its outline', () => {
    const table: SceneSurface = { id: 'table-1', kind: 'table', shape: 'horizontal', y: 0.75, footprint: [{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 1, z: 1 }, { x: 0, z: 1 }] };
    expect(frameOf(table)).toEqual({ origin: { x: 0.5, y: 0.75, z: 0.5 }, yaw: 0 });
    expect(frameOf({ ...table, frame: { origin: { x: 9, y: 9, z: 9 }, yaw: 1 } }).yaw).toBe(1);
  });
});
