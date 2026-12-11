// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { fitModel } from './models.js';

/** A tray made at 2 × 1 units, 0.4 deep, sitting off-centre. */
const tray = { min: { x: 1, y: -0.5, z: 0 }, max: { x: 3, y: 0.5, z: 0.4 } };

describe('fitting a model to its part', () => {
  it('stretches a tray across what it holds, keeping its rim in proportion, centred', () => {
    const p = fitModel(tray, { x: 0.6, y: 0.4, z: 0 }, 'stretch', 'base');
    expect(p.scale.x).toBeCloseTo(0.3);
    expect(p.scale.y).toBeCloseTo(0.4);
    expect(p.scale.z).toBeCloseTo(0.3);
    // Its middle on the part's origin.
    expect((tray.min.x + tray.max.x) / 2 * p.scale.x + p.offset.x).toBeCloseTo(0);
    expect(p.offset.y).toBeCloseTo(0);
    // Its bottom on the surface.
    expect(tray.min.z * p.scale.z + p.offset.z).toBeCloseTo(0);
  });

  it('puts the inside floor at the surface, the bottom just under it', () => {
    const p = fitModel(tray, { x: 0.6, y: 0.4, z: 0 }, 'stretch', 'base', 0.25);
    expect((tray.min.z + 0.25 * 0.4) * p.scale.z + p.offset.z).toBeCloseTo(0);
  });

  it('fits a ball into its size whole, centred, whatever size it was made at', () => {
    const ball = { min: { x: -50, y: -50, z: -50 }, max: { x: 50, y: 50, z: 50 } };
    const p = fitModel(ball, { x: 0.06, y: 0.06, z: 0.06 }, 'contain', 'centre');
    expect(p.scale).toEqual({ x: 0.0006, y: 0.0006, z: 0.0006 });
    expect(p.offset.x).toBeCloseTo(0);
    expect(p.offset.z).toBeCloseTo(0);
  });

  it('keeps a tall bucket inside its height as well as its width', () => {
    const bucket = { min: { x: -1, y: -1, z: 0 }, max: { x: 1, y: 1, z: 4 } };
    const p = fitModel(bucket, { x: 0.12, y: 0.12, z: 0.08 }, 'contain', 'base');
    expect(p.scale.x).toBeCloseTo(0.02);
    expect(4 * p.scale.z).toBeCloseTo(0.08);
  });
});
