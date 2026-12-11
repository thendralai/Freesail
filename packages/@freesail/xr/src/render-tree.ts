// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The renderer walk, for every XR renderer
 *
 * The XR counterpart to @freesail/lit's `renderComponent()`: walks a
 * surface's flat A2UIComponent map, but produces long-lived XRNodes in a
 * scene instead of a fresh template. There are no wrapper objects; the
 * platform tags each entity with its ids (`createEntity`).
 *
 * Nodes are diffed by instance key: an existing node of the same type under
 * the same parent gets `update(props)`; anything else is mounted fresh, and
 * nodes no longer reached are disposed. A data-model change therefore never
 * rebuilds entities.
 */

import {
  resolveDataBindings,
  evaluateFunction,
  resolveActionContext,
  extractMeta,
  getDataAtPath,
  isFreesailSideEffect,
  type A2UIComponent,
  type CatalogId,
  type ComponentId,
  type ComponentRegistry,
  type FunctionCall,
  type MoveContext,
  type SurfaceId,
} from '@freesail/core';
import type { XRComponent, XRComponentProps, XRMountContext, XRNode } from './components.js';
import type { InstanceInfo, MoveRefusal } from '@freesail/core';

/** What the host needs to know about one rendered instance to move it, or into it (core's, shared by every renderer). */
export type { InstanceInfo } from '@freesail/core';

/** Dispatch an action to the agent. */
export type ActionDispatch = (name: string, sourceComponentId: ComponentId, context: Record<string, unknown>) => void;

/** Two-way binding write to the local data model. */
export type DataChangeDispatch = (path: string, value: unknown) => void;

/** Creates and tags an entity for a component's object. */
export type EntityFactory<E, O> = (
  object: O,
  parent: E,
  tag: { key: string; componentId: ComponentId; component: string }
) => E;

/** The parts of a Surface the renderer reads. */
export interface RenderableSurface {
  rootId: ComponentId | null;
  components: Map<ComponentId, A2UIComponent>;
  dataModel: Record<string, unknown>;
  dataUpdateTimestamps: Record<string, number>;
}

export interface XRSurfaceRendererOptions<E, O> {
  surfaceId: SurfaceId;
  catalogId: CatalogId;
  registry: ComponentRegistry<XRComponent<E, O>>;
  /** Entity the root component mounts under. */
  root: E;
  createEntity: EntityFactory<E, O>;
  dispatch: ActionDispatch;
  onDataChange: DataChangeDispatch;
  /** The user dropped the instance `key` on a container (see XRComponentProps.onMove). */
  move?: (key: string, to: { surfaceId: string; key: string }, index: number) => MoveContext | MoveRefusal;
  /** Whether moving instance `key` into that container would be allowed. */
  canMove?: (key: string, to: { surfaceId: string; key: string }) => boolean;
  /**
   * A component's function call (a control's `functionCall` action): run by
   * the host, as it runs one the agent invokes. Without it, the renderer
   * applies data-model writes and sends actions itself.
   */
  runFunction?: (call: FunctionCall, sourceId: ComponentId, scopeData: unknown) => void;
}

interface NodeRecord<E, O> {
  /** The limit fitHeight last gave this list, millimetres (undefined: never; null: its usual most). */
  fitLimit?: number | null;
  key: string;
  componentId: ComponentId;
  type: string;
  node: XRNode<E, O>;
  parentKey: string | null;
  depth: number;
  childKeys: string[];
  /** The component's props with data bindings resolved, and its template item (for gesture hooks). */
  props: Record<string, unknown>;
  scopeData: unknown;
  /** For an instance made from a template: its item's data path. */
  path?: string;
  /** Its size when its container last laid it out (see relayout). */
  size?: { width: number; height: number };
}

/**
 * How much a list's fitted length must change before it is fitted again:
 * 2 cm, or a tenth of it, whichever is more (see fitHeight).
 */
const FIT_STEADY_MM = 20;
const FIT_STEADY_SHARE = 0.1;

/** Sizes closer than this (metres) are the same, so rounding never relays out every frame. */
const SIZE_EPSILON = 1e-4;

function sameSize(a: { width: number; height: number } | undefined, b: { width: number; height: number } | undefined): boolean {
  if (!a || !b) return a === b;
  return Math.abs(a.width - b.width) < SIZE_EPSILON && Math.abs(a.height - b.height) < SIZE_EPSILON;
}

function sizeSnapshot(size: { width: number; height: number } | undefined): { width: number; height: number } | undefined {
  return size ? { width: size.width, height: size.height } : undefined;
}

/** Counters for tests and the debug overlay. */
export interface RenderStats {
  mounted: number;
  updated: number;
  disposed: number;
}

