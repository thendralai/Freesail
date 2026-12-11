// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Laying out a container's children
 *
 * Containers (a column, a row, a gallery, a card's contents) arrange their
 * children in their own plane (x right, y up), centred on the origin, in
 * metres as seen from the reference distance. The agent never gives sizes or
 * gaps: the spacing here keeps neighbours clear of each other for hands (Meta
 * asks for at least 12 mm between things that can be touched), and a gallery
 * picks its own number of columns.
 */

export interface Size {
  width: number;
  height: number;
}

export interface Laid {
  /** Each child's centre. */
  positions: Array<{ x: number; y: number }>;
  width: number;
  height: number;
}

/** Where children sit across a column (left to right) or a row (top to bottom). */
export type Align = 'start' | 'center' | 'end';

/** Space between neighbours, metres at the reference distance. */
export const LAYOUT_GAP = 0.03;

/** A gallery's widest, metres at the reference distance (about what is seen without turning the head at 1 m). */
export const GALLERY_MAX_WIDTH = 1.0;

/**
 * A row's widest, metres at the reference distance: about 44 degrees, taken
 * in without turning the head. Wider, it carries on in the next line, as text
 * wraps (a surface keeps its angular size wherever it is put, so this holds
 * on a near table and a far wall alike).
 */
export const ROW_MAX_WIDTH = 0.8;

export function isAlign(value: unknown): value is Align {
  return value === 'start' || value === 'center' || value === 'end';
}

/** Children one after another down a column or along a row. */
export function stack(sizes: readonly Size[], direction: 'column' | 'row', gap = LAYOUT_GAP, align: Align = 'center'): Laid {
  if (sizes.length === 0) return { positions: [], width: 0, height: 0 };
  const along = (s: Size) => (direction === 'column' ? s.height : s.width);
  const across = (s: Size) => (direction === 'column' ? s.width : s.height);
  const length = sizes.reduce((sum, s) => sum + along(s), 0) + gap * (sizes.length - 1);
  const breadth = Math.max(...sizes.map(across));
  let at = -length / 2;
  const positions = sizes.map((s) => {
    const centre = at + along(s) / 2;
    at += along(s) + gap;
    const offset = align === 'center' ? 0 : (align === 'start' ? -1 : 1) * (breadth - across(s)) / 2;
    // Columns run downwards and start on the left; rows run rightwards and start at the top.
    return direction === 'column' ? { x: offset, y: -centre } : { x: centre, y: -offset };
  });
  return direction === 'column'
    ? { positions, width: breadth, height: length }
    : { positions, width: length, height: breadth };
}

/**
 * Space between the columns a tall column flows into, metres at the reference
 * distance: wider than between lines, so each column reads as one.
 */
export const COLUMN_GAP = 0.04;

/**
 * Which children go in which column when children one under another are
 * flowed into columns no taller than `maxHeight`: in order, each column as
 * full as it may be, a child taller than that alone in its own. A child that
 * `keepsWithNext` (a heading) never ends a column it shares.
 */
function fillColumns(sizes: readonly Size[], maxHeight: number, gap: number, keepsWithNext: readonly boolean[]): number[][] {
  const columns: number[][] = [[]];
  let used = 0;
  sizes.forEach((s, i) => {
    const column = columns[columns.length - 1]!;
    const taller = column.length === 0 ? s.height : used + gap + s.height;
    if (column.length > 0 && taller > maxHeight + 1e-9) {
      const next: number[] = [];
      // A heading goes over with what it heads.
      while (column.length > 1 && keepsWithNext[column[column.length - 1]!]) next.unshift(column.pop()!);
      next.push(i);
      columns.push(next);
      used = next.reduce((sum, k, n) => sum + sizes[k]!.height + (n > 0 ? gap : 0), 0);
    } else {
      column.push(i);
      used = taller;
    }
  });
  return columns;
}

/**
 * Children one under another that, taller than `maxHeight`, carry on in a
 * column beside, as a page of a newspaper does, rather than running past what
 * can be read without moving the head (the headset decides, never the
 * agent). The columns are as few as fit and as short as can be; each is
 * `stack(..., 'column')` of its children, top-aligned with the others. Within
 * `maxHeight` (or with none) it is exactly `stack(sizes, 'column')`.
 */
export function flowColumns(
  sizes: readonly Size[],
  maxHeight: number | null,
  gap = LAYOUT_GAP,
  align: Align = 'center',
  keepsWithNext: readonly boolean[] = [],
  columnGap = COLUMN_GAP,
): Laid {
  const whole = stack(sizes, 'column', gap, align);
  if (maxHeight === null || whole.height <= maxHeight + 1e-9 || sizes.length < 2) return whole;
  const count = fillColumns(sizes, maxHeight, gap, keepsWithNext).length;
  if (count < 2) return whole;
  // As short as can be: the lowest limit that still needs no more columns.
  let low = Math.max(...sizes.map((s) => s.height), whole.height / count) - 1e-6;
  let high = maxHeight;
  for (let n = 0; n < 32 && high - low > 1e-5; n++) {
    const mid = (low + high) / 2;
    if (fillColumns(sizes, mid, gap, keepsWithNext).length <= count) high = mid;
    else low = mid;
  }
  const columns = fillColumns(sizes, high, gap, keepsWithNext);
  const laid = columns.map((column) => stack(column.map((i) => sizes[i]!), 'column', gap, align));
  const width = laid.reduce((sum, l) => sum + l.width, 0) + columnGap * (laid.length - 1);
  const height = Math.max(...laid.map((l) => l.height));
  const positions: Array<{ x: number; y: number }> = new Array(sizes.length);
  let left = -width / 2;
  laid.forEach((l, n) => {
    const centre = left + l.width / 2;
    // Top-aligned: each column starts at the top.
    const shift = height / 2 - l.height / 2;
    columns[n]!.forEach((i, k) => {
      positions[i] = { x: centre + l.positions[k]!.x, y: shift + l.positions[k]!.y };
    });
    left += l.width + columnGap;
  });
  return { positions, width, height };
}

/**
 * Children along a row, starting a new line below whenever the next would
 * take the line past `maxWidth` (a child wider than that has a line to
 * itself). Each line is centred; `align` places children within their line
 * (top, middle or bottom). One line is exactly `stack(sizes, 'row')`.
 */
export function wrapRow(sizes: readonly Size[], maxWidth = ROW_MAX_WIDTH, gap = LAYOUT_GAP, align: Align = 'center'): Laid {
  if (sizes.length === 0) return { positions: [], width: 0, height: 0 };
  const lines: number[][] = [[]];
  let used = 0;
  sizes.forEach((s, i) => {
    const line = lines[lines.length - 1]!;
    const wider = line.length === 0 ? s.width : used + gap + s.width;
    if (line.length > 0 && wider > maxWidth + 1e-9) {
      lines.push([i]);
      used = s.width;
    } else {
      line.push(i);
      used = wider;
    }
  });
  if (lines.length === 1) return stack(sizes, 'row', gap, align);
  const laidLines = lines.map((line) => stack(line.map((i) => sizes[i]!), 'row', gap, align));
  const width = Math.max(...laidLines.map((l) => l.width));
  const height = laidLines.reduce((sum, l) => sum + l.height, 0) + gap * (laidLines.length - 1);
  const positions: Array<{ x: number; y: number }> = new Array(sizes.length);
  let top = height / 2;
  laidLines.forEach((laid, n) => {
    const middle = top - laid.height / 2;
    lines[n]!.forEach((i, k) => {
      positions[i] = { x: laid.positions[k]!.x, y: middle + laid.positions[k]!.y };
    });
    top -= laid.height + gap;
  });
  return { positions, width, height };
}

/** How many columns a gallery gets: close to square, but never wider than `maxWidth`. */
export function galleryColumns(count: number, cellWidth: number, gap = LAYOUT_GAP, maxWidth = GALLERY_MAX_WIDTH): number {
  if (count <= 0) return 1;
  const fit = Math.max(1, Math.floor((maxWidth + gap) / (cellWidth + gap)));
  return Math.max(1, Math.min(count, Math.ceil(Math.sqrt(count)), fit));
}

/** Children in equal cells, row by row, `columns` across. */
export function grid(sizes: readonly Size[], columns: number, gap = LAYOUT_GAP): Laid {
  const n = sizes.length;
  if (n === 0) return { positions: [], width: 0, height: 0 };
  const cols = Math.max(1, Math.min(columns, n));
  const rows = Math.ceil(n / cols);
  const cellW = Math.max(...sizes.map((s) => s.width)) + gap;
  const cellH = Math.max(...sizes.map((s) => s.height)) + gap;
  return {
    positions: sizes.map((_, i) => ({
      x: ((i % cols) - (cols - 1) / 2) * cellW,
      y: ((rows - 1) / 2 - Math.floor(i / cols)) * cellH,
    })),
    width: cols * cellW - gap,
    height: rows * cellH - gap,
  };
}
