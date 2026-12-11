// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Whether anything of a surface is drawn
 *
 * A surface can have content that draws nothing: an empty list in a
 * transparent Slot is still a place to drop things, but there is nothing to
 * see. The host hides such a surface's grab bar (`SurfaceContent.drawn`).
 */

import type { Material, Object3D } from '@iwsdk/core';

/** Name of the outline a container shows while something that fits is carried: a hint, not content. */
export const DROP_OUTLINE_NAME = 'freesail:drop-outline';

function shows(material: Material | Material[] | undefined): boolean {
  if (!material) return false;
  return Array.isArray(material) ? material.some((m) => m.visible) : material.visible;
}

/**
 * Whether `root` draws anything: a visible mesh (or line, or points) with a
 * visible material, other than invisible hit areas and drop outlines.
 */
export function drawsSomething(root: Object3D): boolean {
  let drawn = false;
  root.traverseVisible((o) => {
    if (drawn || o.name === DROP_OUTLINE_NAME) return;
    const r = o as Object3D & { isMesh?: boolean; isLine?: boolean; isPoints?: boolean; material?: Material | Material[] };
    if ((r.isMesh || r.isLine || r.isPoints) && shows(r.material)) drawn = true;
  });
  return drawn;
}
