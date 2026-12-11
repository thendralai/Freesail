// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview @freesail/xr - public API
 *
 * The platform-neutral foundation of Freesail XR: the host (connection,
 * surfaces, conversation, permissions, the spatial model, points, gestures to
 * actions), placement, comfort and sizing, the renderer walk, the room from
 * scene understanding, photos, and the interaction rules. A renderer for a
 * new platform implements XRPlatform and draws; @freesail/iwsdk is one. 2D
 * apps never need this package. The wire format
 * (the `spatial` and `environment` blocks) is part of @freesail/core and is
 * re-exported here.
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
} from './types.js';

export {
  type ValidationResult,
  type BuildEnvironmentInput,
  isAnchorKind,
  isSurfaceOrientation,
  validateSpatialBlock,
  parseAnchor,
  resolveSpatialBlock,
  buildEnvironment,
  validateEnvironment,
} from './validate.js';

export {
  NEAR_GESTURES,
  FAR_GESTURES,
  type NearGesture,
  type FarGesture,
  type GestureContract,
  validateGestureContract,
} from './gestures.js';

export {
  DEVICE_PROFILES,
  type ComfortLimits,
  type DeviceProfile,
  type GrantedFeatures,
  deviceProfile,
  deviceTraits,
  NARROW_VIEW_DEG,
  inputModesFor,
} from './profiles.js';

export * from './math.js';

export {
  type ViewerState,
  type HorizontalSceneSurface,
  type VerticalSceneSurface,
  type SceneSurface,
  type Presentation,
  type SurfacePose,
  type AnchorMode,
  type PlacementResult,
  type PlacedSurface,
  type PlacementInput,
  type FollowParams,
  placeInFrontOfUser,
  placeInFrontOfUserClear,
  placeOnHorizontal,
  TABLE_NEAREST,
  wallStandOff,
  placeOnVertical,
  chooseSurface,
  bearingFromViewer,
  inPlacementView,
  drawnPose,
  surfacesConflict,
  overlapsOnSurface,
  solvePlacement,
  liesAlong,
  NEAR_ANCHOR,
  FLAT_MAX_DEPTH,
  poseOnTangent,
  onFace,
  targetKind,
  anchorTargetsFromScene,
  placeableNow,
  TargetIdAllocator,
  followParamsFor,
  needsRefollow,
  aboveFloor,
  FLOOR_CLEARANCE,
  aboveTables,
  sightFloor,
  wallRoomHeight,
  SIGHT_DROP,
} from './placement.js';

export { stepTowards } from './motion.js';

export {
  REFERENCE_DISTANCE,
  TEXT_ROLES,
  MEDIA_ROLES,
  VIEW_SCALE_MIN,
  VIEW_SCALE_MAX,
  MIN_FIT_SHRINK,
  sizingDistance,
  FAR_FROM,
  FAR_GROWTH,
  MAX_SURFACE_ANGLE,
  MIN_ANGLE_SHRINK,
  VIEWPOINT_MOVE,
  VIEWPOINT_RISE,
  viewpointMoved,
  RESCALE_THRESHOLD,
  type TextRole,
  type MediaRole,
  type ViewScaleInput,
  textSize,
  mediaSize,
  MIN_HIT_DMM,
  HIT_AREA_DMM,
  DEFAULT_FRAME_RATE,
  pickFrameRate,
  isTextRole,
  isMediaRole,
  viewScale,
  usualScale,
  leastScale,
  obliquity,
  needsRescale,
} from './comfort.js';

export { AIR_LEAN, AIR_LEAN_DROP, FLAT_DROP, SLANT, SNAP_WALL_DISTANCE, SNAP_TABLE_HEIGHT, TILTS, snapDrop, clampCarry, clearInAir, cornersOf, fitOnTable, keepInSight, outOfWalls, inTheAir, settle, nextTilt, tilted, tiltOf, type DrawnSize, type DropResult, type SnapOptions, type Tilt } from './handling.js';

