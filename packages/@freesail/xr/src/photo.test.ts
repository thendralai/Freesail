// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { projectToPhoto, type Quat } from './photo.js';

describe('projectToPhoto (marking where the user pointed)', () => {
  const eye = { x: 0, y: 1.2, z: 0 };
  const ahead: Quat = { x: 0, y: 0, z: 0, w: 1 }; // looking down -z

  it('puts a point straight ahead in the middle of the photo', () => {
    const m = projectToPhoto({ x: 0, y: 1.2, z: -2 }, eye, ahead, 80, 4 / 3)!;
    expect(m.u).toBeCloseTo(0.5);
    expect(m.v).toBeCloseTo(0.5);
  });

  it('puts a point to the right and below in the lower right', () => {
    const m = projectToPhoto({ x: 0.5, y: 0.8, z: -2 }, eye, ahead, 80, 4 / 3)!;
    expect(m.u).toBeGreaterThan(0.5);
    expect(m.v).toBeGreaterThan(0.5);
  });

  it('follows where the head was turned when the photo was taken', () => {
    // Yaw -90 degrees about +y: looking down +x.
    const turnedRight: Quat = { x: 0, y: Math.sin(-Math.PI / 4), z: 0, w: Math.cos(-Math.PI / 4) };
    const m = projectToPhoto({ x: 2, y: 1.2, z: 0 }, eye, turnedRight, 80, 4 / 3)!;
    expect(m.u).toBeCloseTo(0.5);
    expect(m.v).toBeCloseTo(0.5);
    // Something ahead of where the head was facing before is now off to the left, out of view.
    expect(projectToPhoto({ x: 0, y: 1.2, z: -2 }, eye, turnedRight, 80, 4 / 3)).toBeNull();
  });

  it('gives no mark for points behind the camera or outside the picture', () => {
    expect(projectToPhoto({ x: 0, y: 1.2, z: 2 }, eye, ahead, 80, 4 / 3)).toBeNull();
    expect(projectToPhoto({ x: 5, y: 1.2, z: -1 }, eye, ahead, 80, 4 / 3)).toBeNull();
  });
});
