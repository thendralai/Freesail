// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The spatial wire format, from @freesail/core
 *
 * The `spatial` block and the `environment` block are part of the protocol,
 * so they live in @freesail/core. They are re-exported here so spatial code
 * imports everything from one place.
 */

export {
  ANCHOR_KINDS,
  ANCHOR_KEYWORDS,
  SURFACE_ORIENTATIONS,
  INPUT_MODES,
  DEFAULT_ANCHOR,
  type AnchorKind,
  type AnchorKeyword,
  type AnchorSpec,
  type AnchorRequest,
  type AnchorTarget,
  type SurfaceOrientation,
  type SpatialBlock,
  type InputMode,
  DEVICE_PROFILE_ID_PATTERN,
  DEVICE_TRAITS,
  type DeviceProfileId,
  type DeviceTrait,
  type EnvironmentDevice,
  type PointedAt,
  type Environment,
} from '@freesail/core';
