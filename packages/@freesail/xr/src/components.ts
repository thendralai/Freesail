// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The XR component contract, for every renderer
 *
 * An XR component is a factory `(props) => XRNode`. A renderer mounts each
 * node once, then calls `update()` on every data-model or component change,
 * so a platform's objects are never rebuilt for a data update.
 *
 * The contract is generic over the platform's types: `E` is what a renderer
 * builds the scene from (an IWSDK entity, a GameObject handle) and `O` is
 * the native object put into it (a three.js Object3D). @freesail/iwsdk fixes
 * them as `XRNode<Entity, Object3D>`.
 */

import type {
  A2UIComponent,
  CatalogId,
  ComponentId,
  ComponentMeta,
  ComponentRegistry,
  FunctionCall,
  FunctionImplementation,
  MoveContext,
  SurfaceId,
} from '@freesail/core';
import type { MoveRefusal, MovingThing } from './move.js';
import { validateGestureContract, type GestureContract } from './gestures.js';

/** Props passed to every XR component, with data bindings resolved. */
export interface XRComponentProps {
  /** The component definition (resolved bindings, no `__` keys). */
  component: A2UIComponent;
  /** Bindings, update timestamps and component-state overrides. */
  meta: ComponentMeta;
  /** The surface's data model. */
  dataModel: Record<string, unknown>;
  /** Scope data inside a template iteration. */
  scopeData?: unknown;
  /** Dispatch a discrete action to the agent. Context bindings are resolved for you. */
  onAction: (name: string, context: Record<string, unknown>) => void;
  /** Write to the local data model (two-way binding). Local only. */
  onDataChange: (path: string, value: unknown) => void;
  /** Run a client-side function call (LocalAction). */
  onFunctionCall: (call: FunctionCall) => void;
  /**
   * The user dropped this (movable) component on a container: `to` names the
   * container's surface and instance key, `index` its position there. The
   * host moves it at once and returns what to add to its action's context,
   * or why it refused (then nothing changes and nothing should be sent).
   */
  onMove: (to: { surfaceId: string; key: string }, index: number) => MoveContext | MoveRefusal;
  /** Whether a move into that container would be allowed (the same checks, changing nothing). */
  canMove: (to: { surfaceId: string; key: string }) => boolean;
}

/** What a node gets when it is mounted. */
export interface XRMountContext<E, O> {
  surfaceId: SurfaceId;
  /** The A2UI component id. */
  componentId: ComponentId;
  /** Unique key for this instance (differs from the id inside templates). */
  key: string;
  /**
   * The component types it sits inside, nearest first (`['Column', 'Card', 'Row']`):
   * a controller is drawn as a panel control inside a Card and as a physical
   * one elsewhere (one name per job, a form per place). Fixed for the node's
   * life: a node whose parent changes is mounted again.
   */
  inside: readonly string[];
  /**
   * Create an entity for `object` under `parent`, tagged with the surface and
   * component it belongs to, so actions, hit tests and debugging map back to
   * A2UI ids.
   */
  createEntity(object: O, parent: E): E;
}