export class XRSurfaceRenderer<E, O> {
  private readonly opts: XRSurfaceRendererOptions<E, O>;
  private readonly records = new Map<string, NodeRecord<E, O>>();
  private visited = new Set<string>();
  private warnedMissing = new Set<string>();
  private rootKey: string | null = null;
  readonly stats: RenderStats = { mounted: 0, updated: 0, disposed: 0 };

  constructor(options: XRSurfaceRendererOptions<E, O>) {
    this.opts = options;
  }

  /** Render (or re-render) the surface. */
  render(surface: RenderableSurface): void {
    this.visited = new Set();
    this.rootKey = surface.rootId;
    if (surface.rootId && surface.components.has(surface.rootId)) {
      this.walk(surface.rootId, surface, this.opts.root, null, 0, undefined, undefined, '');
    }
    // Dispose everything no longer reached, deepest first.
    const stale = [...this.records.values()].filter((r) => !this.visited.has(r.key)).sort((a, b) => b.depth - a.depth);
    for (const r of stale) this.disposeRecord(r);
  }

  /**
   * Lay out again the containers of anything whose size changed since it was
   * laid out: text measured a frame after it was set (a card whose title the
   * agent changed with updateDataModel grows), a picture that loaded. Each
   * container above a change is laid out once, innermost first, so the
   * containers' own new sizes reach theirs in the same pass. Call every
   * frame; returns whether anything was laid out.
   */
  relayout(): boolean {
    const containers = new Map<string, NodeRecord<E, O>>();
    for (const r of this.records.values()) {
      const size = r.node.size;
      if (sameSize(size, r.size)) continue;
      r.size = sizeSnapshot(size);
      for (let p = r.parentKey ? this.records.get(r.parentKey) : undefined; p; p = p.parentKey ? this.records.get(p.parentKey) : undefined) {
        containers.set(p.key, p);
      }
    }
    if (containers.size === 0) return false;
    for (const p of [...containers.values()].sort((a, b) => b.depth - a.depth)) {
      p.node.layoutChildren?.(p.childKeys.map((k) => this.records.get(k)?.node).filter((n): n is XRNode<E, O> => n !== undefined));
      p.size = sizeSnapshot(p.node.size);
    }
    return true;
  }

  /** The node for an instance key (the component id outside templates). */
  getNode(key: string): XRNode<E, O> | undefined {
    return this.records.get(key)?.node;
  }

  /** An instance's resolved props, type and template item (the data it was rendered from). */
  resolved(key: string): { component: string; props: Record<string, unknown>; scopeData: unknown } | undefined {
    const r = this.records.get(key);
    return r ? { component: r.type, props: r.props, scopeData: r.scopeData } : undefined;
  }

  /** What the host needs to move an instance, or into it. */
  instance(key: string): InstanceInfo | undefined {
    const r = this.records.get(key);
    if (!r) return undefined;
    const definition = this.opts.registry.getComponent(this.opts.catalogId, r.type);
    return {
      componentId: r.componentId,
      type: r.type,
      parentKey: r.parentKey,
      ...(r.path ? { path: r.path } : {}),
      props: r.props,
      takes: (thing) => (definition?.accepts ?? []).includes(thing.type) && (r.node.takes?.(thing) ?? true),
      movable: definition?.movable === true,
      room: r.node.room?.() ?? Infinity,
    };
  }

  /** The component types above an instance, nearest first. */
  private ancestorTypes(parentKey: string | null): string[] {
    const types: string[] = [];
    for (let k = parentKey; k !== null; ) {
      const r = this.records.get(k);
      if (!r) break;
      types.push(r.type);
      k = r.parentKey;
    }
    return types;
  }

  /**
   * The instance key of a component (by its id) or of a list item's instance
   * (by its data path), when exactly one is drawn: the agent names things by
   * id or path, the host moves instances.
   */
  keyOf(ref: { componentId?: string; path?: string }): string | undefined {
    const path = ref.path?.replace(/\/+$/, '');
    const found = [...this.records.values()].filter((r) =>
      path !== undefined ? r.path === path && r.parentKey !== null && this.records.get(r.parentKey)?.path !== path : r.componentId === ref.componentId);
    return found.length === 1 ? found[0]!.key : undefined;
  }

  /** The root component's instance key, once rendered. */
  get rootKeyId(): string | null {
    return this.rootKey && this.records.has(this.rootKey) ? this.rootKey : null;
  }

