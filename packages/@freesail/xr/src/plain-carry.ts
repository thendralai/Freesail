// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A plain carry: the simplest SurfaceHandler
 *
 * Pinching a surface's grab bar and moving the hand carries it: its bar moves
 * as the hand does, by as much more as it is further off than the hand (so a
 * small move sweeps a far surface a long way, and taken by ray from afar it
 * never jumps to the hand). Let go, it stays where it is, settling onto a
 * table or wall within reach, or into the chest when let go over it. It
 * keeps the way it stands or lies; nothing spins, tilts, is thrown, saved or
 * broken. The host's moves keep the comfort rules.
 */

import { distance, type Vec3 } from './math.js';
import type { HandlerShowing, HeldSurface, SurfaceHandler, SurfaceMoves } from './surface-handler.js';

/** How far the hand moves, pinching the bar, before the surface is carried, metres: a pinch alone never moves it. */
export const CARRY_START = 0.035;

interface CarryGrip {
  /** Where the hand and the bar were when the bar was pinched. */
  hand: Vec3;
  bar: Vec3;
  /** How much further the bar moves than the hand: how much further off it was. */
  gain: number;
  /** The hand has moved past CARRY_START: carried. */
  moving: boolean;
}

/** A surface follows the hand pinching its grab bar, and stays where it is let go. */
export class PlainCarry implements SurfaceHandler {
  readonly hidesBar = false;
  private readonly grips = new WeakMap<HeldSurface, CarryGrip>();

  showing(surface: HeldSurface): HandlerShowing {
    return this.grips.has(surface) ? 'held' : null;
  }

  frame(surface: HeldSurface, moves: SurfaceMoves): boolean {
    const hand = surface.handle.heldAt();
    let grip = this.grips.get(surface);
    if (hand && surface.pose) {
      if (!grip) {
        const head = moves.viewer.head;
        const bar = { ...surface.barAt };
        grip = { hand: { ...hand }, bar, gain: Math.max(1, distance(bar, head) / Math.max(0.15, distance(hand, head))), moving: false };
        this.grips.set(surface, grip);
      }
      surface.handle.setState('held');
      if (!grip.moving && distance(hand, grip.hand) < CARRY_START) return surface.carrying;
      grip.moving = true;
      const g = grip.gain;
      moves.carryBarTo(surface, { x: grip.bar.x + (hand.x - grip.hand.x) * g, y: grip.bar.y + (hand.y - grip.hand.y) * g, z: grip.bar.z + (hand.z - grip.hand.z) * g });
      return true;
    }
    if (!grip) return false;
    this.grips.delete(surface);
    return moves.letGo(surface);
  }
}
