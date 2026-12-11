// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Drags: where the hand is while something is held
 *
 * For controls that move with the hand (a lever's handle). The entity keeps
 * the pointer from the moment it is pressed until it is let go, so a hand
 * that drifts off the handle keeps driving it, and each move reports the
 * point in the world the pointer is at: the fingertip for a poke, a point
 * that sweeps with the ray (at the distance it first hit) for a pinch from
 * afar or gaze + pinch. When the press starts and ends still comes from the
 * press affordance.
 */

import type { Entity, Object3D, Vector3 } from '@iwsdk/core';

interface DragPointerEvent {
  object: Object3D;
  pointerId: number;
  point: Vector3;
  /** Which kind of pointer: 'touch' (a fingertip), 'grab' (a hand closed on it), 'ray' (a pinch from afar, or gaze and pinch). */
  pointerType?: string;
}

interface PointerTarget {
  addEventListener(type: string, fn: (e: DragPointerEvent) => void): void;
  removeEventListener(type: string, fn: (e: DragPointerEvent) => void): void;
}

export interface DragHandler {
  /**
   * The held pointer moved to `point` (world coordinates). `pointerType` says
   * what is holding it: 'touch' or 'grab' within reach, 'ray' from afar.
   */
  onMove(point: Vector3, pointerType?: string): void;
}

/** Report where the pointer is while `entity` is held. Returns a function that undoes it. */
export function registerDrag(entity: Entity, handler: DragHandler): () => void {
  const target = entity.object3D as unknown as PointerTarget | undefined;
  if (!target) return () => {};
  const held = new Set<number>();
  const down = (e: DragPointerEvent) => {
    e.object.setPointerCapture?.(e.pointerId);
    held.add(e.pointerId);
    handler.onMove(e.point, e.pointerType);
  };
  const move = (e: DragPointerEvent) => {
    if (held.has(e.pointerId)) handler.onMove(e.point, e.pointerType);
  };
  const up = (e: DragPointerEvent) => {
    held.delete(e.pointerId);
    if (e.object.hasPointerCapture?.(e.pointerId)) e.object.releasePointerCapture(e.pointerId);
  };
  target.addEventListener('pointerdown', down);
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', up);
  target.addEventListener('pointercancel', up);
  return () => {
    target.removeEventListener('pointerdown', down);
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', up);
    target.removeEventListener('pointercancel', up);
  };
}
