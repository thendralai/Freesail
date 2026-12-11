// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { SOLID_CONTACT, atOpening, keepOutOfPanel, openingSide, sideOfPanel } from './solids.js';
import { inSlot } from './tokens.js';

const day = { width: 0.3, height: 0.5 };

describe('carried things and panels', () => {
  it('stops a card pushed into a day against its face, instead of passing behind it', () => {
    const at = keepOutOfPanel({ x: 0.05, y: 0.1, z: -0.04 }, 1, day, 0.003);
    expect(at).toEqual({ x: 0.05, y: 0.1, z: 0.003 + SOLID_CONTACT });
  });

  it('leaves it alone in front of the face, or beside the panel', () => {
    expect(keepOutOfPanel({ x: 0, y: 0, z: 0.1 }, 1, day, 0.003)).toEqual({ x: 0, y: 0, z: 0.1 });
    expect(keepOutOfPanel({ x: 0.2, y: 0, z: -0.1 }, 1, day, 0.003)).toEqual({ x: 0.2, y: 0, z: -0.1 });
  });

  it('keeps something behind a panel behind it: it comes round, not through', () => {
    expect(keepOutOfPanel({ x: 0, y: 0, z: 0.05 }, -1, day, 0.02).z).toBeCloseTo(-0.02 - SOLID_CONTACT);
  });

  it('holds a tilted card further off, by how far it reaches towards the face', () => {
    expect(keepOutOfPanel({ x: 0, y: 0, z: 0 }, 1, day, 0.07).z).toBeCloseTo(0.07 + SOLID_CONTACT);
  });

  it('knows which side it is on', () => {
    expect(sideOfPanel({ x: 0, y: 0, z: 0.01 })).toBe(1);
    expect(sideOfPanel({ x: 0, y: 0, z: 0 })).toBe(1);
    expect(sideOfPanel({ x: 0, y: 0, z: -0.01 })).toBe(-1);
  });

  it('lets things into a container only through its opening: onto a tray from above, never from below', () => {
    expect(atOpening({ x: 0, y: 0, z: 0.02 })).toBe(true);
    expect(atOpening({ x: 0, y: 0, z: -0.02 })).toBe(false);
    expect(inSlot({ x: 0, y: 0, z: 0.02 }, 0.3, 0.3)).toBe(true);
    expect(inSlot({ x: 0, y: 0, z: -0.02 }, 0.3, 0.3)).toBe(false);
  });
});

describe('which side a container opens on', () => {
  it('an upright one opens towards the eye, whichever way it faces', () => {
    expect(openingSide(0, 0.8)).toBe(1);
    expect(openingSide(0, -0.8)).toBe(-1);
    // A socket that turned its back: a piece at its back (the user's side) goes in; one at its front does not.
    expect(inSlot({ x: 0, y: 0, z: -0.01 }, 0.06, 0.06, -1)).toBe(true);
    expect(inSlot({ x: 0, y: 0, z: 0.01 }, 0.06, 0.06, -1)).toBe(false);
    expect(atOpening({ x: 0, y: 0, z: -0.01 }, -1)).toBe(true);
  });

  it('one lying down keeps its top: a tray takes things from above, never below', () => {
    expect(openingSide(1, -0.5)).toBe(1);
    expect(openingSide(0.9, 0.5)).toBe(1);
    expect(inSlot({ x: 0, y: 0, z: -0.02 }, 0.3, 0.3, openingSide(1, -0.5))).toBe(false);
  });
});
