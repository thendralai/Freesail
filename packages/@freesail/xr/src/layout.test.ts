// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { GALLERY_MAX_WIDTH, ROW_MAX_WIDTH, galleryColumns, grid, stack, wrapRow, flowColumns, COLUMN_GAP } from './layout.js';

describe('stack', () => {
  const sizes = [{ width: 0.2, height: 0.1 }, { width: 0.1, height: 0.05 }];

  it('puts a column\'s children top to bottom, centred, with a gap', () => {
    const laid = stack(sizes, 'column', 0.03);
    expect(laid.width).toBeCloseTo(0.2);
    expect(laid.height).toBeCloseTo(0.18);
    expect(laid.positions[0]!.y).toBeCloseTo(0.04);
    expect(laid.positions[1]!.y).toBeCloseTo(-0.065);
    expect(laid.positions.map((p) => p.x)).toEqual([0, 0]);
  });

  it('aligns a column\'s children to the left or right edge', () => {
    expect(stack(sizes, 'column', 0.03, 'start').positions[1]!.x).toBeCloseTo(-0.05);
    expect(stack(sizes, 'column', 0.03, 'end').positions[1]!.x).toBeCloseTo(0.05);
  });

  it('puts a row\'s children left to right, aligned to the top when asked', () => {
    const laid = stack(sizes, 'row', 0.03, 'start');
    expect(laid.width).toBeCloseTo(0.33);
    expect(laid.height).toBeCloseTo(0.1);
    expect(laid.positions[0]!.x).toBeCloseTo(-0.065);
    expect(laid.positions[1]!.x).toBeCloseTo(0.115);
    expect(laid.positions[1]!.y).toBeCloseTo(0.025);
  });

  it('is empty with no children', () => {
    expect(stack([], 'row')).toEqual({ positions: [], width: 0, height: 0 });
  });
});

describe('a gallery', () => {
  it('is close to square, and never wider than fits', () => {
    expect(galleryColumns(1, 0.2)).toBe(1);
    expect(galleryColumns(4, 0.2)).toBe(2);
    expect(galleryColumns(9, 0.2)).toBe(3);
    expect(galleryColumns(30, 0.2)).toBe(Math.floor((GALLERY_MAX_WIDTH + 0.03) / 0.23));
    expect(galleryColumns(9, 0.6)).toBe(1);
  });

  it('lays children out in equal cells, row by row', () => {
    const laid = grid([{ width: 0.2, height: 0.1 }, { width: 0.1, height: 0.1 }, { width: 0.2, height: 0.2 }], 2, 0.03);
    expect(laid.width).toBeCloseTo(0.43);
    expect(laid.height).toBeCloseTo(0.43);
    expect(laid.positions[0]).toEqual({ x: expect.closeTo(-0.115), y: expect.closeTo(0.115) });
    expect(laid.positions[2]).toEqual({ x: expect.closeTo(-0.115), y: expect.closeTo(-0.115) });
  });
});

describe('wrapRow', () => {
  const control = { width: 0.3, height: 0.12 };

  it('is one row while it fits, and carries on in the next line when it would not', () => {
    const one = wrapRow([control, control], ROW_MAX_WIDTH);
    expect(one).toEqual(stack([control, control], 'row'));
    const five = wrapRow([control, control, control, control, control], ROW_MAX_WIDTH);
    // Two to a line (0.3 + 0.03 + 0.3 fits 0.8; a third would not): three lines.
    expect(five.width).toBeLessThanOrEqual(ROW_MAX_WIDTH);
    expect(new Set(five.positions.map((p) => p.y.toFixed(3))).size).toBe(3);
    expect(five.height).toBeCloseTo(3 * 0.12 + 2 * 0.03);
    // Lines are centred, the last one too.
    expect(five.positions[4]!.x).toBeCloseTo(0);
    expect(five.positions[0]!.x).toBeCloseTo(-five.positions[1]!.x);
  });

  it('gives something wider than the limit a line of its own', () => {
    const laid = wrapRow([control, { width: 1.2, height: 0.1 }, control], ROW_MAX_WIDTH);
    expect(new Set(laid.positions.map((p) => p.y.toFixed(3))).size).toBe(3);
    expect(laid.width).toBeCloseTo(1.2);
  });
});

describe('flowColumns', () => {
  const line = (height = 0.02, width = 0.17) => ({ width, height });

  it('is a plain column when it fits, or with no limit', () => {
    const sizes = [line(), line(), line()];
    expect(flowColumns(sizes, 1, 0.01)).toEqual(stack(sizes, 'column', 0.01));
    expect(flowColumns(sizes, null, 0.01)).toEqual(stack(sizes, 'column', 0.01));
  });

  it('carries on in columns beside, as few and as short as can be, each from the top, none taller than allowed', () => {
    const sizes = Array.from({ length: 13 }, () => line());
    const laid = flowColumns(sizes, 0.15, 0.01, 'start');
    // 13 lines of 0.02 with 0.01 between: 5 fit in 0.15, so three columns, 5 lines tall at most.
    const xs = [...new Set(laid.positions.map((p) => p.x.toFixed(4)))];
    expect(xs).toHaveLength(3);
    expect(laid.height).toBeLessThanOrEqual(0.15 + 1e-9);
    expect(laid.width).toBeCloseTo(3 * 0.17 + 2 * COLUMN_GAP, 6);
    const perColumn = xs.map((x) => laid.positions.filter((p) => p.x.toFixed(4) === x).length);
    expect(Math.max(...perColumn)).toBe(5);
    // With room for more, the columns are only as tall as they need be: 8 lines in two of 4.
    const two = flowColumns(sizes.slice(0, 8), 0.2, 0.01, 'start');
    expect(two.height).toBeCloseTo(4 * 0.02 + 3 * 0.01, 6);
    // In reading order: down the first column, then the next; each column starts at the top.
    expect(laid.positions[0]!.x).toBeLessThan(laid.positions[12]!.x);
    const tops = xs.map((x) => Math.max(...laid.positions.filter((p) => p.x.toFixed(4) === x).map((p) => p.y)));
    for (const top of tops) expect(top).toBeCloseTo(laid.height / 2 - 0.01, 6);
  });

  it('never ends a column with a heading: it goes over with what it heads', () => {
    // Heading, 3 items, heading, 3 items: the second heading would end the first column.
    const sizes = [line(0.03), line(), line(), line(), line(0.03), line(), line(), line()];
    const headings = [true, false, false, false, true, false, false, false];
    const laid = flowColumns(sizes, 0.15, 0.01, 'start', headings);
    const firstX = laid.positions[0]!.x;
    expect(laid.positions[4]!.x).not.toBe(firstX);
    expect(laid.positions[4]!.x).toBe(laid.positions[5]!.x);
  });

  it('gives something taller than allowed a column of its own', () => {
    const laid = flowColumns([line(), line(0.3), line()], 0.1, 0.01);
    expect(new Set(laid.positions.map((p) => p.x.toFixed(4))).size).toBe(3);
  });
});
