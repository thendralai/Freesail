// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail IWSDK — a clear pointer ray for hands
 *
 * IWSDK's built-in ray only shows a short stub near the hand, and only while
 * it hits something, so users cannot tell what they are pointing at. This
 * draws a visible beam from each hand (or controller) to exactly the point
 * IWSDK's ray pointer is hitting — the same intersection a pinch would
 * select — brightening over something interactive and turning blue while
 * pinched. With nothing under it, a short dim beam still shows the direction.
 *
 * It hides while that hand is poking or grabbing up close. How the beam
 * looks is decided by `rayVisual` in @freesail/xr; this reads IWSDK's input
 * and draws it.
 */

import { Color, CylinderGeometry, Mesh, ShaderMaterial, createSystem } from '@iwsdk/core';
import { rayVisual, type Handedness, type RayVisual } from '@freesail/xr';

const COLORS: Record<RayVisual['color'], Color> = {
  idle: new Color(0xffffff),
  hover: new Color(0xffffff),
  pressed: new Color(0x3383e6),
};

const vertexShader = `
  varying float vAlong;
  void main() {
    vAlong = -position.z; // 0 at the hand, 1 at the hit point
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const fragmentShader = `
  uniform vec3 color;
  uniform float opacity;
  varying float vAlong;
  void main() {
    // Fade in just past the hand so the beam does not cover the fingers.
    float alpha = smoothstep(0.0, 0.08, vAlong) * opacity;
    gl_FragColor = vec4(color, alpha);
  }
`;

/** A unit-length beam along local -Z, tapering from the hand. */
function makeBeam(): Mesh<CylinderGeometry, ShaderMaterial> {
  const geometry = new CylinderGeometry(0.0012, 0.0025, 1, 8, 1, true).translate(0, 0.5, 0).rotateX(-Math.PI / 2);
  const material = new ShaderMaterial({
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    uniforms: { color: { value: new Color(0xffffff) }, opacity: { value: 0 } },
  });
  const beam = new Mesh(geometry, material);
  beam.name = 'freesail:pointer-ray';
  beam.renderOrder = 10;
  beam.visible = false;
  beam.frustumCulled = false;
  return beam;
}

/** Private IWSDK fields read here; guarded so a future IWSDK change degrades to no ray. */
interface IwsdkRayPointer {
  pointer: {
    getEnabled(): boolean;
    /** The live hit, the same one a pinch selects. */
    getIntersection(): { distance: number; object: { isVoidObject?: boolean } } | undefined;
  };
  /** IWSDK's own fixed 1 m ray mesh, drawn by its multi-pointer. */
  ray?: { material?: { visible: boolean } };
}
interface IwsdkMultiPointer {
  ray?: IwsdkRayPointer;
  getPolicyForRay?(): { forceHideRay: boolean };
  getActiveKind?(): 'ray' | 'grab' | 'touch' | null;
}

export class PointerRaySystem extends createSystem({}) {
  private readonly beams: Partial<Record<Handedness, Mesh<CylinderGeometry, ShaderMaterial>>> = {};
  private readonly pressed: Record<Handedness, boolean> = { left: false, right: false };
  private session: XRSession | undefined;
  private readonly onSelectStart = (e: XRInputSourceEvent) => this.setPressed(e.inputSource.handedness, true);
  private readonly onSelectEnd = (e: XRInputSourceEvent) => this.setPressed(e.inputSource.handedness, false);

  private setPressed(handedness: XRHandedness, value: boolean): void {
    if (handedness === 'left' || handedness === 'right') this.pressed[handedness] = value;
  }

  /** Track pinches from the XR session (hands and controllers alike). */
  private watchSession(): void {
    const session = this.world.session;
    if (session === this.session) return;
    this.session?.removeEventListener('selectstart', this.onSelectStart);
    this.session?.removeEventListener('selectend', this.onSelectEnd);
    this.session = session;
    this.pressed.left = this.pressed.right = false;
    session?.addEventListener('selectstart', this.onSelectStart);
    session?.addEventListener('selectend', this.onSelectEnd);
  }

  private beamFor(handedness: Handedness): Mesh<CylinderGeometry, ShaderMaterial> | undefined {
    const existing = this.beams[handedness];
    if (existing) return existing;
    const raySpace = this.world.player?.raySpaces?.[handedness];
    if (!raySpace) return undefined;
    const beam = makeBeam();
    raySpace.add(beam);
    this.beams[handedness] = beam;
    return beam;
  }

  override update(delta: number): void {
    this.watchSession();
    const session = this.world.session;
    const pointers = (this.world.input as unknown as { multiPointers?: Record<Handedness, IwsdkMultiPointer> } | undefined)?.multiPointers;
    for (const handedness of ['left', 'right'] as const) {
      const beam = this.beamFor(handedness);
      if (!beam) continue;
      const mp = pointers?.[handedness];
      const ray = mp?.ray;
      // Hide IWSDK's fixed-length ray (it overshoots near targets); keep its hit testing.
      // IWSDK toggles the mesh's visibility every frame but never the material's.
      if (ray?.ray?.material && ray.ray.material.visible) ray.ray.material.visible = false;
      const hit = ray?.pointer.getIntersection();
      const tracked = !!session && Array.from(session.inputSources).some((s) => s.handedness === handedness && s.targetRayMode === 'tracked-pointer');
      const nearKind = mp?.getActiveKind?.();
      const visual = rayVisual({
        active: tracked && !!ray?.pointer.getEnabled(),
        suppressed: (mp?.getPolicyForRay?.().forceHideRay ?? false) || nearKind === 'grab' || nearKind === 'touch',
        hitDistance: hit && !hit.object.isVoidObject ? hit.distance : null,
        pressed: this.pressed[handedness],
      });
      const material = beam.material;
      const fade = Math.min(1, delta * 12);
      material.uniforms['opacity']!.value += (visual.opacity - material.uniforms['opacity']!.value) * fade;
      (material.uniforms['color']!.value as Color).copy(COLORS[visual.color]);
      if (visual.visible) beam.scale.set(1, 1, visual.length);
      beam.visible = visual.visible || material.uniforms['opacity']!.value > 0.02;
    }
  }

  override destroy(): void {
    this.session?.removeEventListener('selectstart', this.onSelectStart);
    this.session?.removeEventListener('selectend', this.onSelectEnd);
    for (const beam of Object.values(this.beams)) {
      beam?.removeFromParent();
      beam?.geometry.dispose();
      beam?.material.dispose();
    }
  }
}
