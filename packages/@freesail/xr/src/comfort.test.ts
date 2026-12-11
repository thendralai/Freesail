// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import {
  sizingDistance,
  leastScale,
  usualScale,
  DEVICE_PROFILES,
  MEDIA_ROLES,
  TEXT_ROLES,
  VIEW_SCALE_MAX,
  VIEW_SCALE_MIN,
  MIN_FIT_SHRINK,
  MAX_SURFACE_ANGLE,
  MIN_ANGLE_SHRINK,
  viewpointMoved,
  isMediaRole,
  isTextRole,
  mediaSize,
  MIN_HIT_DMM,
  HIT_AREA_DMM,
  DEFAULT_FRAME_RATE,
  pickFrameRate,
  needsRescale,
  obliquity,
  textSize,
  viewScale,
} from './index.js';

const quest3s = DEVICE_PROFILES['quest-3s'];

describe('semantic sizes', () => {
  it('orders text roles from h1 down to caption', () => {
    const sizes = TEXT_ROLES.map((r) => textSize(r));
    for (let i = 1; i < sizes.length; i++) expect(sizes[i]!).toBeLessThan(sizes[i - 1]!);
  });

  it('makes everything larger on a lower-resolution headset', () => {
    expect(quest3s.sizeScale).toBeGreaterThan(DEVICE_PROFILES['quest-3'].sizeScale);
    expect(viewScale({ distance: 1, sizeScale: quest3s.sizeScale })).toBeGreaterThan(viewScale({ distance: 1 }));
  });

  it('keeps body text above one degree on Quest 3S', () => {
    const degrees = ((textSize('body') * quest3s.sizeScale) / 1000) * (180 / Math.PI);
    expect(degrees).toBeGreaterThan(1);
  });

  it('orders media roles by size, none smaller than a comfortable hit target', () => {
    const sizes = MEDIA_ROLES.map((r) => mediaSize(r));
    for (let i = 1; i < sizes.length; i++) expect(sizes[i]!).toBeGreaterThanOrEqual(sizes[i - 1]!);
    expect(sizes[0]).toBeGreaterThanOrEqual(MIN_HIT_DMM);
    // 2.5 degrees is about 44 dmm.
    expect(MIN_HIT_DMM).toBe(44);
  });

  it('recognises the standard variants and nothing else', () => {
    expect(isTextRole('h3')).toBe(true);
    expect(isTextRole('huge')).toBe(false);
    expect(isMediaRole('largeFeature')).toBe(true);
    expect(isMediaRole(3)).toBe(false);
  });
});

