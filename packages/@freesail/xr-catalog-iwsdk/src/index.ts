// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview @freesail/xr-catalog-iwsdk
 *
 * The Freesail XR catalog, IWSDK implementation: physical, hands-first
 * components (cards you pick up, slots you drop them on). The catalog schema
 * is platform-neutral; only the rendering is IWSDK-specific.
 *
 * @example
 * ```ts
 * import { FreesailXR } from '@freesail/iwsdk';
 * import { XRCatalog } from '@freesail/xr-catalog-iwsdk';
 *
 * new FreesailXR({ world, catalogs: [XRCatalog] }).start();
 * ```
 */

import type { CatalogDefinition } from '@freesail/iwsdk';
import { xrCatalogComponents } from './components/components.js';
import { xrCatalogFunctions } from './functions/functions.js';
import { includedComponents, includedFunctions } from './includes/generated-includes.js';
import catalogSchema from './xr-catalog.json';

export const XRCatalog: CatalogDefinition = {
  namespace: catalogSchema.catalogId,
  schema: catalogSchema,
  components: { ...includedComponents, ...xrCatalogComponents },
  functions: { ...includedFunctions, ...xrCatalogFunctions },
  requireGestures: true,
};

/** The same catalog under the name the Freesail CLI derives from this package's name, so other XR catalogs can include its components. */
export const XrCatalog = XRCatalog;

export { Button, Card, CARD_CONTENT_SCALE, Column, Dial, Dialog, FluidGrid, ProgressBar, PushButton, Row, setCardBack, settleTurns, Slider, Slot, Socket, Switch, Toggle, xrCatalogComponents } from './components/components.js';
export { xrCatalogFunctions } from './functions/functions.js';
export { useCatalogModels, setModelLoader, hasModel, type ModelPart, type ModelSpec, type ModelLoader } from './models.js';
