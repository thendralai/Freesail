// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { LIST_HINT_ROOM, clampScroll, inSight, itemsInView, listLength, maxScroll, pageScroll, scrollHints, settleScroll, snapScroll } from './scroll.js';

// Four items 0.1 long with 0.03 gaps: the content is 0.49 long; 0.3 shows two whole items.
const items = [0, 1, 2, 3].map((i) => ({ start: i * 0.13, length: 0.1 }));
const content = 0.49;
const viewport = 0.3;

describe('scrolling a list', () => {
  it('is as long as its content when that fits; otherwise as long as allowed, with room for its hints', () => {
    expect(listLength(0.2, 0.32, [0.1, 0.07])).toEqual({ length: 0.2, viewport: 0.2, scrolls: false });
    const long = listLength(0.6, 0.32, [0.1, 0.1]);
    expect(long.scrolls).toBe(true);
    expect(long.length).toBeCloseTo(0.32);
    expect(long.viewport).toBeCloseTo(0.32 - 2 * LIST_HINT_ROOM);
  });

  it('always shows its longest item whole', () => {
    const tall = listLength(0.9, 0.32, [0.31, 0.31]);
    expect(tall.viewport).toBeCloseTo(0.31);
    expect(tall.length).toBeCloseTo(0.31 + 2 * LIST_HINT_ROOM);
  });

  it('scrolls only as far as the content goes, and not at all when it fits', () => {
    expect(maxScroll(content, viewport)).toBeCloseTo(0.19);
    expect(maxScroll(0.2, viewport)).toBe(0);
    expect(clampScroll(-0.1, content, viewport)).toBe(0);
    expect(clampScroll(0.5, content, viewport)).toBeCloseTo(0.19);
  });

  it('settles on the nearest item start, or the end, when let go', () => {
    expect(snapScroll(0.05, items, content, viewport)).toBe(0);
    expect(snapScroll(0.1, items, content, viewport)).toBeCloseTo(0.13);
    expect(snapScroll(0.3, items, content, viewport)).toBeCloseTo(0.19);
  });

  it('shows only whole items', () => {
    expect(itemsInView(items, 0, viewport)).toEqual([true, true, false, false]);
    expect(itemsInView(items, 0.13, viewport)).toEqual([false, true, true, false]);
    expect(itemsInView(items, 0.19, viewport)).toEqual([false, false, true, true]);
  });

  it('hints at more before and after', () => {
    expect(scrollHints(0, content, viewport)).toEqual({ before: false, after: true });
    expect(scrollHints(0.19, content, viewport)).toEqual({ before: true, after: false });
    expect(scrollHints(0, 0.2, viewport)).toEqual({ before: false, after: false });
  });

  it('settles smoothly and arrives exactly', () => {
    const step = settleScroll(0, 0.13, 1 / 60);
    expect(step).toBeGreaterThan(0);
    expect(step).toBeLessThan(0.13);
    expect(settleScroll(0.12999, 0.13, 1 / 60)).toBe(0.13);
  });
});

describe('a thumb swipe pages a list', () => {
  // Ten items of 0.05 m with 0.01 m gaps; 0.17 m shows three whole.
  const items = Array.from({ length: 10 }, (_, i) => ({ start: i * 0.06, length: 0.05 }));
  const content = 0.59;
  const viewport = 0.17;

  it('on: the first item not wholly shown comes to the start', () => {
    expect(pageScroll(0, items, content, viewport, 1)).toBeCloseTo(0.18, 6);
    expect(pageScroll(0.18, items, content, viewport, 1)).toBeCloseTo(0.36, 6);
  });

  it('on at the end: the last items, whole, and no further', () => {
    const max = maxScroll(content, viewport);
    expect(pageScroll(0.36, items, content, viewport, 1)).toBeCloseTo(max, 6);
    expect(pageScroll(max, items, content, viewport, 1)).toBeCloseTo(max, 6);
  });

  it('back: as many items as fit before the first shown, to the very start', () => {
    expect(pageScroll(0.36, items, content, viewport, -1)).toBeCloseTo(0.24, 6);
    expect(pageScroll(0.12, items, content, viewport, -1)).toBe(0);
    expect(pageScroll(0, items, content, viewport, -1)).toBe(0);
  });

  it('there and back lands on items (never part of one)', () => {
    let offset = 0;
    for (let i = 0; i < 5; i++) offset = pageScroll(offset, items, content, viewport, 1);
    for (let i = 0; i < 5; i++) offset = pageScroll(offset, items, content, viewport, -1);
    expect(offset).toBe(0);
  });
});

describe('which list a thumb swipe scrolls: the one in sight', () => {
  const eye = { x: 0, y: 1.2, z: 0 };
  const ahead = { x: 0, y: 0, z: -1 };

  it('the nearest the line of sight, to its nearest edge', () => {
    const lists = [
      { centre: { x: 0.6, y: 1.2, z: -1 }, radius: 0.1 },
      { centre: { x: 0.1, y: 1.2, z: -1 }, radius: 0.1 },
    ];
    expect(inSight(eye, ahead, lists)).toBe(1);
  });

  it('none when every list is well away from where they look, or behind them', () => {
    expect(inSight(eye, ahead, [{ centre: { x: 1.5, y: 1.2, z: -1 }, radius: 0.1 }])).toBe(-1);
    expect(inSight(eye, ahead, [{ centre: { x: 0, y: 1.2, z: 1 }, radius: 0.1 }])).toBe(-1);
    expect(inSight(eye, ahead, [])).toBe(-1);
  });

  it('a big list counts from its edge: looked at near its side, it is in sight', () => {
    expect(inSight(eye, ahead, [{ centre: { x: 0.7, y: 1.2, z: -1 }, radius: 0.4 }])).toBe(0);
  });
});
