// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Object3D, Vector3 } from '@iwsdk/core';

const tips: Record<string, { x: number; y: number; z: number } | null> = { left: null, right: null };
let helmUp = false;
vi.mock('./pinching-hands.js', () => ({ pinchingHands: () => ({ tips: (hand: string) => tips[hand], get helmUp() { return helmUp; } }) }));

const { GrabAtPinch, RayOffNearPieces } = await import('./grab-at-pinch.js');

function world() {
  const origin = new Object3D();
  const grips = { left: new Object3D(), right: new Object3D() };
  origin.add(grips.left, grips.right);
  grips.right.position.set(0.2, 1, -0.3);
  grips.right.rotation.set(0, 0.5, 0);
  const spaces = { left: { current: grips.left as Object3D }, right: { current: grips.right as Object3D } };
  const w = {
    player: { gripSpaces: grips },
    input: { multiPointers: { left: { grab: { pointer: { intersector: { space: spaces.left } } } }, right: { grab: { pointer: { intersector: { space: spaces.right } } } } } },
  };
  return { w: w as never, grips, spaces };
}

describe('the hand grab where it pinches', () => {
  beforeEach(() => { tips.left = null; tips.right = null; });

  it("moves a tracked hand's grab sphere to its pinch point, turned as the grip", () => {
    const { w, grips, spaces } = world();
    tips.right = { x: 0.25, y: 1.02, z: -0.4 };
    new GrabAtPinch(w).update();
    const at = spaces.right.current!;
    expect(at).not.toBe(grips.right);
    expect(at.parent).toBe(grips.right.parent);
    at.updateWorldMatrix(true, false);
    const p = new Vector3().setFromMatrixPosition(at.matrixWorld);
    expect(p.x).toBeCloseTo(0.25);
    expect(p.z).toBeCloseTo(-0.4);
    expect(at.quaternion.equals(grips.right.quaternion)).toBe(true);
    // The other hand (no tips: a controller) keeps its grip.
    expect(spaces.left.current).toBe(grips.left);
  });

  it("turned off (the user's choice), the grab stays round the palm", () => {
    const { w, grips, spaces } = world();
    let on = true;
    const grab = new GrabAtPinch(w, () => on);
    tips.right = { x: 0.25, y: 1.02, z: -0.4 };
    grab.update();
    expect(spaces.right.current).not.toBe(grips.right);
    on = false;
    grab.update();
    expect(spaces.right.current).toBe(grips.right);
  });

  it('goes back to the grip when the hand is lost', () => {
    const { w, grips, spaces } = world();
    const grab = new GrabAtPinch(w);
    tips.right = { x: 0.25, y: 1.02, z: -0.4 };
    grab.update();
    tips.right = null;
    grab.update();
    expect(spaces.right.current).toBe(grips.right);
  });
});

describe('a hand near a piece has no ray', () => {
  function rays() {
    const origin = new Object3D();
    const grip = new Object3D();
    origin.add(grip);
    const on: Record<string, boolean> = { left: true, right: true };
    const mp = (hand: string) => ({
      toggleSubPointer: (kind: string, enabled: boolean) => { if (kind === 'ray') on[hand] = enabled; return true; },
      getSubPointerState: (kind: string) => (kind === 'ray' ? { registered: on[hand]! } : undefined),
    });
    const w = { player: { gripSpaces: { left: grip, right: grip } }, input: { multiPointers: { left: mp('left'), right: mp('right') } } };
    return { w: w as never, on };
  }
  const marble = { x: 0, y: 0.8, z: -0.5 };

  beforeEach(() => { tips.left = null; tips.right = null; helmUp = false; });

  it('switches the ray off by a piece, and back on only well clear of it', () => {
    const { w, on } = rays();
    const rule = new RayOffNearPieces(w, () => [marble]);
    tips.right = { x: 0.05, y: 0.8, z: -0.5 };
    rule.update();
    expect(on.right).toBe(false);
    expect(on.left).toBe(true);
    tips.right = { x: 0.14, y: 0.8, z: -0.5 };
    rule.update();
    expect(on.right).toBe(false);
    tips.right = { x: 0.16, y: 0.8, z: -0.5 };
    rule.update();
    expect(on.right).toBe(true);
  });

  it('leaves the pointers alone while a helm is up, and never switches on a ray it did not switch off', () => {
    const { w, on } = rays();
    const rule = new RayOffNearPieces(w, () => [marble]);
    helmUp = true;
    tips.right = { x: 0.05, y: 0.8, z: -0.5 };
    rule.update();
    expect(on.right).toBe(true);
    helmUp = false;
    on.right = false;
    rule.update();
    tips.right = { x: 0.5, y: 0.8, z: -0.5 };
    rule.update();
    expect(on.right).toBe(false);
  });
});
