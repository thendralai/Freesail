// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Thumb swipes along the index finger, as Quest Browser reports them: extra
 * buttons on the hand's WebXR gamepad (measured on the Quest 3S, 9 Nov 2026:
 * 5 left, 6 right, 7 forward, 8 back; see .agents/platform-findings.md).
 * Back is the least reliable (sometimes read as right). Each comes as a short
 * press, reported as the thumb lifts. Shortcuts only: whatever a swipe does,
 * a pinch or a poke does too (rule 5).
 */

/** The hand gamepad's button for each swipe, on Quest. */
export const SWIPE_BUTTONS = { left: 5, right: 6, forward: 7, back: 8 } as const;

export type SwipeDirection = keyof typeof SWIPE_BUTTONS;

/** A swipe, and the hand that made it. */
export interface ThumbSwipe {
  hand: 'left' | 'right';
  direction: SwipeDirection;
}

/** Something with a hand's gamepad buttons, as WebXR gives them. */
export interface HandButtons {
  readonly handedness: string;
  readonly hand?: unknown;
  readonly gamepad?: { readonly buttons: ReadonlyArray<{ readonly pressed: boolean }> } | null;
}

/** Turns button states into swipes: one each time a swipe button goes down. */
export class ThumbSwipes {
  private readonly down = new Map<string, boolean>();

  /** The swipes that began since the last read, from the hands' gamepads. */
  read(sources: Iterable<HandButtons>): ThumbSwipe[] {
    const swipes: ThumbSwipe[] = [];
    for (const source of sources) {
      if (!source.hand || !source.gamepad) continue;
      if (source.handedness !== 'left' && source.handedness !== 'right') continue;
      for (const direction of ['left', 'right', 'forward', 'back'] as const) {
        const key = `${source.handedness}:${direction}`;
        const pressed = source.gamepad.buttons[SWIPE_BUTTONS[direction]]?.pressed === true;
        if (pressed && !this.down.get(key)) swipes.push({ hand: source.handedness, direction });
        this.down.set(key, pressed);
      }
    }
    return swipes;
  }
}
