// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Moving things between containers
 *
 * A parent says which children it holds; a child never names its parent. So
 * when the user moves a card onto a day, or a ball into a socket, the move
 * changes the parents: the thing leaves one container and joins another.
 *
 * - What may hold what is part of each component's definition (the catalog's
 *   `accepts` and `movable`, narrowed by the instance: a Slot's `holds`); the
 *   agent chooses the scopes, `local` (within a surface, the default) or
 *   `global` (across surfaces, which both sides must allow). Never across
 *   catalogs.
 * - Lists to lists, fixed to fixed: an item made from a template joins
 *   another container's list, and the target's own template draws it (the
 *   data is the contract, not the template's name); a fixed child joins
 *   another container's fixed children.
 * - Data travels with what moves: paths bound only by what moves go with it
 *   (the source keeps them as null); paths also bound by something staying
 *   behind are copied. Found by walking the source surface's components.
 *
 * The rules and the move itself are the same for every renderer (Freesail XR,
 * React, Lit): a renderer only says what it drew (`InstanceLookup`) and makes
 * the gesture. Moved here from `@freesail/xr` (28 Nov 2026).
 */

import type { A2UIComponent, ComponentId, MoveContext, SurfaceId } from './protocol.js';
import type { SurfaceManager } from './surface.js';
import { getDataAtPath } from './data-path.js';

export type MoveScope = 'local' | 'global';

export function isMoveScope(value: unknown): value is MoveScope {
  return value === 'local' || value === 'global';
}

/**
 * Why a move was refused (it bounces back, and nothing is sent). `hidden`:
 * one of the surfaces is minimized (put away): it isn't drawn, so nothing on
 * it can be moved until it is shown again.
 */
export type MoveRefusal = 'not-accepted' | 'scope' | 'catalog' | 'kind' | 'full' | 'id-clash' | 'hidden';

/** The thing being moved. */
export interface MovingThing {
  /** Its component type, e.g. 'Card'. */
  type: string;
  /** Its props (a piece's variant decides which containers it fits). */
  props: Record<string, unknown>;
  /** For an item made from a template: its data path (matched by a container's `holds`). */
  path?: string;
  scope: MoveScope;
  surfaceId: string;
  catalogId: string;
  /** Its component id. */
  componentId: string;
  /** Whether it is an item made from a template (its data moves list to list). */
  fromList?: boolean;
}

/** The container it is dropped on. */
export interface MoveTarget {
  /** Whether it takes this thing: what its definition can hold, narrowed by the instance (its variant, its `holds`). */
  takes(thing: MovingThing): boolean;
  scope: MoveScope;
  surfaceId: string;
  catalogId: string;
  /** Whether its children come from a template (a data list). */
  list?: boolean;
  /** How many more it can take (Infinity when unlimited). */
  room: number;
  /** Whether its surface already has a component with this id (fixed children only). */
  hasComponent(id: string): boolean;
}

/** Whether `thing` may move into `target`, or why not. */
export function checkMove(thing: MovingThing, target: MoveTarget): MoveRefusal | null {
  if (!target.takes(thing)) return 'not-accepted';
  if (thing.catalogId !== target.catalogId) return 'catalog';
  const across = thing.surfaceId !== target.surfaceId;
  if (across && (thing.scope !== 'global' || target.scope !== 'global')) return 'scope';
  // Lists to lists, fixed to fixed: a list item has no id to add to fixed children, a fixed child no item to add to a list.
  if (!!thing.fromList !== !!target.list) return 'kind';
  if (target.room <= 0) return 'full';
  if (across && !thing.fromList && target.hasComponent(thing.componentId)) return 'id-clash';
  return null;
}

/** Where a component's children come from. */
function childIds(component: A2UIComponent): string[] {
  const c = component as Record<string, unknown>;
  const out: string[] = [];
  if (typeof c['child'] === 'string') out.push(c['child']);
  const children = c['children'];
  if (Array.isArray(children)) {
    for (const id of children) if (typeof id === 'string') out.push(id);
  } else if (children && typeof children === 'object' && typeof (children as { componentId?: unknown }).componentId === 'string') {
    out.push((children as { componentId: string }).componentId);
  }
  return out;
}

/** A component and everything under it (fixed children and template components), by id. */
export function subtree(components: ReadonlyMap<string, A2UIComponent>, rootId: string): Set<string> {
  const out = new Set<string>();
  const visit = (id: string) => {
    if (out.has(id)) return;
    const component = components.get(id);
    if (!component) return;
    out.add(id);
    for (const child of childIds(component)) visit(child);
  };
  visit(rootId);
  return out;
}

/**
 * The absolute data paths a component binds: data bindings anywhere in its
 * props (values, function arguments, action context), and the list its
 * template children are made from. Relative paths (inside a template) are
 * the item's own and are not included.
 */
export function boundPaths(component: A2UIComponent): string[] {
  const out = new Set<string>();
  const visit = (value: unknown, key?: string) => {
    if (Array.isArray(value)) {
      for (const v of value) visit(v);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const o = value as Record<string, unknown>;
    if (typeof o['path'] === 'string' && (o['path'] as string).startsWith('/')) {
      // A data binding ({ path }), or a template's list ({ componentId, path }).
      if (key === 'children' || !('componentId' in o)) out.add(o['path'] as string);
    }
    for (const [k, v] of Object.entries(o)) if (k !== 'path') visit(v, k);
  };
  for (const [k, v] of Object.entries(component)) if (k !== 'id' && k !== 'component') visit(v, k);
  return [...out];
}

/** Whether one path is the other, or inside it. */
function overlaps(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/**
 * What happens to a surface's data and components when the component `rootId`
 * (and everything under it) leaves it: what travels (only the moving
 * components use it; the source keeps data paths as null and gives up the
 * components) and what is copied (also used by something staying behind).
 */
export function planMove(
  components: ReadonlyMap<string, A2UIComponent>,
  rootId: string,
): { travel: string[]; copy: string[]; components: { travel: string[]; copy: string[] } } {
  const moving = subtree(components, rootId);
  const staying = [...components.values()].filter((c) => !moving.has(c.id));
  const stayingPaths = staying.flatMap(boundPaths);
  const movingPaths = new Set([...moving].flatMap((id) => (components.get(id) ? boundPaths(components.get(id)!) : [])));
  const travel: string[] = [];
  const copy: string[] = [];
  for (const path of movingPaths) (stayingPaths.some((p) => overlaps(p, path)) ? copy : travel).push(path);
  // A component that a parent staying behind also holds (a shared template) is copied, not moved.
  const heldByStaying = new Set(staying.flatMap(childIds));
  const travelling: string[] = [];
  const copied: string[] = [];
  // The component moved always travels (its old parent lets it go).
  for (const id of moving) (id !== rootId && heldByStaying.has(id) ? copied : travelling).push(id);
  return { travel: travel.sort(), copy: copy.sort(), components: { travel: travelling, copy: copied } };
}

/** A list item's location: the list's path and the item's index (from a path like "/tasks/2"). */
export function listItem(path: string): { list: string; index: number } | null {
  const at = path.lastIndexOf('/');
  const last = path.slice(at + 1);
  if (at <= 0 || !/^\d+$/.test(last)) return null;
  return { list: path.slice(0, at), index: Number(last) };
}

/** A fixed child moved within or between `children` lists: the new lists. */
export function moveChild(from: readonly string[], to: readonly string[], id: string, index: number, same: boolean): { from: string[]; to: string[] } {
  const source = from.filter((c) => c !== id);
  const target = same ? source : [...to];
  const at = Math.max(0, Math.min(index, target.length));
  target.splice(at, 0, id);
  return same ? { from: target, to: target } : { from: source, to: target };
}

/** What a `holds` pattern is matched against: the thing's component id, and for a list item its data path. */
export interface HeldThing {
  componentId: string;
  /** For an item made from a template: its data path, e.g. "/marbles/2". */
  path?: string;
}

/**
 * Whether a thing matches a container's `holds`: any of its patterns.
 * - `"*"`: anything (the default when there is no `holds`);
 * - a component id, `"marble_blue"`, or a family of them, `"marble_*"`;
 * - a list's items, `"/marbles/*"`: every item made from that data list.
 */
export function matchesHolds(holds: readonly string[] | undefined, thing: HeldThing): boolean {
  if (!holds || holds.length === 0) return true;
  return holds.some((pattern) => {
    if (pattern === '*') return true;
    if (pattern.startsWith('/')) {
      if (!thing.path || !pattern.endsWith('/*')) return false;
      const list = pattern.slice(0, -2);
      const item = listItem(thing.path);
      return item !== null && item.list === list;
    }
    if (pattern.includes('*')) {
      const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
      return re.test(thing.componentId);
    }
    return pattern === thing.componentId;
  });
}


// ============================================================================
// What a renderer drew
// ============================================================================

/** What the move needs to know about one drawn instance of a component, to move it or into it. */
export interface InstanceInfo {
  componentId: ComponentId;
  /** Its component type. */
  type: string;
  /** Its parent's instance key (null at the root). */
  parentKey: string | null;
  /** For an instance made from a template: its item's data path. */
  path?: string;
  /** Its props, with data bindings resolved. */
  props: Record<string, unknown>;
  /** Whether it takes this thing (its definition, narrowed by the instance: its variant and `holds`). */
  takes(thing: MovingThing): boolean;
  /** From its definition: whether it can be moved. */
  movable: boolean;
  /** How many more it can hold. */
  room: number;
}

/** How the move finds what a renderer drew, by surface and instance key. */
export interface InstanceLookup {
  instance(surfaceId: string, key: string): InstanceInfo | undefined;
  /** The instance key of a component (by id) or a list item (by data path), when exactly one is drawn. */
  keyOf?(surfaceId: string, ref: { componentId?: string; path?: string }): string | undefined;
}

// ============================================================================
// The move
// ============================================================================

/** A drawn instance: its surface and key. */
export interface InstanceRef {
  surfaceId: string;
  key: string;
}

/**
 * Move the drawn instance `from` into the container `to`, at `index` (past
 * the end: at the end), on the components and data of one surface or two, at
 * once, so the agent reads the new structure. Returns what the moved
 * component's action adds to its context, or why it was refused (then
 * nothing changes). `dryRun` checks only, changing nothing.
 */
export function moveComponent(
  manager: SurfaceManager,
  instances: InstanceLookup,
  from: InstanceRef,
  to: InstanceRef,
  index: number,
  dryRun = false,
): MoveContext | MoveRefusal {
  const surfaceId = from.surfaceId as SurfaceId;
  const toSurfaceId = to.surfaceId as SurfaceId;
  const source = manager.getSurface(surfaceId);
  const target = manager.getSurface(toSurfaceId);
  const thing = instances.instance(from.surfaceId, from.key);
  const container = instances.instance(to.surfaceId, to.key);
  const parent = thing?.parentKey ? instances.instance(from.surfaceId, thing.parentKey) : undefined;
  // A minimized surface isn't drawn: what it last drew may no longer be what it holds.
  if (source?.hiddenAt !== undefined || target?.hiddenAt !== undefined) return 'hidden';
  if (!source || !target || !thing || !container || !parent || !thing.movable) return 'not-accepted';
  const thingDef = source.components.get(thing.componentId) as Record<string, unknown> | undefined;
  const parentDef = source.components.get(parent.componentId) as Record<string, unknown> | undefined;
  const containerDef = target.components.get(container.componentId) as Record<string, unknown> | undefined;
  if (!thingDef || !parentDef || !containerDef) return 'not-accepted';
  const listOf = (def: Record<string, unknown>, instancePath?: string): { template: string; path: string } | undefined => {
    const c = def['children'] as { componentId?: unknown; path?: unknown } | undefined;
    if (!c || Array.isArray(c) || typeof c.componentId !== 'string' || typeof c.path !== 'string') return undefined;
    // A relative list path is the container's own item's (a container made from a template).
    return { template: c.componentId, path: c.path.startsWith('/') || !instancePath ? c.path : `${instancePath}/${c.path}` };
  };
  const targetList = listOf(containerDef, container.path);
  const same = from.surfaceId === to.surfaceId;
  // Moving within its own container reorders it: it needs no room.
  const sameParent = same && thing.parentKey === to.key;
  const refusal = checkMove(
    {
      type: thing.type,
      props: thing.props,
      ...(thing.path ? { path: thing.path } : {}),
      scope: isMoveScope(thingDef['moveScope']) ? thingDef['moveScope'] : 'local',
      surfaceId: from.surfaceId,
      catalogId: source.catalogId,
      componentId: thing.componentId,
      fromList: thing.path !== undefined,
    },
    {
      takes: container.takes,
      scope: isMoveScope(containerDef['acceptScope']) ? containerDef['acceptScope'] : 'local',
      surfaceId: to.surfaceId,
      catalogId: target.catalogId,
      list: targetList !== undefined,
      room: sameParent ? Infinity : container.room,
      hasComponent: (id) => target.components.has(id as ComponentId),
    },
  );
  if (refusal) return refusal;
  const context = (at: number): MoveContext => ({
    from: { surfaceId: from.surfaceId, parent: parent.componentId },
    to: { surfaceId: to.surfaceId, parent: container.componentId, index: at },
  });
  if (dryRun) return context(0);

  if (thing.path) {
    // A list item: it leaves its list and joins the target's.
    const item = listItem(thing.path);
    if (!item || !targetList) return 'kind';
    const fromList = [...((getDataAtPath(source.dataModel, item.list) as unknown[] | undefined) ?? [])];
    const [value] = fromList.splice(item.index, 1);
    const sameList = same && item.list === targetList.path;
    const toList = sameList ? fromList : [...((getDataAtPath(target.dataModel, targetList.path) as unknown[] | undefined) ?? [])];
    const at = Math.max(0, Math.min(index, toList.length));
    toList.splice(at, 0, value);
    manager.updateDataModel(surfaceId, item.list, fromList);
    if (!sameList) manager.updateDataModel(toSurfaceId, targetList.path, toList);
    return context(at);
  }

  // A fixed child: its id leaves one children list and joins the other.
  const fromChildren = Array.isArray(parentDef['children']) ? (parentDef['children'] as string[]) : [];
  const toChildren = Array.isArray(containerDef['children']) ? (containerDef['children'] as string[]) : [];
  const lists = moveChild(fromChildren, toChildren, thing.componentId, index, sameParent);
  const at = lists.to.indexOf(thing.componentId);
  if (same) {
    const updated = [{ ...parentDef, children: lists.from }];
    if (!sameParent) updated.push({ ...containerDef, children: lists.to });
    manager.updateComponents(surfaceId, updated as unknown as A2UIComponent[]);
  } else {
    // Across surfaces: its components and the data only they use go with it; shared ones are copied.
    const plan = planMove(source.components as ReadonlyMap<string, A2UIComponent>, thing.componentId);
    for (const path of [...plan.travel, ...plan.copy]) {
      const value = getDataAtPath(source.dataModel, path);
      if (value !== undefined) manager.updateDataModel(toSurfaceId, path, value);
    }
    for (const path of plan.travel) manager.updateDataModel(surfaceId, path, null);
    const carried = [...plan.components.travel, ...plan.components.copy.filter((id) => !target.components.has(id as ComponentId))]
      .map((id) => source.components.get(id as ComponentId)!)
      .filter(Boolean);
    manager.updateComponents(toSurfaceId, [...carried, { ...containerDef, children: lists.to } as unknown as A2UIComponent]);
    manager.updateComponents(surfaceId, [{ ...parentDef, children: lists.from } as unknown as A2UIComponent]);
    manager.removeComponents(surfaceId, plan.components.travel as ComponentId[]);
  }
  return context(at);
}

// ============================================================================
// A move a catalog function asks for
// ============================================================================

/**
 * A move for the client to make: what moves, and into which container. A
 * catalog function's implementation (`moveComponent`) only names it; the
 * client makes it under the same rules as a move by hand, so the agent can
 * never put something where the user could not.
 */
export interface MoveRequest {
  readonly _effect: 'moveComponent';
  /** A fixed child's component id. */
  component?: string;
  /** Or a list item's data path (`/tasks/0`). */
  item?: string;
  /** The container it goes into (its component id). */
  to: string;
  /** The surface that container is on, when not the one the function was called on. */
  toSurfaceId?: string;
  /** Its position there; at the end when left out. */
  index?: number;
}

const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** The move named by `moveComponent`'s arguments, or undefined when they name none. */
export function moveRequest(args: { component?: unknown; item?: unknown; to?: unknown; toSurfaceId?: unknown; index?: unknown }): MoveRequest | undefined {
  if (!str(args.to) || str(args.component) === str(args.item)) return undefined;
  return {
    _effect: 'moveComponent',
    ...(str(args.component) ? { component: args.component } : { item: args.item as string }),
    to: args.to,
    ...(str(args.toSurfaceId) ? { toSurfaceId: args.toSurfaceId } : {}),
    ...(typeof args.index === 'number' && Number.isInteger(args.index) && args.index >= 0 ? { index: args.index } : {}),
  };
}

export function isMoveRequest(v: unknown): v is MoveRequest {
  return (v as { _effect?: unknown } | null)?._effect === 'moveComponent';
}

/** Why a requested move could not be made: a refusal, or what it names is not drawn. */
export type MoveRequestError = MoveRefusal | 'unknown-surface' | 'unknown-component' | 'unknown-slot';

/** Make a move a function asked for on `surfaceId`: what it names found among what is drawn, then moved as a hand would. */
export function moveByRequest(
  manager: SurfaceManager,
  instances: InstanceLookup,
  surfaceId: string,
  move: MoveRequest,
): MoveContext | MoveRequestError {
  const toSurface = move.toSurfaceId ?? surfaceId;
  if (!manager.getSurface(surfaceId as SurfaceId) || !manager.getSurface(toSurface as SurfaceId) || !instances.keyOf) return 'unknown-surface';
  const key = instances.keyOf(surfaceId, move.component !== undefined ? { componentId: move.component } : { path: move.item! });
  if (!key) return 'unknown-component';
  const to = instances.keyOf(toSurface, { componentId: move.to });
  if (!to) return 'unknown-slot';
  return moveComponent(manager, instances, { surfaceId, key }, { surfaceId: toSurface, key: to }, move.index ?? Number.MAX_SAFE_INTEGER);
}
