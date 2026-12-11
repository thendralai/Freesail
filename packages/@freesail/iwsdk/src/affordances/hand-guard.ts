// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Hide a hand model whose joints don't make a hand
 *
 * IWSDK skins its hand model to the tracked joints every frame. As the
 * headset picks a hand up again (coming into view, or after a moment out of
 * tracking), some joints can briefly be nowhere near the hand, and the
 * model's triangles stretch from the real hand to them: long white spikes
 * across the view, for up to a second (seen on the Quest 3S, 19 Nov 2026).
 * Just before each frame is drawn (after the hand has been posed), a hand
 * with any joint further from its wrist than a hand reaches, a fingertip
 * folded into it, or a joint that isn't a number, is hidden, and shown again
 * once it has looked like a hand for a moment. Drawing only: tracking,
 * pinches and rays go on.
 */

import { Vector3, type Object3D } from '@iwsdk/core';

/** How far a fingertip may be from its wrist and still be a hand, metres. */
export const HAND_REACH = { least: 0.04, most: 0.3 };
/** How long a hand must look like a hand again before it is shown, seconds. */
export const HAND_SETTLE = 0.25;
/** How often the scene is searched again for hand models, seconds. */
const FIND_EVERY = 1;
/** The fingertips checked against the wrist. */
const TIPS = ['index-finger-tip', 'middle-finger-tip', 'thumb-tip'] as const;

const at = new Vector3();
const wristAt = new Vector3();

/** Whether a hand model's bones (under `root`) make a hand: every joint within reach of the wrist, the fingertips not folded into it. */
export function looksLikeHand(root: Object3D): boolean {
  const wrist = root.getObjectByName('wrist');
  if (!wrist) return true;
  wrist.getWorldPosition(wristAt);
  if (!Number.isFinite(wristAt.x + wristAt.y + wristAt.z)) return false;
  let sane = true;
  root.traverse((o) => {
    if (!sane || o === wrist || !(o as { isBone?: boolean }).isBone) return;
    o.getWorldPosition(at);
    const d = at.distanceTo(wristAt);
    if (!Number.isFinite(d) || d > HAND_REACH.most) sane = false;
    else if ((TIPS as readonly string[]).includes(o.name) && d < HAND_REACH.least) sane = false;
  });
  return sane;
}

/** One hand model: the skinned meshes drawn, and the bones that move them. */
interface Guarded {
  meshes: Object3D[];
  root: Object3D;
  /** Seconds it has looked like a hand since it last didn't (shown once past HAND_SETTLE). */
  sane: number;
}

/** The hand models in the scene: the skinned meshes named for a hand, with their armature. */
function findHands(scene: Object3D): Guarded[] {
  const byRoot = new Map<Object3D, Guarded>();
  scene.traverse((o) => {
    if (!(o as { isSkinnedMesh?: boolean }).isSkinnedMesh || !/handMesh/i.test(o.name)) return;
    let root: Object3D | null = o;
    while (root && root.name !== 'Armature') root = root.parent;
    root ??= o.parent ?? o;
    const known = byRoot.get(root);
    if (known) known.meshes.push(o);
    else byRoot.set(root, { meshes: [o], root, sane: HAND_SETTLE });
  });
  return [...byRoot.values()];
}

/**
 * Watch the hand models in `scene`, hiding any that don't make a hand, just
 * before each frame is drawn (the scene's onBeforeRender: after the hands are
 * posed, before anything is drawn, so a bad pose is never shown even once).
 * Returns what stops it.
 */
export function guardHands(scene: Object3D): () => void {
  let hands: Guarded[] = [];
  let since = FIND_EVERY;
  let last = 0;
  const before = scene.onBeforeRender;
  const check = (): void => {
    const now = performance.now() / 1000;
    const dt = last ? Math.min(0.1, now - last) : 0;
    last = now;
    since += dt;
    if (since >= FIND_EVERY) {
      since = 0;
      const found = findHands(scene);
      // Keep what each known hand had seen.
      hands = found.map((h) => hands.find((k) => k.root === h.root) ?? h);
    }
    for (const hand of hands) {
      hand.sane = looksLikeHand(hand.root) ? hand.sane + dt : 0;
      const show = hand.sane >= HAND_SETTLE;
      for (const mesh of hand.meshes) {
        const material = (mesh as unknown as { material?: { visible: boolean } | { visible: boolean }[] }).material;
        for (const m of Array.isArray(material) ? material : material ? [material] : []) m.visible = show;
      }
    }
  };
  scene.onBeforeRender = function (this: Object3D, ...args: Parameters<Object3D['onBeforeRender']>) {
    before.apply(this, args);
    check();
  };
  return () => {
    scene.onBeforeRender = before;
  };
}