export {
  SPATIAL_SENSES,
  NO_SPATIAL_PERMISSIONS,
  DEFAULT_SPATIAL_PERMISSIONS,
  parseSpatialPermissions,
  isSpatialSense,
  whereabouts,
  gazeTarget,
  rayHit,
  buildSpatialModel,
  trackGaze,
  type SpatialSense,
  type SpatialPermissions,
  type SpatialModel,
  type SpatialModelInput,
  type Whereabouts,
  type RoomSurface,
  type RoomObject,
  type SurfaceReport,
  type SceneObject,
  type PlacedSurfaceInfo,
  type GazeSample,
  type RayHit,
} from './model.js';

export { PointTargets, POINT_TTL_MS, MAX_POINTS, POINTABLE_DEG, isPointingWhereLooking, placeBesidePoint, type PointTarget } from './points.js';

// The host and what a platform provides: everything an XR renderer does that isn't drawing.
export {
  XRHost,
  ASSISTANT_SURFACE,
  MAX_BEHIND,
  TAP_MOVE,
  labelTurn,
  CHAT_SURFACE,
  ASSISTANT_CATALOG_ID,
  ASSISTANT_COMPONENT,
  THREAD_SURFACES_KEY,
  NOTICE_COMPONENT,
  NOTICE_SURFACE,
  CHEST_TARGET,
  type ClientSurfaceOptions,
  type XRHostOptions,
  type KeyValueStore,
  type XRPlatform,
  type ViewerPose,
  type SurfaceView,
  type SurfaceViewOptions,
  type SurfaceContent,
  type SurfaceHandleView,
  type ResolvedComponent,
  type SpatialPermissionsControl,
  type XRPreferences,
  type XRPreferencesControl,
  XR_PREFERENCES,
  DEFAULT_XR_PREFERENCES,
} from './host.js';

// Components and rendering, generic over the platform's entity and object types.
export {
  registerXRCatalog,
  type XRComponent,
  type XRComponentProps,
  type XRMountContext,
  type XRNode,
  type XRCatalogDefinition,
} from './components.js';
export {
  XRSurfaceRenderer,
  type XRSurfaceRendererOptions,
  type ActionDispatch,
  type DataChangeDispatch,
  type EntityFactory,
  type RenderableSurface,
  type RenderStats,
  type InstanceInfo,
} from './render-tree.js';

// The room from scene understanding.
export { roomFromReadings, kindFromLabel, WEBXR_LABELS, TABLE_BAND, type LabelMeaning, type PlaneReading, type MeshReading } from './room.js';
export { frameOf, shiftBetween, shiftForNewOrigin, shiftPoint, shiftPose, type Shift, type SurfaceFrame } from './shift.js';
export { grantedFeatures, type XRSessionLike } from './profiles.js';

// Gestures and what they mean.
export {
  emitGesture,
  onGesture,
  gestureEvents,
  clearGestures,
  type SpatialGesture,
  type GestureKind,
  type GestureTarget,
} from './gesture-events.js';
export { gestureActions, type GestureAction, type GestureContext, type GestureHook } from './gesture-actions.js';

// Photos.
export {
  projectToPhoto,
  encodePhoto,
  DEFAULT_CAMERA_FOV,
  PHOTO_MAX_SIDE,
  type CapturedPhoto,
  type PhotoCamera,
  type PhotoCameraState,
  type PhotoFrame,
  type PhotoMark,
  type Quat,
} from './photo.js';

