// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview @freesail/iwsdk — Freesail XR renderer for IWSDK
 *
 * Renders agent-composed A2UI surfaces into an Immersive Web SDK world for
 * VR/AR headsets. Everything that isn't drawing (the connection, placement,
 * comfort, the spatial model, gestures to actions, the conversation) is
 * @freesail/xr's; this package is its IWSDK platform: entities, systems,
 * input, the camera and the room.
 *
 * @example
 * ```ts
 * import { World } from '@iwsdk/core';
 * import { FreesailXR } from '@freesail/iwsdk';
 * import { XRCatalog } from '@freesail/xr-catalog-iwsdk';
 *
 * const world = await World.create(container, options);
 * const freesail = new FreesailXR({ world, gateway: '', catalogs: [XRCatalog] });
 * freesail.start();
 * ```
 */

export { FreesailXR, type FreesailXROptions } from './freesail-xr.js';
export { drawsSomething, DROP_OUTLINE_NAME } from './drawn.js';
export { type AssistantComponent, type AssistantOptions, type AssistantProps } from './assistant.js';
export { registerTalkTarget } from './affordances/talk.js';
export { PointerRaySystem } from './affordances/pointer-ray.js';
export { NearFarSystem, applyNearRanges } from './affordances/near-far.js';
export { PressSystem, FreesailPressable, registerPressable, unregisterPressable, keepPointerToSelf, quietPresses, type PressHandler } from './affordances/press.js';
export { registerDrag, type DragHandler } from './affordances/drag.js';
export { SpatialSurfaceRenderer, type EntityFactory } from './render-tree.js';
export { registry, registerCatalog } from './registry.js';
export { FreesailAnchor, FreesailId, FreesailSurface, FreesailSlot, FreesailToken } from './ecs.js';
export { anchorReading, readRoom } from './scene.js';
export { metaDeviceProfile, isMetaBrowser } from './meta-devices.js';
export {
  TokenSlotSystem,
  settleReleases,
  TAP_SETTLE_MS,
  registerToken,
  unregisterToken,
  setLayoutPosition,
  isHeld,
  chooseGrabMode,
  type TokenHandler,
  type DropTarget,
} from './affordances/tokens.js';
export type {
  SpatialComponent,
  SpatialComponentProps,
  SpatialMountContext,
  SpatialNode,
  CatalogDefinition,
  FunctionImplementation,
} from './types.js';
export { type FreesailSideEffect, isFreesailSideEffect, dispatchAction, setComponentState } from './types.js';
export { TickerSystem, registerTicker, type Ticker, type TickContext } from './affordances/ticker.js';
export { registerScrollable, scrollAt, scrollInSight, swipeOn, type Scrollable } from './affordances/scrollables.js';
export { ThumbSwipes, SWIPE_BUTTONS, type SwipeDirection, type ThumbSwipe } from './affordances/thumb-swipes.js';
export { targetOf, targetName } from './affordances/gesture-target.js';
export { ViewCamera } from './affordances/camera.js';
export { createSurfaceHandle, type SurfaceHandle } from './affordances/surface-handle.js';
export { PointMarkers } from './affordances/point-marker.js';
export { playCue, setCueAudio, type Cue } from './sounds.js';
export { popHeart, HEART_RED } from './affordances/heart.js';
export { pinchingHands, PinchingHands, PINCH_GRACE_MS, STUCK_PINCH_MS, TIPS_HOLD_MS } from './affordances/pinching-hands.js';
export type { HandleAffordance, HandleAffordanceContext, HandleAffordanceFactory, Hand } from './affordances/handle-affordance.js';
