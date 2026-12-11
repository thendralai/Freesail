// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Talk targets: press something to talk to the agent
 *
 * The IWSDK side of @freesail/xr's talk controls (`talkHandlers`): any entity
 * can be a talk control (a button, a microphone, a character):
 * poke it, or point at it and pinch (gaze and pinch on the Glasses).
 *
 * - 'hold' (default): talk while pressed, let go to send. The entity keeps the
 *   pointer while the pinch is held, so a ray that drifts off it mid-sentence
 *   does not end the turn; a stray tap is ignored by the Conversation.
 * - 'toggle': press to talk, press again to send. Nothing has to be held, so a
 *   long brain dump is not cut off when a hand drifts out of view.
 * - 'conversation': press once, then just talk, hands free (see @freesail/xr's talk.ts).
 */

import { PokeInteractable, RayInteractable, type Entity, type Object3D } from '@iwsdk/core';
import type { Conversation } from '@freesail/voice';
import { talkHandlers, type TalkTargetOptions } from '@freesail/xr';
import { registerPressable, unregisterPressable } from './press.js';

interface CapturingPointerEvent {
  object: Object3D;
  pointerId: number;
}

interface PointerTarget {
  addEventListener(type: string, fn: (e: CapturingPointerEvent) => void): void;
  removeEventListener(type: string, fn: (e: CapturingPointerEvent) => void): void;
}

/** Make `entity` a talk control for `conversation`. Returns a function that undoes it. */
export function registerTalkTarget(entity: Entity, conversation: Conversation, options: TalkTargetOptions = {}): () => void {
  const mode = options.mode ?? 'hold';
  if (!entity.hasComponent(RayInteractable)) entity.addComponent(RayInteractable);
  if (!entity.hasComponent(PokeInteractable)) entity.addComponent(PokeInteractable);
  registerPressable(entity, talkHandlers(conversation, options));

  // Hold: keep the pointer captured until the pinch ends.
  const target = entity.object3D as unknown as PointerTarget | undefined;
  const capture = (e: CapturingPointerEvent) => e.object.setPointerCapture?.(e.pointerId);
  const uncapture = (e: CapturingPointerEvent) => {
    if (e.object.hasPointerCapture?.(e.pointerId)) e.object.releasePointerCapture(e.pointerId);
  };
  if (mode === 'hold' && target) {
    target.addEventListener('pointerdown', capture);
    target.addEventListener('pointerup', uncapture);
    target.addEventListener('pointercancel', uncapture);
  }
  return () => {
    unregisterPressable(entity);
    if (mode === 'hold' && target) {
      target.removeEventListener('pointerdown', capture);
      target.removeEventListener('pointerup', uncapture);
      target.removeEventListener('pointercancel', uncapture);
    }
  };
}
