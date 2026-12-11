// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Levers: a switch you pull
 *
 * A lever's handle leans up (off) or down (on) from where it is hinged, and
 * stays where it was left. Angles are measured from the surface's normal, up
 * positive, in the lever's own frame (y up the surface, z out of it).
 *
 * The handle follows where the hand is, never how the wrist turns: while
 * held, it turns by as much as the hand has moved around the hinge since the
 * grab, a hand closer in than the handle's tip turning it as if at the tip
 * (near the hinge a small move would swing it a long way). Let go past
 * halfway and it clicks over; short of halfway it falls back. What the hand
 * does as it leaves (a finger lifting off still moves) is not a choice: the
 * handle is taken where it was a moment before. A press that never really
 * moves it flips it when it is a tap from afar (a pinch, or gaze and pinch);
 * within reach, a hand passing by or brushing it does nothing, and only a
 * pull flips it (decided 9 Nov 2026: it reacted to hands moving around it).
 */

/** How far the handle leans from upright at each end, radians. */
export const LEVER_THROW = (35 * Math.PI) / 180;

/** How far a press must turn the handle to count as a pull rather than a tap, radians. */
export const LEVER_PULL_MIN = (6 * Math.PI) / 180;

/** How long before letting go a move is the hand leaving, not a choice, seconds (as for a dial). */
export const LEVER_RELEASE_SETTLE = 0.15;

const clamp = (a: number) => Math.max(-LEVER_THROW, Math.min(LEVER_THROW, a));

/** The handle's angle at rest: down for on, up for off. */
export function leverRest(on: boolean): number {
  return on ? -LEVER_THROW : LEVER_THROW;
}

/**
 * The hand's angle around the hinge, for a hand at (y, z) in the lever's
 * frame. A hand nearer the surface than `reach` (as far out as the handle's
 * tip stands) counts as out at the tip, and a hand behind the surface still
 * turns it the way it is moving.
 */
function around(y: number, z: number, reach: number): number {
  return Math.atan2(y, Math.max(z, reach, 1e-3));
}

export interface LeverSettleOptions {
  /** Whether a press that hardly moved it flips it: true for a tap from afar, false within reach. Default true. */
  tap?: boolean;
  /** When it was let go (the clock `move` was given): the handle is taken where it was `LEVER_RELEASE_SETTLE` before. */
  releasedAt?: number;
}

/** One pull, from the grab to the release. */
export class LeverPull {
  readonly from: number;
  private readonly handFrom: number;
  private readonly reach: number;
  private _angle: number;
  /** Where the handle was as the hand moved, and when (the caller's clock). */
  private readonly samples: Array<{ at: number; angle: number }> = [];

  /**
   * A pull of a handle at `angle`, by a hand at (y, z). `reach` is how far
   * out from the surface the handle's tip stands at its ends (0: any hand
   * turns it by its own angle around the hinge).
   */
  constructor(angle: number, y: number, z: number, reach = 0) {
    this.from = angle;
    this._angle = angle;
    this.reach = reach;
    this.handFrom = around(y, z, reach);
  }

  /** Where the handle is now, between its stops. */
  get angle(): number {
    return this._angle;
  }

  /** The hand moved to (y, z) at time `at` (seconds, any clock): the handle turns with it. Returns the new angle. */
  move(y: number, z: number, at = 0): number {
    this._angle = clamp(this.from + around(y, z, this.reach) - this.handFrom);
    this.samples.push({ at, angle: this._angle });
    return this._angle;
  }

  /**
   * Whether the lever is on once let go, given whether it was on at the grab.
   * Only a press that never really moved it is a tap, and it flips the lever
   * only when `tap` allows (from afar): one pulled partway and brought back
   * is a pull that fell short. With `releasedAt`, the last moment counts for
   * nothing: the handle is taken where it was just before.
   */
  settle(wasOn: boolean, options: LeverSettleOptions = {}): boolean {
    // A tap is a press that never really moved it, all through; where it ends is where it was just before letting go.
    const furthest = this.samples.reduce((m, s) => Math.max(m, Math.abs(s.angle - this.from)), 0);
    if (furthest < LEVER_PULL_MIN) return options.tap === false ? wasOn : !wasOn;
    const until = options.releasedAt === undefined ? Infinity : options.releasedAt - LEVER_RELEASE_SETTLE;
    let angle = this.from;
    for (const s of this.samples) {
      if (s.at > until) break;
      angle = s.angle;
    }
    return angle < 0;
  }
}

/** One frame of a handle easing to `target` once let go (or turned by the agent), so a change is seen. */
export function stepLever(angle: number, target: number, dt: number): number {
  return angle + (target - angle) * Math.min(1, dt * 14);
}
