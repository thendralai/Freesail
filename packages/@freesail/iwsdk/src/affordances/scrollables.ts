// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Things a thumb swipe scrolls (lists, cards), registered by the catalog. A
 * swipe forward or back pages a vertical one, left or right a horizontal one
 * (a card, which runs only up and down, is turned over by a swipe across it,
 * left or right, and by nothing else; 21 Nov 2026): the one the hand's ray is on, or, with the ray on nothing, the one the user
 * is looking at (@freesail/xr's inSight picks it). A shortcut only: the same
 * things scroll by a pinch or a poke and drag.
 */

import { Vector3, type Object3D } from '@iwsdk/core';
import { inSight, type Vec3 } from '@freesail/xr';

export interface Scrollable {
  /** Its object, to see where it is. */
  readonly object: Object3D;
  /** Which way it runs. */
  vertical(): boolean;
  /** Whether it has more than shows now (only then can a swipe scroll it). */
  scrolls(): boolean;
  /** Its size as laid out, metres (before the surface's scale). */
  size(): { width: number; height: number };
  /** A page on (1) or back (-1); whether it moved. */
  page(direction: 1 | -1): boolean;
  /**
   * Whether `hit` (under the hand's ray) is its own: words, pictures, the
   * space between them, not a control on it (a button, a slider), whose
   * pinch is the user's (a swipe there is ignored). Mine when left out.
   */
  owns?(hit: Object3D): boolean;
  /**
   * Turn it over (a card): what a swipe across it does (it runs only up and
   * down), and one along it with nothing to scroll. Whether anything happened.
   */
  turn?(): boolean;
}

/** What a swipe does to `s`: pages it, turns it over, or (null) nothing, it being no business of it. */
function swipe(s: Scrollable, vertical: boolean, direction: 1 | -1): boolean | null {
  if (s.vertical() === vertical && s.scrolls()) return s.page(direction);
  // Across a card: turned over. Along one with nothing to scroll: nothing (21 Nov 2026: only left and right turn it).
  if (s.turn && s.vertical() !== vertical) return s.turn();
  return null;
}

const scrollables = new Set<Scrollable>();

/** Register a list; returns its unregister. */
export function registerScrollable(s: Scrollable): () => void {
  scrollables.add(s);
  return () => scrollables.delete(s);
}

const centre = new Vector3();
const scale = new Vector3();

/**
 * Page the list in sight that runs the swipe's way. Returns whether one
 * was in sight (moved or already at its end), null when none was.
 */
export function scrollInSight(vertical: boolean, direction: 1 | -1, eye: Vec3, forward: Vec3): boolean | null {
  // Newest first: of two equally in sight, the newer list (the one just put up) is scrolled.
  const candidates = [...scrollables].reverse().filter((s) => ((s.vertical() === vertical && s.scrolls()) || (s.turn !== undefined && s.vertical() !== vertical)) && isShown(s.object));
  const targets = candidates.map((s) => {
    s.object.getWorldPosition(centre);
    s.object.getWorldScale(scale);
    const { width, height } = s.size();
    return { centre: { x: centre.x, y: centre.y, z: centre.z }, radius: (Math.hypot(width, height) / 2) * scale.x };
  });
  const i = inSight(eye, forward, targets);
  if (i < 0) return null;
  return swipe(candidates[i]!, vertical, direction);
}

function isShown(o: Object3D): boolean {
  for (let p: Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

/**
 * Swipe the scrollable `object` is (or is in), whatever part of it: a card
 * held in the other hand, which the swipe is for. Null when it is in none.
 */
export function swipeOn(object: Object3D, vertical: boolean, direction: 1 | -1): boolean | null {
  for (let o: Object3D | null = object; o; o = o.parent) {
    for (const s of scrollables) {
      if (s.object !== o) continue;
      const done = swipe(s, vertical, direction);
      if (done !== null) return done;
    }
  }
  return null;
}

/**
 * Page the innermost scrollable that holds `hit` (what the hand's ray is on)
 * and runs the swipe's way. Whether it moved, or null when `hit` is in none.
 */
export function scrollAt(hit: Object3D, vertical: boolean, direction: 1 | -1): boolean | null {
  for (let o: Object3D | null = hit; o; o = o.parent) {
    for (const s of scrollables) {
      if (s.object !== o) continue;
      // On a control (a button on a recipe card): the pinch is the user's; no swipe there.
      if (s.owns && !s.owns(hit)) return null;
      const done = swipe(s, vertical, direction);
      if (done !== null) return done;
    }
  }
  return null;
}
