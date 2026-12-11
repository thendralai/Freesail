// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail IWSDK — component contract
 *
 * The XR component contract from @freesail/xr with IWSDK's types: a node
 * mounts IWSDK entities holding three.js objects. A spatial component is a
 * factory `(props) => SpatialNode`; the renderer mounts each node once, then
 * calls `update()` on every data-model or component change, so entities are
 * never rebuilt for a data update.
 */

import type { FunctionImplementation } from '@freesail/core';
import type { XRCatalogDefinition, XRComponent, XRComponentProps, XRMountContext, XRNode } from '@freesail/xr';
import type { Entity, Object3D } from '@iwsdk/core';

export type { FunctionImplementation };

/** Props passed to every spatial component, with data bindings resolved. */
export type SpatialComponentProps = XRComponentProps;

/** What a node gets when it is mounted. `createEntity` makes a transform entity tagged with FreesailId. */
export type SpatialMountContext = XRMountContext<Entity, Object3D>;

/** One rendered A2UI component in the IWSDK scene. */
export type SpatialNode = XRNode<Entity, Object3D>;

/** A spatial component factory, with its gesture contract. */
export type SpatialComponent = XRComponent<Entity, Object3D>;

/**
 * A catalog: its JSON schema plus IWSDK implementations. Same shape as the
 * Lit and React CatalogDefinition, so the Freesail CLI and gateway treat it
 * the same way.
 */
export type CatalogDefinition = XRCatalogDefinition<SpatialComponent>;

export {
  type FreesailSideEffect,
  isFreesailSideEffect,
  dispatchAction,
  setComponentState,
} from '@freesail/core';