  /**
   * Keep the surface no taller than `budget` (metres at the reference
   * distance) by shortening its lists (they scroll sooner), shared between
   * them by their usual lengths and never below their longest item; null
   * gives them back their usual most. What is not a list keeps its size.
   * Returns true when a list's limit changed.
   */
  fitHeight(budget: number | null): boolean {
    const fits = new Map<string, { usual: number; least: number }>();
    for (const r of this.records.values()) {
      const range = r.node.limitLength ? r.node.lengthRange : null;
      if (range) fits.set(r.key, range);
    }
    // Only the outermost: a column in a column that flows is moved with it, not fitted again.
    const outermost = (r: NodeRecord<E, O>) => {
      for (let k = r.parentKey; k !== null; k = this.records.get(k)?.parentKey ?? null) if (fits.has(k)) return false;
      return true;
    };
    const lists = [...this.records.values()].filter((r) => fits.has(r.key) && outermost(r));
    // One that was fitted and is now inside another goes back to its usual length.
    for (const r of this.records.values()) {
      if (!lists.includes(r) && r.fitLimit !== undefined && r.fitLimit !== null && r.node.limitLength) {
        r.fitLimit = null;
        r.node.limitLength(null);
      }
    }
    const root = this.rootKey ? this.records.get(this.rootKey) : undefined;
    if (lists.length === 0 || !root?.node.size) return false;
    const ranges = lists.map((r) => fits.get(r.key)!);
    const usual = ranges.reduce((sum, r) => sum + r.usual, 0);
    let limits: Array<number | null>;
    if (budget === null) limits = lists.map(() => null);
    else {
      // The rest of the surface keeps its size; the lists share what is left.
      const now = lists.reduce((sum, r) => sum + (r.node.size?.height ?? 0), 0);
      const fixed = root.node.size.height - now;
      const room = budget - fixed;
      limits = room >= usual - 1e-4 ? lists.map(() => null) : ranges.map((r) => Math.max(r.least, (Math.max(0, room) * r.usual) / Math.max(usual, 1e-6)));
    }
    let changed = false;
    lists.forEach((r, i) => {
      const limit = limits[i]!;
      const key = limit === null ? null : Math.round(limit * 1000);
      if (r.fitLimit === key) return;
      // Only a real change: the budget moves with every small turn of the head, and a list that
      // followed it showed and hid its last item over and over (14 Nov 2026).
      const before = r.fitLimit;
      if (typeof before === 'number') {
        const margin = Math.max(FIT_STEADY_MM, before * FIT_STEADY_SHARE);
        if (key !== null && Math.abs(key - before) < margin) return;
        if (key === null && budget !== null && (fits.get(r.key)?.usual ?? 0) * 1000 - before < margin) return;
      }
      r.fitLimit = key;
      r.node.limitLength!(limit);
      changed = true;
    });
    return changed;
  }

  /** The root component's node, once rendered. Its `size` is the surface's footprint. */
  /** Whether any of the surface's rendered components is a solid thing (see XRComponent.solid). */
  holdsSolids(): boolean {
    for (const r of this.records.values()) {
      if ((r.node.solid ?? this.opts.registry.getComponent(this.opts.catalogId, r.type)?.solid) === true) return true;
    }
    return false;
  }

  rootNode(): XRNode<E, O> | undefined {
    return this.rootKey ? this.records.get(this.rootKey)?.node : undefined;
  }

  /** Instance keys currently mounted. */
  keys(): string[] {
    return [...this.records.keys()];
  }

  dispose(): void {
    const all = [...this.records.values()].sort((a, b) => b.depth - a.depth);
    for (const r of all) this.disposeRecord(r);
  }

