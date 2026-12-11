// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview @freesail-community/weather-xr-catalog-iwsdk
 *
 * The Weather Catalog for headsets, implemented for IWSDK: the same
 * components and properties as the 2D Weather Catalog (WeatherCard,
 * ForecastPanel and ForecastRow, readings, alerts, sunrise and sunset), drawn
 * with Meta's Horizon Kit panels and small 3D weather icons, with Row,
 * Column, Card and Text from the Freesail XR catalog.
 *
 * @example
 * ```ts
 * import { FreesailXR } from '@freesail/iwsdk';
 * import { XRCatalog } from '@freesail/xr-catalog-iwsdk';
 * import { WeatherXrCatalog } from '@freesail-community/weather-xr-catalog-iwsdk';
 *
 * new FreesailXR({ world, catalogs: [XRCatalog, WeatherXrCatalog] }).start();
 * ```
 */

import type { CatalogDefinition } from '@freesail/iwsdk';
import { weatherXrCatalogComponents } from './components/components.js';
import { weatherXrCatalogFunctions } from './functions/functions.js';
import catalogSchema from './weather-xr-catalog.json';

export const WeatherXrCatalog: CatalogDefinition = {
  namespace: catalogSchema.catalogId,
  schema: catalogSchema,
  components: weatherXrCatalogComponents,
  functions: weatherXrCatalogFunctions,
  requireGestures: true,
};

export { weatherXrCatalogComponents } from './components/components.js';
export { WeatherIcon3D } from './components/icon3d.js';