describe('viewScale', () => {
  it('shrinks for several reasons at once no further than its least size, never one shrink on top of another', () => {
    // Far off, too big to take in, and too wide for its wall all at once.
    const input = { distance: 2.8, contentWidth: 1.2, contentHeight: 0.6, maxWidth: 1.0, sizeScale: 1.15 };
    const least = leastScale(input);
    expect(least).toBeCloseTo(usualScale(input) * MIN_ANGLE_SHRINK);
    expect(viewScale(input)).toBeCloseTo(least);
  });

  it('fits a surface between a table\'s line of sight and the wall\'s top, to no less than its least size', () => {
    // 0.5 m tall at the reference distance, 1.5 m off: usually drawn 0.75 m tall.
    expect(viewScale({ distance: 1.5, contentHeight: 0.5, maxHeight: 2 })).toBeCloseTo(1.5);
    expect(viewScale({ distance: 1.5, contentHeight: 0.5, maxHeight: 0.6 })).toBeCloseTo(1.2);
    // No smaller than 60% of its usual size, even when the room is less.
    expect(viewScale({ distance: 1.5, contentHeight: 0.5, maxHeight: 0.2 })).toBeCloseTo(1.5 * 0.6);
  });

  it('keeps the angular size up to 1.75 m (twice as far, twice as big), then grows half as fast', () => {
    expect(viewScale({ distance: 1 })).toBeCloseTo(1);
    expect(viewScale({ distance: 1.5 })).toBeCloseTo(1.5);
    expect(sizingDistance(2.4)).toBeCloseTo(1.75 + 0.65 * 0.5);
    expect(viewScale({ distance: 2.4 })).toBeCloseTo(sizingDistance(2.4));
    // A wall 2.7 m off: about 18% smaller than keeping its angular size.
    expect(viewScale({ distance: 2.7 }) / 2.7).toBeCloseTo(0.824, 2);
  });

  it('grows a little more for content seen at a slant', () => {
    expect(viewScale({ distance: 0.9, obliquity: (60 * Math.PI) / 180 })).toBeGreaterThan(viewScale({ distance: 0.9 }));
  });

  it('stays within its limits', () => {
    expect(viewScale({ distance: 0.2 })).toBe(VIEW_SCALE_MIN);
    expect(viewScale({ distance: 10 })).toBe(VIEW_SCALE_MAX);
  });

  it('shrinks to fit its target, but readability wins: never past MIN_FIT_SHRINK of its readable size', () => {
    const usual = sizingDistance(2.4);
    expect(viewScale({ distance: 2.4, contentWidth: 0.7, maxWidth: 1.3 })).toBeCloseTo(1.3 / 0.7);
    expect(viewScale({ distance: 2.4, contentWidth: 0.7, maxWidth: 0.8 })).toBeCloseTo(usual * MIN_FIT_SHRINK);
    expect(viewScale({ distance: 2.4, contentWidth: 0.7, maxWidth: 0.5 })).toBeCloseTo(usual * MIN_FIT_SHRINK);
    expect(viewScale({ distance: 2.4, contentWidth: 0.5, maxWidth: 3 })).toBeCloseTo(usual);
  });

  it('never makes a whole surface bigger, as seen, than can be taken in without turning the head', () => {
    const seen = (size: number, scale: number, distance: number) => (2 * Math.atan((size * scale) / 2 / distance) * 180) / Math.PI;
    // A big surface (0.8 m wide, 0.84 tall at the reference distance) on a table 0.75 m away.
    const s = viewScale({ distance: 0.75, contentWidth: 0.8, contentHeight: 0.84, sizeScale: 1.15 });
    expect(seen(0.8, s, 0.75)).toBeLessThanOrEqual(MAX_SURFACE_ANGLE.width + 0.01);
    expect(seen(0.84, s, 0.75)).toBeLessThanOrEqual(MAX_SURFACE_ANGLE.height + 0.01);
    // ...but not past MIN_ANGLE_SHRINK of its usual size, so text stays readable.
    expect(viewScale({ distance: 1.5, contentWidth: 3, contentHeight: 0.2 })).toBeCloseTo(1.5 * MIN_ANGLE_SHRINK);
    // Something within it is left as it was.
    expect(viewScale({ distance: 1.5, contentWidth: 0.4, contentHeight: 0.3 })).toBeCloseTo(1.5);
  });
});

describe('obliquity', () => {
  it('is zero face on and grows as the view slants', () => {
    const eye = { x: 0, y: 1.2, z: 0 };
    expect(obliquity(eye, { x: 0, y: 1.2, z: -2 }, { x: 0, y: 0, z: 1 })).toBeCloseTo(0);
    // A table 0.5 m below the eyes, 0.9 m ahead: seen about 61 degrees off its normal.
    const table = obliquity(eye, { x: 0, y: 0.7, z: -0.9 }, { x: 0, y: 1, z: 0 });
    expect((table * 180) / Math.PI).toBeCloseTo(61, 0);
  });
});

describe('needsRescale', () => {
  it('ignores small changes and acts on large ones', () => {
    expect(needsRescale(1, 1.1)).toBe(false);
    expect(needsRescale(1, 1.3)).toBe(true);
  });
});

describe('viewpointMoved', () => {
  const seat = { x: 0, y: 1.2, z: 0 };
  it('is a walk across the room, or sitting down or standing up, not leaning in a seat', () => {
    expect(viewpointMoved(seat, { x: 0.2, y: 1.3, z: 0.2 })).toBe(false);
    // Leaning forward to a table, even a long way: not a move (17 Nov 2026).
    expect(viewpointMoved(seat, { x: 0, y: 1.2, z: 0.6 })).toBe(false);
    expect(viewpointMoved(seat, { x: 0, y: 1.2, z: 0.8 })).toBe(false);
    expect(viewpointMoved(seat, { x: 0, y: 1.2, z: 1.0 })).toBe(true);
    expect(viewpointMoved(seat, { x: 0, y: 1.65, z: 0 })).toBe(true);
  });
});

describe('hit areas and frame rate', () => {
  it('gives small parts a 5 degree hit area', () => {
    expect(HIT_AREA_DMM).toBe(87);
    expect(HIT_AREA_DMM).toBeGreaterThan(MIN_HIT_DMM);
  });

  it('asks for 90 fps where offered, else the best below, else nothing', () => {
    expect(DEFAULT_FRAME_RATE).toBe(90);
    expect(pickFrameRate(90, [72, 90, 120])).toBe(90);
    expect(pickFrameRate(90, [60, 72])).toBe(72);
    expect(pickFrameRate(90, [120])).toBeNull();
    expect(pickFrameRate(90, undefined)).toBeNull();
  });
});
