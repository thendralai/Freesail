// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Shanmugam Sudalaimuthu
/**
 * @fileoverview A red heart that pops, rises and fades: something kept (a
 * surface taken into the chest, or saved by Freesail Pro's helm).
 */

import { ExtrudeGeometry, Mesh, MeshStandardMaterial, Shape, type Object3D, type Vector3 } from '@iwsdk/core';
import { registerTicker } from './ticker.js';

/** The heart a helm turns into when brought together, and how long it shows, seconds. */
export const HEART_RED = 0xe0245e;
const HEART_TIME = 0.9;

/** A heart, about `size` wide, centred, in the XY plane. */
function heartShape(size: number): Shape {
  const k = size / 2;
  const s = new Shape();
  s.moveTo(0, -0.9 * k);
  s.bezierCurveTo(-0.15 * k, -0.7 * k, -1 * k, -0.25 * k, -1 * k, 0.25 * k);
  s.bezierCurveTo(-1 * k, 0.75 * k, -0.4 * k, 1 * k, 0, 0.55 * k);
  s.bezierCurveTo(0.4 * k, 1 * k, 1 * k, 0.75 * k, 1 * k, 0.25 * k);
  s.bezierCurveTo(1 * k, -0.25 * k, 0.15 * k, -0.7 * k, 0, -0.9 * k);
  return s;
}

/**
 * A red heart that pops at `at` (world, in `scene`), facing `facing` (yaw),
 * `size` across, then rises and fades: something kept (the helm brought
 * together, a surface taken into the chest).
 */
export function popHeart(scene: Object3D, at: Vector3, facing: number, size: number): void {
  const centre = at.clone();
  const geometry = new ExtrudeGeometry(heartShape(size), { depth: size * 0.12, bevelEnabled: false, curveSegments: 16 });
  geometry.translate(0, 0, -size * 0.06);
  const material = new MeshStandardMaterial({ color: HEART_RED, emissive: HEART_RED, emissiveIntensity: 0.5, roughness: 0.4, transparent: true });
  const heart = new Mesh(geometry, material);
  heart.position.copy(centre);
  // Facing the user, upright.
  heart.rotation.set(0, facing, 0);
  scene.add(heart);
  let t = 0;
  const stop = registerTicker(({ dt }) => {
    t += dt;
    // A pop (bigger, then settling), then it rises and fades.
    const pop = t < 0.18 ? 0.4 + (t / 0.18) * 0.8 : t < 0.3 ? 1.2 - ((t - 0.18) / 0.12) * 0.2 : 1;
    heart.scale.setScalar(pop);
    const after = Math.max(0, t - 0.3);
    heart.position.set(centre.x, centre.y + after * 0.12, centre.z);
    material.opacity = t < 0.3 ? 1 : Math.max(0, 1 - after / (HEART_TIME - 0.3));
    if (t < HEART_TIME) return;
    stop();
    heart.removeFromParent();
    geometry.dispose();
    material.dispose();
  });
}
