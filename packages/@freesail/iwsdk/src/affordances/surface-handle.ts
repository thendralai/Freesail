// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The grab bar on a surface: carry the whole surface by hand
 *
 * Like a window's bar in Horizon OS: a slim bar below an upright surface (at
 * the near edge of one lying on a table). Pinch it by hand within reach, or
 * point and pinch from further away, and the helm appears in the hand (see
 * helm.ts). It brightens on hover and turns blue while pinched, so the user
 * can see what will move. Where it sits is decided in
 * @freesail/xr (`handlePosition`); this draws it.
 */

import { BoxGeometry, CapsuleGeometry, Mesh, MeshBasicMaterial } from '@iwsdk/core';
import type { HandleState } from '@freesail/xr';

export interface SurfaceHandle {
  readonly object: Mesh;
  setState(state: HandleState): void;
  dispose(): void;
}

const LOOK: Record<HandleState, { color: number; opacity: number }> = {
  idle: { color: 0xffffff, opacity: 0.5 },
  hover: { color: 0xffffff, opacity: 0.95 },
  held: { color: 0x3383e6, opacity: 1 },
};

/**
 * The bar's hit area, metres (before its scale): a little longer and much
 * thicker than the pill, but within the gaps round it (1.5 cm past each end,
 * 2 cm either side, where the bar is 2.2 cm from its surface), so a pinch
 * meant for the surface, or for a surface beside it, never lands on the bar.
 */
const BAR_HIT = { length: 0.15, thickness: 0.04 };

export function createSurfaceHandle(): SurfaceHandle {
  // A pill 12 cm long, 1.8 cm thick, lying along x.
  const geometry = new CapsuleGeometry(0.009, 0.11, 4, 12);
  geometry.rotateZ(Math.PI / 2);
  const material = new MeshBasicMaterial({ color: LOOK.idle.color, transparent: true, opacity: LOOK.idle.opacity, depthWrite: false });
  const object = new Mesh(geometry, material);
  object.name = 'freesail:surface-handle';
  // An unseen hit area round it, 15 by 4 cm: the pill alone is under 2 cm thick (about a degree at
  // arm's length), thinner than a hand ray's wobble.
  const hitGeometry = new BoxGeometry(BAR_HIT.length, BAR_HIT.thickness, BAR_HIT.thickness);
  const hitMaterial = new MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });
  const hit = new Mesh(hitGeometry, hitMaterial);
  hit.name = 'hit-area';
  object.add(hit);
  let current: HandleState = 'idle';
  return {
    object,
    setState(state) {
      if (state === current) return;
      current = state;
      material.color.setHex(LOOK[state].color);
      material.opacity = LOOK[state].opacity;
    },
    dispose() {
      geometry.dispose();
      material.dispose();
      hitGeometry.dispose();
      hitMaterial.dispose();
      object.removeFromParent();
    },
  };
}


