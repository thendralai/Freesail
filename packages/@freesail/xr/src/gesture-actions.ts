// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview From gestures to actions: the app decides what a gesture means
 *
 * The host's `onGesture` hook sees every gesture with what it was on
 * (the component's resolved props and its template item) and returns the
 * Freesail actions it means, if any: e.g. "picked up a card, held it, put it
 * back" becomes `cardConsidered`. Those go to the agent as ordinary actions,
 * like a card dropped on a day becoming `taskMoved`. Gestures with no mapping
 * never leave the headset.
 */

import { SPATIAL_SURFACE, type SurfaceManager } from '@freesail/core';
import type { SpatialGesture } from './gesture-events.js';

/** What a hook knows about a gesture's target. */
export interface GestureContext {
  /** The target component: its type, its props with data bindings resolved, and its template item (the data it shows). */
  component?: { type: string; props: Record<string, unknown>; item: unknown };
  surfaceManager: SurfaceManager;
}

/** An action for the agent, as if a component had dispatched it. */
export interface GestureAction {
  name: string;
  context?: Record<string, unknown>;
  /** The surface it comes from. Default: the gesture's target surface, else the room (SPATIAL_SURFACE). */
  surfaceId?: string;
  /** The component it comes from. Default: the gesture's target component. */
  componentId?: string;
}

export type GestureHook = (gesture: SpatialGesture, context: GestureContext) => GestureAction | GestureAction[] | null | undefined | void;

/** Run the app's hook for a gesture and resolve each action's source. */
export function gestureActions(
  hook: GestureHook,
  gesture: SpatialGesture,
  context: GestureContext,
): Array<{ surfaceId: string; componentId: string; name: string; context: Record<string, unknown> }> {
  let result: ReturnType<GestureHook>;
  try {
    result = hook(gesture, context);
  } catch (err) {
    console.error('[Freesail] onGesture failed:', err);
    return [];
  }
  const list = result == null ? [] : Array.isArray(result) ? result : [result];
  return list
    .filter((a): a is GestureAction => !!a && typeof a.name === 'string' && a.name.length > 0)
    .map((a) => ({
      surfaceId: a.surfaceId ?? gesture.target?.surfaceId ?? SPATIAL_SURFACE,
      componentId: a.componentId ?? gesture.target?.componentId ?? '__system',
      name: a.name,
      context: a.context ?? {},
    }));
}
