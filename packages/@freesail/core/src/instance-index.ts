// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview What a 2D renderer drew, for the move
 *
 * React and Lit record every instance they draw here, as they draw it (its
 * component, its parent, the list item it was drawn from), so core's move
 * (`move.ts`) and the drag controller (`drag.ts`) know what is where. Keys are
 * the renderers' own: a component's id, or for something drawn inside a list
 * item, its id at that item's data path (`instanceKey`).
 */

import type { ComponentId } from './protocol.js';
import { matchesHolds, type InstanceInfo, type InstanceLookup } from './move.js';
import type { MoveContext } from './protocol.js';

/** A drawn instance, with what to do when the user moves it. */
export interface DrawnInstance extends InstanceInfo {
  /** Send its action with the move in its context (a movable thing's, when it has one). */
  moved?(move: MoveContext): void;
  /** Its name, for screen readers ("Buy milk", "Today"). */
  name?: string;
}

/** The key of an instance: its id, or its id at the list item it was drawn in. */
export function instanceKey(componentId: string, itemPath?: string): string {
  return itemPath ? `${componentId}@${itemPath}` : componentId;
}

export class InstanceIndex implements InstanceLookup {
  private readonly surfaces = new Map<string, Map<string, DrawnInstance>>();

  /** A surface is drawn afresh: forget what it drew before. */
  begin(surfaceId: string): void {
    this.surfaces.set(surfaceId, new Map());
  }

  /** The surface is no longer drawn. */
  forget(surfaceId: string): void {
    this.surfaces.delete(surfaceId);
  }

  record(surfaceId: string, key: string, instance: DrawnInstance): void {
    let drawn = this.surfaces.get(surfaceId);
    if (!drawn) this.surfaces.set(surfaceId, (drawn = new Map()));
    drawn.set(key, instance);
  }

  instance(surfaceId: string, key: string): DrawnInstance | undefined {
    return this.surfaces.get(surfaceId)?.get(key);
  }

  keyOf(surfaceId: string, ref: { componentId?: string; path?: string }): string | undefined {
    const found: string[] = [];
    for (const [key, i] of this.surfaces.get(surfaceId) ?? []) {
      if (ref.path !== undefined ? i.path === ref.path : i.componentId === (ref.componentId as ComponentId) && i.path === undefined) found.push(key);
    }
    return found.length === 1 ? found[0] : undefined;
  }

  /** The instances drawn directly in a container, in the order recorded (drawn). */
  childrenOf(surfaceId: string, parentKey: string): string[] {
    return [...(this.surfaces.get(surfaceId) ?? [])].filter(([, i]) => i.parentKey === parentKey).map(([k]) => k);
  }
}

/** What a catalog says of a component type, beside its schema: whether it moves, and what it holds. */
export interface MoveDeclarations {
  /** The user can move it into a container that accepts it. */
  movable?: boolean;
  /** The component types it holds (part of its definition, never the agent's to set). */
  accepts?: readonly string[];
}

/** What a renderer knows of one instance as it draws it. */
export interface DrawingInstance {
  surfaceId: string;
  componentId: string;
  type: string;
  /** Its instance key (`instanceKey`). */
  key: string;
  parentKey: string | null;
  /** For an instance made from a template: its item's data path. */
  path?: string;
  /** Its props, bindings resolved. */
  props: Record<string, unknown>;
  /** Its type's declarations (the renderer's component, as the catalog registered it). */
  declarations?: MoveDeclarations;
  /** What its parent's type accepts. */
  parentAccepts?: readonly string[];
  /** For a container: how many it holds now. */
  held?: number;
  /** Send one of its actions (bindings in the context resolved by the renderer). */
  sendAction?: (name: string, context: Record<string, unknown>) => void;
  /** Its raw `action` prop (`{ event: { name, context } }`). */
  action?: unknown;
}

/**
 * The instance to record for something drawn, and the attributes for its
 * element (`DRAG_ATTRS`): the same rules in every renderer. A movable type
 * moves only where it has somewhere to go: in a container that takes it, or
 * with a `moveScope` (as on the headset). A container takes what its type
 * accepts, narrowed by its `holds`, up to its `capacity`.
 */
export function describeInstance(d: DrawingInstance): { instance: DrawnInstance; attrs: Record<string, string> } {
  const accepts = d.declarations?.accepts ?? [];
  const movable = d.declarations?.movable === true
    && ((d.parentAccepts ?? []).includes(d.type) || d.props['moveScope'] === 'local' || d.props['moveScope'] === 'global');
  const capacity = typeof d.props['capacity'] === 'number' ? (d.props['capacity'] as number) : Infinity;
  const holds = Array.isArray(d.props['holds']) ? (d.props['holds'] as unknown[]).filter((h): h is string => typeof h === 'string') : undefined;
  const event = (d.action as { event?: { name?: unknown; context?: unknown } } | undefined)?.event;
  const instance: DrawnInstance = {
    componentId: d.componentId as ComponentId,
    type: d.type,
    parentKey: d.parentKey,
    ...(d.path !== undefined ? { path: d.path } : {}),
    props: d.props,
    movable,
    room: accepts.length > 0 ? capacity - (d.held ?? 0) : 0,
    takes: (thing) => accepts.includes(thing.type) && matchesHolds(holds, { componentId: thing.componentId, ...(thing.path ? { path: thing.path } : {}) }),
    ...(movable && typeof event?.name === 'string' && d.sendAction
      ? { moved: (move: MoveContext) => d.sendAction!(event.name as string, { ...((event.context as Record<string, unknown> | undefined) ?? {}), move }) }
      : {}),
  };
  const attrs: Record<string, string> = {
    'data-fs-surface': d.surfaceId,
    'data-fs-key': d.key,
    'data-fs-parent': d.parentKey ?? '',
  };
  if (movable) attrs['data-fs-movable'] = '';
  if (accepts.length > 0) attrs['data-fs-container'] = '';
  return { instance, attrs };
}
