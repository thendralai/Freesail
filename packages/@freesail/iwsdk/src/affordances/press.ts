// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail IWSDK — press affordance
 *
 * Turns IWSDK's Pressed state (poke, hand-ray pinch, controller trigger, or
 * gaze + pinch on the Glasses — all the same path) into press start / end
 * callbacks. Used for push-to-talk and buttons.
 *
 * Presses that begin just as an XR session starts are ignored
 * (@freesail/xr's PressGate).
 */

import { Pressed, createSystem, createComponent, type Entity } from '@iwsdk/core';
import { PressGate, SESSION_SETTLE_MS, emitGesture } from '@freesail/xr';
import { targetOf } from './gesture-target.js';

/** Marks an entity whose presses are reported to a registered handler. */
export const FreesailPressable = createComponent('FreesailPressable', {});

export interface PressHandler {
  onPressStart?(): void;
  onPressEnd?(): void;
}

const handlers = new WeakMap<Entity, PressHandler>();
/** Presses already swallowed, so their release is swallowed too. */
const swallowed = new WeakSet<Entity>();
/** When each current press began (for the release's hold time). */
const pressedAt = new WeakMap<Entity, number>();

const gate = new PressGate();

/** Ignore presses that begin in the next `ms` milliseconds (0 ends the quiet period). */
export function quietPresses(ms: number): void {
  gate.quiet(ms);
}

export function registerPressable(entity: Entity, handler: PressHandler): void {
  handlers.set(entity, handler);
  if (!entity.hasComponent(FreesailPressable)) entity.addComponent(FreesailPressable);
}

export function unregisterPressable(entity: Entity): void {
  handlers.delete(entity);
}

export class PressSystem extends createSystem({
  pressed: { required: [FreesailPressable, Pressed] },
}) {
  override init(): void {
    const onSessionStart = () => quietPresses(SESSION_SETTLE_MS);
    let xr: typeof this.xrManager | undefined;
    try {
      xr = this.xrManager;
    } catch {
      // A bare World without a renderer (tests) has no XR manager.
    }
    xr?.addEventListener('sessionstart', onSessionStart);
    this.cleanupFuncs.push(() => xr?.removeEventListener('sessionstart', onSessionStart));
    this.queries.pressed.subscribe('qualify', (entity) => {
      if (!gate.accepts()) {
        swallowed.add(entity);
        return;
      }
      pressedAt.set(entity, Date.now());
      emitGesture({ kind: 'press', target: targetOf(entity) });
      handlers.get(entity)?.onPressStart?.();
    });
    this.queries.pressed.subscribe('disqualify', (entity) => {
      if (swallowed.delete(entity)) return;
      const began = pressedAt.get(entity);
      pressedAt.delete(entity);
      emitGesture({ kind: 'release', target: targetOf(entity), ...(began !== undefined ? { heldMs: Date.now() - began } : {}) });
      handlers.get(entity)?.onPressEnd?.();
    });
  }
}

interface StoppablePointerEvent {
  stopPropagation?(): void;
}

interface PointerTarget {
  addEventListener(type: string, fn: (e: StoppablePointerEvent) => void): void;
  removeEventListener(type: string, fn: (e: StoppablePointerEvent) => void): void;
}

const POINTER_EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'] as const;

/**
 * Keep pointer events on `entity` from reaching what it sits on, so a control
 * on a Card (a control panel) is pressed, flipped, slid or turned without
 * picking the Card up: IWSDK starts a grab from a pointer event that bubbles
 * up to the Card. The control's own handlers still run. Returns a function
 * that undoes it.
 */
export function keepPointerToSelf(entity: Entity): () => void {
  const target = entity.object3D as unknown as PointerTarget | undefined;
  if (!target) return () => {};
  const stop = (e: StoppablePointerEvent) => e.stopPropagation?.();
  for (const type of POINTER_EVENTS) target.addEventListener(type, stop);
  return () => {
    for (const type of POINTER_EVENTS) target.removeEventListener(type, stop);
  };
}
