// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Fitting a catalog's 3D models to the parts they draw
 *
 * A catalog may draw some of its parts with 3D models (a real wooden tray
 * for a `Slot`, a glass marble for a `Piece`) instead of built shapes. The
 * models are the catalog's own: loaded on the headset, never named by the
 * agent, which sees only the catalog's JSON. The headset decides the size,
 * as for everything else (rule 1): a model is fitted to the part's size,
 * whatever size it was made at.
 *
 * Boxes and sizes here are in the part's own frame, metres: x right, y up
 * the surface, z out of it (a tray's rim rises along z).
 */

import type { Vec3 } from './math.js';

/**
 * How a model fills its part:
 * - `stretch`: across the part's area (a tray as big as what it holds), its
 *   depth scaled with the smaller of the two so the rim keeps its look;
 * - `contain`: as big as fits, keeping its proportions (a bucket, a ball).
 */
export type ModelFit = 'stretch' | 'contain';

/**
 * Where it sits along z: `centre` on the part's origin (a piece), or `base`
 * with its bottom just under the surface, its inside floor at the part's
 * plane, where what it holds is laid (a tray, a bucket).
 */
export type ModelRest = 'centre' | 'base';

export interface ModelBox {
  min: Vec3;
  max: Vec3;
}

export interface ModelPlacement {
  scale: Vec3;
  /** Where the model's origin goes, after scaling. */
  offset: Vec3;
}

/**
 * Scale and offset that fit a model's box to a part's size. `floor` is how
 * far up the model its inside floor is, as a fraction of its depth (for
 * `base`): a tray's floor is a little above its bottom.
 */
export function fitModel(box: ModelBox, size: Vec3, fit: ModelFit, rest: ModelRest, floor = 0): ModelPlacement {
  const extent = { x: box.max.x - box.min.x, y: box.max.y - box.min.y, z: box.max.z - box.min.z };
  const ratio = (target: number, own: number) => (own > 1e-9 && target > 0 ? target / own : Infinity);
  const rx = ratio(size.x, extent.x);
  const ry = ratio(size.y, extent.y);
  const rz = ratio(size.z, extent.z);
  let scale: Vec3;
  if (fit === 'stretch') {
    const sx = Number.isFinite(rx) ? rx : 1;
    const sy = Number.isFinite(ry) ? ry : 1;
    scale = { x: sx, y: sy, z: Math.min(sx, sy) };
  } else {
    const s = Math.min(rx, ry, rz);
    const u = Number.isFinite(s) ? s : 1;
    scale = { x: u, y: u, z: u };
  }
  const centre = (lo: number, hi: number, s: number) => -((lo + hi) / 2) * s;
  const z = rest === 'centre'
    ? centre(box.min.z, box.max.z, scale.z)
    : -box.min.z * scale.z - floor * extent.z * scale.z;
  return { scale, offset: { x: centre(box.min.x, box.max.x, scale.x), y: centre(box.min.y, box.max.y, scale.y), z } };
}
