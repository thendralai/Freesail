// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Dials: a knob you turn for an amount
 *
 * A dial's pointer sweeps from lower left (its minimum) clockwise over the
 * top to lower right (its maximum), and clicks at each step. Angles are
 * measured from straight up, clockwise positive, in the dial's own frame
 * (x right, y up the face, z out of it towards the user).
 *
 * It turns by where the hand is, never how the wrist rolls (Meta: wrist roll
 * is what hand tracking measures least well):
 * - **around the centre**, for a hand that takes hold out at the rim: the
 *   pointer turns by as much as the hand has gone round since the grab;
 * - **sideways**, for one that takes hold near the middle (a pinch from
 *   afar, whose point sweeps across the face with the ray): right turns it
 *   up, left down.
 * Either way, turning back moves it back at once, even after it reached an end.
 */

/** The whole sweep, minimum to maximum, radians. */
export const DIAL_SWEEP = (270 * Math.PI) / 180;

/** A grab this far out (a fraction of the dial's radius) or more turns it around the centre. */
export const DIAL_RIM_GRAB = 0.5;

/** A hand closer to the centre than this (metres) has no clear direction: its moves are skipped. */
export const DIAL_CENTRE_DEAD = 0.006;

/** Sideways drag across the face for the whole sweep, metres. */
export const DIAL_DRAG_SWEEP = 0.24;

/**
 * The most steps a dial is given: a finer step is coarsened. Hands are not
 * precise (Meta: avoid sustained precision with hands), so about 7° a step.
 */
export const DIAL_MAX_STEPS = 40;

/** What a dial can be set to. */
export interface DialRange {
  min: number;
  max: number;
  step: number;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A usable range from what the agent sent: 0 to 10 in steps of 1 by
 * default; a maximum not above the minimum is one step above it; a step
 * that is missing or not positive is a round one giving about ten steps; one
 * too fine for the span is coarsened to a round step giving at most
 * `DIAL_MAX_STEPS`.
 */
export function dialRange(min?: unknown, max?: unknown, step?: unknown): DialRange {
  const lo = finite(min) ? min : 0;
  const given = finite(step) && step > 0 ? step : null;
  const hasMax = finite(max) && max > lo;
  let s = given ?? (hasMax ? niceStep(max - lo) : 1);
  const hi = hasMax ? max : lo + (finite(max) ? s : 10 * s);
  if ((hi - lo) / s > DIAL_MAX_STEPS + 1e-9) s = roundStepAtLeast((hi - lo) / DIAL_MAX_STEPS);
  return { min: lo, max: hi, step: s };
}

/** The smallest round step (1, 2, 2.5 or 5 times a power of ten) at least `least`. */
function roundStepAtLeast(least: number): number {
  const p = 10 ** Math.floor(Math.log10(least));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= least - 1e-12) ?? least;
}

/** A round step giving about ten steps over `span`. */
function niceStep(span: number): number {
  const raw = span / 10;
  const p = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 5, 10].map((m) => m * p).find((m) => m >= raw) ?? raw);
}

/** How many steps the dial has from one end to the other. */
export function dialSteps(range: DialRange): number {
  return Math.max(1, Math.round((range.max - range.min) / range.step));
}

/** Decimal places that show a step exactly (0.25 → 2). */
function decimals(step: number): number {
  for (let d = 0; d <= 6; d++) if (Math.abs(Math.round(step * 10 ** d) - step * 10 ** d) < 1e-6) return d;
  return 6;
}

/** The nearest value the dial can show: within its ends, on a step from its minimum. */
export function snapDialValue(value: unknown, range: DialRange): number {
  const v = finite(value) ? value : range.min;
  const k = Math.round((Math.min(range.max, Math.max(range.min, v)) - range.min) / range.step);
  const snapped = Math.min(range.max, range.min + Math.min(dialSteps(range), Math.max(0, k)) * range.step);
  return Number(snapped.toFixed(decimals(range.step)));
}

/** Where the pointer is for a value, radians from straight up (clockwise positive). */
export function dialAngle(value: unknown, range: DialRange): number {
  const t = (snapDialValue(value, range) - range.min) / (range.max - range.min);
  return -DIAL_SWEEP / 2 + t * DIAL_SWEEP;
}

/** The value at a pointer angle, snapped to a step. */
export function dialValueAt(angle: number, range: DialRange): number {
  const t = (clampAngle(angle) + DIAL_SWEEP / 2) / DIAL_SWEEP;
  return snapDialValue(range.min + t * (range.max - range.min), range);
}

/** A value as the dial shows it, to the step's decimal places ("2.5", "4"). */
export function formatDialValue(value: number, range: DialRange): string {
  return value.toFixed(decimals(range.step));
}

const clampAngle = (a: number) => Math.max(-DIAL_SWEEP / 2, Math.min(DIAL_SWEEP / 2, a));

/** The shortest turn from angle a to angle b, radians (-π, π]. */
function turnBetween(a: number, b: number): number {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d <= -Math.PI) d += 2 * Math.PI;
  return d;
}

/** The hand's bearing around the centre, clockwise from up, for a hand at (x, y) on the face. */
function around(x: number, y: number): number {
  return Math.atan2(x, y);
}

/** One turn, from the grab to the release. */
export class DialTurn {
  /** How the hand turns it, decided where it took hold. */
  readonly mode: 'around' | 'sideways';
  private _angle: number;
  private last: { x: number; y: number };

  /**
   * A turn of a pointer at `angle`, by a hand at (x, y) on the face of a
   * dial `radius` metres across from its centre to its rim.
   */
  constructor(angle: number, x: number, y: number, radius: number) {
    this._angle = clampAngle(angle);
    this.last = { x, y };
    this.mode = Math.hypot(x, y) >= radius * DIAL_RIM_GRAB ? 'around' : 'sideways';
  }

  /** Where the pointer is now (not yet snapped to a step). */
  get angle(): number {
    return this._angle;
  }

  /** The hand moved to (x, y): the pointer turns with it. Returns the new angle. */
  move(x: number, y: number): number {
    if (this.mode === 'around') {
      // Near the centre the bearing jumps about: wait until the hand is out again.
      if (Math.hypot(x, y) < DIAL_CENTRE_DEAD) return this._angle;
      this._angle = clampAngle(this._angle + turnBetween(around(this.last.x, this.last.y), around(x, y)));
    } else {
      this._angle = clampAngle(this._angle + ((x - this.last.x) / DIAL_DRAG_SWEEP) * DIAL_SWEEP);
    }
    this.last = { x, y };
    return this._angle;
  }
}

/** One frame of a pointer easing to `target` (let go, or set by the agent), so a change is seen. */
export function stepDial(angle: number, target: number, dt: number): number {
  return angle + (target - angle) * Math.min(1, dt * 14);
}

/**
 * How long before letting go a change is the hand leaving, not a choice,
 * seconds: a finger lifting off a knob still moves across it.
 */
export const DIAL_RELEASE_SETTLE = 0.15;

/**
 * The value a dial keeps when let go at `releasedAt`: the one it showed a
 * moment before (`DIAL_RELEASE_SETTLE`), so the hand leaving does not turn
 * it. `steps` are the values it took while held, with when (same clock).
 */
export function settledDialValue(steps: ReadonlyArray<{ at: number; value: number }>, releasedAt: number, grabbedValue: number): number {
  let value = grabbedValue;
  for (const s of steps) if (s.at <= releasedAt - DIAL_RELEASE_SETTLE) value = s.value;
  return value;
}
