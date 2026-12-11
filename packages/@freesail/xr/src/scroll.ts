// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Scrolling a list: how much shows, and where it stops
 *
 * A list (the standard catalog's `List`) shows its children one after
 * another and scrolls when they do not fit. The headset decides how long it
 * may be, never the agent (rule 1). Only whole items show: one that is partly
 * outside is hidden, and a scroll that is let go settles with an item at the
 * start, so nothing is ever cut in half.
 *
 * Lengths are metres along the list (down a vertical list, along a
 * horizontal one), as seen from the reference distance. The offset is how far
 * the content has scrolled: 0 shows the first items.
 */

import { dot, length, normalize, sub, type Vec3 } from './math.js';

/** The longest a vertical list is before it scrolls, metres at the reference distance (about 18 degrees at 1 m: read without moving the head). */
export const LIST_MAX_HEIGHT = 0.32;

/** Room kept at each end of a list that scrolls, for the hint that there is more, metres. */
export const LIST_HINT_ROOM = 0.014;

/**
 * How long a list is, and how much of it shows items. One whose content fits
 * is as long as its content. One that scrolls is `longest` long (the most
 * the headset allows), with room at each end for its hints, but never too
 * short to show its longest item whole.
 */
export function listLength(content: number, longest: number, itemLengths: readonly number[]): { length: number; viewport: number; scrolls: boolean } {
  if (content <= longest + 1e-4) return { length: content, viewport: content, scrolls: false };
  const viewport = Math.max(longest - 2 * LIST_HINT_ROOM, ...itemLengths);
  if (content <= viewport + 1e-4) return { length: content, viewport: content, scrolls: false };
  return { length: viewport + 2 * LIST_HINT_ROOM, viewport, scrolls: true };
}

/** How far a list may scroll: 0 when everything fits. */
export function maxScroll(content: number, viewport: number): number {
  return Math.max(0, content - viewport);
}

/** Keep an offset within the content. */
export function clampScroll(offset: number, content: number, viewport: number): number {
  return Math.min(Math.max(0, offset), maxScroll(content, viewport));
}

/** Each item's extent along the list, from where the content starts. */
export interface ListItemSpan {
  start: number;
  length: number;
}

/**
 * Where a let-go scroll settles: the item start nearest `offset`, or the very
 * end (the last items shown whole). Never outside the content.
 */
export function snapScroll(offset: number, items: readonly ListItemSpan[], content: number, viewport: number): number {
  const max = maxScroll(content, viewport);
  const stops = [...items.map((i) => Math.min(i.start, max)), max];
  let best = 0;
  for (const stop of stops) if (Math.abs(stop - offset) < Math.abs(best - offset)) best = stop;
  return clampScroll(best, content, viewport);
}

/** Slack for rounding when deciding whether an item is wholly in view, metres. */
const IN_VIEW_SLACK = 0.002;

/** Whether each item is wholly in view (the others are hidden). */
export function itemsInView(items: readonly ListItemSpan[], offset: number, viewport: number): boolean[] {
  return items.map((i) => i.start >= offset - IN_VIEW_SLACK && i.start + i.length <= offset + viewport + IN_VIEW_SLACK);
}

/** Whether there is more to see before the first item shown, and after the last (for the edge hints). */
export function scrollHints(offset: number, content: number, viewport: number): { before: boolean; after: boolean } {
  return { before: offset > IN_VIEW_SLACK, after: offset < maxScroll(content, viewport) - IN_VIEW_SLACK };
}

/** Speed at which a let-go list settles on its stop, per second (about 0.15 s). */
const SETTLE_RATE = 20;

/** One frame of settling from `offset` towards `target`. */
export function settleScroll(offset: number, target: number, dt: number): number {
  const next = offset + (target - offset) * Math.min(1, dt * SETTLE_RATE);
  return Math.abs(target - next) < 1e-4 ? target : next;
}

/**
 * A page on or back, as a thumb swipe forward or back moves it: on, the
 * first item not wholly shown comes to the start; back, as many items as fit
 * before the first shown. Always settles on an item's start (or the very
 * end), never outside the content.
 */
export function pageScroll(offset: number, items: readonly ListItemSpan[], content: number, viewport: number, direction: 1 | -1): number {
  const max = maxScroll(content, viewport);
  if (direction > 0) {
    const next = items.find((i) => i.start + i.length > offset + viewport + IN_VIEW_SLACK && i.start > offset + IN_VIEW_SLACK);
    return clampScroll(next ? Math.min(next.start, max) : max, content, viewport);
  }
  const back = items.find((i) => i.start >= offset - viewport - IN_VIEW_SLACK && i.start < offset - IN_VIEW_SLACK);
  return clampScroll(back ? back.start : 0, content, viewport);
}

/** How far from the line of sight a list may be and still be the one a thumb swipe scrolls, degrees (to its nearest edge). */
export const SWIPE_SIGHT_DEG = 20;

/** Something a thumb swipe could scroll, as seen: its middle (world) and how far its edges reach from it, metres. */
export interface InSight {
  centre: Vec3;
  radius: number;
}

/**
 * Which of `targets` the user is looking at, for a thumb swipe (which is
 * acted on only while the hand's ray points at nothing, so where they look
 * picks it): the one nearest the line of sight, measured to its nearest
 * edge, within SWIPE_SIGHT_DEG; -1 when none is.
 */
export function inSight(eye: Vec3, forward: Vec3, targets: readonly InSight[], maxDeg = SWIPE_SIGHT_DEG): number {
  const ahead = normalize(forward);
  let best = -1;
  let bestAngle = Infinity;
  targets.forEach((t, i) => {
    const to = sub(t.centre, eye);
    const d = length(to);
    if (d < 1e-6) return;
    const cos = Math.min(1, Math.max(-1, dot(ahead, to) / d));
    if (cos <= 0) return; // behind
    const angle = Math.max(0, Math.acos(cos) - Math.atan(t.radius / d)) * (180 / Math.PI);
    if (angle <= maxDeg && angle < bestAngle) {
      best = i;
      bestAngle = angle;
    }
  });
  return best;
}