/** One rendered A2UI component in the scene. */
export interface XRNode<E, O> {
  /** Build entities under `parent`. Called once. */
  mount(ctx: XRMountContext<E, O>, parent: E): void;
  /** Apply new props without rebuilding. */
  update(props: XRComponentProps): void;
  /** Destroy entities and release resources. */
  dispose(): void;
  /** The node's entity; children of container components mount under it. */
  readonly entity?: E;
  /**
   * Footprint of the node's content, metres, for parent layout. Laid out as
   * seen from the reference distance (1 m): the host scales the surface for
   * where it really is, so 1 metre here is 1000 dmm.
   */
  readonly size?: { width: number; height: number };
  /**
   * The widest the node may be, metres at the reference distance, set by the
   * container it is in (a card's inside, a gallery's cell). Text wraps and
   * pictures shrink to fit; nodes that cannot change their width ignore it.
   */
  fitWidth?(width: number): void;
  /**
   * For what can be made shorter: a list that scrolls up and down, or a
   * column in a card that flows into columns beside. How tall it is at its
   * usual most (`usual`) and the least it can be (its tallest item), metres
   * at the reference distance. Null when it can't (a list that runs across,
   * a column of one).
   */
  readonly lengthRange?: { usual: number; least: number } | null;
  /**
   * For such a node: the tallest it may be now, metres (a surface too tall to
   * take in without moving the head is made shorter); null: its usual most.
   */
  limitLength?(longest: number | null): void;
  /** A heading: never the last thing in a column a tall column flows into (see flowColumns). */
  readonly keepsWithNext?: boolean;
  /**
   * Whether this one is a solid thing, where it differs from its component
   * (XRComponent.solid): a slot is solid as a bucket or a bottle, not as a flat
   * tray of cards.
   */
  readonly solid?: boolean;
  /** For a container: how many more it can hold (unlimited when absent). */
  room?(): number;
  /**
   * For a container: whether this instance takes this thing, when that is
   * narrower than its definition's `accepts`: what its variant can hold
   * (a bottle takes marbles), and its `holds` (only the blue marble).
   */
  takes?(thing: MovingThing): boolean;
  /** Called with its parent's component type and props (null at a surface's root), each render, before its children are laid out. */
  nestedIn?(parentType: string | null, parentProps?: Record<string, unknown>): void;
  /**
   * On a surface's root node: 'angular' (default) keeps the content's angular
   * size wherever it is placed (panels, cards, text, media); 'physical' keeps
   * its size in metres (real objects such as a desk microphone).
   */
  readonly sizing?: 'angular' | 'physical';
  /**
   * On a surface's root node: where its origin is. 'centre' (default): laid
   * out around it, as all catalog content is. 'base': built up from it (a
   * birdhouse on its post, a microphone on its stand). A surface standing on
   * a table or floor is lifted by half its height unless its origin is its base.
   */
  readonly origin?: 'centre' | 'base';
  /** Containers: position child nodes (local, metres) after each render. */
  layoutChildren?(children: readonly XRNode<E, O>[]): void;
}

/**
 * An XR component factory. XR components declare a gesture contract;
 * registration fails without a valid one.
 */
export type XRComponent<E, O> = ((props: XRComponentProps) => XRNode<E, O>) & {
  gestures?: GestureContract;
  /** For containers: the component types it holds (part of its definition, not the agent's to set). */
  accepts?: readonly string[];
  /** Whether the user can move it into another container that accepts it. */
  movable?: boolean;
  /**
   * A solid thing in the room (a piece, a slot, a push button, a lever, a
   * knob), drawn at its real size. A surface holding one keeps one size
   * wherever it is (the user's `steadySolids` preference), so it doesn't grow
   * or shrink as it moves: the user brings it nearer to see it bigger.
   */
  solid?: boolean;
};

/**
 * A catalog: its JSON schema plus a platform's implementations. Same shape as
 * the Lit and React CatalogDefinition, so the Freesail CLI and gateway treat
 * it the same way.
 */
export interface XRCatalogDefinition<C> {
  /** Catalog id (namespace), e.g. `https://freesail.ai/catalogs/xr-catalog-v1.json`. */
  namespace: string;
  /** The prepared catalog JSON. Omit for client-only catalogs not advertised to the agent. */
  schema?: any;
  components: Record<string, C>;
  functions?: Record<string, FunctionImplementation>;
  /** Require a gesture contract on every component (XR catalogs). */
  requireGestures?: boolean;
}

/**
 * Register a catalog in a renderer's registry. Throws if an XR catalog has a
 * component without a valid gesture contract (both a near and a far gesture,
 * or display-only).
 */
export function registerXRCatalog<C extends { gestures?: GestureContract }>(
  def: XRCatalogDefinition<C>,
  registry: ComponentRegistry<C>,
): void {
  if (def.requireGestures) {
    const errors = Object.entries(def.components)
      .map(([name, component]) => validateGestureContract(name, component.gestures))
      .filter((e): e is string => e !== null);
    if (errors.length > 0) {
      throw new Error(`[Freesail] Catalog ${def.namespace} has components without a valid gesture contract:\n  ${errors.join('\n  ')}`);
    }
  }
  registry.registerCatalog(
    def.namespace as CatalogId,
    def.components,
    def.functions,
    def.schema as Record<string, unknown> | undefined
  );
}
