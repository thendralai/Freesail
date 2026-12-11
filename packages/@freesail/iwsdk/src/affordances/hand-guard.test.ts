// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { Bone, Group } from '@iwsdk/core';
import { HAND_REACH, looksLikeHand } from './hand-guard.js';

/** A hand's armature: a wrist and three fingertips `reach` metres in front of it. */
function hand(reach: number, wristAt = { x: 0, y: 1, z: -0.4 }) {
  const root = new Group();
  root.name = 'Armature';
  const wrist = new Bone();
  wrist.name = 'wrist';
  wrist.position.set(wristAt.x, wristAt.y, wristAt.z);
  root.add(wrist);
  for (const [i, name] of ['index-finger-tip', 'middle-finger-tip', 'thumb-tip'].entries()) {
    const tip = new Bone();
    tip.name = name;
    tip.position.set(wristAt.x + 0.02 * i, wristAt.y, wristAt.z - reach);
    root.add(tip);
  }
  root.updateMatrixWorld(true);
  return root;
}

describe('the hand guard', () => {
  it('takes fingertips a hand\'s length from the wrist for a hand', () => {
    expect(looksLikeHand(hand(0.15))).toBe(true);
  });

  it('does not when a joint is far off (left at the origin while tracking comes back), not only a fingertip', () => {
    const h = hand(0.15);
    const knuckle = new Bone();
    knuckle.name = 'ring-finger-metacarpal';
    knuckle.position.set(0, 0, 0);
    h.add(knuckle);
    h.updateMatrixWorld(true);
    expect(looksLikeHand(h)).toBe(false);
  });

  it('does not when a fingertip is far off or folded into the wrist', () => {
    expect(looksLikeHand(hand(HAND_REACH.most + 0.5))).toBe(false);
    expect(looksLikeHand(hand(0))).toBe(false);
    expect(looksLikeHand(hand(Number.NaN))).toBe(false);
  });
});
