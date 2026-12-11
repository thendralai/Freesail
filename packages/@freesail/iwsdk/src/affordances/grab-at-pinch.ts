// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * The hand's grab where it pinches (22 Nov 2026). IWSDK's near grab is a
 * sphere (7 cm) round the hand's grip, in the palm: pinching a marble with
 * the fingertips left the palm too far back to take it, while the piece,
 * with a hand that near, took no ray either, and the ray went on to what was
 * behind (a surface's grab bar). Here each tracked hand's grab sphere is moved,
 * every frame, to the point between its thumb and index tips, turned as the
 * grip is; a controller (no hand) keeps the grip.
 */

import { Object3D, Vector3, type World } from '@iwsdk/core';
import { rayOffNearPieces, type Vec3 } from '@freesail/xr';
import { pinchingHands } from './pinching-hands.js';
import { pickablePositions } from './tokens.js';

type Hand = 'left' | 'right';

/** IWSDK's private grab pointer, as far as it is read here: its sphere's space. */
interface GrabIntersector {
  space?: { current: Object3D | null | undefined };
}

export class GrabAtPinch {
  private readonly spaces: Partial<Record<Hand, Object3D>> = {};

  /** `enabled`: the user's choice (the grabAtFingertips preference); off, the grip, as IWSDK has it. */
  constructor(private readonly world: World, private readonly enabled: () => boolean = () => true) {}

  /** Move each hand's grab sphere to where it pinches (call every frame). */
  update(): void {
    const pointers = (this.world.input as unknown as { multiPointers?: Record<string, { grab?: { pointer?: { intersector?: GrabIntersector } } }> } | undefined)?.multiPointers;
    const grips = (this.world.player as unknown as { gripSpaces?: Record<string, Object3D> } | undefined)?.gripSpaces;
    const hands = pinchingHands(this.world);
    for (const hand of ['left', 'right'] as const) {
      const space = pointers?.[hand]?.grab?.pointer?.intersector?.space;
      const grip = grips?.[hand];
      if (!space || !grip) continue;
      const tips = grip.parent && this.enabled() ? hands.tips(hand) : null;
      const ours = this.spaces[hand];
      if (!tips) {
        // A controller, a hand lost, or the user's choice: the grip, as IWSDK has it.
        if (ours && space.current === ours) space.current = grip;
        continue;
      }
      const at = ours ?? (this.spaces[hand] = new Object3D());
      // Beside the grip (in the player's space, where the tips are read), turned as it is.
      if (at.parent !== grip.parent) grip.parent!.add(at);
      at.position.set(tips.x, tips.y, tips.z);
      at.quaternion.copy(grip.quaternion);
      at.updateMatrix();
      space.current = at;
    }
  }
}

/** IWSDK's private multi-pointer, as far as it is switched here. */
interface SwitchablePointers {
  toggleSubPointer?(kind: string, enabled: boolean): boolean;
  getSubPointerState?(kind: string): { registered: boolean } | undefined;
}

/**
 * A hand near a piece to pick up has no ray (22 Nov 2026: a hand at a
 * marble, its ray ran on past the buckets): within 12 cm of one (see
 * rayOffNearPieces), the hand's ray is switched off, and back on past 15 cm. Only rays it switched off itself are
 * switched back on, and nothing changes while a helm is up (the helm has
 * the pointers then).
 */
export class RayOffNearPieces {
  private readonly off: Record<Hand, boolean> = { left: false, right: false };
  private readonly at = new Vector3();

  constructor(private readonly world: World, private readonly pieces: () => Vec3[] = pickablePositions) {}

  update(): void {
    const hands = pinchingHands(this.world);
    if (hands.helmUp) return;
    const pointers = (this.world.input as unknown as { multiPointers?: Record<string, SwitchablePointers> } | undefined)?.multiPointers;
    const grips = (this.world.player as unknown as { gripSpaces?: Record<string, Object3D> } | undefined)?.gripSpaces;
    let pieces: Vec3[] | null = null;
    for (const hand of ['left', 'right'] as const) {
      const mp = pointers?.[hand];
      if (!mp?.toggleSubPointer) continue;
      const tips = hands.tips(hand);
      const space = grips?.[hand]?.parent;
      let nearest: number | null = null;
      if (tips && space) {
        // The tips are in the player's space; the pieces in the world's.
        space.updateWorldMatrix(true, false);
        const p = space.localToWorld(this.at.set(tips.x, tips.y, tips.z));
        pieces ??= this.pieces();
        for (const q of pieces) {
          const d = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
          if (nearest === null || d < nearest) nearest = d;
        }
      }
      const off = rayOffNearPieces(this.off[hand], nearest);
      if (off === this.off[hand]) continue;
      if (off) {
        // Only a ray that is on now is switched off (and so, later, on again).
        if (!(mp.getSubPointerState?.('ray')?.registered ?? false)) continue;
        mp.toggleSubPointer('ray', false);
      } else {
        mp.toggleSubPointer('ray', true);
      }
      this.off[hand] = off;
    }
  }
}
