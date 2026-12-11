// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Progress bars: how far a number is towards its limit
 *
 * A progress bar only shows: a day's load against the hours free, tasks
 * done out of all of them. The headset works out how full it is and whether
 * it is over, so the bar is right the moment its data changes.
 */

/** What a progress bar shows for a value against its limit. */
export interface Progress {
  /** How full, 0 to 100 (a value over its limit is full). */
  percent: number;
  /** Over its limit: drawn in the warning colour. */
  over: boolean;
  /** The value and limit as words: "5 of 6", "2.5 of 8". */
  readout: string;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A number as a progress bar says it: whole, or with up to two decimals ("2.5", not "2.50"). */
export function formatProgressNumber(n: number): string {
  return String(Number(n.toFixed(2)));
}

/**
 * How full a bar is for `value` out of `max` (default 100). A missing value
 * is 0; a negative one is empty; a limit that is missing or not above 0 is
 * 100.
 */
export function progressOf(value: unknown, max?: unknown): Progress {
  const limit = finite(max) && max > 0 ? max : 100;
  const v = finite(value) ? value : 0;
  const percent = Math.max(0, Math.min(100, (v / limit) * 100));
  return { percent, over: v > limit, readout: `${formatProgressNumber(v)} of ${formatProgressNumber(limit)}` };
}
