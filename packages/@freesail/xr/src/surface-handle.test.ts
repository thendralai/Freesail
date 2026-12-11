// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { barSides, handleOffset, handlePosition, sightCrosses } from './surface-handle.js';

describe('surface grab bar', () => {
  it('sits below an upright surface, at the near edge of one on a table, above one standing', () => {
    expect(handleOffset('upright', 0.6, 0.04).y).toBeCloseTo(-0.34);
    const flat = handleOffset('flat', 0.6, 0.04);
    expect(flat.z).toBeCloseTo(0.34); // towards the user
    expect(flat.y).toBeGreaterThan(0); // just above the table
    // A standing surface's pose is its base on the table: the bar is just above its top.
    expect(handleOffset('standing', 0.6, 0.04).y).toBeCloseTo(0.64);
  });

  it('turns with the surface: a surface on a wall to the right has its near edge towards the room', () => {
    // A surface lying flat, turned to face +x (yaw 90 degrees): its near edge is further along +x.
    const at = handlePosition({ position: { x: 1, y: 0.75, z: 0 }, yaw: Math.PI / 2, presentation: 'flat' }, 0.6, 0.04);
    expect(at.x).toBeCloseTo(1.34);
    expect(at.z).toBeCloseTo(0);
  });

  it('leant back, the bar stays at its bottom edge, which comes towards the user', () => {
    const pitch = Math.PI / 4;
    const at = handlePosition({ position: { x: 0, y: 1, z: -1 }, yaw: 0, presentation: 'upright', pitch }, 0.4, 0.04);
    const d = 0.2 + 0.04;
    expect(at.y).toBeCloseTo(1 - d * Math.cos(pitch) + 0.01 * Math.sin(pitch));
    expect(at.z).toBeCloseTo(-1 + d * Math.sin(pitch) + 0.01 * Math.cos(pitch));
  });

  it('may go below, then at the side nearer the middle of the view, the other side, then above; lying flat only at its near edge', () => {
    expect(barSides('upright', 0.5)).toEqual([0, -1, 1, 2]);
    expect(barSides('upright', -0.5)).toEqual([0, 1, -1, 2]);
    expect(barSides('standing', 0.5)).toEqual([0, -1, 1]);
    expect(barSides('flat', 0.5)).toEqual([0]);
    expect(handleOffset('upright', 0.6, 0.02, 0.4, 2).y).toBeCloseTo(0.32);
  });

  it('tells when another surface is over a point, or beside it as seen, within a margin', () => {
    const eye = { x: 0, y: 1.2, z: 0 };
    // A surface 2 m off, 1 m wide and tall, centred ahead at eye height.
    const corners = [{ x: -0.5, y: 0.7, z: -2 }, { x: -0.5, y: 1.7, z: -2 }, { x: 0.5, y: 0.7, z: -2 }, { x: 0.5, y: 1.7, z: -2 }];
    expect(sightCrosses(eye, { x: 0, y: 1.2, z: -1 }, corners, 0)).toBe(true); // in front of it
    expect(sightCrosses(eye, { x: 0, y: 1.2, z: -3 }, corners, 0)).toBe(true); // behind it
    expect(sightCrosses(eye, { x: 0.52, y: 1.2, z: -2 }, corners, 0)).toBe(false);
    expect(sightCrosses(eye, { x: 0.52, y: 1.2, z: -2 }, corners, 0.03)).toBe(true); // just beside it
    expect(sightCrosses(eye, { x: 0, y: 1.2, z: 1 }, corners, 0)).toBe(false); // behind the eye
  });
});
