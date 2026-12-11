// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Weather XR catalog functions: none of its own; formatString,
 * formatNumber, formatDate and now come from the XR catalog.
 */

import type { FunctionImplementation } from '@freesail/core';
import { includedFunctions } from '../includes/generated-includes.js';

export const weatherXrCatalogFunctions: Record<string, FunctionImplementation> = {
  ...includedFunctions,
};
