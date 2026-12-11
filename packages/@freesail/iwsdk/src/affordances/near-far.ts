// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail IWSDK — the ray keeps the pinch while the hand points
 *
 * IWSDK gives each hand a fingertip (touch) pointer, a palm (grab) pointer and
 * a ray, and always puts the near ones first: anything pokeable within 20 cm
 * of the fingertip, or grabbable within 7 cm of the palm, hides the ray and
 * takes the pinch, even while the ray is plainly on something else. Seated at
 * a table with controls in reach, the ray was hardly ever usable.
 *
 * This sets the near pointers' reach each frame from `nearRanges` in
 * @freesail/xr: short while the ray is on something out of reach, usual
 * otherwise. IWSDK has no setting for it, so it changes the ranges its
 * pointers read every frame (`hoverRadius` on the touch pointer, `radius` on
 * the grab pointer); guarded, so a future IWSDK change leaves its own ranges.
 */

import { createSystem } from '@iwsdk/core';
import { nearRanges, type Handedness } from '@freesail/xr';

/** Private IWSDK pointer fields read and set here. */
interface IwsdkPointer {
  options?: { hoverRadius?: number; radius?: number };
  getIntersection?(): { distance: number; object: { isVoidObject?: boolean } } | undefined;
}
export interface IwsdkNearFarPointers {
  getPointer?(kind: 'ray' | 'touch' | 'grab'): IwsdkPointer | undefined;
  getActiveKind?(): 'ray' | 'touch' | 'grab' | null;
}

/** Set one hand's near pointers' reach for this frame from where its ray is. */
export function applyNearRanges(pointers: IwsdkNearFarPointers | undefined): void {
  const touch = pointers?.getPointer?.('touch')?.options;
  const grab = pointers?.getPointer?.('grab')?.options;
  if (!pointers || !touch || !grab) return;
  const hit = pointers.getPointer?.('ray')?.getIntersection?.();
  const active = pointers.getActiveKind?.() ?? null;
  const ranges = nearRanges({
    rayHitDistance: hit && !hit.object.isVoidObject ? hit.distance : null,
    nearActive: active === 'touch' || active === 'grab' ? active : null,
  });
  touch.hoverRadius = ranges.touch;
  grab.radius = ranges.grab;
}

export class NearFarSystem extends createSystem({}) {
  override update(): void {
    const pointers = (this.world.input as unknown as { multiPointers?: Record<Handedness, IwsdkNearFarPointers> } | undefined)?.multiPointers;
    applyNearRanges(pointers?.left);
    applyNearRanges(pointers?.right);
  }
}
