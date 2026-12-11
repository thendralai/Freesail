// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * A desk microphone and an on/off button, built from simple shapes so they
 * load instantly and need no asset licences. Both sit on their base at y = 0
 * (they stand on the table), with the front facing +Z (the user).
 *
 * The form says how to use it: a mic you talk to, a button you press. While
 * the mic is on, its ring glows and the button stays latched down.
 */

import {
  CapsuleGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  TorusGeometry,
  BoxGeometry,
  Color,
} from '@iwsdk/core';

export type DeskMicState = 'off' | 'starting' | 'on' | 'unavailable';

const COLORS: Record<DeskMicState, { ring: number; glow: number; cap: number }> = {
  off: { ring: 0x3a3d42, glow: 0, cap: 0xdedede },
  starting: { ring: 0xd99a1e, glow: 1.2, cap: 0xd99a1e },
  on: { ring: 0xd23f2f, glow: 2.0, cap: 0xd23f2f },
  unavailable: { ring: 0x3a3d42, glow: 0, cap: 0x8a8f98 },
};

/** How far the button cap travels when latched, metres. */
const CAP_TRAVEL = 0.006;

export interface DeskMic {
  /** The whole object (mic + button), base at y = 0. */
  readonly object: Group;
  /** Width of the footprint, metres. */
  readonly width: number;
  /** Height of the mic, metres (the status card sits above it). */
  readonly height: number;
  setState(state: DeskMicState): void;
  dispose(): void;
}

export function createDeskMic(): DeskMic {
  const object = new Group();
  object.name = 'freesail:desk-mic';
  const geometries: Array<{ dispose(): void }> = [];
  const materials: MeshStandardMaterial[] = [];
  const mat = (color: number, roughness: number, metalness: number) => {
    const m = new MeshStandardMaterial({ color, roughness, metalness });
    materials.push(m);
    return m;
  };
  const mesh = <G extends { dispose(): void }>(geometry: G, material: MeshStandardMaterial) => {
    geometries.push(geometry);
    return new Mesh(geometry as never, material);
  };

  const body = mat(0x2b2e33, 0.45, 0.6);
  const grille = mat(0x55595f, 0.7, 0.4);
  const ringMat = mat(COLORS.off.ring, 0.3, 0.2);
  const capMat = mat(COLORS.off.cap, 0.4, 0.1);

  // Microphone: weighted base, stem, capsule head, glowing ring.
  const mic = new Group();
  mic.position.set(-0.045, 0, 0);
  const base = mesh(new CylinderGeometry(0.045, 0.05, 0.014, 32), body);
  base.position.y = 0.007;
  const stem = mesh(new CylinderGeometry(0.006, 0.007, 0.1, 16), body);
  stem.position.y = 0.064;
  const head = mesh(new CapsuleGeometry(0.024, 0.04, 8, 24), grille);
  head.position.y = 0.15;
  const ring = mesh(new TorusGeometry(0.026, 0.005, 12, 40), ringMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.118;
  mic.add(base, stem, head, ring);

  // On/off button beside it, slightly towards the user.
  const button = new Group();
  button.position.set(0.065, 0, 0.02);
  const housing = mesh(new BoxGeometry(0.07, 0.022, 0.07), body);
  housing.position.y = 0.011;
  const cap = mesh(new CylinderGeometry(0.024, 0.026, 0.016, 32), capMat);
  cap.position.y = 0.03;
  button.add(housing, cap);

  object.add(mic, button);

  return {
    object,
    width: 0.2,
    height: 0.2,
    setState(state) {
      const c = COLORS[state];
      ringMat.color.setHex(c.ring);
      ringMat.emissive = new Color(state === 'on' || state === 'starting' ? c.ring : 0x000000);
      ringMat.emissiveIntensity = c.glow;
      capMat.color.setHex(c.cap);
      capMat.emissive = new Color(state === 'on' || state === 'starting' ? c.cap : 0x000000);
      capMat.emissiveIntensity = c.glow * 0.5;
      cap.position.y = state === 'on' || state === 'starting' ? 0.03 - CAP_TRAVEL : 0.03;
    },
    dispose() {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
      object.removeFromParent();
    },
  };
}
