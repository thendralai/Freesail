// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Gestures: what the user's hands (or controllers, or gaze and
 * pinch) just did, and on what
 *
 * A renderer reports each discrete gesture here: a press and its release, a
 * grab, a drop (with where it landed), a tap, carrying a surface somewhere,
 * pointing at the room. They stay on the headset. An app turns the ones that
 * mean something into ordinary Freesail actions with the host's `onGesture`
 * hook (like a card picked up and put back becoming `cardConsidered`); nothing reaches
 * the agent otherwise. A short log is kept for later use.
 */

export type GestureKind = 'press' | 'release' | 'grab' | 'drop' | 'tap' | 'carry' | 'point';

/** The Freesail component a gesture was on. */
export interface GestureTarget {
  surfaceId: string;
  componentId: string;
  /** Instance key (differs from the component id inside templates, e.g. 'card#t3'). */
  key: string;
  /** Component type, e.g. 'Card'. */
  component: string;
}

export interface SpatialGesture {
  kind: GestureKind;
  /** What it was on, when that is a Freesail component. */
  target?: GestureTarget;
  /** release, tap and drop: how long it was pressed or held, ms. */
  heldMs?: number;
  /** drop: where a movable thing was let go. */
  dropped?: {
    /** The container it moved into, or null when it went back where it was (nowhere to go, refused, or its own container). */
    into: { surfaceId: string; componentId: string } | null;
    /** Whether it was carried anywhere (false: picked up and put back where it was). */
    moved: boolean;
  };
  /** carry: where a surface was put (a table or wall id, or 'mid-air'), and what kind of place that is. */
  placed?: { target: string; kind: string };
  /**
   * point: the user pinched at something in the room (not at a Freesail
   * object). `id` is a new anchor target (point-1, ...) the agent can place
   * things beside; `photo` says a photo was taken at that moment (with the
   * spot marked) for the agent to pull with get_photo's `of`.
   */
  pointed?: { id: string; on?: string; label?: string; distance: number; direction: string; photo: boolean };
  /** Date.now() time, ms. */
  at: number;
}

const MAX_EVENTS = 40;
const events: SpatialGesture[] = [];
const listeners = new Set<(g: SpatialGesture) => void>();

/** Report a gesture: kept in the short log and passed to listeners (the app's onGesture hook). */
export function emitGesture(gesture: Omit<SpatialGesture, 'at'> & { at?: number }): void {
  const event: SpatialGesture = { ...gesture, at: gesture.at ?? Date.now() };
  events.push(event);
  if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
  for (const fn of listeners) {
    try {
      fn(event);
    } catch (err) {
      console.error('[Freesail] gesture listener failed:', err);
    }
  }
}

/** Call `fn` for every gesture; returns a function that stops. */
export function onGesture(fn: (g: SpatialGesture) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The logged gestures, oldest first (a copy). */
export function gestureEvents(): SpatialGesture[] {
  return events.slice();
}

/** Forget the log. */
export function clearGestures(): void {
  events.length = 0;
}
