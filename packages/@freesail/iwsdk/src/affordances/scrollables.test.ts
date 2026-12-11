// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { Group } from '@iwsdk/core';
import { registerScrollable, scrollAt, scrollInSight, swipeOn } from './scrollables.js';

/** A card: runs up and down, with `more` to scroll or not; counts its pages and turns. */
function card(more: boolean) {
  const object = new Group();
  object.position.set(0, 1.2, -1);
  object.updateMatrixWorld(true);
  const did = { pages: 0, turns: 0 };
  const off = registerScrollable({
    object,
    vertical: () => true,
    scrolls: () => more,
    size: () => ({ width: 0.2, height: 0.3 }),
    page: () => { did.pages++; return true; },
    turn: () => { did.turns++; return true; },
  });
  return { object, did, off };
}

describe('thumb swipes on a card', () => {
  it('across it turns it over; along it scrolls when there is more, and does nothing when there is nothing to scroll', () => {
    const long = card(true);
    expect(scrollAt(long.object, false, 1)).toBe(true);
    expect(long.did).toEqual({ pages: 0, turns: 1 });
    expect(scrollAt(long.object, true, 1)).toBe(true);
    expect(long.did).toEqual({ pages: 1, turns: 1 });
    long.off();
    const short = card(false);
    expect(scrollAt(short.object, true, -1)).toBe(null);
    expect(short.did).toEqual({ pages: 0, turns: 0 });
    expect(scrollAt(short.object, false, -1)).toBe(true);
    expect(short.did).toEqual({ pages: 0, turns: 1 });
    // Looked at, with the ray on nothing: the same.
    expect(scrollInSight(false, -1, { x: 0, y: 1.2, z: 0 }, { x: 0, y: 0, z: -1 })).toBe(true);
    expect(short.did.turns).toBe(2);
    expect(scrollInSight(true, -1, { x: 0, y: 1.2, z: 0 }, { x: 0, y: 0, z: -1 })).toBe(null);
    expect(short.did.turns).toBe(2);
    short.off();
  });

  it('a list (nothing to turn) is still only paged its own way', () => {
    const object = new Group();
    let pages = 0;
    const off = registerScrollable({ object, vertical: () => true, scrolls: () => true, size: () => ({ width: 0.2, height: 0.3 }), page: () => { pages++; return true; } });
    expect(scrollAt(object, false, 1)).toBeNull();
    expect(scrollAt(object, true, 1)).toBe(true);
    expect(pages).toBe(1);
    off();
  });
});

describe('a swipe on a held card', () => {
  it('scrolls or turns it whatever part of it the hand holds', () => {
    const held = card(true);
    const part = new Group();
    held.object.add(part);
    expect(swipeOn(part, true, 1)).toBe(true);
    expect(swipeOn(part, false, 1)).toBe(true);
    expect(held.did).toEqual({ pages: 1, turns: 1 });
    expect(swipeOn(new Group(), false, 1)).toBe(null);
    held.off();
  });
});