// Interaction rules: tokens and slots, the pointer ray, the grab bar, talk controls.
export {
  nextGrabMode,
  nextGrabModeByHand,
  HAND_NEAR_ENTER,
  HAND_NEAR_EXIT,
  inSlot,
  dropDepth,
  pinchForPiece,
  rayOffNearPieces,
  RAY_OFF_NEAR,
  RAY_ON_CLEAR,
  outsideOf,
  meantOver,
  type DropCandidate,
  settleStep,
  settleScale,
  isTap,
  holdingHand,
  turnsOver,
  TAP_MS,
  NEAR_ENTER,
  NEAR_EXIT,
  DROP_DEPTH,
  DROP_ABOVE,
  DROP_MARGIN,
  DROP_RAY_REACH,
  SETTLE_SPEED,
  PIECE_VARIANTS,
  PIECE_SIZES,
  SIZE_STEPS,
  SIZE_SCALES,
  SLOT_OPENINGS,
  OPENING_CLEARANCE,
  sizeStep,
  sizeScale,
  pieceSize,
  pieceGirth,
  fitsOpening,
  socketCanHold,
  type SizeStep,
  SLOT_VARIANTS,
  isPieceVariant,
  slotCanHold,
  type PieceVariant,
  type SlotVariant,
  type GrabMode,
} from './tokens.js';
export { rayVisual, IDLE_LENGTH, MAX_LENGTH, type Handedness, type RayInputs, type RayVisual } from './pointer-ray.js';
export { GRAB_RANGE, POINTING_BEYOND, POINTING_NEAR_RANGE, TOUCH_RANGE, nearRanges, type NearFarInputs, type NearPointer, type NearRanges } from './near-far.js';
export { HANDLE_GAP, HANDLE_HALF_LENGTH, barSides, handleOffset, handlePosition, sightCrosses, type HandleSide, type HandleState } from './surface-handle.js';
export { NOTICE_LINGER, NOTICE_SETTLE, NoticeBoard, surfaceTitle, type ChestItem, type NoticeKind, type PutAwayKind, type PutAwayPlace, type SurfaceNotice } from './put-away.js';
export { talkHandlers, type TalkMode, type TalkTargetOptions } from './talk.js';
export { PressGate, SESSION_SETTLE_MS, BUTTON_TRAVEL, stepButtonTravel } from './press.js';
export { LEVER_THROW, LEVER_PULL_MIN, LEVER_RELEASE_SETTLE, LeverPull, leverRest, stepLever, type LeverSettleOptions } from './lever.js';
export { isMoveRequest, moveRequest, type FunctionAnswer, type MoveRequest } from './invoke.js';
export { DIAL_DRAG_SWEEP, DIAL_RELEASE_SETTLE, DIAL_RIM_GRAB, DIAL_SWEEP, DialTurn, settledDialValue, dialAngle, dialRange, dialSteps, dialValueAt, formatDialValue, snapDialValue, stepDial, type DialRange } from './dial.js';
export { formatProgressNumber, progressOf, type Progress } from './progress.js';
// What a pinch on a surface's grab bar does: a plain carry by default.
export { PlainCarry, CARRY_START } from './plain-carry.js';
export type { SurfaceHandler, HeldSurface, SurfaceMoves, Throw, HandlerShowing } from './surface-handler.js';
export { LAYOUT_GAP, GALLERY_MAX_WIDTH, ROW_MAX_WIDTH, galleryColumns, grid, isAlign, stack, wrapRow, flowColumns, COLUMN_GAP, type Align, type Laid, type Size } from './layout.js';
export { FLOAT_GAP, FLOAT_SHARE, floatPairs, floatSplit, floatWidth, type FloatKind, type FloatPair, type FloatSide } from './float.js';
export { LIST_HINT_ROOM, LIST_MAX_HEIGHT, SWIPE_SIGHT_DEG, clampScroll, inSight, listLength, itemsInView, maxScroll, pageScroll, scrollHints, settleScroll, snapScroll, type InSight, type ListItemSpan } from './scroll.js';
export { boundPaths, checkMove, isMoveScope, listItem, matchesHolds, moveChild, planMove, subtree, type HeldThing, type MoveRefusal, type MoveScope, type MoveTarget, type MovingThing } from './move.js';

export { SOLID_CONTACT, OPENING_SLACK, UPRIGHT_NORMAL_Y, sideOfPanel, keepOutOfPanel, atOpening, openingSide, type FlatSolid } from './solids.js';
export { fitModel, type ModelFit, type ModelRest, type ModelBox, type ModelPlacement } from './models.js';
