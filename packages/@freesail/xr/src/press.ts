// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Presses: which ones count
 *
 * Presses that begin just as an XR session starts are ignored: the pinch or
 * trigger that pressed "Enter XR" (and the input sources settling) can
 * otherwise land on whatever the hands happen to point at. A renderer asks
 * the gate before acting on a press, and swallows that press's release too.
 */

/** How long after a session starts presses are ignored, ms. */
export const SESSION_SETTLE_MS = 1000;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class PressGate {
  private quietUntil = 0;

  /** Ignore presses that begin in the next `ms` milliseconds (0 ends the quiet period). */
  quiet(ms: number, at = now()): void {
    this.quietUntil = at + ms;
  }

  /** Whether a press beginning now counts. */
  accepts(at = now()): boolean {
    return at >= this.quietUntil;
  }
}

/** How far a physical push button's cap travels when pressed, metres. */
export const BUTTON_TRAVEL = 0.012;

/**
 * One frame of a push button's cap, as a fraction of its travel (0 up, 1
 * down): down quickly while pressed (it gives under the finger), back up a
 * little slower when let go (a spring), so a press is seen as well as heard.
 */
export function stepButtonTravel(depth: number, pressed: boolean, dt: number): number {
  const target = pressed ? 1 : 0;
  const rate = pressed ? 30 : 12;
  return depth + (target - depth) * Math.min(1, dt * rate);
}
