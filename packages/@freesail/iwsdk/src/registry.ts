// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail IWSDK — component registry
 *
 * The generic registry lives in @freesail/core and the gesture-contract check
 * in @freesail/xr; this package instantiates them with `SpatialComponent`.
 */

import { ComponentRegistry } from '@freesail/core';
import { registerXRCatalog } from '@freesail/xr';
import type { CatalogDefinition, SpatialComponent } from './types.js';

/** Registry of all XR catalogs and their IWSDK components. */
export const registry = new ComponentRegistry<SpatialComponent>();

/**
 * Register a catalog. Throws if an XR catalog has a component without a
 * valid gesture contract (both a near and a far gesture, or display-only).
 */
export function registerCatalog(def: CatalogDefinition, target: ComponentRegistry<SpatialComponent> = registry): void {
  registerXRCatalog(def, target);
}
