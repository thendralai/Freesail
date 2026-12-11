// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A ring where the user picked something out
 *
 * Hands have no haptics: when a pinch at the room picks out a spot, a ring
 * appears there facing the user, then fades, so they see what was chosen.
 */

import { Mesh, MeshBasicMaterial, RingGeometry, type Object3D, type Vector3 } from '@iwsdk/core';

/** How long the ring stays, seconds. */
const LIFETIME = 1.8;

export class PointMarkers {
  private readonly markers: Array<{ mesh: Mesh<RingGeometry, MeshBasicMaterial>; age: number }> = [];

  constructor(private readonly parent: Object3D) {}

  /** Show a ring at `at`, facing `eye`. */
  show(at: { x: number; y: number; z: number }, eye: Vector3, distance: number): void {
    // About 2.5 degrees across wherever it is, so it is easy to see.
    const radius = Math.max(0.02, distance * 0.022);
    const mesh = new Mesh(
      new RingGeometry(radius * 0.7, radius, 32),
      new MeshBasicMaterial({ color: 0xffde38, transparent: true, opacity: 1, depthTest: false, depthWrite: false }),
    );
    mesh.renderOrder = 999;
    mesh.position.set(at.x, at.y, at.z);
    mesh.lookAt(eye);
    mesh.name = 'freesail:point-marker';
    this.parent.add(mesh);
    this.markers.push({ mesh, age: 0 });
  }

  /** Fade and remove. Call each frame. */
  tick(dt: number): void {
    for (let i = this.markers.length - 1; i >= 0; i--) {
      const m = this.markers[i]!;
      m.age += dt;
      const t = m.age / LIFETIME;
      m.mesh.material.opacity = Math.max(0, 1 - t * t);
      m.mesh.scale.setScalar(1 + t * 0.4);
      if (t >= 1) {
        m.mesh.removeFromParent();
        m.mesh.geometry.dispose();
        m.mesh.material.dispose();
        this.markers.splice(i, 1);
      }
    }
  }
}
