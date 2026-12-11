// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview What an IWSDK entity is in Freesail, for gestures
 *
 * Gestures themselves (the log, `emitGesture`, `onGesture`) are in
 * @freesail/xr; this maps an entity to the component it belongs to.
 */

import type { Entity } from '@iwsdk/core';
import type { GestureTarget } from '@freesail/xr';
import { FreesailId } from '../ecs.js';

/** What an entity is in Freesail, if anything. */
export function targetOf(entity: Entity | undefined): GestureTarget | undefined {
  try {
    if (!entity?.hasComponent(FreesailId)) return undefined;
    const surfaceId = entity.getValue(FreesailId, 'surfaceId') ?? '';
    const componentId = entity.getValue(FreesailId, 'componentId') ?? '';
    if (!surfaceId || !componentId) return undefined;
    return {
      surfaceId,
      componentId,
      key: entity.getValue(FreesailId, 'key') || componentId,
      component: entity.getValue(FreesailId, 'component') ?? '',
    };
  } catch {
    // A world without Freesail's components (reporting must never break a gesture).
    return undefined;
  }
}

/** A readable name for what an entity is in Freesail: surface/instance key. */
export function targetName(entity: Entity | undefined): string | undefined {
  const t = targetOf(entity);
  return t ? `${t.surfaceId}/${t.key}` : undefined;
}
