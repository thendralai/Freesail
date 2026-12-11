// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail IWSDK — the renderer walk with IWSDK's types
 *
 * The walk itself (diffing nodes by instance key, so a data-model change
 * never rebuilds entities) is @freesail/xr's XRSurfaceRenderer.
 */

import { XRSurfaceRenderer, type EntityFactory as XREntityFactory } from '@freesail/xr';
import type { Entity, Object3D } from '@iwsdk/core';

export type { ActionDispatch, DataChangeDispatch, RenderableSurface, RenderStats } from '@freesail/xr';
/** Creates and tags a transform entity. */
export type EntityFactory = XREntityFactory<Entity, Object3D>;

/** Renders one surface's components into an IWSDK world. */
export class SpatialSurfaceRenderer extends XRSurfaceRenderer<Entity, Object3D> {}