  private walk(
    componentId: ComponentId,
    surface: RenderableSurface,
    parentEntity: E,
    parentKey: string | null,
    depth: number,
    scopeData: unknown,
    scopeBasePath: string | undefined,
    suffix: string
  ): XRNode<E, O> | null {
    const def = surface.components.get(componentId);
    if (!def) return null; // may arrive in a later updateComponents batch

    const key = suffix ? `${componentId}#${suffix}` : componentId;
    if (this.visited.has(key)) {
      console.warn(`[Freesail] Component '${componentId}' is reachable from more than one parent; rendering it once.`);
      return null;
    }

    const { catalogId, registry } = this.opts;
    const Component = registry.getComponent(catalogId, def.component);
    if (!Component) {
      if (!this.warnedMissing.has(def.component)) {
        this.warnedMissing.add(def.component);
        console.warn(`[Freesail] No XR implementation for ${def.component} in ${catalogId}`);
      }
      return null;
    }

    const resolved = resolveDataBindings(def, surface.dataModel, surface.dataUpdateTimestamps, catalogId, registry, scopeData, scopeBasePath);
    const { cleanProps, meta } = extractMeta(resolved, surface.dataModel, componentId);
    const visibilityOverride = meta.getComponentState('visible');
    const visible = visibilityOverride != null ? visibilityOverride : cleanProps['visible'];
    if (visible === false || visible === 'false') return null;

    const props = this.buildProps(def, cleanProps, meta, surface.dataModel, scopeData, key);

    let record = this.records.get(key);
    if (record && (record.type !== def.component || record.parentKey !== parentKey)) {
      this.disposeSubtree(record);
      record = undefined;
    }
    if (record) {
      record.node.update(props);
      record.props = cleanProps;
      record.scopeData = scopeData;
      record.path = scopeBasePath;
      this.stats.updated++;
    } else {
      const node = Component(props);
      const ctx: XRMountContext<E, O> = {
        surfaceId: this.opts.surfaceId,
        componentId,
        key,
        inside: this.ancestorTypes(parentKey),
        createEntity: (object3D, parent) =>
          this.opts.createEntity(object3D, parent, { key, componentId, component: def.component }),
      };
      node.mount(ctx, parentEntity);
      record = { key, componentId, type: def.component, node, parentKey, depth, childKeys: [], props: cleanProps, scopeData, path: scopeBasePath };
      this.records.set(key, record);
      this.stats.mounted++;
    }
    this.visited.add(key);

    // What it sits in, before its own children are laid out (a slot in a day stacks its cards).
    const parent = parentKey ? this.records.get(parentKey) : undefined;
    record.node.nestedIn?.(parent?.type ?? null, parent?.props);

    // Children mount under this node's entity (containers), else alongside it.
    const childParent = record.node.entity ?? parentEntity;
    const childNodes: XRNode<E, O>[] = [];
    const childKeys: string[] = [];
    const visitChild = (childId: ComponentId, childScope: unknown, childBase: string | undefined, childSuffix: string) => {
      const child = this.walk(childId, surface, childParent, key, depth + 1, childScope, childBase, childSuffix);
      if (child) {
        childNodes.push(child);
        childKeys.push(childSuffix ? `${childId}#${childSuffix}` : childId);
      }
    };

    if (def.child) {
      visitChild(def.child, scopeData, scopeBasePath, suffix);
    } else if (Array.isArray(def.children)) {
      for (const childId of def.children) visitChild(childId, scopeData, scopeBasePath, suffix);
    } else if (def.children && typeof def.children === 'object' && 'componentId' in def.children) {
      const template = def.children;
      const listPath = !template.path.startsWith('/') && scopeBasePath ? `${scopeBasePath}/${template.path}` : template.path;
      const list = getDataAtPath(surface.dataModel, listPath);
      if (Array.isArray(list)) {
        list.forEach((item, index) => {
          const itemKey = String((item as { id?: unknown } | null)?.id ?? index);
          visitChild(template.componentId, item, `${listPath}/${index}`, suffix ? `${suffix}/${itemKey}` : itemKey);
        });
      }
    }
    record.childKeys = childKeys;
    record.node.layoutChildren?.(childNodes);
    record.size = sizeSnapshot(record.node.size);
    return record.node;
  }

  private buildProps(
    def: A2UIComponent,
    cleanProps: Record<string, unknown>,
    meta: XRComponentProps['meta'],
    dataModel: Record<string, unknown>,
    scopeData: unknown,
    key: string
  ): XRComponentProps {
    const { catalogId, registry, dispatch, onDataChange } = this.opts;
    return {
      onMove: (to, index) => this.opts.move?.(key, to, index) ?? 'not-accepted',
      canMove: (to) => this.opts.canMove?.(key, to) ?? false,
      component: { ...def, ...cleanProps },
      meta,
      dataModel,
      scopeData,
      onAction: (name, context) => {
        dispatch(name, def.id, resolveActionContext(context, dataModel, catalogId, registry, scopeData));
      },
      onDataChange,
      onFunctionCall: (call) => {
        if (this.opts.runFunction) {
          this.opts.runFunction(call, def.id, scopeData);
          return;
        }
        const result = evaluateFunction(call, dataModel, catalogId, registry, scopeData);
        if (!isFreesailSideEffect(result)) return;
        if (result._effect === 'dataModelUpdate') onDataChange(result.path, result.value);
        const action = result._effect === 'actionDispatch' ? { name: result.name, context: result.context } : result.action;
        if (action) dispatch(action.name, def.id, action.context ?? {});
      },
    };
  }

  private disposeSubtree(record: NodeRecord<E, O>): void {
    for (const childKey of record.childKeys) {
      const child = this.records.get(childKey);
      if (child && child.parentKey === record.key) this.disposeSubtree(child);
    }
    this.disposeRecord(record);
  }

  private disposeRecord(record: NodeRecord<E, O>): void {
    if (!this.records.has(record.key)) return;
    this.records.delete(record.key);
    try {
      record.node.dispose();
    } catch (err) {
      console.error(`[Freesail] Error disposing ${record.type} '${record.key}':`, err);
    }
    this.stats.disposed++;
  }
}
