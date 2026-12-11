// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Talk controls: press something to talk to the agent
 *
 * Any object can be a talk control (a button, a microphone, a character):
 * poke it, or point at it and pinch (gaze and pinch on the Glasses).
 *
 * - 'hold' (default): talk while pressed, let go to send. A renderer should
 *   keep the pointer on the control while the pinch is held, so a ray that
 *   drifts off it mid-sentence does not end the turn; a stray tap is ignored
 *   by the Conversation.
 * - 'toggle': press to talk, press again to send. Nothing has to be held, so a
 *   long brain dump is not cut off when a hand drifts out of view.
 * - 'conversation': press once, then just talk, hands free. Each turn ends at a
 *   pause and it listens again when the agent has finished; pressing while the
 *   agent speaks interrupts it, pressing while listening ends the conversation
 *   (as does saying nothing for a while). With the microphone open
 *   (`Conversation.openMic`), the user just talks and a press only
 *   interrupts the agent while it speaks, or unmutes the microphone.
 */

import type { Conversation } from '@freesail/voice';

export type TalkMode = 'hold' | 'toggle' | 'conversation';

export interface TalkTargetOptions {
  /** Default 'hold'. */
  mode?: TalkMode;
  /** Called on every press, before talking starts or stops (e.g. to wake an animation). */
  onPress?(): void;
}

/** What a talk control does when pressed and released. */
export function talkHandlers(conversation: Conversation, options: TalkTargetOptions = {}): { onPressStart(): void; onPressEnd?(): void } {
  const mode = options.mode ?? 'hold';
  return {
    onPressStart: () => {
      options.onPress?.();
      if (mode === 'hold') conversation.hold();
      else if (mode === 'conversation') conversation.converse();
      else conversation.toggle();
    },
    onPressEnd: mode === 'hold' ? () => conversation.release() : undefined,
  };
}
