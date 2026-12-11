// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview XRHost: everything an XR renderer does that isn't drawing
 *
 * The XR counterpart of <freesail-provider>, for every platform. It owns the
 * transport and the SurfaceManager, and on top of the 2D lifecycle it:
 *
 * - places each surface from its `spatial` block (its anchor, whether it is primary there, an orientation if asked), sizes it
 *   for its viewing distance, keeps it comfortable every frame, and lets the
 *   user carry it by its grab bar;
 * - attaches the compact `environment` block (device, anchor target names,
 *   selection) to every action, and sends only discrete events upstream,
 *   never poses;
 * - answers get_spatial_model within the user's permissions, follows gaze
 *   while allowed, and turns a pinch at the room into a point (with a photo
 *   taken at that moment);
 * - turns gestures into actions through the app's `onGesture` hook;
 * - keeps a Conversation (text and voice) fed from the agent's `__chat`
 *   surface, and hosts the app's assistant on the `__assistant` surface.
 *
 * A renderer supplies an XRPlatform: the viewer's pose, the session's
 * features, the room, one view per surface, and optionally a camera and a
 * point marker. @freesail/iwsdk's FreesailXR is an XRHost with an IWSDK
 * platform.
 */

import {
  createSurfaceManager,
  createTransport as createA2UITransport,
  isCreateSurfaceMessage,
  isDeleteSurfaceMessage,
  isUpdateSurfaceMessage,
  isGetComponentTreeMessage,
  isGetDataModelMessage,
  isGetSpatialModelMessage,
  isInvokeFunctionMessage,
  isUpdateComponentsMessage,
  type FunctionCall,
  type FunctionLookup,
  type InvokeFunctionMessage,
  isUpdateDataModelMessage,
  SPATIAL_SURFACE,
  SURFACES_RESTORED,
  THREAD_SURFACES_KEY,
  browserThreadSupport,
  type ThreadSupport,
  surfacesRestoredContext,
  type TabChannel,
  type BroughtBack,
  type KeyValueStore,
  type OnSurfacesRestore,
  type OnSurfacesSaved,
  type A2UIClientCapabilities,
  type A2UIComponent,
  type A2UITransport,
  type CatalogId,
  type ComponentId,
  type MoveContext,
  type DownstreamMessage,
  type SerializedSurface,
  type Surface,
  type SurfaceId,
  type SurfaceManager,
  type TransportOptions,
} from '@freesail/core';
import { FunctionRunner, moveComponent, type FunctionAnswer, type InstanceInfo, type InstanceLookup, type MoveRefusal } from '@freesail/core';
import {
  Conversation,
  type VoiceChannel,
  WebSpeechInput,
  WebSpeechOutput,
  type SpeechInput,
  type SpeechOutput,
} from '@freesail/voice';
import type { AnchorRequest, Environment, SpatialBlock, SurfaceOrientation } from './types.js';
import { buildEnvironment, resolveSpatialBlock } from './validate.js';
import { DEVICE_PROFILES, deviceTraits, inputModesFor, type DeviceProfile, type GrantedFeatures } from './profiles.js';
import { add, angleDelta, distance, pointInPolygon, sub, yawFacing, type Vec3 } from './math.js';
import {
  anchorTargetsFromScene,
  drawnPose,
  followParamsFor,
  needsRefollow,
  overlapCost,
  inPlacementView,
  liesAlong,
  poseOnTangent,
  solvePlacement,
  targetKind,
  placeableNow,
  TABLE_NEAREST,
  FLAT_MAX_DEPTH,
  surfacesConflict,
  type AnchorMode,
  type PlacedSurface,
  type PlacementResult,
  type SceneSurface,
  type SurfacePose,
  type ViewerState,
  type HorizontalSceneSurface,
  type VerticalSceneSurface,
  aboveFloor,
  aboveTables,
  sightFloor,
  SIGHT_DROP,
  wallRoomHeight,
} from './placement.js';
import { stepTowards } from './motion.js';
import { MAX_SURFACE_ANGLE, MIN_ANGLE_SHRINK, needsRescale, leastScale, obliquity, viewScale, viewpointMoved } from './comfort.js';
import { clampCarry, clearInAir, cornersOf, nextTilt, outOfWalls, settle, snapDrop, tilted, tiltOf, type DropResult, type Tilt } from './handling.js';
import {
  DEFAULT_SPATIAL_PERMISSIONS,
  SPATIAL_SENSES,
  buildSpatialModel,
  gazeTarget,
  isSpatialSense,
  parseSpatialPermissions,
  rayHit,
  trackGaze,
  whereabouts,
  type PlacedSurfaceInfo,
  type SceneObject,
  type SpatialPermissions,
} from './model.js';
import { PointTargets, isPointingWhereLooking, type PointTarget } from './points.js';
import { projectToPhoto, type CapturedPhoto, type PhotoCamera, type Quat } from './photo.js';
import { HANDLE_GAP, HANDLE_HALF_LENGTH, barSides, handlePosition, sightCrosses, type HandleSide, type HandleState } from './surface-handle.js';
import { PlainCarry } from './plain-carry.js';
import type { HeldSurface, SurfaceHandler, SurfaceMoves, Throw } from './surface-handler.js';
import { emitGesture, gestureEvents, onGesture, type SpatialGesture } from './gesture-events.js';
import { gestureActions, type GestureHook } from './gesture-actions.js';
import { NoticeBoard, surfaceTitle, type ChestItem, type NoticeKind, type PutAwayKind, type PutAwayPlace } from './put-away.js';
import { frameOf, isOriginMove, shiftBetween, shiftForNewOrigin, shiftFrame, shiftPoint, shiftPose, type Shift, type SurfaceFrame } from './shift.js';

// =============================================================================
// What a platform provides
// =============================================================================

/** The viewer's eye: position, facing, and full orientation (for marking photos). */
export interface ViewerPose extends ViewerState {
  orientation: Quat;
}

/** What a surface's root component says about its content. */
export interface SurfaceContent {
  /** Footprint at the reference distance (1 m), metres. */
  size?: { width: number; height: number };
  /** 'angular' (default) keeps its angular size; 'physical' keeps its size in metres. */
  sizing?: 'angular' | 'physical';
  /**
   * False when nothing of it is drawn (an empty list in a transparent Slot):
   * its grab bar is hidden, as a bar holding nothing only confuses. It still
   * takes what is dropped on it.
   */
  drawn?: boolean;
  /** Where its origin is: 'centre' (default) or 'base' (built up from it); see XRNode.origin. */
  origin?: 'centre' | 'base';
  /** It holds a solid thing (a piece, a push button, a knob): see XRComponent.solid. */
  solid?: boolean;
  /**
   * How far what is drawn reaches behind its face, metres before its scale
   * (a ball centred on it, half a card's thickness). Lying down, it is raised
   * by as much, so nothing of it sinks into what it lies on.
   */
  behind?: number;
}

/** A rendered component, as a gesture hook sees it. */
export interface ResolvedComponent {
  component: string;
  props: Record<string, unknown>;
  scopeData: unknown;
}

/** The grab bar a surface is carried by, as the platform draws it. */
export interface SurfaceHandleView {
  /**
   * Where the hand pinching the bar is (world), for as long as it pinches
   * (by hand within reach, or by ray or gaze from further off); null when not.
   */
  heldAt(): Vec3 | null;
  /** Which hand pinches the bar, or null. Optional: the right is assumed. */
  heldBy?(): 'left' | 'right' | null;
  /**
   * How far the pinching hand points above level, radians (its pitch), or
   * null when the platform can't tell. Optional.
   */
  heldPitch?(): number | null;
  /** A pointer or hand is over the bar. */
  hovered(): boolean;
  /** Put the bar here (world), facing `yaw`, scaled; hidden when not `visible`. `upright`: it stands (at a surface's side) rather than lying along its edge. */
  place(position: Vec3, yaw: number, scale: number, visible: boolean, upright?: boolean): void;
  setState(state: HandleState): void;
  /**
   * The surface handler's own drawing and input for this bar (Freesail Pro's
   * helm: its wheel, and the hands on it), made by the renderer from the
   * app's factory; undefined for none. The handler knows its shape.
   */
  readonly affordance?: unknown;
}

/** One surface, as the platform renders it. */
export interface SurfaceView {
  /** Render (or re-render) the surface's components. Called when they or its data change. */
  render(surface: Surface): void;
  /** The root component's content, once rendered; undefined while empty. */
  content(): SurfaceContent | undefined;
  /** The root component's instance key, once rendered. */
  readonly rootKey: string | null;
  /** A rendered component by instance key (for gesture hooks). */
  resolved(key: string): ResolvedComponent | undefined;
  /** Place the surface (and show it): its root at `pose`, its content scaled by `scale`. */
  setPose(pose: SurfacePose, scale: number): void;
  /** The grab bar, for surfaces the user can carry. */
  readonly handle?: SurfaceHandleView;
  /**
   * The surface is turned `angle` radians about its centre while lying flat
   * (the user spun it): its loose words (titles, labels under things) turn
   * back by as much, so they still read from the user's side. Optional.
   */
  turnText?(angle: number): void;
  /**
   * Keep the surface no taller than `budget`, metres before its scale, by
   * shortening its lists (they scroll sooner); null: their usual length.
   * Optional (see XRSurfaceRenderer.fitHeight).
   */
  fitHeight?(budget: number | null): void;
  /** Lay out again what changed size since it was laid out (see XRSurfaceRenderer.relayout). Called every frame it was not rendered. */
  relayout?(): boolean;
  /** What the host needs to move a rendered instance, or into it (see XRSurfaceRenderer.instance). */
  instance?(key: string): InstanceInfo | undefined;
  /** The instance key of a component (by id) or a list item (by data path), when exactly one is drawn. */
  keyOf?(ref: { componentId?: string; path?: string }): string | undefined;
  dispose(): void;
}

export interface SurfaceViewOptions {
  /** Agent surfaces can be carried by a grab bar; client-managed ones (the assistant) cannot. */
  carriable: boolean;
  /** A component dispatched an action. */
  dispatch: (name: string, sourceComponentId: ComponentId, context: Record<string, unknown>) => void;
  /** A component wrote to the local data model (two-way binding). */
  onDataChange: (path: string, value: unknown) => void;
  /** The user dropped instance `key` on a container: move it (see XRComponentProps.onMove). */
  move: (key: string, to: { surfaceId: string; key: string }, index: number) => MoveContext | MoveRefusal;
  /** Whether that move would be allowed, changing nothing (for outlines while carrying). */
  canMove: (key: string, to: { surfaceId: string; key: string }) => boolean;
  /** A component's function call (a control's `functionCall` action): run it as the host runs every catalog function. */
  runFunction: (call: FunctionCall, sourceId: ComponentId, scopeData: unknown) => void;
}

/**
 * What a renderer implements for XRHost: the device side. Everything here is
 * read or drawn on the headset; nothing of it reaches the agent except
 * through the host's rules.
 */
export interface XRPlatform {
  /** The renderer's own id ('iwsdk'), declared to the gateway; 'xr' when left out. */
  readonly rendererName?: string;
  /**
   * Called once by `XRHost.start()`. Register catalogs and set up input and
   * rendering, then call `host.frame(dt)` every frame and `host.pointAt()`
   * when the user pinches at the room (not at anything Freesail drew).
   */
  start(host: XRHost): void;
  stop(): void;
  /** The viewer's eye now, world space. */
  viewer(): ViewerPose;
  /** What the XR session granted, or null outside a session (see grantedFeatures). */
  features(): GrantedFeatures | null;
  /**
   * Which device this is: a preset from DEVICE_PROFILES or one made with
   * `deviceProfile`. The renderer knows its device; the host never guesses
   * from features. Default: `generic`.
   */
  profile?(features: GrantedFeatures): DeviceProfile;
  /** The room as the headset understands it (see roomFromReadings). Called a couple of times a second. */
  room(): { surfaces: SceneSurface[]; objects: SceneObject[] };
  /** Create the view for one surface. */
  createSurfaceView(surface: Surface, options: SurfaceViewOptions): SurfaceView;
  /** The catalogs' function implementations (the registry the platform registered its catalogs in), so the host can run them. */
  functions?: FunctionLookup;
  /** The headset camera, if the platform can take photos. */
  readonly camera?: PhotoCamera;
  /**
   * Feel the real shape of an anchor target: where a ray from `from` towards
   * `towards` meets its real geometry (a scanned mesh, a scene model, a hit
   * test), and which way the thing faces there. Lets a surface lie along a
   * curved or uneven object. Optional; null when nothing is hit.
   */
  tangentAt?(targetId: string, from: Vec3, towards: Vec3): { point: Vec3; normal: Vec3 } | null;
  /** Show the user the spot they picked out (hands have no haptics). */
  showPoint?(at: Vec3, eye: Vec3): void;
}

/**
 * How things in the headset behave, the user's choice (kept in this browser).
 * Never sent to the agent.
 */
export interface XRPreferences {
  /**
   * A surface set down in front of the user because its table or wall had
   * not been found yet moves there when a room scan finds it. Off, it stays
   * where it was set down. Default on. Either way, the room's readings in the
   * first moments after entering it count: the headset is still sending the
   * room, and what was set down while it did moves onto its table or floor.
   */
  moveOnRoomScan: boolean;
  /**
   * A surface holding solid things (pieces, push buttons, levers, knobs)
   * keeps one size wherever it is, as real things do: it doesn't grow on a
   * far wall or shrink up close, and the user brings it nearer to see it
   * bigger. Off, it is sized for its distance like other surfaces. Default on.
   */
  steadySolids: boolean;
  /**
   * A hand takes a thing where it pinches, between the thumb and index
   * fingertips. Off, it takes it round the palm, as the platform's own near
   * grab does (IWSDK's: a sphere round the hand's grip). Default on (22 Nov
   * 2026: a marble pinched with the fingertips was out of the palm's reach).
   */
  grabAtFingertips: boolean;
}

/** The preferences, in the order a settings panel lists them. */
export const XR_PREFERENCES = ['moveOnRoomScan', 'steadySolids', 'grabAtFingertips'] as const satisfies ReadonlyArray<keyof XRPreferences>;

export const DEFAULT_XR_PREFERENCES: XRPreferences = { moveOnRoomScan: true, steadySolids: true, grabAtFingertips: true };

/** Read and change the user's preferences (for a settings panel). */
export interface XRPreferencesControl {
  get(): XRPreferences;
  set(preferences: XRPreferences): void;
  /** Call `fn` on every change; returns a function that stops. */
  subscribe(fn: (preferences: XRPreferences) => void): () => void;
}

/** Stored preferences over the defaults: only known keys with yes/no values. */
function parsePreferences(stored: unknown, defaults: XRPreferences): XRPreferences {
  const out = { ...defaults };
  if (stored && typeof stored === 'object') {
    for (const key of XR_PREFERENCES) {
      const v = (stored as Record<string, unknown>)[key];
      if (typeof v === 'boolean') out[key] = v;
    }
  }
  return out;
}

/** Read and change what the agent may read with get_spatial_model (the user's choice). */
export interface SpatialPermissionsControl {
  get(): SpatialPermissions;
  set(permissions: SpatialPermissions): void;
  /** Call `fn` on every change; returns a function that stops. */
  subscribe(fn: (permissions: SpatialPermissions) => void): () => void;
}

/** Somewhere to keep small strings: the shape of the Web Storage API (core's). */
export type { KeyValueStore };

/** The browser's localStorage or sessionStorage, when there is one (reading it can throw). */
function browserStore(name: 'localStorage' | 'sessionStorage'): KeyValueStore | null {
  try {
    return (globalThis as unknown as Record<string, KeyValueStore | undefined>)[name] ?? null;
  } catch {
    return null;
  }
}

// =============================================================================
// Options
// =============================================================================

export interface XRHostOptions {
  /**
   * Walls of a virtual room that are not places to put things (no anchor
   * targets, never offered to the agent), only limits: a surface the user
   * carries, drops or throws is kept in front of them, as of the room's known
   * walls (17 Nov 2026: a surface let go by a side wall went half into it).
   */
  boundaries?: readonly VerticalSceneSurface[];
  /** Gateway base URL; '' when it is reverse-proxied onto the same origin. */
  gateway?: string;
  /** Scopes the session when two providers share a gateway. */
  name?: string;
  /** The catalogs this client renders; those with a schema are declared to the gateway. */
  catalogs: ReadonlyArray<{ namespace: string; schema?: unknown }>;
  transportOptions?: Partial<Omit<TransportOptions, 'gateway' | 'capabilities' | 'name'>>;
  /**
   * Voice for the conversation. Audio never goes through the gateway.
   * - `channel`: a direct voice connection to the agent (VoiceChannel in @freesail/voice), made
   *   with the environment block to send with each spoken turn: such as Freesail Pro's relay
   *   client, which streams the microphone to the agent and plays its reply as it streams back.
   * - `input` / `output`: speech on the client, used when the relay is not connected. Default: the
   *   browser's Web Speech for both; false turns either off.
   * false: text only.
   */
  voice?: {
    channel?: (options: { environment: () => unknown }) => VoiceChannel;
    input?: SpeechInput | false;
    output?: SpeechOutput | false;
    /** Words that end a hands-free conversation, e.g. /thanks,? skipper/i (see Conversation's `endPhrase`). */
    endPhrase?: RegExp;
  } | false;
  /**
   * Where to keep things on this device. `local` keeps the user's spatial
   * permissions across visits; `session` keeps the surfaces across reloads.
   * Default: the browser's localStorage and sessionStorage; null keeps nothing.
   */
  storage?: { local?: KeyValueStore | null; session?: KeyValueStore | null };
  /**
   * The app's say over a surface coming back in a new session of its thread,
   * before it is shown and before the agent hears of it: for rules that are
   * the app's, such as rolling yesterday's unfinished tasks onto today. Return
   * the surfaces to show, and notes for the agent on what changed.
   */
  onSurfacesRestore?: OnSurfacesRestore;
  /**
   * The thread's surface was saved in this browser (after the agent changed it):
   * the app may keep it elsewhere too, such as with the thread on the server
   * (Freesail Pro's `keepSurfacesOnServer`), so it comes back on another device. Surfaces
   * only, never where they stood.
   */
  onSurfacesSaved?: OnSurfacesSaved;
  /**
   * How threads are continued (see ThreadSupport in @freesail/core): a keeper
   * for the thread's surfaces and recycle bin, and one live tab per thread.
   * Used only with a thread (`transportOptions.thread`). Default: this
   * browser's (`browserThreadSupport`); null keeps nothing between sessions.
   */
  threadSupport?: ThreadSupport | null;
  /**
   * Bring your own Conversation instead (it should deliver turns with `sendUserTurn`). `voice` is
   * then ignored.
   */
  conversation?: Conversation;
  /** The app's assistant, if any: where it lives (a renderer adds the component). */
  assistant?: { spatial?: SpatialBlock };
  /**
   * What the agent may read with get_spatial_model before the user has chosen
   * (the user's own choice, kept in this browser, wins). Default: the room and
   * the user's position only.
   */
  spatialPermissions?: SpatialPermissions;
  /** How things behave before the user has chosen (their own choice, kept in this browser, wins). */
  preferences?: Partial<XRPreferences>;
  /**
   * Turn the gestures that mean something into Freesail actions for the agent
   * (like React's onBefore… hooks, a client-side decision). Called for every
   * press, release, grab, drop, tap, surface carry and point with what it was
   * on; return the actions it means (or nothing). Unmapped gestures never
   * leave the headset.
   */
  onGesture?: GestureHook;
  onConnectionChange?: (connected: boolean) => void;
  /**
   * With a thread, it is continued in one tab of this browser at a time:
   * opened in another tab, it moves there and this one stops (true), with
   * nothing of the agent's left in the room, until `useThreadHere()` takes it
   * back (false). The app says so where the user will see it.
   */
  onThreadElsewhere?: (elsewhere: boolean) => void;
  /** For tests: the channel the tabs talk on (null: none). Default: a BroadcastChannel. */
  tabChannel?: TabChannel | null;
  /** Called when the gateway refused to resume the previous session. */
  onSessionInvalidated?: (previousSessionId: string | null) => void;
  onError?: (error: Error) => void;
  /** Make the transport. Default: @freesail/core's createTransport (tests pass a fake). */
  createTransport?: (options: TransportOptions) => A2UITransport;
  /**
   * What a pinch on a surface's grab bar does (see surface-handler.ts).
   * Default: `PlainCarry` (the surface follows the pinch and stays where it
   * is let go); Freesail Pro's helm (`@freesail-pro/helm`) is another.
   */
  surfaceHandler?: SurfaceHandler;
}

// =============================================================================
// Constants
// =============================================================================

/** How often a surface's height is fitted to the view again, seconds. */
export const FIT_HEIGHT_EVERY = 0.25;

/** The most a lying surface is raised for what reaches behind its face, metres (beyond that is something else). */
export const MAX_BEHIND = 0.15;

/** How far a held thing may move in a tap, metres: a card pinched and let go within this turns over. */
export const TAP_MOVE = 0.03;

/** How far a spun surface's loose words turn back: by half turns only (a quarter turn or more, they turn round). */
export function labelTurn(yaw: number): number {
  return Math.abs(angleDelta(0, yaw)) > Math.PI / 2 + 1e-9 ? Math.PI : 0;
}

/** The client-managed surface holding the assistant. */
export const ASSISTANT_SURFACE = '__assistant' as SurfaceId;
/** The client-managed surface the agent mirrors its conversation into. */
export const CHAT_SURFACE = '__chat' as SurfaceId;
/** Client-only catalog that hosts the app's assistant on the `__assistant` surface. Never advertised. */
export const ASSISTANT_CATALOG_ID = 'freesail:assistant-host';
/** The assistant's component name in that catalog. */
export const ASSISTANT_COMPONENT = 'Assistant';
/** The client-managed surface that tells the user about surfaces they hid (the agent changed one). */
export const NOTICE_SURFACE = '__notice' as SurfaceId;
/**
 * The notice's component name in the assistant-host catalog. It reads
 * `/notices` (`SurfaceNotice[]`) and sends `show` or `dismiss`, with the
 * notice's `surfaceId`, to the host (never to the agent).
 */
export const NOTICE_COMPONENT = 'Notice';
/** The target the notice is anchored to when the chest says where its notices go (headset-only; the agent never sees it). */
/** The point just above the chest (where its notices go): an anchor for the app's own surfaces too (`{ anchor: CHEST_TARGET }`). */
export const CHEST_TARGET = '__chest';

/** How a client-managed (`__`) surface behaves, besides what it draws. */
export interface ClientSurfaceOptions {
  /** Its components' actions, handled by the app (they never go to the agent). */
  onAction?: (name: string, context: Record<string, unknown>) => void;
  /**
   * The user may move it by its grab bar, as the agent's surfaces (the helm
   * carries and throws it; saving and breaking it by the helm don't apply).
   * Anchored to the floor, it lands standing on the floor where let go.
   */
  carriable?: boolean;
  /** Standing on the floor beside the user: how far from them, metres; it goes on the diagonal, away from other things on the floor, where nothing hides it. */
  floorReach?: number;
}

/** Where the user's spatial permissions are kept in this browser. */
const PERMISSIONS_KEY = 'freesail.spatialPermissions';
/** Where the user's preferences are kept in this browser. */
/** Where the agent's surfaces are kept for a thread, in localStorage: this prefix and the thread id (core's). */
export { THREAD_SURFACES_KEY };

const PREFERENCES_KEY = 'freesail.xrPreferences';
/** How often to check what the user is looking at (only while gaze is allowed), seconds. */
const GAZE_INTERVAL = 0.2;
/** How long a surface asked to go behind waits for the app's other surfaces to be placed, ms. */
const BEHIND_WAIT_MS = 15000;
/** How often to read the room again, seconds. */
const SCENE_REFRESH = 0.5;
/** How long the room may read as empty before it is believed (on waking, the headset may report nothing for a moment), seconds. */
const ROOM_GRACE = 5;
/**
 * After entering the room, how long its readings are the room still arriving
 * (the headset sends planes in pieces over several seconds), not a scan the
 * user made, seconds.
 */
const ROOM_ARRIVING = 30;
/**
 * After entering the room, how long things anchored to a table, wall or floor
 * wait for its first reading before being set down in front of the user
 * instead, seconds: the headset sends the room a few seconds after entering.
 */
const ROOM_WAIT = 4;
/** The head counts as still while it stays within this of where it settled, metres. */
const STILL_RADIUS = 0.15;
/** How long the head must be still at a new viewpoint before content there is resized, seconds. */
const SETTLE_TIME = 1.5;
/** Quiet period before reporting changed anchor targets, seconds. */
const TARGETS_DEBOUNCE = 2;
/** How far a pinch at empty space reaches, metres. */
const POINT_REACH = 1.5;
/**
 * How long after a pinch to wait before taking it as a point, ms: a pinch
 * that pressed, grabbed or tapped something (talking on the surface, lifting a
 * card) was for the UI, and its press or grab is reported within a frame or
 * two.
 */
const POINT_SETTLE_MS = 150;
/** Points travel with the user's next turn only if it comes within this long, ms. */
const POINTED_TURN_MS = 60_000;
/** The gestures that mean a pinch was for the UI, not the room. */
const UI_GESTURES = new Set(['press', 'grab', 'tap']);

/** The surface a message from the agent is about, if it names one (createSurface, updateComponents, ...). */
function surfaceIdOf(message: DownstreamMessage): string | undefined {
  for (const value of Object.values(message as unknown as Record<string, unknown>)) {
    const id = (value as { surfaceId?: unknown } | null)?.surfaceId;
    if (typeof id === 'string') return id;
  }
  return undefined;
}

/** A room's targets as a key that ignores the order they are listed in. */
function targetKey(targets: ReadonlyArray<{ id: string }>): string {
  return targets.map((t) => t.id).sort().join(',');
}

const NO_FEATURES: GrantedFeatures = { passthrough: false, eyeGaze: false, depthSensing: false, handTracking: false, controllers: false };

/** Counts surfaces made primary, so the newest on an anchor can be told from the older ones. */
let primaryClaims = 0;
/** Counts surfaces as they are made, so the first on an anchor can be told from the later ones. */
let surfacesMade = 0;

/** One surface in the world: where the host has put it and how big it is. */
class SurfaceHost {
  dirty = true;
  /** When it was made primary (a count, newest highest); 0 when it isn't. */
  primarySince = 0;
  /** When it was made (a count, oldest lowest). */
  readonly made = ++surfacesMade;
  /**
   * The main surface on its anchor right now: the one the agent made primary,
   * or, when it named none there, the first one made. It gets the best spot.
   */
  leads = false;
  anchor: AnchorRequest;
  /** The main surface on its anchor (one per anchor: a newer one takes over). */
  primary: boolean;
  /** Asked for upright or lying down; undefined follows what it is attached to. */
  orientation: SurfaceOrientation | undefined;
  /** Turned by the user (the helm, lifted or lowered): upright, slanted or flat; wins over the agent's orientation until it asks for another. */
  userTilt: Tilt | undefined;
  spec: SpatialBlock | undefined;
  pose: SurfacePose | null = null;
  target: SurfacePose | null = null;
  mode: AnchorMode = 'lazy-follow';
  targetId: string | undefined;
  fallback = false;
  /** Set down in front of the user though its target was there, only beside them at the time. */
  fallbackBeside = false;
  fallbackReported = false;
  /** Placed beside another surface: the side it took (1 right, -1 left), kept as the user turns. */
  side: 1 | -1 | undefined;
  /** Content width at the reference distance, metres (kept current as its content grows). */
  width = 0.4;
  /** Content height at the reference distance, metres: how far it reaches across a table lying flat. */
  depth = 0.3;
  /** Scale for the viewing distance: the one being eased to, and the one shown. */
  targetScale = 1;
  scale = 1;
  /** Where the user's head was when that scale was chosen. */
  scaledFrom: Vec3 | null = null;
  /**
   * Where the user's head was when it was placed: whether it covers or is
   * covered by another is judged from there, so a surface moves aside when
   * content grows into it, never because the user leaned or turned.
   */
  placedFrom: Vec3 | null = null;
  /** The user put it where it is: automatic placement leaves it alone. */
  userPlaced = false;
  /** Being carried by its grab bar right now. */
  carrying = false;
  /** Where the hand last held its grab bar (world), while carried. */
  heldAt: Vec3 | null = null;
  /** Where its bar is: its usual place, or at its right or left side (kept while it is held). */
  handleSide: HandleSide = 0;
  /** Where its bar rests (world), when not held. */
  handleAt: Vec3 | null = null;
  constructor(readonly surfaceId: SurfaceId, readonly view: SurfaceView, spec: SpatialBlock | undefined) {
    this.spec = spec;
    const { anchor, primary, orientation } = resolveSpatialBlock(spec);
    this.anchor = anchor;
    this.primary = primary;
    this.orientation = orientation;
    this.userTilt = undefined;
    this.primarySince = primary ? ++primaryClaims : 0;
  }

  setSpatial(spec: SpatialBlock | undefined): void {
    if (JSON.stringify(spec) === JSON.stringify(this.spec)) return;
    this.spec = spec;
    const { anchor, primary, orientation } = resolveSpatialBlock(spec);
    this.anchor = anchor;
    if (primary !== this.primary) this.primarySince = primary ? ++primaryClaims : 0;
    this.primary = primary;
    // The agent asking for another orientation wins over the user's turn; otherwise the user's stays.
    if (orientation !== this.orientation) this.userTilt = undefined;
    this.orientation = orientation;
    this.target = null; // re-place
    this.fallbackReported = false;
    // The agent asked for a new place: it wins over where the user had put it (and how they spun it).
    this.userPlaced = false;
    this.userYaw = 0;
  }

  /**
   * The agent moved it (as the user asked): its spatial block, and placed
   * again even if that is where it already was meant to be, where the user had
   * put it by hand and as they had turned it (comfort decides how it is turned
   * there, unless an orientation is asked for).
   */
  moveTo(spec: SpatialBlock): void {
    this.setSpatial(spec);
    this.target = null;
    this.userPlaced = false;
    this.userYaw = 0;
    this.userTilt = undefined;
    this.fallbackReported = false;
  }

  /**
   * How far the user spun it about its centre (by the helm), radians (added to
   * facing them). Kept while it stays where it is; set back when it
   * is carried somewhere new or the agent places it again.
   */
  userYaw = 0;
  /** When its height was last fitted to the view (see XRHost.fitHeight), seconds on the host's clock. */
  fitAt = -Infinity;
  get physical(): boolean {
    return this.view.content()?.sizing === 'physical';
  }

  /** Upright or lying down, as asked by the user or the agent; undefined: comfort decides. */
  get asked(): SurfaceOrientation | undefined {
    if (this.userTilt) return this.userTilt === 'upright' ? 'vertical' : 'horizontal';
    return this.orientation;
  }

  /** As asked, or standing if built up from its base (a microphone on its stand, a birdhouse on its post). */
  get wanted(): SurfaceOrientation | undefined {
    return this.asked ?? (this.view.content()?.origin === 'base' ? 'vertical' : undefined);
  }
}


/** A surface thrown within this angle of the chest or basket (across the room), and this near, goes in. */
const THROW_INTO_ANGLE = Math.PI / 6;
const THROW_INTO_REACH = 3;

/** How far above a table a grab bar sits at the least, metres (the bar is about 2 cm thick). */
const BAR_ABOVE_TABLE = 0.015;

/** The sizes tried, as shares of its usual size, before a full wall or table turns a surface away. */
const FIT_TRIES = [0.85, 0.7, MIN_ANGLE_SHRINK];

export class XRHost {
  readonly surfaceManager: SurfaceManager;
  /** The conversation (text and voice) the assistant reads. */
  readonly conversation: Conversation;
  protected readonly platform: XRPlatform;
  private readonly options: XRHostOptions;
  private transport: A2UITransport | null = null;
  private readonly hosts = new Map<SurfaceId, SurfaceHost>();
  private readonly agentDeleted = new Set<string>();
  /** Surfaces the agent is putting away or bringing back (the user asked it): not echoed back. */
  private readonly agentHidden = new Set<string>();
  private unsubscribers: Array<() => void> = [];
  private scene: SceneSurface[] = [];
  /** Labelled objects in the room (couch, bed, shelves). */
  private objects: SceneObject[] = [];
  private sceneAge = Infinity;
  /** Where each room surface was at the last reading, to notice its coordinates moving. */
  private sceneFrames = new Map<string, SurfaceFrame>();
  /** When the room started reading as empty (clock seconds), or null. */
  private roomEmptySince: number | null = null;
  private profile: DeviceProfile = DEVICE_PROFILES.generic;
  private features: GrantedFeatures = NO_FEATURES;
  private selected: string | null = null;
  private reportedTargets = 'user';
  private pendingTargets: { key: string; since: number } | null = null;
  private clock = 0;
  private connected = false;
  /** In the room: an immersive session is on (the platform reports what it granted). */
  private inRoom = false;
  /** Where the head came to rest, and since when (clock seconds). */
  private still: { at: Vec3; since: number } | null = null;
  /** When the user last entered the room (clock seconds), or null outside it. */
  private enteredRoomAt: number | null = null;
  /** The way the user faced on coming into the room (level): what is on the floor beside them goes either side of it. */
  private front: Vec3 | null = null;
  /** The gateway session the user was last announced as entering the room in. */
  private arrivedFor: string | null = null;
  /** The gateway session the user was announced as having stepped out of (to the page), until they come back. */
  private leftFor: string | null = null;
  /** The session whose catalogs are declared and restored surface announced: arrival waits for it. */
  private readyFor: string | null = null;
  private readonly relay: VoiceChannel | null = null;
  private readonly ownsConversation: boolean;
  /** Transport state, passed on to the conversation for the assistant's status light. */
  private connectionState: 'connected' | 'connecting' | 'reconnecting' | 'disconnected' = 'disconnected';
  /** The thread is open in another tab: this one has stopped, quietly, until useThreadHere(). */
  private elsewhere = false;
  private useHere: (() => void) | null = null;
  private gestureUnsubscribe: (() => void) | undefined;
  /** Spots the user picked out by pinching at the room, and the photo taken at that moment. */
  private readonly points = new PointTargets((id) => [...this.hosts.values()].some((h) => h.targetId === id));
  /** The photo of the latest point only: one photo kept, not one per point. */
  private pointPhoto: { id: string; photo: CapturedPhoto } | null = null;
  /** Points picked out since the user's last turn, oldest first. */
  private pointedSinceTurn: Array<{ id: string; at: number }> = [];
  private readonly pointTimers = new Set<ReturnType<typeof setTimeout>>();
  /** What the agent may read (the user's choice). */
  private permissions: SpatialPermissions;
  private readonly permissionListeners = new Set<(p: SpatialPermissions) => void>();
  /** How things behave (the user's choice). */
  private prefs: XRPreferences;
  private readonly preferenceListeners = new Set<(p: XRPreferences) => void>();
  /** What the user looked at for a while (only kept while gaze is allowed). */
  private readonly gazeSpans: Array<{ target: string; from: number; to: number }> = [];
  private gazeNow: string | undefined;
  private gazeAge = 0;
  private readonly localStore: KeyValueStore | null;
  private readonly sessionStore: KeyValueStore | null;
  /** The app's places to put surfaces away in. */
  private readonly putAwayPlaces = new Set<PutAwayPlace>();
  private readonly chestListeners = new Set<() => void>();
  /** Hidden surfaces the agent changed since, that the user hasn't looked at. */
  private readonly changedHidden = new Set<string>();
  /** Notices about hidden surfaces the agent changed or deleted. */
  private readonly notices = new NoticeBoard();
  /** The app's own surfaces' options (their actions, whether the user may carry them). */
  private readonly clientSurfaces = new Map<string, ClientSurfaceOptions>();
  /** Surfaces the user threw in the trash this session: the agent's changes to them are refused. */
  private readonly trashed = new Set<string>();
  /** The place a carried surface is over, shown highlighted. */
  private overPlace: PutAwayPlace | null = null;
  /** Surfaces let go over a place this frame, put away once the frame's placement is done. */
  private droppedIn: Array<{ surfaceId: SurfaceId; kind: PutAwayKind }> = [];
  /** What a pinch on a surface's grab bar does. */
  private readonly handler: SurfaceHandler;
  /** Each surface as the handler sees it, and back. */
  private readonly heldViews = new WeakMap<SurfaceHost, HeldSurface>();
  private readonly heldHosts = new WeakMap<HeldSurface, SurfaceHost>();

  constructor(options: XRHostOptions, platform: XRPlatform) {
    this.options = options;
    this.platform = platform;
    this.handler = options.surfaceHandler ?? new PlainCarry();
    this.surfaceManager = createSurfaceManager();
    this.localStore = options.storage?.local !== undefined ? options.storage.local : browserStore('localStorage');
    this.sessionStore = options.storage?.session !== undefined ? options.storage.session : browserStore('sessionStorage');
    let stored: unknown = null;
    try { stored = JSON.parse(this.localStore?.getItem(PERMISSIONS_KEY) ?? 'null'); } catch { /* unavailable or corrupt */ }
    this.permissions = parseSpatialPermissions(stored, options.spatialPermissions ?? DEFAULT_SPATIAL_PERMISSIONS);
    let storedPrefs: unknown = null;
    try { storedPrefs = JSON.parse(this.localStore?.getItem(PREFERENCES_KEY) ?? 'null'); } catch { /* unavailable or corrupt */ }
    this.prefs = parsePreferences(storedPrefs, { ...DEFAULT_XR_PREFERENCES, ...options.preferences });
    const voice = options.voice ?? {};
    if (options.conversation) {
      this.conversation = options.conversation;
      this.ownsConversation = false;
    } else {
      // The environment sent with a spoken turn carries the points made before it, once.
      const environment = () => this.turnEnvironment();
      if (voice && voice.channel) this.relay = voice.channel({ environment });
      this.conversation = new Conversation({
        relay: this.relay,
        input: voice === false || voice.input === false ? null : voice.input ?? new WebSpeechInput(),
        output: voice === false || voice.output === false ? null : voice.output ?? new WebSpeechOutput(),
        send: (text, details) => { void this.sendUserTurn(text, details); },
        ...(voice !== false && voice.endPhrase ? { endPhrase: voice.endPhrase } : {}),
      });
      this.ownsConversation = true;
    }
  }

  /** Start the platform, then connect. */
  start(): void {
    this.platform.start(this);
    if (this.permissions.view) this.platform.camera?.enable();
    if (this.options.onGesture) {
      const hook = this.options.onGesture;
      this.gestureUnsubscribe = onGesture((g) => this.mapGesture(hook, g));
    }
    this.connect();
    this.ensureAssistant();
  }

  /** Disconnect and remove every surface. */
  stop(): void {
    this.relay?.disconnect();
    this.gestureUnsubscribe?.();
    for (const t of this.pointTimers) clearTimeout(t);
    this.pointTimers.clear();
    this.platform.camera?.disable();
    if (this.ownsConversation) this.conversation.dispose();
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    this.transport?.disconnect();
    this.transport = null;
    for (const id of [...this.hosts.keys()]) this.removeHost(id);
    this.surfaceManager.dispose();
    this.platform.stop();
  }

  /** Ask the app what a gesture means, and send the actions it returns as regular actions. */
  private mapGesture(hook: GestureHook, gesture: SpatialGesture): void {
    const target = gesture.target;
    const resolved = target ? this.hosts.get(target.surfaceId as SurfaceId)?.view.resolved(target.key) : undefined;
    const actions = gestureActions(hook, gesture, {
      component: resolved ? { type: resolved.component, props: resolved.props, item: resolved.scopeData } : undefined,
      surfaceManager: this.surfaceManager,
    });
    for (const a of actions) void this.sendAction(a.surfaceId as SurfaceId, a.name, a.componentId as ComponentId, a.context);
  }

  /** Pass the gateway connection on to the conversation (the assistant's status light). */
  private publishConnection(): void {
    this.conversation.setConnection(this.connectionState);
  }

  /** (Re)create the client-managed assistant and conversation surfaces. */
  private ensureAssistant(): void {
    const assistant = this.options.assistant;
    const current = this.surfaceManager.getSurface(ASSISTANT_SURFACE);
    // A snapshot restored from an older build may hold another assistant: replace it.
    const stale = current && (current.catalogId !== ASSISTANT_CATALOG_ID || current.components.get('root' as ComponentId)?.component !== ASSISTANT_COMPONENT);
    if (assistant && (!current || stale)) {
      this.setClientSurface(
        ASSISTANT_SURFACE,
        ASSISTANT_CATALOG_ID as CatalogId,
        [{ id: 'root' as ComponentId, component: ASSISTANT_COMPONENT }],
        assistant.spatial ?? { anchor: 'user' }
      );
    }
    this.publishConnection();
    // The agent mirrors its conversation into __chat (`/messages`, `/isTyping`); the surface only
    // receives that data, and the conversation hands it to the assistant.
    const chat = this.surfaceManager.getSurface(CHAT_SURFACE);
    if (!chat || chat.catalogId !== ASSISTANT_CATALOG_ID) {
      this.setClientSurface(CHAT_SURFACE, ASSISTANT_CATALOG_ID as CatalogId, [], assistant ? { anchor: { beside: ASSISTANT_SURFACE as string } } : { anchor: 'user' });
    }
    this.publishConversation();
  }

  /** Hand the conversation the agent mirrors into __chat to the Conversation. */
  private publishConversation(): void {
    const chat = this.surfaceManager.getSurface(CHAT_SURFACE)?.dataModel ?? {};
    this.conversation.setMessages(Array.isArray(chat['messages']) ? (chat['messages'] as unknown[]) : [], chat['isTyping'] === true);
  }

  /**
   * Deliver one user turn to the agent through the gateway: typed text as a chat message
   * (`usr_msg`), a transcript as `voiceCommand`. The relay delivers its own transcripts directly.
   */
  async sendUserTurn(text: string, details: { via: 'text' | 'voice'; language: string }): Promise<void> {
    if (details.via === 'text') await this.sendAction(CHAT_SURFACE, 'usr_msg', '__system' as ComponentId, { text });
    else await this.sendAction(CHAT_SURFACE, 'voiceCommand', '__system' as ComponentId, { transcript: text, language: details.language, final: true });
    // The turn carried the points made before it.
    this.pointedSinceTurn = [];
  }

  /** The environment block attached to every action. Names only. */
  environment(): Environment {
    return buildEnvironment({
      profile: this.profile.id,
      input: inputModesFor(this.features),
      voice: this.conversation.canListen,
      traits: deviceTraits(this.profile, this.features),
      // The room's tables and walls, and the spots the user picked out (point-1, ...). Those
      // beside or behind the user are marked unavailable if the user lets the agent know where
      // they are, and left out if not (the marks would show which way they face).
      anchorTargets: [
        ...anchorTargetsFromScene(this.scene, { viewer: this.platform.viewer(), profile: this.profile, omit: !this.permissions.position }),
        ...this.points.list(Date.now()).map((p) => ({ id: p.id, kind: 'point' as const })),
      ],
      selected: this.selected,
      pointed: this.recentlyPointed(Date.now()),
    });
  }

  /** The environment for a user's turn: like environment(), and the points it carries are then spent. */
  private turnEnvironment(): Environment {
    const env = this.environment();
    this.pointedSinceTurn = [];
    return env;
  }

  /**
   * Points picked out since the last turn, within the last minute, oldest
   * first. What the room's things are called (a couch, a desk) is room
   * knowledge, so it goes only if the user shares the room.
   */
  private recentlyPointed(now: number) {
    return this.pointedSinceTurn
      .filter((p) => now - p.at <= POINTED_TURN_MS)
      .map((p) => {
        const point = this.points.get(p.id, now);
        return {
          id: p.id,
          ...(point?.on ? { on: point.on } : {}),
          ...(point?.label && this.permissions.room ? { label: point.label } : {}),
          secondsAgo: (now - p.at) / 1000,
        };
      });
  }

  /** Record what the user last interacted with (sent as `environment.selected`). */
  select(id: string | null): void {
    this.selected = id;
  }

  /** Send an action from a surface (used by renderers and client-managed surfaces). */
  async sendAction(surfaceId: SurfaceId, name: string, sourceComponentId: ComponentId, context: Record<string, unknown>): Promise<void> {
    const transport = this.transport;
    if (!transport) return;
    this.selected = sourceComponentId as string;
    let dataModel: { surfaceId: SurfaceId; dataModel: Record<string, unknown> } | undefined;
    if (this.surfaceManager.shouldSendDataModel(surfaceId)) {
      const shared = this.surfaceManager.getSharedDataModel(surfaceId);
      if (shared && Object.keys(shared).length > 0) dataModel = { surfaceId, dataModel: shared };
    }
    await transport.sendAction(surfaceId, name, sourceComponentId, context, dataModel);
  }

  /**
   * Create or replace a client-managed (`__`) surface, e.g. the assistant's
   * microphone. `options`: how it behaves (see ClientSurfaceOptions), given
   * when it is first made.
   */
  setClientSurface(surfaceId: SurfaceId, catalogId: CatalogId, components: A2UIComponent[], spatial?: SpatialBlock, options?: ClientSurfaceOptions): void {
    if (!String(surfaceId).startsWith('__')) throw new Error('Client-managed surface ids must start with "__"');
    if (options) this.clientSurfaces.set(surfaceId as string, options);
    this.surfaceManager.createSurface({ surfaceId, catalogId, spatial });
    this.hosts.get(surfaceId)?.setSpatial(spatial);
    this.surfaceManager.updateComponents(surfaceId, components);
  }

  /**
   * Add a regular surface for the agent, made by the app (e.g. welcome cards
   * on a first visit): an ordinary surface in every way (carried, saved to
   * the chest, deleted, kept with the conversation), registered with the
   * gateway with its catalog, and the agent is told it was added
   * (`__spatial_surface_added`, with its id and title) so it can use it as its
   * own. Waits until the agent is ready; does nothing if it is there already.
   * `tilt` sets it down turned so at first (the headset's choice, never the
   * agent's: welcome cards slanted on the table, to read from the seat), as
   * if the user had turned it. `behind`: on a table, it goes in a row behind
   * what lies there, placed once the app's other surfaces are down (the
   * welcome cards standing behind the game).
   */
  addSurface(surfaceId: SurfaceId, catalogId: CatalogId, components: A2UIComponent[], spatial?: SpatialBlock, options?: { tilt?: Tilt; behind?: boolean }): void {
    if (String(surfaceId).startsWith('__')) throw new Error('A surface for the agent must not start with "__"');
    this.pendingSurfaces.set(surfaceId as string, { catalogId, components, ...(spatial ? { spatial } : {}) });
    if (options?.tilt) this.surfaceTilts.set(surfaceId as string, options.tilt);
    if (options?.behind) this.surfacesBehind.set(surfaceId as string, 0);
    this.appSurfaces.add(surfaceId as string);
    void this.flushSurfaces();
  }

  /** Surfaces added by the app to be turned once first placed (addSurface's `tilt`). */
  private readonly surfaceTilts = new Map<string, Tilt>();

  /** Turn the surfaces the app asked to be turned, once each has been placed. */
  private applySurfaceTilts(): void {
    for (const [id, tilt] of this.surfaceTilts) {
      const host = this.hosts.get(id);
      if (!host?.target) continue;
      this.surfaceTilts.delete(id);
      if ((host.userTilt ?? tiltOf(host.target)) !== tilt) this.turnTo(host, tilt, false);
    }
  }

  /** Surfaces added by the app, waiting for the agent to be ready. */
  /** Surfaces added by the app to lie behind what is in front on their table (addSurface's `behind`). */
  private readonly surfacesBehind = new Map<string, number>();
  /** Surfaces added by the app (addSurface). */
  private readonly appSurfaces = new Set<string>();

  /**
   * A surface asked to go behind waits, not yet placed, while another surface
   * the app added is still to be placed (at most BEHIND_WAIT_MS from being
   * added): both come at once, and whichever was measured first took the
   * front (22 Nov 2026: the welcome game came down first, in front, and the
   * cards went behind it the one time they were meant to be in front).
   */
  private waitsBehind(host: SurfaceHost): boolean {
    const id = host.surfaceId as string;
    let since = this.surfacesBehind.get(id);
    if (since === undefined || host.target !== null) return false;
    // Timed from when it is first ready to place (it waits for the agent before it is made at all).
    if (since === 0) this.surfacesBehind.set(id, (since = Date.now()));
    if (!this.othersUnplaced(id)) return false;
    if (Date.now() - since <= BEHIND_WAIT_MS) return true;
    // Waited long enough: placed now, and again behind the others once they are down.
    this.behindEarly.add(id);
    return false;
  }

  /** Whether another surface the app added (not one asked to go behind) is still to be placed. */
  private othersUnplaced(id: string): boolean {
    for (const other of this.appSurfaces) {
      if (other === id || this.surfacesBehind.has(other)) continue;
      if (this.pendingSurfaces.has(other)) return true;
      // Made but not yet hosted (its host comes a frame later), or hosted and not placed yet; never
      // one deleted or in the chest (22 Nov 2026: the game's host came a frame after the cards',
      // the cards didn't wait, and stood in front of it).
      if (!this.surfaceManager.getSurface(other as SurfaceId) || this.surfaceManager.isHidden(other as SurfaceId)) continue;
      const h = this.hosts.get(other as SurfaceId);
      if (!h || h.target === null) return true;
    }
    return false;
  }

  /** Surfaces asked to go behind that were placed before the others (they waited too long): placed again once those are down. */
  private readonly behindEarly = new Set<string>();

  /** Whether a surface placed before the others it was to go behind is now to be placed again behind them (unless the user has moved it). */
  private replaceBehind(host: SurfaceHost): boolean {
    const id = host.surfaceId as string;
    if (!this.behindEarly.has(id) || this.othersUnplaced(id)) return false;
    this.behindEarly.delete(id);
    return !host.userPlaced && host.target !== null;
  }
  private readonly pendingSurfaces = new Map<string, { catalogId: CatalogId; components: A2UIComponent[]; spatial?: SpatialBlock }>();

  /** Add the surfaces waiting for the agent; settles once the agent has been told of each. */
  private flushSurfaces(): Promise<void> {
    const transport = this.transport;
    if (!transport || !this.readyFor || this.readyFor !== transport.sessionId) return Promise.resolve();
    const told: Array<Promise<unknown>> = [];
    for (const [id, added] of this.pendingSurfaces) {
      this.pendingSurfaces.delete(id);
      const surfaceId = id as SurfaceId;
      if (this.surfaceManager.getSurface(surfaceId)) continue;
      this.surfaceManager.createSurface({ surfaceId, catalogId: added.catalogId, ...(added.spatial ? { spatial: added.spatial } : {}) });
      this.surfaceManager.updateComponents(surfaceId, added.components);
      told.push(Promise.resolve(transport.sendAction(SPATIAL_SURFACE, '__spatial_surface_added', '__system' as ComponentId, { surfaceId: id, title: this.titleOf(surfaceId), by: 'app' })).catch(() => undefined));
    }
    return Promise.all(told).then(() => undefined);
  }

  /** Remove a client-managed (`__`) surface. */
  removeClientSurface(surfaceId: SurfaceId): void {
    if (!String(surfaceId).startsWith('__')) return;
    this.clientSurfaces.delete(surfaceId as string);
    if (this.surfaceManager.getSurface(surfaceId)) this.surfaceManager.deleteSurface(surfaceId);
  }

  // ===========================================================================
  // Putting surfaces away (a chest, a trash can)
  // ===========================================================================

  /**
   * Add one of the app's places to put surfaces away in: a carried surface let
   * go over it goes in. Returns a function that removes it.
   */
  addPutAwayPlace(place: PutAwayPlace): () => void {
    this.putAwayPlaces.add(place);
    return () => {
      if (this.overPlace === place) this.overPlace = null;
      this.putAwayPlaces.delete(place);
    };
  }

  /** What is in the chest (the agent's surfaces the user hid), newest first (to list it; no model call). */
  chestList(): ChestItem[] {
    return this.surfaceManager.getAllSurfaces()
      .filter((s) => s.hiddenAt !== undefined && !String(s.id).startsWith('__'))
      .sort((a, b) => b.hiddenAt! - a.hiddenAt!)
      .map((s) => ({ surfaceId: s.id as string, title: this.titleOf(s.id), at: s.hiddenAt!, changed: this.changedHidden.has(s.id as string) }));
  }

  /** Be told when what is in the chest changes. Returns a function that stops it. */
  onChestChange(fn: () => void): () => void {
    this.chestListeners.add(fn);
    return () => this.chestListeners.delete(fn);
  }

  /**
   * Put one of the agent's surfaces away. In the chest it is hidden: kept
   * whole and live, out of the room (the agent gets `surface_hidden` with
   * its next turn). In the trash it is deleted, and the agent gets
   * `surface_deleted` at once, as from any client. Returns false if there
   * is no such surface (or it is the headset's own, or already hidden).
   */
  putAway(surfaceId: SurfaceId, kind: PutAwayKind): boolean {
    const id = surfaceId as string;
    if (id.startsWith('__') || !this.surfaceManager.getSurface(surfaceId) || this.surfaceManager.isHidden(surfaceId)) return false;
    if (kind === 'chest') return this.surfaceManager.setHidden(surfaceId, true);
    this.trashed.add(id);
    return this.surfaceManager.deleteSurface(surfaceId);
  }

  /**
   * Take a surface out of the chest: it shows again as it is now (with any
   * changes the agent made meanwhile), placed as a new surface is. Only the
   * user does this. Returns false if it isn't in the chest.
   */
  takeOut(surfaceId: SurfaceId): boolean {
    if (!this.surfaceManager.isHidden(surfaceId)) return false;
    return this.surfaceManager.setHidden(surfaceId, false);
  }

  /** What to call a surface in a list or a notice. */
  private titleOf(surfaceId: SurfaceId | string): string {
    const s = this.surfaceManager.getSurface(surfaceId as SurfaceId);
    if (!s) return surfaceTitle({ id: surfaceId as string, rootId: null, components: [], dataModel: {} });
    return surfaceTitle({ id: s.id as string, rootId: s.rootId as string | null, components: Array.from(s.components.values()), dataModel: s.dataModel });
  }

  /** The agent changed or deleted a surface the user hid: mark it in the chest, and tell the user once it settles. */
  private noteHidden(surfaceId: string, kind: NoticeKind, title = this.titleOf(surfaceId)): void {
    if (kind === 'changed') this.changedHidden.add(surfaceId);
    else this.changedHidden.delete(surfaceId);
    this.notices.note({ surfaceId, title, kind }, this.clock);
    this.publishChest();
  }

  /** Show the notices (on the headset's own surface), or remove it when there are none. */
  private publishNotices(): void {
    const manager = this.surfaceManager;
    const list = this.notices.list();
    if (list.length === 0) {
      if (manager.getSurface(NOTICE_SURFACE)) manager.deleteSurface(NOTICE_SURFACE);
      return;
    }
    if (!manager.getSurface(NOTICE_SURFACE)) {
      // By the chest, where the surfaces are; else beside the assistant, as something it says; with neither, with the user.
      const spatial: SpatialBlock = this.chestTarget() ? { anchor: CHEST_TARGET }
        : this.options.assistant ? { anchor: { beside: ASSISTANT_SURFACE as string } } : { anchor: 'user' };
      this.setClientSurface(NOTICE_SURFACE, ASSISTANT_CATALOG_ID as CatalogId, [{ id: 'root' as ComponentId, component: NOTICE_COMPONENT }], spatial);
    }
    manager.updateDataModel(NOTICE_SURFACE, '/notices', list);
  }

  /** The spot the chest's notices go beside, as a point to place them by (headset-only). */
  private chestTarget(): PointTarget | undefined {
    for (const place of this.putAwayPlaces) {
      const at = place.kind === 'chest' ? place.noticeAt?.() : undefined;
      if (at) return { id: CHEST_TARGET, position: at, createdAt: 0 };
    }
    return undefined;
  }

  /** The user pressed Show or dismissed a notice (the headset's own; never sent to the agent). */
  private noticeAction(name: string, context: Record<string, unknown>): void {
    const id = context['surfaceId'];
    if (typeof id !== 'string') return;
    if (name === 'show') this.takeOut(id as SurfaceId);
    if (this.notices.drop(id)) this.publishNotices();
  }

  private publishChest(): void {
    for (const fn of this.chestListeners) fn();
  }

  /** The place a carried surface's grab bar is over, if any. */
  private placeAt(point: Vec3): PutAwayPlace | null {
    for (const place of this.putAwayPlaces) if (place.contains(point)) return place;
    return null;
  }

  /** Highlight the place a carried surface is over (and only that one). */
  private showOverPlace(place: PutAwayPlace | null): void {
    if (place === this.overPlace) return;
    this.overPlace?.highlight?.(false);
    this.overPlace = place;
    place?.highlight?.(true);
  }

  /**
   * The agent's message for a surface the user threw in the trash: it is
   * gone, so changes are refused, and a new surface may take its id. Returns
   * true when the message has been dealt with.
   */
  private handleTrashed(message: DownstreamMessage, transport: A2UITransport): boolean {
    const surfaceId = surfaceIdOf(message);
    if (!surfaceId || !this.trashed.has(surfaceId)) return false;
    if (isCreateSurfaceMessage(message)) {
      this.trashed.delete(surfaceId);
      return false;
    }
    if (!isDeleteSurfaceMessage(message)) {
      void transport.sendError(surfaceId as SurfaceId, 'SURFACE_DELETED', 'The user threw this surface in the trash: it was deleted.');
    }
    return true;
  }

  /** Current device profile (from granted XR features). */
  get deviceProfile(): DeviceProfile {
    return this.profile;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  /** Whether the thread is open in another tab (this one has stopped). */
  get threadElsewhere(): boolean {
    return this.elsewhere;
  }

  /** Take the thread back from the other tab: a new session here, from what the thread kept. */
  useThreadHere(): void {
    this.useHere?.();
  }

  /** The gateway connection as shown on the assistant's status line. */
  get connectionStatus(): 'connected' | 'connecting' | 'reconnecting' | 'disconnected' {
    return this.connectionState;
  }

  // ===========================================================================
  // Spatial model: what the agent may read about the user's surroundings
  // ===========================================================================

  /** What the agent may read with get_spatial_model. */
  get spatialPermissions(): SpatialPermissions {
    return this.permissions;
  }

  /** The user's choice of what the agent may read; kept in this browser. */
  setSpatialPermissions(permissions: SpatialPermissions): void {
    this.permissions = { ...permissions };
    try { this.localStore?.setItem(PERMISSIONS_KEY, JSON.stringify(this.permissions)); } catch { /* unavailable */ }
    // Turning a sense off forgets what it had gathered.
    if (!permissions.gaze) {
      this.gazeSpans.length = 0;
      this.gazeNow = undefined;
    }
    // Photos: the camera runs only while allowed; turning it off discards the photo kept.
    if (permissions.view) this.platform.camera?.enable();
    else {
      this.platform.camera?.disable();
      this.pointPhoto = null;
    }
    for (const fn of this.permissionListeners) fn(this.permissions);
  }

  /** Call `fn` when the user changes what the agent may read. */
  onSpatialPermissionsChange(fn: (p: SpatialPermissions) => void): () => void {
    this.permissionListeners.add(fn);
    return () => this.permissionListeners.delete(fn);
  }

  /** The permissions as one object, for an assistant's privacy panel. */
  get permissionsControl(): SpatialPermissionsControl {
    return {
      get: () => this.permissions,
      set: (p) => this.setSpatialPermissions(p),
      subscribe: (fn) => this.onSpatialPermissionsChange(fn),
    };
  }

  /** How things behave (the user's choice). */
  get preferences(): XRPreferences {
    return this.prefs;
  }

  /** The user's choice of how things behave; kept in this browser. */
  setPreferences(preferences: XRPreferences): void {
    const steadyBefore = this.prefs.steadySolids;
    this.prefs = parsePreferences(preferences, DEFAULT_XR_PREFERENCES);
    try { this.localStore?.setItem(PREFERENCES_KEY, JSON.stringify(this.prefs)); } catch { /* unavailable */ }
    // Surfaces holding solid things take their new size at once.
    if (this.prefs.steadySolids !== steadyBefore) {
      const pose = this.platform.viewer();
      const viewer: ViewerState = { head: pose.head, forward: pose.forward };
      for (const host of this.hosts.values()) {
        if (!host.target || host.physical || host.view.content()?.solid !== true) continue;
        host.targetScale = this.scaleFor(host, host.target, viewer, host.targetId);
        host.scaledFrom = { ...viewer.head };
      }
    }
    for (const fn of this.preferenceListeners) fn(this.prefs);
  }

  /** The preferences as one object, for a settings panel. */
  get preferencesControl(): XRPreferencesControl {
    return {
      get: () => this.prefs,
      set: (p) => this.setPreferences(p),
      subscribe: (fn) => {
        this.preferenceListeners.add(fn);
        return () => this.preferenceListeners.delete(fn);
      },
    };
  }

  /** The agent's surfaces as placed, for the spatial model and gaze. */
  private surfaceInfos(): PlacedSurfaceInfo[] {
    const out: PlacedSurfaceInfo[] = [];
    for (const host of this.hosts.values()) {
      if (!host.pose || !host.view.content()) continue;
      out.push({
        surfaceId: host.surfaceId as string,
        position: host.pose.position,
        targetId: host.targetId,
        mode: host.mode,
        userPlaced: host.userPlaced,
        radius: Math.max(0.15, (host.width * host.scale) / 2),
      });
    }
    return out;
  }

  /** Answer get_spatial_model: a snapshot of the surroundings, within the user's permissions. */
  private answerSpatialModel(request: { requestId: string; include?: string[]; focus?: string }, transport: A2UITransport): void {
    const include = request.include?.filter(isSpatialSense);
    // A photo only when asked for by name (get_photo), never as part of "everything".
    const senses = include && include.length > 0 ? include : SPATIAL_SENSES.filter((s) => s !== 'view');
    const now = Date.now();
    const camera = this.platform.camera;
    // A photo: of a picked point (taken when the user pinched), else of the current view.
    let photo: CapturedPhoto | null = null;
    let view: { attached: boolean; focus?: string; secondsAgo?: number; unavailable?: string } | undefined;
    if (senses.includes('view') && this.permissions.view) {
      if (request.focus) {
        const isPoint = !!this.points.get(request.focus, now);
        photo = isPoint && this.pointPhoto?.id === request.focus ? this.pointPhoto.photo : null;
        view = photo
          ? { attached: true, focus: request.focus, secondsAgo: Math.round((now - photo.takenAt) / 1000) }
          : {
            attached: false,
            focus: request.focus,
            unavailable: isPoint
              ? 'no photo of that point (only the latest point has one)'
              : 'not a point the user picked out (point-1, ...); leave it out for a photo of where they look now',
          };
      } else {
        photo = camera?.state === 'on' ? camera.capture() : null;
        const state = camera?.state ?? 'unavailable';
        view = photo ? { attached: true, secondsAgo: 0 } : { attached: false, unavailable: state === 'starting' ? 'camera starting' : 'camera unavailable' };
      }
    }
    const model = buildSpatialModel({
      now,
      include: senses,
      permissions: this.permissions,
      profile: this.profile.id,
      input: inputModesFor(this.features),
      fovH: this.profile.fovH,
      viewer: this.platform.viewer(),
      scene: this.scene,
      objects: this.objects,
      surfaces: this.surfaceInfos(),
      gaze: { mode: 'head', target: this.gazeNow, spans: this.gazeSpans },
      view,
      points: this.points.list(now).map((p) => ({ ...p, photo: this.pointPhoto?.id === p.id })),
    });
    void transport.sendAction(SPATIAL_SURFACE, '__get_spatial_model_response', '__system' as ComponentId, {
      requestId: request.requestId,
      model,
      ...(photo ? { image: { mimeType: photo.mimeType, data: photo.data } } : {}),
    });
  }

  /**
   * For platforms: the user pinched with nothing Freesail drew under the ray,
   * from `origin` in `direction` (world space). If they were looking that way
   * and the pinch doesn't turn out to press, grab or tap something, it picks
   * out a spot: an anchor target (point-1, ...), a photo taken at the moment
   * of the pinch with the spot marked (if photos are allowed; only the latest
   * point's photo is kept), a marker for the user, and a `point` gesture. The
   * point travels with the user's next turn (`environment.pointed`); a point
   * alone is not a request, and the agent looks at the photo only if their
   * words need it.
   */
  pointAt(origin: Vec3, direction: Vec3): void {
    const viewer = this.platform.viewer();
    // Not where they were looking (e.g. towards themselves, for the system menu): not a point.
    if (!isPointingWhereLooking(viewer, direction)) return;
    const pinchedAt = Date.now();
    const landed = rayHit(origin, direction, this.scene, this.objects);
    const at = landed?.point ?? { x: origin.x + direction.x * POINT_REACH, y: origin.y + direction.y * POINT_REACH, z: origin.z + direction.z * POINT_REACH };
    // The photo from this very moment, with the spot marked: by the time the user speaks they may have looked away.
    const camera = this.platform.camera;
    const photo = this.permissions.view && camera?.state === 'on'
      ? camera.capture((aspect) => projectToPhoto(at, viewer.head, viewer.orientation, camera.fovDeg, aspect))
      : null;
    const timer = setTimeout(() => {
      this.pointTimers.delete(timer);
      // The pinch pressed, grabbed or tapped something: it was for the UI.
      if (gestureEvents().some((g) => UI_GESTURES.has(g.kind) && g.at >= pinchedAt - 50)) return;
      // On a table, wall or floor: its id, an anchor target. Named by the device (a couch, a desk, a window): that name.
      const surface = landed?.kind === 'room' ? this.scene.find((s) => s.id === landed.name) : undefined;
      const point = this.points.add(at, pinchedAt, {
        ...(surface ? { on: surface.id } : {}),
        ...(landed?.label ? { label: landed.label } : {}),
      });
      this.pointPhoto = photo ? { id: point.id, photo } : null;
      this.pointedSinceTurn.push({ id: point.id, at: pinchedAt });
      this.platform.showPoint?.(at, viewer.head);
      const where = whereabouts(at, viewer, 0);
      emitGesture({
        kind: 'point',
        at: pinchedAt,
        pointed: {
          id: point.id,
          ...(point.on ? { on: point.on } : {}),
          ...(point.label ? { label: point.label } : {}),
          distance: where.distance,
          direction: where.direction,
          photo: !!photo,
        },
      });
    }, POINT_SETTLE_MS);
    this.pointTimers.add(timer);
  }

  /** Follow what the user looks at, a few times a second, only while gaze is allowed. */
  private trackGaze(dt: number, viewer: ViewerState): void {
    if (!this.permissions.gaze) return;
    this.gazeAge += dt;
    if (this.gazeAge < GAZE_INTERVAL) return;
    this.gazeAge = 0;
    this.gazeNow = gazeTarget(viewer, this.scene, this.objects, this.surfaceInfos());
    trackGaze(this.gazeSpans, this.gazeNow, Date.now());
  }

  // ===========================================================================
  // Transport and message handling
  // ===========================================================================

  private capabilities(): A2UIClientCapabilities | undefined {
    const catalogs = this.options.catalogs.filter((d) => d.schema).map((d) => d.namespace as CatalogId);
    // A headset can describe its surroundings: the agent may call get_spatial_model. The renderer,
    // so the gateway gives the agent the prompt for a headset.
    return { catalogs, spatialModel: true, hiddenSurfaces: true, renderer: { name: this.platform.rendererName ?? 'xr', kind: 'spatial' } };
  }

  private connect(): void {
    const transport = (this.options.createTransport ?? createA2UITransport)({
      gateway: this.options.gateway ?? '',
      name: this.options.name,
      capabilities: this.capabilities(),
      ...this.options.transportOptions,
    });
    transport.setEnvironmentProvider(() => this.environment());
    const manager = this.surfaceManager;
    // With a thread (one conversation over many sessions), what the agent built is kept in
    // this browser under the thread, and brought back in a new session: the user comes back
    // to the surface they left. Only the agent's surfaces; the headset's own are made fresh.
    const threadId = this.options.transportOptions?.thread?.id;
    const support = this.options.threadSupport === undefined ? browserThreadSupport() : this.options.threadSupport;
    const keeper = threadId && support
      ? support.keeper({
        threadId,
        storage: this.localStore,
        rendersCatalog: (catalogId) => this.rendersCatalog(catalogId),
        ...(this.options.onSurfacesRestore ? { onSurfacesRestore: this.options.onSurfacesRestore } : {}),
        ...(this.options.onSurfacesSaved ? { onSurfacesSaved: this.options.onSurfacesSaved } : {}),
      })
      : null;
    // One live tab per thread: opened in another tab, the thread moves there. This tab drops what
    // it had quietly (nothing told to the agent, nothing saved over the thread's surfaces) and its
    // session; "Use here" starts a new session from what the thread kept (the other tab kept it).
    const tab = threadId && support?.tab
      ? support.tab(threadId, {
        ...(this.options.tabChannel !== undefined ? { channel: this.options.tabChannel } : {}),
        onElsewhere: () => {
          this.elsewhere = true;
          const sid = transport.sessionId;
          if (sid) {
            try { this.sessionStore?.removeItem(`freesail_surfaces_${sid}`); } catch { /* storage unavailable */ }
          }
          this.relay?.disconnect();
          transport.disconnect(true);
          manager.clearSurfaces();
          this.options.onThreadElsewhere?.(true);
        },
      })
      : null;
    this.useHere = tab
      ? () => {
        if (!this.elsewhere) return;
        this.elsewhere = false;
        tab.claim();
        this.options.onThreadElsewhere?.(false);
        transport.connect();
      }
      : null;

    transport.on('message', (message: DownstreamMessage) => this.handleMessage(message, transport));

    transport.on('stateChange', (state: string) => {
      this.connected = state === 'connected';
      if (state === 'connected' || state === 'connecting' || state === 'reconnecting' || state === 'disconnected') {
        this.connectionState = state;
      }
      if (state === 'disconnected') manager.clearSurfaces();
      this.ensureAssistant();
      this.publishConnection();
      this.options.onConnectionChange?.(this.connected);
    });

    transport.on('sessionStart', (sessionId, info) => {
      this.relay?.connect(sessionId);
      if (info?.invalidated) {
        manager.clearSurfaces();
        if (info.previousSessionId) {
          try { this.sessionStore?.removeItem(`freesail_surfaces_${info.previousSessionId}`); } catch { /* storage unavailable */ }
        }
        this.options.onSessionInvalidated?.(info.previousSessionId);
      }
      let back: BroughtBack | null = null;
      this.trashed.clear();
      try {
        const saved = this.sessionStore?.getItem(`freesail_surfaces_${sessionId}`);
        if (saved) {
          manager.restore(JSON.parse(saved) as SerializedSurface[]);
        } else if (keeper) {
          // A new session of a thread: bring back the surface from last time (what is in the chest too, still hidden).
          back = keeper.bringBack(manager);
        }
      } catch { /* corrupt or no storage: start fresh */ }
      // A notice kept in the session's snapshot is stale: show only the live ones.
      this.publishNotices();
      this.publishChest();
      this.ensureAssistant();
      // A restored snapshot may carry an old status; show the live one.
      this.publishConnection();
      // Once the gateway knows the catalogs, tell the agent what came back (it did not make
      // these surfaces in this session; it updates them rather than making them again).
      const announce = () => {
        const told = back ? surfacesRestoredContext(back) : null;
        if (told) void transport.sendAction('__system' as SurfaceId, SURFACES_RESTORED, '__system' as ComponentId, told);
        this.readyFor = sessionId;
        // The surfaces first, then the arrival, so the agent greets the user knowing what the
        // headset set out (22 Nov 2026: it spoke of welcome cards that were never put down).
        void this.flushSurfaces().then(() => this.announceArrival());
      };
      const schemas = this.options.catalogs.map((d) => d.schema).filter((s): s is Record<string, unknown> => !!s && Object.keys(s).length > 0);
      if (schemas.length > 0) void transport.registerCatalogs(schemas).then(announce, announce);
      else announce();
    });

    transport.on('error', (error: Error) => {
      console.error('[Freesail] Transport error:', error);
      this.options.onError?.(error);
    });

    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    const save = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        const sid = transport.sessionId;
        if (!sid || this.elsewhere) return;
        const snapshot = manager.snapshot();
        try { this.sessionStore?.setItem(`freesail_surfaces_${sid}`, JSON.stringify(snapshot)); } catch { /* quota */ }
        // The thread's surface follows the agent's changes; not the clearing when the connection goes.
        // (No recycle bin on the headset yet: breaking the helm deletes for good.)
        if (keeper && this.connected) keeper.save(snapshot);
      }, 300);
    };

    this.unsubscribers = [
      manager.on('surfaceCreated', (surface) => {
        transport.registerSurface(surface.id, surface.catalogId);
        this.addHost(surface);
        save();
      }),
      manager.on('componentsUpdated', (surfaceId) => { this.markDirty(surfaceId); save(); }),
      manager.on('dataModelUpdated', (surfaceId) => {
        this.markDirty(surfaceId);
        if (surfaceId === CHAT_SURFACE) this.publishConversation();
        save();
      }),
      manager.on('surfaceDeleted', (surfaceId) => {
        this.removeHost(surfaceId);
        // Dropped because the thread went to another tab: not the user's doing.
        if (this.elsewhere) return;
        save();
        if (this.changedHidden.delete(surfaceId as string)) this.publishChest();
        if (this.agentDeleted.delete(surfaceId as string)) return;
        // Thrown in the trash, it is deleted, as any surface the user closes.
        if (!String(surfaceId).startsWith('__')) {
          void transport.sendAction(surfaceId, 'surface_deleted', '__system' as ComponentId, { surfaceId, reason: 'client' });
        }
      }),
      // Put in the chest, a surface is hidden: no view, and the agent is told with its next turn.
      manager.on('surfaceHiddenChanged', (surfaceId, hidden) => {
        const surface = manager.getSurface(surfaceId);
        if (hidden) this.removeHost(surfaceId);
        else if (surface) this.addHost(surface);
        this.changedHidden.delete(surfaceId as string);
        if (this.notices.drop(surfaceId as string)) this.publishNotices();
        this.publishChest();
        save();
        if (this.agentHidden.delete(surfaceId as string)) return;
        if (!String(surfaceId).startsWith('__')) {
          void transport.sendAction(surfaceId, hidden ? 'surface_hidden' : 'surface_shown', '__system' as ComponentId, { surfaceId, by: 'user' });
        }
      }),
      manager.on('surfaceOrphan', (surfaceId) => {
        void transport.sendAction(surfaceId, 'surface_cleanup_reminder', '__system' as ComponentId, {
          surfaceId,
          message: `Surface ${String(surfaceId)} has no components. Use the surface or delete it if it is no longer needed.`,
        });
      }),
      manager.on('error', (error) => { void transport.sendError(error.surfaceId, error.code, error.message, error.path); }),
    ];

    this.unsubscribers.push(() => { tab?.dispose(); this.useHere = null; });

    this.transport = transport;
    this.connectionState = 'connecting';
    tab?.claim();
    transport.connect();
  }

  /**
   * Tell the agent, once per session, that the user is in the room: the moment to welcome
   * them (back). Discrete, with nothing about where they are (rule 3).
   */
  private announceArrival(): void {
    const transport = this.transport;
    const sid = transport?.sessionId;
    if (!this.inRoom || !this.connected || !transport || !sid || this.readyFor !== sid || this.arrivedFor === sid) return;
    this.arrivedFor = sid;
    void transport.sendAction(SPATIAL_SURFACE, '__spatial_entered', '__system' as ComponentId, {});
  }

  /**
   * Tell the agent the user stepped out of the room (back to the page, the session still open:
   * `__spatial_left`) or came back into it (`__spatial_returned`), once they have arrived this
   * session. Discrete, with nothing about where they are (rule 3); 18 Nov 2026.
   */
  private announceVisit(): void {
    const transport = this.transport;
    const sid = transport?.sessionId;
    if (!this.connected || !transport || !sid || this.arrivedFor !== sid) return;
    if (!this.inRoom) {
      if (this.leftFor === sid) return;
      this.leftFor = sid;
      void transport.sendAction(SPATIAL_SURFACE, '__spatial_left', '__system' as ComponentId, {});
    } else if (this.leftFor === sid) {
      this.leftFor = null;
      void transport.sendAction(SPATIAL_SURFACE, '__spatial_returned', '__system' as ComponentId, {});
    }
  }

  /** Whether this client draws a catalog (a kept surface from an older build may use one it no longer has). */
  private rendersCatalog(catalogId: string): boolean {
    return this.options.catalogs.some((c) => c.namespace === catalogId);
  }

  private handleMessage(message: DownstreamMessage, transport: A2UITransport): void {
    const manager = this.surfaceManager;
    if (this.handleTrashed(message, transport)) return;
    // The agent changes a surface the user hid: it stays hidden, and the user gets a notice instead.
    const written = surfaceIdOf(message);
    const deletes = isDeleteSurfaceMessage(message);
    if (written && manager.isHidden(written as SurfaceId) &&
      (deletes || isCreateSurfaceMessage(message) || isUpdateComponentsMessage(message) || isUpdateDataModelMessage(message))) {
      const title = this.titleOf(written);
      this.applyMessage(message, transport);
      this.noteHidden(written, deletes ? 'deleted' : 'changed', deletes ? title : undefined);
      return;
    }
    this.applyMessage(message, transport);
  }

  private applyMessage(message: DownstreamMessage, transport: A2UITransport): void {
    const manager = this.surfaceManager;
    if (isGetDataModelMessage(message)) {
      const { surfaceId } = message.getDataModel;
      if (!manager.getSurface(surfaceId)) return;
      void transport.sendAction(surfaceId, '__get_data_model_response', '__system' as ComponentId, {
        current_data_model: manager.getSharedDataModel(surfaceId) ?? {},
      });
    } else if (isInvokeFunctionMessage(message)) {
      this.answerFunction(message.invokeFunction, transport);
    } else if (isGetSpatialModelMessage(message)) {
      this.answerSpatialModel(message.getSpatialModel, transport);
    } else if (isGetComponentTreeMessage(message)) {
      const { surfaceId } = message.getComponentTree;
      const surface = manager.getSurface(surfaceId);
      if (!surface) return;
      void transport.sendAction(surfaceId, '__get_component_tree_response', '__system' as ComponentId, {
        components: Array.from(surface.components.values()),
        root_id: surface.rootId ?? null,
      });
    } else if (isCreateSurfaceMessage(message)) {
      const { surfaceId, catalogId, sendDataModel, spatial } = message.createSurface;
      manager.createSurface({ surfaceId, catalogId, sendDataModel, spatial });
      this.hosts.get(surfaceId)?.setSpatial(spatial);
    } else if (isUpdateComponentsMessage(message)) {
      manager.updateComponents(message.updateComponents.surfaceId, message.updateComponents.components);
    } else if (isUpdateDataModelMessage(message)) {
      const { surfaceId, path, value } = message.updateDataModel;
      manager.updateDataModel(surfaceId, path, value);
    } else if (isDeleteSurfaceMessage(message)) {
      this.agentDeleted.add(message.deleteSurface.surfaceId as string);
      manager.deleteSurface(message.deleteSurface.surfaceId);
    } else if (isUpdateSurfaceMessage(message)) {
      // Put away or brought back at the user's request (the agent can't touch the headset's own).
      const { surfaceId, hidden, primary, anchor, orientation } = message.updateSurface;
      if (String(surfaceId).startsWith('__')) return;
      const surface = manager.getSurface(surfaceId);
      if (!surface) {
        void transport.sendError(surfaceId, 'SURFACE_NOT_FOUND', `Surface '${String(surfaceId)}' not found during updateSurface`);
        return;
      }
      // Made primary on its anchor, or an ordinary surface again: kept with the surface, like the rest of its spatial block.
      if (typeof primary === 'boolean' && resolveSpatialBlock(surface.spatial).primary !== primary) {
        const { primary: _primary, role: _role, ...rest } = surface.spatial ?? {};
        const spatial: SpatialBlock = primary ? { ...rest, primary: true } : rest;
        manager.createSurface({ surfaceId, catalogId: surface.catalogId, spatial });
        this.hosts.get(surfaceId)?.setSpatial(spatial);
      }
      // Moved by the agent (the user asked): attached somewhere else, or turned, and placed there
      // again even where the user had put it by hand (20 Nov 2026: a card lost under the table).
      if (anchor !== undefined || orientation !== undefined) {
        const now = manager.getSurface(surfaceId)?.spatial ?? surface.spatial ?? {};
        const spatial: SpatialBlock = { ...now, ...(anchor !== undefined ? { anchor } : {}), ...(orientation !== undefined ? { orientation } : {}) };
        manager.createSurface({ surfaceId, catalogId: surface.catalogId, spatial });
        this.hosts.get(surfaceId)?.moveTo(spatial);
      }
      if (hidden === undefined || manager.isHidden(surfaceId) === hidden) return;
      this.agentHidden.add(surfaceId as string);
      manager.setHidden(surfaceId, hidden);
    }
  }

  // ===========================================================================
  // Surfaces
  // ===========================================================================

  private addHost(surface: Surface): void {
    if (this.hosts.has(surface.id) || surface.hiddenAt !== undefined) return;
    const view = this.platform.createSurfaceView(surface, {
      carriable: !String(surface.id).startsWith('__') || this.clientSurfaces.get(surface.id as string)?.carriable === true,
      dispatch: (name, source, context) => {
        const own = this.clientSurfaces.get(surface.id as string)?.onAction;
        if (surface.id === NOTICE_SURFACE) this.noticeAction(name, context);
        else if (own) own(name, context);
        else void this.sendAction(surface.id, name, source, context);
      },
      onDataChange: (path, value) => this.surfaceManager.updateDataModel(surface.id, path, value),
      move: (key, to, index) => this.moveComponent(surface.id, key, to, index),
      canMove: (key, to) => this.canMoveComponent(surface.id, key, to),
      runFunction: (call, source, scopeData) => { this.runFunction(surface.id, call, { source, scopeData }); },
    });
    this.hosts.set(surface.id, new SurfaceHost(surface.id, view, surface.spatial));
  }

  /**
   * Run a catalog function on a surface: the same way for a control's
   * `functionCall` and for one the agent invokes (core's `FunctionRunner`).
   */
  runFunction(surfaceId: SurfaceId, call: FunctionCall, options: { source: ComponentId; scopeData?: unknown; byAgent?: boolean }): FunctionAnswer {
    return this.functionRunner.run(surfaceId, call, options);
  }

  /** Catalog functions, run as every renderer runs them; moves made on what the views drew (made on first use, after the constructor). */
  private get functionRunner(): FunctionRunner {
    return (this._functionRunner ??= new FunctionRunner({
      manager: this.surfaceManager,
      functions: () => this.platform.functions,
      instances: this.instances,
      sendAction: (surfaceId, name, source, context) => { void this.sendAction(surfaceId, name, source, context); },
    }));
  }
  private _functionRunner: FunctionRunner | undefined;

  /** The agent invoked a function: run it and answer, ok with its value or not with why. */
  private answerFunction(request: InvokeFunctionMessage['invokeFunction'], transport: A2UITransport): void {
    this.functionRunner.answer(request, transport);
  }

  /** Whether moving instance `key` into that container would be allowed: the same checks as a move, changing nothing. */
  canMoveComponent(surfaceId: SurfaceId, key: string, to: { surfaceId: string; key: string }): boolean {
    return typeof this.moveComponent(surfaceId, key, to, 0, true) !== 'string';
  }

  /** The user moved instance `key` into a container: made by core's move, on what the surfaces' views drew. */
  moveComponent(surfaceId: SurfaceId, key: string, to: { surfaceId: string; key: string }, index: number, dryRun = false): MoveContext | MoveRefusal {
    return moveComponent(this.surfaceManager, this.instances, { surfaceId, key }, to, index, dryRun);
  }

  /** What every surface's view drew, for core's move. */
  private readonly instances: InstanceLookup = {
    instance: (surfaceId, key) => this.hosts.get(surfaceId as SurfaceId)?.view.instance?.(key),
    keyOf: (surfaceId, ref) => this.hosts.get(surfaceId as SurfaceId)?.view.keyOf?.(ref),
  };

  private removeHost(surfaceId: SurfaceId): void {
    const host = this.hosts.get(surfaceId);
    if (!host) return;
    this.hosts.delete(surfaceId);
    host.view.dispose();
  }

  private markDirty(surfaceId: SurfaceId): void {
    const host = this.hosts.get(surfaceId);
    if (host) host.dirty = true;
  }

  // ===========================================================================
  // Per-frame work: render, room, placement, comfort
  // ===========================================================================

  /** Just entered the room, and none of it read yet. */
  private waitingForRoom(): boolean {
    return this.enteredRoomAt !== null && this.scene.length === 0 && this.clock - this.enteredRoomAt < ROOM_WAIT;
  }

  /** Just entered the room: its readings are the headset still sending it, not a new scan. */
  private roomArriving(): boolean {
    return this.enteredRoomAt !== null && this.clock - this.enteredRoomAt < ROOM_ARRIVING;
  }

  /** For platforms: call once per frame with the time since the last frame, seconds. */
  frame(delta: number): void {
    const dt = Math.min(delta, 0.1);
    this.clock += dt;
    this.sceneAge += dt;
    const features = this.platform.features();
    if (features) {
      this.features = features;
      this.profile = this.platform.profile?.(features) ?? DEVICE_PROFILES.generic;
    }
    const wasInRoom = this.inRoom;
    this.inRoom = features !== null;
    if (wasInRoom !== this.inRoom) this.announceVisit();
    this.enteredRoomAt = this.inRoom ? this.enteredRoomAt ?? this.clock : null;
    // Where they face as they arrive (or after recentring) is their front for the visit.
    if (!this.inRoom) this.front = null;
    else if (!this.front) {
      const f = this.platform.viewer().forward;
      const len = Math.hypot(f.x, f.z);
      if (len > 1e-3) this.front = { x: f.x / len, y: 0, z: f.z / len };
    }
    this.announceArrival();

    this.applySurfaceTilts();
    // Render surfaces whose components or data changed (coalesced per frame).
    // Otherwise, containers make room for what grew or shrank since (text measured a frame late).
    for (const host of this.hosts.values()) {
      if (!host.dirty) {
        host.view.relayout?.();
        continue;
      }
      host.dirty = false;
      const surface = this.surfaceManager.getSurface(host.surfaceId);
      if (surface) host.view.render(surface);
    }

    let sceneChanged = false;
    if (this.sceneAge >= SCENE_REFRESH) {
      this.sceneAge = 0;
      const room = this.platform.room();
      this.roomEmptySince = room.surfaces.length === 0 && this.scene.length > 0 ? this.roomEmptySince ?? this.clock : null;
      if (this.roomEmptySince === null || this.clock - this.roomEmptySince >= ROOM_GRACE) {
        this.objects = room.objects;
        // The same surfaces listed in another order are the same room.
        sceneChanged = targetKey(room.surfaces) !== targetKey(this.scene);
        this.scene = room.surfaces;
        this.followRoom();
        this.trackTargets();
      }
    }

    const viewer = this.platform.viewer();
    this.trackGaze(dt, viewer);
    if (!this.still || distance(this.still.at, viewer.head) > STILL_RADIUS) this.still = { at: { ...viewer.head }, since: this.clock };
    const settled = this.clock - this.still.since >= SETTLE_TIME;
    const params = followParamsFor(this.profile);
    const placed: Record<string, PlacedSurface> = {};
    // Primary content gets the best spot; tools and references fit around it; surfaces placed
    // beside others go last, so their reference is current.
    // What the user put somewhere by hand keeps its spot first; others make room for it.
    // Then the primary surfaces, then the agent's others, then the headset's own (the assistant, a notice).
    this.settlePrimaries();
    // Things that stand in the room (the assistant's birdhouse, the app's chest and basket), once
    // placed, keep their spot like what the user placed: the agent's surfaces make room for them,
    // never the other way round, so they don't wander as surfaces come and go.
    const keeps = (h: SurfaceHost) => h.physical && h.target !== null && !h.fallback;
    // A surface asked to go behind (addSurface's `behind`) comes after the surfaces it goes behind, even
    // when it leads (22 Nov 2026: the welcome cards, primary, took the middle of the table a frame
    // after the game had, and pushed it aside).
    const rank = (h: SurfaceHost) => (h.userPlaced || keeps(h) ? -1 : h.anchor.type === 'beside' ? 3 : this.surfacesBehind.has(h.surfaceId as string) ? 1.5 : h.leads ? 0 : String(h.surfaceId).startsWith('__') ? 2 : 1);
    const ordered = [...this.hosts.values()].sort((a, b) => rank(a) - rank(b));
    // Targets (a table, a wall) where something higher-priority just took a new spot.
    const moved = new Set<string>();

    for (const host of ordered) {
      // Moved by the helm (its grab bar pinched): spun, turned, carried or thrown.
      if (this.carry(host, viewer)) {
        placed[host.surfaceId as string] = { pose: host.target!, width: host.width * host.targetScale, depth: host.depth * host.targetScale };
        continue;
      }
      // Its table, wall or point is gone (the headset lost a plane, or listed it anew): once
      // placed in the room, it stays where it is rather than starting to follow the user.
      if (sceneChanged && host.pose && !host.fallback && host.targetId !== undefined && (host.mode === 'surface' || host.mode === 'world') && !this.targetExists(host.targetId)) {
        host.mode = 'world';
        host.targetId = undefined;
      }
      if (host.userPlaced && host.target === null) host.userPlaced = false;
      // Its size now: content arrives after the surface is made, and grows as the agent adds to it.
      const size = host.view.content()?.size;
      if (size && size.width > 0 && size.height > 0) {
        host.width = size.width;
        host.depth = size.height;
      }
      // No surface may overlap another. Grown into something placed before it (placed by the
      // user, higher priority, or older), it moves to a clear spot; one that overlaps nothing
      // stays where it is.
      const me = host.target ? { pose: host.target, width: host.width * host.targetScale, depth: host.depth * host.targetScale } : null;
      const seenFrom = host.placedFrom ?? viewer.head;
      const crowded = !host.userPlaced && !keeps(host) && me !== null && Object.values(placed).some((o) => surfacesConflict(me, o, seenFrom));
      // Lying on a table and grown too tall to use lying down, or towards the user's chest: placed again (it stands up).
      const outgrown = !host.userPlaced && me !== null && host.mode === 'surface' && me.pose.presentation === 'flat' && host.asked === undefined &&
        (host.depth > FLAT_MAX_DEPTH || Math.hypot(me.pose.position.x - seenFrom.x, me.pose.position.z - seenFrom.z) - me.depth / 2 < TABLE_NEAREST - 0.05);
      // Upright, and grown (or placed before its content came) so that a table hides its lower part:
      // placed again, lifted clear (see aboveTables).
      // (Only what is placed in front of the user or on a wall: not beside a point or another surface.)
      const onWall = host.mode === 'surface' && this.scene.find((x) => x.id === host.targetId)?.shape === 'vertical';
      const sunk = !host.userPlaced && me !== null && me.pose.presentation === 'upright' && (host.mode === 'lazy-follow' || onWall) &&
        this.hiddenByTable(host, me.pose, me.depth ?? host.depth * host.scale, viewer);
      // On a wall, and grown since (its content came after it was placed) so that it runs past the
      // wall's end: placed again, wholly on the wall (18 Nov 2026: the journal, filled in after it was
      // set out, spread over the wall's end).
      const overhangs = !host.userPlaced && onWall && host.pose !== null && this.overhangsWall(host);
      // Put there by the user and grown since: slid along the wall just enough to lie within its
      // ends, staying as near where they put it as it can (never placed anywhere else).
      if (host.userPlaced && onWall && !this.handler.showing(this.held(host)) && !host.carrying) this.slideWithinWall(host);
      // Just in the room and nothing of it read yet: wait a moment rather than set it down in
      // front of the user only to move it once its table or floor arrives.
      if (host.target === null && this.waitingForRoom() && (host.anchor.type === 'kind' || host.anchor.type === 'target')) continue;
      // Asked to go behind: placed once the app's other surfaces are down, so it goes behind them.
      if (this.waitsBehind(host)) continue;
      const placedSoFar = Object.values(placed);
      const needsPlacement = !host.userPlaced && (
        host.target === null ||
        (host.mode === 'surface' && host.targetId !== undefined && moved.has(host.targetId) && !keeps(host)) ||
        // Placed in front of the user because its target was missing: try again when the room
        // changes, always while the room is still arriving, and later if the user wants.
        (sceneChanged && host.fallback && (this.prefs.moveOnRoomScan || this.roomArriving())) ||
        // ...or once its target, there all along but beside the user when it was made, comes into
        // view (18 Nov 2026: the weather asked for on the garden window was left in front of the user
        // for good because they were looking the other way just then).
        (host.fallback && host.fallbackBeside && host.target !== null && this.anchorInViewNow(host, viewer)) ||
        (host.mode === 'lazy-follow' && host.pose !== null && needsRefollow(host.pose, viewer, params, host.leads)) ||
        host.mode === 'relative' ||
        crowded ||
        outgrown ||
        sunk ||
        overhangs) ||
        // Asked to go behind but placed before the others were down: behind them now.
        this.replaceBehind(host);

      // The size is decided where the content is placed. Content on a table or wall then stays put
      // at that size as the user moves (it is part of the room); following content is re-placed,
      // and so rescaled, as it follows.
      // Kept where it was, though it was looked at again (no clearer spot): its viewpoint stays too.
      let keptSpot = false;
      if (needsPlacement) {
        host.width = this.contentWidth(host) ?? host.width;
        const solve = (scale: number) => this.followContour(host, viewer, solvePlacement({
          anchor: host.anchor,
          primary: host.leads,
          // Built up from its base (a microphone on its stand, a birdhouse on its post), it stands unless asked otherwise.
          orientation: host.wanted,
          viewer,
          surfaces: this.scene,
          profile: this.profile,
          placed,
          width: host.width * scale,
          depth: host.depth * scale,
          contentDepth: host.depth,
          ...(this.front ? { front: this.front } : {}),
          ...(this.clientSurfaces.get(host.surfaceId as string)?.floorReach !== undefined ? { floorReach: this.clientSurfaces.get(host.surfaceId as string)!.floorReach } : {}),
          points: this.placementPoints(),
          side: host.target === null ? undefined : host.side,
          ...(this.surfacesBehind.has(host.surfaceId as string) ? { behindFirst: true } : {}),
        }));
        let solvedAt = host.targetScale;
        let result = solve(solvedAt);
        // Moved only because something covers it: worth it only if the new spot is clear or
        // much clearer (when no spot is, it stays rather than shuffle).
        const onlyCrowded = crowded && host.target !== null && host.mode !== 'relative' && host.mode !== 'lazy-follow' && !host.fallback && !(host.mode === 'surface' && host.targetId !== undefined && moved.has(host.targetId));
        if (onlyCrowded) {
          const size = { width: host.width * host.targetScale, depth: host.depth * host.targetScale };
          const now = overlapCost({ pose: host.target!, ...size }, placedSoFar, seenFrom);
          const then = overlapCost({ pose: result.pose, ...size }, placedSoFar, seenFrom);
          // Clear, or at least half as bad: small gains aren't worth seeing it move.
          if (then > 0 && then >= now * 0.5) keptSpot = true;
          if (keptSpot) result = { pose: host.target!, mode: host.mode, targetId: host.targetId, fallback: host.fallback, ...(host.side !== undefined ? { side: host.side } : {}) };
        }
        // Set down in front of the user and its target still missing: it stays where it is,
        // not wherever the user now faces.
        const stillMissing = result.fallback && result.mode === 'world' && host.fallback && host.mode === 'world' && host.target !== null;
        if (stillMissing) {
          result = { ...result, pose: host.target! };
        } else if (host.physical) {
          host.targetScale = 1;
        } else {
          // Scale for where it landed, then place again at that size (its footprint changed), until
          // the scale settles. It is drawn at the size it was placed at, so the spot is clear at that size.
          for (let i = 0; i < 3; i++) {
            // No room for it on its target at this size: what it would be in front of the user
            // is no size for it on the wall (20 Nov 2026: the journal, re-solved at the size for a
            // spot 1.2 m off, was drawn on the far wall at under half its size). Shrunk below instead.
            if (result.full) break;
            const scale = this.scaleFor(host, result.pose, viewer, result.targetId);
            if (!needsRescale(solvedAt, scale)) break;
            solvedAt = scale;
            result = solve(scale);
          }
          // No room for it on its wall or table at this size: smaller, down to its least size,
          // before it is set down in front of the user instead (15 Nov 2026: a real room's walls are
          // read as narrow segments, and surfaces were refused by every one).
          if (result.full) {
            const usual = solvedAt;
            // Never below its least size where it is, however it got this small (see leastScale).
            const least = this.leastScaleFor(host, result.pose, viewer);
            let last = usual;
            for (const share of FIT_TRIES) {
              const k = Math.max(usual * share, least);
              if (k >= last - 1e-6) continue;
              last = k;
              const tried = solve(k);
              if (!tried.fallback) {
                result = tried;
                solvedAt = k;
                break;
              }
            }
            // No room even at its least size: it stands in front of the user (clear of the others,
            // at the spot found for it at a bigger size), sized for there, not for the wall.
            if (result.full && result.fallback) solvedAt = this.scaleFor(host, result.pose, viewer, result.targetId);
          }
          host.targetScale = solvedAt;
        }
        // Set down in front for want of its table or floor, and now it is found: it appears
        // there, rather than sliding across the room to it.
        // Never into the floor: its lowest point kept above it (see FLOOR_CLEARANCE).
        result = { ...result, pose: this.offFloor(host, result.pose, host.targetScale) };
        // Its grab bar in sight too, not behind a table (20 Nov 2026), when it takes a new spot
        // (one kept where it is stays put as the user turns).
        if (!stillMissing && !keptSpot) result = { ...result, pose: this.barInSight(host, result.pose, viewer, result.targetId, result.mode) };
        const found = host.fallback && !result.fallback && host.pose !== null;
        const shifted = host.target === null || distance(host.target.position, result.pose.position) > 0.01;
        host.target = result.pose;
        if (found) {
          host.pose = { ...result.pose };
          host.scale = host.targetScale;
        }
        host.mode = result.mode;
        host.targetId = result.targetId;
        host.side = result.side;
        // Others on the same table look again only when this one really took a new spot.
        if (result.mode === 'surface' && result.targetId && shifted) moved.add(result.targetId);
        host.fallback = result.fallback;
        host.fallbackBeside = result.fallback && this.anchorCandidates(host).length > 0;
        if (result.fallback && !host.fallbackReported && host.anchor.type !== 'user') this.reportFallback(host, result.full === true);
        if (!result.fallback) host.fallbackReported = false;
      }

      if (needsPlacement && !keptSpot) {
        host.scaledFrom = { ...viewer.head };
        host.placedFrom = { ...viewer.head };
      }
      else if (settled && host.target && this.resizesWithViewpoint(host) && host.scaledFrom && viewpointMoved(host.scaledFrom, viewer.head)) {
        // The user walked away, came closer, sat down or stood up, and has settled: what is on
        // a wall (or set down upright) is resized once to read the same from here. Never while
        // they move, so it does not swell as they approach.
        host.scaledFrom = { ...viewer.head };
        const scale = this.scaleFor(host, host.target, viewer, host.targetId);
        if (needsRescale(host.targetScale, scale)) host.targetScale = scale;
      }

      if (!host.target) continue;
      // Spawn in place; afterwards move visibly but never faster than the comfort limit.
      host.pose = host.pose === null ? { ...host.target } : stepTowards(host.pose, host.target, dt, this.profile.comfort.maxSpeed).pose;
      host.scale += (host.targetScale - host.scale) * Math.min(1, dt * 4);
      host.view.setPose(this.drawnPose(host, host.pose), host.scale);
      this.placeHandle(host);
      this.fitHeight(host, viewer);
      // Where it is going, not where it is mid-move, so others avoid its final spot.
      placed[host.surfaceId as string] = { pose: host.target, width: host.width * host.targetScale, depth: host.depth * host.targetScale };
    }
    for (const { surfaceId, kind } of this.droppedIn.splice(0)) {
      // In: the place shows it took it (the chest opens and a heart rises over it).
      if (this.putAway(surfaceId, kind)) for (const place of this.putAwayPlaces) if (place.kind === kind) place.received?.();
    }
    if (this.notices.tick(this.clock)) this.publishNotices();
  }

  /**
   * For platforms: the tracking origin moved (WebXR's reference-space
   * `reset`). Given where the new origin is in the old coordinates, everything
   * placed in the room moves by exactly that, so in the room nothing moves.
   * Without it, the next room reading puts things back on their tables and walls.
   */
  originMoved(newOrigin?: { position: Vec3; yaw: number }): void {
    this.sceneAge = SCENE_REFRESH; // read the room again next frame
    this.front = null; // recentred: the way they face now is their front
    if (!newOrigin) return;
    const shift = shiftForNewOrigin(newOrigin.position, newOrigin.yaw);
    for (const [id, frame] of this.sceneFrames) this.sceneFrames.set(id, shiftFrame(frame, shift));
    this.applyShift(() => shift);
  }

  /**
   * The room's coordinates moved under its surfaces (the origin moved, or a
   * plane was refined): everything on a moved table or wall moves with it.
   * When most of the room moved together, the origin moved, and things in open
   * space (points, surfaces in front of the user) move by the same.
   */
  private followRoom(): void {
    const shifts = new Map<string, Shift>();
    let known = 0;
    for (const s of this.scene) {
      const frame = frameOf(s);
      const before = this.sceneFrames.get(s.id);
      if (before) {
        known++;
        const shift = shiftBetween(before, frame);
        if (shift) shifts.set(s.id, shift);
      }
      // Surfaces missing from this reading keep their last frame, in case they come back.
      this.sceneFrames.set(s.id, frame);
    }
    if (shifts.size === 0) return;
    const originMoves = [...shifts.values()].filter(isOriginMove);
    const origin = originMoves.length * 2 >= known ? originMoves[0] : undefined;
    const onSurface = new Set(this.scene.map((s) => s.id));
    this.applyShift((surfaceId) => (surfaceId !== undefined && onSurface.has(surfaceId) ? shifts.get(surfaceId) : origin));
  }

  /**
   * Move what is placed in the room: `shiftFor(surfaceId)` gives the shift for
   * things on that table or wall, or (undefined) in open space; it returns
   * undefined to leave them. Content that follows the user is placed afresh anyway.
   */
  private applyShift(shiftFor: (surfaceId: string | undefined) => Shift | undefined): void {
    // Surfaces beside a point move with their point.
    const pointShifts = new Map<string, Shift | undefined>();
    this.points.move((p) => {
      const shift = shiftFor(p.on);
      pointShifts.set(p.id, shift);
      return shift ? shiftPoint(p.position, shift) : undefined;
    });
    for (const host of this.hosts.values()) {
      if (host.carrying || host.mode === 'relative' || host.mode === 'hand') continue;
      const shift = host.targetId !== undefined && pointShifts.has(host.targetId)
        ? pointShifts.get(host.targetId)
        : shiftFor(host.mode === 'surface' ? host.targetId : undefined);
      if (!shift) continue;
      if (host.pose) host.pose = shiftPose(host.pose, shift);
      if (host.target) host.target = shiftPose(host.target, shift);
      if (host.placedFrom) host.placedFrom = shiftPoint(host.placedFrom, shift);
    }
  }

  /** Whether a target id names something still there: a room surface, a live point, or one of the surfaces. */
  /** Slide a surface's destination along its wall so all of it lies within the wall's ends (centred when it is wider). */
  private slideWithinWall(host: SurfaceHost): void {
    const wall = this.scene.find((x) => x.id === host.targetId);
    const to = host.target;
    if (!wall || wall.shape !== 'vertical' || !to) return;
    const along = { x: -wall.normal.z, z: wall.normal.x };
    const offset = (to.position.x - wall.center.x) * along.x + (to.position.z - wall.center.z) * along.z;
    const half = ((this.contentWidth(host) ?? host.width) * host.scale) / 2;
    const room = wall.halfWidth - half;
    const wanted = room <= 0 ? 0 : Math.max(-room, Math.min(room, offset));
    const shift = wanted - offset;
    if (Math.abs(shift) < 0.005) return;
    host.target = { ...to, position: { x: to.position.x + along.x * shift, y: to.position.y, z: to.position.z + along.z * shift } };
  }

  /** Whether a surface on a wall runs past its ends, at its size now. */
  private overhangsWall(host: SurfaceHost): boolean {
    const wall = this.scene.find((x) => x.id === host.targetId);
    if (!wall || wall.shape !== 'vertical' || !host.pose) return false;
    const along = { x: -wall.normal.z, z: wall.normal.x };
    const offset = (host.pose.position.x - wall.center.x) * along.x + (host.pose.position.z - wall.center.z) * along.z;
    const half = ((this.contentWidth(host) ?? host.width) * host.scale) / 2;
    return Math.abs(offset) + half > wall.halfWidth + 0.01;
  }

  /** Whether something the surface's anchor names in the room could take new content now (it is in view). */
  private anchorInViewNow(host: SurfaceHost, viewer: ViewerState): boolean {
    return this.anchorCandidates(host).some((x) => placeableNow(x, viewer, this.profile));
  }

  /** What in the room the surface's anchor names (its target, or the tables or walls for a kind). */
  private anchorCandidates(host: SurfaceHost): SceneSurface[] {
    const a = host.anchor;
    return a.type === 'target' ? this.scene.filter((x) => x.id === a.id) : a.type === 'kind' ? this.scene.filter((x) => x.kind === a.kind) : [];
  }

  private targetExists(id: string): boolean {
    return this.scene.some((s) => s.id === id) || !!this.points.get(id, Date.now()) || this.hosts.has(id as SurfaceId) || (id === CHEST_TARGET && !!this.chestTarget());
  }

  /** The points surfaces may be placed beside: the user's, and the chest's spot for its notices. */
  private placementPoints(): PointTarget[] {
    const chest = this.chestTarget();
    return chest ? [...this.points.list(Date.now()), chest] : this.points.list(Date.now());
  }

  /**
   * On a thing whose real shape is not the flat face placement used (a couch,
   * a curved console), lay the surface along what is really there, where the
   * platform can feel it: on a curve, the tangent where it touches. Left as
   * placed when the agent asked for it upright or lying down.
   */
  private followContour(host: SurfaceHost, viewer: ViewerState, result: PlacementResult): PlacementResult {
    if (!this.platform.tangentAt || result.mode !== 'surface' || result.targetId === undefined || host.asked !== undefined) return result;
    const target = this.scene.find((x) => x.id === result.targetId);
    if (!target?.contour || result.pose.presentation === 'standing' || !liesAlong(result.pose.position, viewer, host.depth)) return result;
    const hit = this.platform.tangentAt(target.id, viewer.head, result.pose.position);
    return hit ? { ...result, pose: poseOnTangent(hit.point, hit.normal, viewer) } : result;
  }

  /**
   * One primary surface an anchor. The newest the agent made primary keeps
   * it: any older one on the same table, wall or other anchor stops being
   * primary (kept that way with the surface), and the agent is told. Where the
   * agent named none, the first surface made there leads. They stay where
   * they are unless the one that leads needs the room.
   */
  private settlePrimaries(): void {
    const newest = new Map<string, SurfaceHost>();
    const first = new Map<string, SurfaceHost>();
    // One lead per table or wall. Not placed yet, a surface goes with those its anchor already put
    // somewhere (a new 'wall' surface with those on the wall 'wall' found), so it never leads there
    // for its first moment, jumping ahead of older ones (15 Nov 2026: a third surface took the second's
    // spot and pushed it across, behind the first).
    const resolved = new Map<string, string>();
    for (const h of this.hosts.values()) if (h.targetId !== undefined) resolved.set(JSON.stringify(h.anchor), h.targetId);
    const keyOf = (h: SurfaceHost) => h.targetId ?? resolved.get(JSON.stringify(h.anchor)) ?? JSON.stringify(h.anchor);
    for (const host of this.hosts.values()) {
      const key = keyOf(host);
      if (host.primary) {
        const other = newest.get(key);
        if (!other || host.primarySince > other.primarySince) newest.set(key, host);
      } else if (!String(host.surfaceId).startsWith('__')) {
        const other = first.get(key);
        if (!other || host.made < other.made) first.set(key, host);
      }
    }
    for (const host of this.hosts.values()) {
      const key = keyOf(host);
      host.leads = (newest.get(key) ?? first.get(key)) === host;
      if (!host.primary || newest.get(key) === host) continue;
      host.primary = false;
      host.primarySince = 0;
      const surface = this.surfaceManager.getSurface(host.surfaceId);
      if (surface) {
        const { primary: _primary, role: _role, ...rest } = surface.spatial ?? {};
        surface.spatial = rest;
        host.spec = rest;
      }
      // Tell the agent which surface is primary there now, and which no longer is.
      const now = newest.get(key)!;
      void this.transport?.sendAction(SPATIAL_SURFACE, '__spatial_primary_changed', '__system' as ComponentId, {
        surfaceId: now.surfaceId as string,
        previous: host.surfaceId as string,
      });
    }
  }

  /** The content's height, scaled, metres. */
  /** Where the view draws a surface: a standing one is lifted so it stands on its table, not through it. */
  /**
   * Keep a surface no taller than can be taken in without moving the head
   * (MAX_SURFACE_ANGLE's height, from where it is): its lists get shorter and
   * scroll sooner, rather than the whole surface being drawn smaller. Looked
   * at again every FIT_HEIGHT_EVERY seconds, so each layout settles first.
   */
  private fitHeight(host: SurfaceHost, viewer: ViewerState): void {
    if (!host.view.fitHeight || host.physical || !host.pose || host.carrying) return;
    if (this.clock - host.fitAt < FIT_HEIGHT_EVERY) return;
    host.fitAt = this.clock;
    const at = this.drawnPose(host, host.pose).position;
    const reach = Math.max(0.3, distance(at, viewer.head));
    const tallest = 2 * reach * Math.tan((MAX_SURFACE_ANGLE.height * Math.PI) / 360);
    // At the size it has for its distance before any shrinking to fit: it flows into columns first,
    // and is shrunk (to no less than 60%) only if that isn't enough (a recipe was shrunk to 63% and
    // flowed too, its words small).
    const forDistance = this.steady(host) ? host.scale : viewScale({ distance: reach, sizeScale: this.profile.sizeScale });
    host.view.fitHeight(tallest / Math.max(forDistance, host.scale, 1e-3));
  }

  private drawnPose(host: SurfaceHost, pose: SurfacePose): SurfacePose {
    let drawn = drawnPose(pose, this.contentHeight(host), host.view.content()?.origin);
    // Lying on something, raised by how far it reaches behind its face (a marble on it is half below).
    const behind = Math.min(MAX_BEHIND, Math.max(0, host.view.content()?.behind ?? 0)) * host.scale;
    if (behind > 0 && pose.presentation === 'flat') drawn = { ...drawn, position: { ...drawn.position, y: drawn.position.y + behind } };
    // Spun about its centre by the user (the helm).
    const spin = host.userYaw;
    if (spin !== 0) drawn = { ...drawn, yaw: drawn.yaw + spin };
    // Never half through a wall as drawn, turned as it is (20 Nov 2026: a slanted card on the
    // wall, turned by the rim, went into it): pushed out towards the user.
    if (host.view.content() && !String(host.surfaceId).startsWith('__')) {
      const push = outOfWalls(spin !== 0 ? { ...pose, yaw: pose.yaw + spin } : pose, this.drawnSize(host), this.platform.viewer(), this.solid());
      if (push.x !== 0 || push.z !== 0) drawn = { ...drawn, position: { x: drawn.position.x + push.x, y: drawn.position.y + push.y, z: drawn.position.z + push.z } };
    }
    return drawn;
  }


  private contentHeight(host: SurfaceHost): number {
    return (host.view.content()?.size?.height ?? 0.3) * host.scale;
  }

  /**
   * The user moving a surface by its grab bar: the surface handler's (the
   * helm, or a plain carry; see surface-handler.ts), with the host's moves,
   * which keep the comfort rules. Returns true while carried, or put away
   * this frame: its placement is then the handler's.
   */
  private carry(host: SurfaceHost, viewer: ViewerState): boolean {
    if (!host.view.handle) return false;
    this.moves.viewer = viewer;
    return this.handler.frame(this.held(host), this.moves);
  }

  /** The surface as a handler sees it (one view per surface, so a handler may key its state on it). */
  private held(host: SurfaceHost): HeldSurface {
    let view = this.heldViews.get(host);
    if (view) return view;
    const xr = this;
    view = {
      surfaceId: host.surfaceId,
      appOwned: String(host.surfaceId).startsWith('__'),
      handle: host.view.handle!,
      get pose() { return host.pose; },
      get target() { return host.target; },
      get tilt() { return host.userTilt ?? tiltOf(host.target ?? host.pose!); },
      get carrying() { return host.carrying; },
      get barAt() { return host.handleAt ?? xr.centreOf(host); },
      get canTurn() { return xr.canTurn(host); },
      get spin() { return host.userYaw; },
      set spin(yaw: number) { host.userYaw = yaw; },
      get userTilt() { return host.userTilt; },
      set userTilt(tilt: Tilt | undefined) { host.userTilt = tilt; },
    };
    this.heldViews.set(host, view);
    this.heldHosts.set(view, host);
    return view;
  }

  /** What the host does for the surface handler (see SurfaceMoves). */
  private readonly moves: SurfaceMoves & { viewer: ViewerState } = (() => {
    const xr = this;
    const hostOf = (surface: HeldSurface): SurfaceHost => xr.heldHosts.get(surface)!;
    return {
      viewer: { head: { x: 0, y: 0, z: 0 }, forward: { x: 0, y: 0, z: -1 } },
      get clock() { return xr.clock; },
      get maxDistance() { return xr.profile.comfort.maxDistance; },
      throwTargets: () => xr.scene
        .filter((s) => s.kind !== 'floor')
        .map((s) => s.shape === 'vertical'
          ? s.center
          : { x: s.footprint.reduce((sum, p) => sum + p.x, 0) / Math.max(1, s.footprint.length), y: s.y, z: s.footprint.reduce((sum, p) => sum + p.z, 0) / Math.max(1, s.footprint.length) }),
      carryBarTo: (surface, bar) => xr.carryBarTo(hostOf(surface), bar, xr.moves.viewer),
      redraw: (surface) => {
        const host = hostOf(surface);
        if (!host.pose) return;
        host.view.setPose(xr.drawnPose(host, host.pose), host.scale);
        xr.placeHandle(host);
      },
      turnTo: (surface, tilt, tell) => xr.turnTo(hostOf(surface), tilt, tell),
      overPlace: (surface) => {
        const host = hostOf(surface);
        return host.carrying && host.heldAt !== null && xr.placeAt(host.heldAt) !== null;
      },
      letGo: (surface, thrown) => xr.letGo(hostOf(surface), thrown, xr.moves.viewer),
      putAway: (surface, kind) => {
        const host = hostOf(surface);
        host.carrying = false;
        host.heldAt = null;
        xr.showOverPlace(null);
        xr.droppedIn.push({ surfaceId: host.surfaceId, kind });
      },
      tellTurned: (surface, tilt) => xr.tellTurned(hostOf(surface), tilt),
    };
  })();

  /**
   * Carry a surface so its grab bar is at `bar` (world): its middle from where
   * the bar is on it (as it is tilted), within reach, riding over a table and
   * out of the walls, clear of the floor, its bar in sight.
   */
  private carryBarTo(host: SurfaceHost, bar: Vec3, viewer: ViewerState): void {
    const comfort = this.profile.comfort;
    const tiltPitch = host.userTilt && host.userTilt !== 'upright' ? { pitch: host.userTilt === 'flat' ? Math.PI / 2 : Math.PI / 4 } : {};
    const barNow = this.barAt(host, { position: bar, yaw: yawFacing(bar, viewer.head), presentation: 'upright', ...tiltPitch });
    const held = { x: bar.x + (bar.x - barNow.x), y: bar.y + (bar.y - barNow.y), z: bar.z + (bar.z - barNow.z) };
    const at = clampCarry(held, viewer, comfort.minDistance, comfort.maxDistance);
    // Carried, it rides over a table and stays out of the walls rather than going through them.
    host.pose = clearInAir({ position: at, yaw: yawFacing(at, viewer.head), presentation: 'upright' }, viewer, this.solid(), this.drawnSize(host), comfort.minDistance, false).pose;
    // Carried as it is tilted: leaning back, or lying face up.
    if (host.userTilt && host.userTilt !== 'upright') host.pose = { ...host.pose, pitch: host.userTilt === 'flat' ? Math.PI / 2 : Math.PI / 4 };
    // Lowered, it stops short of the floor (upright 45 cm above it, slanted 30 cm, lying on it).
    host.pose = this.offFloor(host, host.pose, host.scale);
    host.pose = this.barInSight(host, host.pose, viewer, undefined, 'world');
    host.target = host.pose;
    host.carrying = true;
    host.heldAt = held;
    this.showOverPlace(this.placeAt(held));
    host.view.setPose(this.drawnPose(host, host.pose), host.scale);
    this.placeHandle(host);
  }

  /**
   * Let a surface go: thrown, it lands on the table or wall it was aimed at,
   * or goes into the chest thrown at; carried, it settles where it is, or
   * goes into the place it is over. Returns true when it was put away.
   */
  private letGo(host: SurfaceHost, thrown: Throw | undefined, viewer: ViewerState): boolean {
    if (thrown) {
      host.carrying = false;
      host.heldAt = null;
      this.showOverPlace(null);
      // Thrown at the chest or the basket: it goes in.
      const into = this.thrownInto(thrown.from, thrown.velocity);
      if (into) {
        this.droppedIn.push({ surfaceId: host.surfaceId, kind: into.kind });
        return true;
      }
      this.dropAt(host, thrown.aim, viewer);
      return false;
    }
    if (!host.carrying) return false;
    host.carrying = false;
    // Let go over the chest or the trash: it goes in, once this frame's placement is done.
    const place = host.heldAt ? this.placeAt(host.heldAt) : null;
    host.heldAt = null;
    this.showOverPlace(null);
    if (place) {
      this.droppedIn.push({ surfaceId: host.surfaceId, kind: place.kind });
      return true;
    }
    this.dropAt(host, host.pose!.position, viewer);
    return false;
  }

  /** The room's floor under a point (the highest read there), else the first floor, else none. */
  private floorUnder(point: Vec3): HorizontalSceneSurface | undefined {
    const floors = this.scene.filter((s): s is HorizontalSceneSurface => s.shape === 'horizontal' && s.kind === 'floor');
    const under = floors.filter((f) => pointInPolygon({ x: point.x, z: point.z }, f.footprint));
    return (under.length ? under : floors).reduce<HorizontalSceneSurface | undefined>((best, f) => (!best || f.y > best.y ? f : best), undefined);
  }

  /**
   * `pose` kept clear of the floor: the lowest point of the surface (drawn at
   * `scale`) at least FLOOR_CLEARANCE above it, by how it is turned. The
   * floor is the room's (the highest floor read under it), else y = 0.
   */
  private offFloor(host: SurfaceHost, pose: SurfacePose, scale: number): SurfacePose {
    const floors = this.scene.filter((s): s is HorizontalSceneSurface => s.shape === 'horizontal' && s.kind === 'floor');
    const under = floors.filter((f) => pointInPolygon({ x: pose.position.x, z: pose.position.z }, f.footprint));
    const floorY = (under.length ? under : floors).reduce((y, f) => Math.max(y, f.y), floors.length ? -Infinity : 0);
    return aboveFloor(pose, host.depth * scale, Number.isFinite(floorY) ? floorY : 0);
  }

  /**
   * `pose` raised, if need be, so its grab bar is in sight from the eyes, not
   * below the line of sight over a table (nor in one) (see sightFloor): the
   * bar hangs below an upright surface's bottom edge, so a surface clear of a
   * table could still have its bar hidden behind it. On a wall no higher than
   * its top allows, in the air no higher than the eyes. A surface standing or
   * lying on a table keeps its bar just above the top (see barAt) and is left as it is.
   */
  private barInSight(host: SurfaceHost, pose: SurfacePose, viewer: ViewerState, targetId: string | undefined, mode: AnchorMode): SurfacePose {
    if (!host.view.handle) return pose;
    const on = targetId ? this.scene.find((s) => s.id === targetId) : undefined;
    if (mode === 'surface' && on?.shape === 'horizontal') return pose;
    const bar = this.barAt(host, pose);
    const need = sightFloor(bar, viewer, this.scene);
    if (!(need > bar.y)) return pose;
    const highest = on?.shape === 'vertical' ? on.topY - this.contentHeight(host) / 2 : viewer.head.y - SIGHT_DROP;
    const y = Math.min(pose.position.y + (need - bar.y), Math.max(pose.position.y, highest));
    return { ...pose, position: { ...pose.position, y } };
  }

  /** Whether a table hides the lower part of an upright surface `height` metres tall at `pose` (by more than 2 cm). */
  private hiddenByTable(host: SurfaceHost, pose: SurfacePose, height: number, viewer: ViewerState): boolean {
    const on = host.targetId ? this.scene.find((s) => s.id === host.targetId) : undefined;
    const top = on?.shape === 'vertical' ? on.topY : viewer.head.y + 0.6;
    return aboveTables(pose, height, viewer, this.scene, top).position.y - pose.position.y > 0.02;
  }

  /** The middle of a surface's content as drawn (world): a surface standing on a table is drawn up from its base. */
  private centreOf(host: SurfaceHost): Vec3 {
    const drawn = this.drawnPose(host, host.pose!);
    const up = drawn.presentation === 'standing' && host.view.content()?.origin !== 'base' ? this.contentHeight(host) / 2 : 0;
    return { ...drawn.position, y: drawn.position.y + up };
  }

  /**
   * The chest or basket a surface was thrown at, if any: within THROW_INTO_ANGLE
   * of the throw's direction across the room (they stand on the floor, below
   * the hand, so a throw at them is judged by its heading, not its rise or
   * fall) and within THROW_INTO_REACH; the nearest to the line.
   */
  private thrownInto(from: Vec3, velocity: Vec3): PutAwayPlace | null {
    const heading = Math.atan2(velocity.x, -velocity.z);
    if (Math.hypot(velocity.x, velocity.z) < 0.2) return null;
    let best: { place: PutAwayPlace; off: number } | null = null;
    for (const place of this.putAwayPlaces) {
      const at = place.at?.();
      if (!at) continue;
      const dx = at.x - from.x;
      const dz = at.z - from.z;
      if (Math.hypot(dx, dz) > THROW_INTO_REACH) continue;
      const off = Math.abs(angleDelta(heading, Math.atan2(dx, -dz)));
      if (off > THROW_INTO_ANGLE) continue;
      if (!best || off < best.off) best = { place, off };
    }
    return best?.place ?? null;
  }

  /**
   * Set a surface the user carried or threw down at `point`: it snaps to a
   * wall or table there (or stays in the air), as they turned it, keeps that
   * spot, and the agent hears which target it went to (never a pose).
   */
  private dropAt(host: SurfaceHost, point: Vec3, viewer: ViewerState): void {
    const snapped = snapDrop(point, viewer, this.scene, host.wanted, host.depth, { size: this.drawnSize(host) });
    const drop = this.settled(host, { ...snapped, pose: this.asTurned(host, snapped.pose, snapped.targetId, viewer) }, viewer);
    host.target = this.barInSight(host, this.offFloor(host, drop.pose, host.targetScale), viewer, drop.targetId, drop.mode);
    host.targetId = drop.targetId;
    host.mode = drop.mode;
    host.fallback = false;
    host.userPlaced = true;
    host.targetScale = host.physical ? 1 : this.scaleFor(host, drop.pose, viewer, drop.targetId);
    host.scaledFrom = { ...viewer.head };
    // The app's own thing anchored to the floor (a chest) lands standing on the floor where let go, facing the user.
    if (host.anchor.type === 'kind' && host.anchor.kind === 'floor' && String(host.surfaceId).startsWith('__')) {
      const floor = this.floorUnder(point);
      const at = { x: point.x, y: floor?.y ?? 0, z: point.z };
      host.target = { position: at, yaw: yawFacing(at, viewer.head), presentation: 'standing' };
      host.targetId = floor?.id;
      return;
    }
    // Dropped onto another surface: that one makes room, even if the user had put it there by hand
    // too; the one let go last keeps its spot (20 Nov 2026: a recipe card put on the journal, and
    // the journal then pulled by accident, stayed overlapping, each keeping its spot).
    this.makeRoomFor(host, viewer);
    const target = drop.targetId ? this.scene.find((s) => s.id === drop.targetId) : undefined;
    const rootKey = host.view.rootKey ?? '';
    emitGesture({
      kind: 'carry',
      target: {
        surfaceId: host.surfaceId as string,
        componentId: rootKey,
        key: rootKey,
        component: host.view.resolved(rootKey)?.component ?? '',
      },
      placed: { target: drop.targetId ?? 'mid-air', kind: target?.kind ?? 'free' },
    });
    void this.transport?.sendAction(host.surfaceId, '__spatial_surface_moved', '__system' as ComponentId, {
      surfaceId: host.surfaceId,
      target: drop.targetId ?? 'user',
      kind: target?.kind ?? 'free',
    });
  }

  /**
   * The surfaces the user put somewhere by hand that `host`, just let go,
   * overlaps (or hides part of, as seen): they are the user's no longer, so
   * they make room for it, taking a clear spot on their own anchor. The
   * headset's own things that stand in the room are left alone.
   */
  private makeRoomFor(host: SurfaceHost, viewer: ViewerState): void {
    if (!host.target) return;
    const me = { pose: host.target, width: host.width * host.targetScale, depth: host.depth * host.targetScale };
    for (const other of this.hosts.values()) {
      if (other === host || !other.userPlaced || !other.target || String(other.surfaceId).startsWith('__')) continue;
      const them = { pose: other.target, width: other.width * other.targetScale, depth: other.depth * other.targetScale };
      if (surfacesConflict(me, them, viewer.head)) other.userPlaced = false;
    }
  }

  /** Keep the grab bar at the surface's edge (scaled with it). */
  /** Where its grab bar is for `pose` (world): at its near edge as turned, or at the side or top host.handleSide (or `side`) names. */
  private barAt(host: SurfaceHost, pose: SurfacePose, side: HandleSide = host.handleSide): Vec3 {
    const height = this.contentHeight(host);
    const width = (this.contentWidth(host) ?? host.width) * host.scale;
    // Spun, its outline as the user faces it: the bar goes at its near edge, not inside it.
    const spun = tiltOf(pose) === 'flat' ? host.userYaw : 0;
    const across = Math.abs(width * Math.cos(spun)) + Math.abs(height * Math.sin(spun));
    const deep = Math.abs(width * Math.sin(spun)) + Math.abs(height * Math.cos(spun));
    const at = handlePosition(pose, deep, HANDLE_GAP * host.scale, across, side);
    // Standing or leaning on a table, its near edge is the bottom one, on the table: the bar stays
    // just above the top, never inside it (18 Nov 2026: slanted welcome cards had no bar to be seen).
    const on = host.mode === 'surface' ? this.scene.find((x) => x.id === host.targetId) : undefined;
    if (on?.shape === 'horizontal' && at.y < on.y + BAR_ABOVE_TABLE) return { ...at, y: on.y + BAR_ABOVE_TABLE };
    return at;
  }

  private placeHandle(host: SurfaceHost): void {
    const handle = host.view.handle;
    if (!handle || !host.pose) return;
    const content = host.view.content();
    const visible = content !== undefined && content.drawn !== false;
    const flat = tiltOf(host.pose) === 'flat';
    // Where the bar is plainly its own as the user sees it: below, else at a side, else above
    // (decided where it is, kept while held, and kept while it stays clear).
    const viewer = this.platform.viewer();
    const showing = this.handler.showing(this.held(host));
    if (!showing) host.handleSide = this.barSide(host, host.pose, viewer);
    const at = this.barAt(host, host.pose);
    host.handleAt = at;
    // While the handler's affordance is up (the helm, held or lingering after a let-go), it may stand
    // in for the bar: the bar hides.
    handle.place(at, host.pose.yaw, Math.max(1, host.scale), visible && !(showing && this.handler.hidesBar), host.handleSide === 1 || host.handleSide === -1);
    handle.setState(showing ? (showing === 'lingering' ? 'hover' : 'held') : handle.hovered() ? 'hover' : 'idle');
    // Its loose words turn by half turns only, so they keep the room the layout gave them (never
    // overlapping) and are never upside down: past a quarter turn, they turn round.
    host.view.turnText?.(flat ? labelTurn(host.userYaw) : 0);
  }

  /**
   * Which side of it the bar goes (see barSides): the side it is on while that
   * stays clear, else the first that is, else its usual place (20 Nov 2026: the
   * journal's bar, at its side for being tall, was nearer a recipe card beside it).
   */
  private barSide(host: SurfaceHost, pose: SurfacePose, viewer: ViewerPose): HandleSide {
    const right = { x: Math.cos(pose.yaw), z: -Math.sin(pose.yaw) };
    const towardsUser = (pose.position.x - viewer.head.x) * right.x + (pose.position.z - viewer.head.z) * right.z;
    const sides = barSides(pose.presentation, towardsUser);
    if (sides.length === 1) return sides[0]!;
    if (sides.includes(host.handleSide) && this.barClear(host, pose, host.handleSide, viewer)) return host.handleSide;
    return sides.find((side) => this.barClear(host, pose, side, viewer)) ?? (sides.includes(host.handleSide) ? host.handleSide : sides[0]!);
  }

  /**
   * Whether the bar on `side` would be plainly the surface's own as the user
   * sees it: not hidden by a table, and no other surface over it, behind it
   * or nearer it than its own edge is (its middle and both ends looked at).
   */
  private barClear(host: SurfaceHost, pose: SurfacePose, side: HandleSide, viewer: ViewerPose): boolean {
    const bar = this.barAt(host, pose, side);
    const state: ViewerState = { head: viewer.head, forward: viewer.forward };
    if (sightFloor(bar, state, this.scene) > bar.y) return false;
    const half = HANDLE_HALF_LENGTH * Math.max(1, host.scale);
    // Along the bar: across the surface below or above it, up and down at a side.
    const along = side === 1 || side === -1 ? { x: 0, y: half, z: 0 } : { x: Math.cos(pose.yaw) * half, y: 0, z: -Math.sin(pose.yaw) * half };
    const points = [bar, add(bar, along), sub(bar, along)];
    const margin = HANDLE_GAP * host.scale;
    for (const other of this.hosts.values()) {
      if (other === host || !other.pose || other.view.content()?.drawn === false) continue;
      const corners = cornersOf(other.target ?? other.pose, this.drawnSize(other));
      if (points.some((p) => sightCrosses(viewer.head, p, corners, margin))) return false;
    }
    return true;
  }

  /** Its size as drawn now, metres. */
  private drawnSize(host: SurfaceHost): { width: number; height: number } {
    return { width: (this.contentWidth(host) ?? host.width) * host.scale, height: this.contentHeight(host) };
  }

  /**
   * Where a surface the user moved or turned comes to rest (see `settle`): on a
   * table wholly on it, in the air clear of walls and tables. Judged at the size
   * it will be drawn there.
   */
  /** The room's surfaces and its boundary walls: what a moved surface is kept clear of. */
  private solid(): readonly SceneSurface[] {
    const boundaries = this.options.boundaries;
    return boundaries && boundaries.length > 0 ? [...this.scene, ...boundaries.map((b) => ({ ...b, boundary: true }))] : this.scene;
  }

  private settled(host: SurfaceHost, drop: DropResult, viewer: ViewerState): DropResult {
    const size = this.drawnSize(host);
    const at = (d: DropResult) => (host.physical ? 1 : this.scaleFor(host, d.pose, viewer, d.targetId));
    // Its size where it comes to rest can differ from where it was put (further off, drawn bigger): settled again at that size.
    let scaleThere = at(drop);
    let result = drop;
    for (let i = 0; i < 3; i++) {
      const k = host.scale > 0 ? scaleThere / host.scale : 1;
      result = settle(drop, viewer, this.solid(), { width: size.width * k, height: size.height * k }, this.profile.comfort.minDistance);
      const next = at(result);
      if (next <= scaleThere + 1e-3) break;
      scaleThere = next;
    }
    return result;
  }

  /** Where it lands, as the user turned it (upright, slanted or flat), if they did. */
  private asTurned(host: SurfaceHost, pose: SurfacePose, targetId: string | undefined, viewer: ViewerState): SurfacePose {
    if (!host.userTilt) return pose;
    const on = targetId ? this.scene.find((x) => x.id === targetId) : undefined;
    return tilted(pose, host.userTilt, viewer, this.contentHeight(host), on);
  }

  /** Whether the user can lay it down or stand it up: a surface they carry, not one built up from its base. */
  private canTurn(host: SurfaceHost): boolean {
    return host.view.handle !== undefined && !host.physical && host.view.content()?.origin !== 'base';
  }

  /**
   * Turn a surface where it is, to the next of upright, slanted and flat; see
   * `tilted` for what each means on a table, a wall, a slope and in the air.
   * The user's choice is kept, as where they put it is, until the agent asks
   * for another orientation, and the agent hears of it. Returns false where
   * it can't turn.
   */
  turn(surfaceId: SurfaceId): boolean {
    const host = this.hosts.get(surfaceId);
    if (!host?.target || host.carrying || !this.canTurn(host)) return false;
    const next = nextTilt(host.userTilt ?? tiltOf(host.target));
    this.turnTo(host, next, true);
    return true;
  }

  /**
   * Turn a surface where it is to `tilt` (the helm lifted or lowered, or
   * `turn`). Told: the agent hears of it now (the helm tells it once, on
   * letting go).
   */
  private turnTo(host: SurfaceHost, tilt: Tilt, tell: boolean): void {
    const from = host.target;
    if (!from) return;
    const pose = this.platform.viewer();
    const viewer: ViewerState = { head: pose.head, forward: pose.forward };
    const on = host.mode === 'surface' ? this.scene.find((x) => x.id === host.targetId) : undefined;
    const drop = this.settled(host, { pose: tilted(from, tilt, viewer, this.contentHeight(host), on), mode: host.mode, ...(on ? { targetId: on.id } : {}) }, viewer);
    const landed = drop.pose;
    // Turned in the air where it would go through a table, it lands on the table.
    const moved = drop.targetId !== host.targetId;
    host.userTilt = tilt;
    host.target = landed;
    if (moved) {
      host.targetId = drop.targetId;
      host.mode = drop.mode;
    }
    host.userPlaced = true;
    host.fallback = false;
    if (!host.physical) host.targetScale = this.scaleFor(host, landed, viewer, host.targetId);
    host.scaledFrom = { ...viewer.head };
    if (tell) this.tellTurned(host, tilt);
    if (moved) {
      const target = drop.targetId ? this.scene.find((x) => x.id === drop.targetId) : undefined;
      void this.transport?.sendAction(host.surfaceId, '__spatial_surface_moved', '__system' as ComponentId, {
        surfaceId: host.surfaceId,
        target: drop.targetId ?? 'user',
        kind: target ? targetKind(target) : 'free',
      });
    }
  }

  /** The agent hears the user turned a surface (never a pose). */
  private tellTurned(host: SurfaceHost, tilt: Tilt): void {
    void this.transport?.sendAction(host.surfaceId, '__spatial_surface_turned', '__system' as ComponentId, {
      surfaceId: host.surfaceId,
      orientation: tilt === 'upright' ? 'vertical' : 'horizontal',
      tilt,
    });
  }

  /**
   * Whether a surface is resized when the user's viewpoint changes: upright
   * content placed in the room (on a wall, or set down in front of the user).
   * Things on a table are like paper and objects on it, and keep their size;
   * following content and the physical controls already have theirs.
   */
  private resizesWithViewpoint(host: SurfaceHost): boolean {
    return !host.physical && !this.steady(host) && !host.carrying && host.target?.presentation === 'upright' && (host.mode === 'surface' || host.mode === 'world');
  }

  /** How much to scale a surface's content at `pose` so it keeps its angular size. */
  private scaleFor(host: SurfaceHost, pose: SurfacePose, viewer: ViewerState, targetId: string | undefined): number {
    // Holding solid things, it keeps their real size (the user's preference).
    if (this.steady(host)) return 1;
    const at = pose.position;
    const normal = pose.presentation === 'flat' ? { x: 0, y: 1, z: 0 } : { x: Math.sin(pose.yaw), y: 0, z: Math.cos(pose.yaw) };
    const target = targetId ? this.scene.find((s) => s.id === targetId) : undefined;
    return viewScale({
      distance: distance(at, viewer.head),
      obliquity: obliquity(viewer.head, at, normal),
      contentWidth: host.width,
      // Physical things keep their size; the rest stays within what is taken in without turning the head.
      ...(host.physical ? {} : { contentHeight: host.depth }),
      sizeScale: this.profile.sizeScale,
      // Leave a margin at each end of a wall.
      maxWidth: target?.shape === 'vertical' ? target.halfWidth * 2 - 0.2 : undefined,
      // And fit between a table's line of sight and the wall's top (upright on it, not a shelf).
      maxHeight: target?.shape === 'vertical' && pose.presentation === 'upright' && !host.physical ? wallRoomHeight(target, at, viewer, this.scene) : undefined,
    });
  }

  /** The least it may be drawn at `pose`, shrunk for want of room (see leastScale). */
  private leastScaleFor(host: SurfaceHost, pose: SurfacePose, viewer: ViewerState): number {
    if (this.steady(host)) return 1;
    const normal = pose.presentation === 'flat' ? { x: 0, y: 1, z: 0 } : { x: Math.sin(pose.yaw), y: 0, z: Math.cos(pose.yaw) };
    return leastScale({ distance: distance(pose.position, viewer.head), obliquity: obliquity(viewer.head, pose.position, normal), sizeScale: this.profile.sizeScale });
  }

  /** Kept one size wherever it is: it holds solid things and the user wants those steady. */
  private steady(host: SurfaceHost): boolean {
    return this.prefs.steadySolids && host.view.content()?.solid === true;
  }

  /** The surface's width from its root component's declared size. */
  private contentWidth(host: SurfaceHost): number | null {
    const width = host.view.content()?.size?.width;
    return width && width > 0 ? width : null;
  }

  private trackTargets(): void {
    const key = targetKey(anchorTargetsFromScene(this.scene));
    if (key === this.reportedTargets) {
      this.pendingTargets = null;
      return;
    }
    if (!this.pendingTargets || this.pendingTargets.key !== key) {
      this.pendingTargets = { key, since: this.clock };
      return;
    }
    if (this.clock - this.pendingTargets.since >= TARGETS_DEBOUNCE && this.connected && this.transport) {
      const before = new Set(this.reportedTargets.split(','));
      const now = new Set(key.split(','));
      this.reportedTargets = key;
      this.pendingTargets = null;
      void this.transport.sendAction(SPATIAL_SURFACE, '__spatial_targets_changed', '__system' as ComponentId, {
        added: [...now].filter((id) => id && !before.has(id)),
        removed: [...before].filter((id) => id && !now.has(id)),
        message: 'The anchor targets in the room changed. You may now attach surfaces to them; no reply is needed.',
      });
    }
  }

  private reportFallback(host: SurfaceHost, full = false): void {
    host.fallbackReported = true;
    if (!this.connected || !this.transport || String(host.surfaceId).startsWith('__')) return;
    void this.transport.sendAction(host.surfaceId, '__spatial_placement_fallback', '__system' as ComponentId, {
      surfaceId: host.surfaceId,
      requested: host.spec?.anchor ?? 'user',
      placedOn: 'user',
      ...(full ? { reason: 'no-room' } : {}),
      message: full
        ? 'There was no room left there for the surface, so it was placed in front of the user, clear of the others. No reply is needed.'
        : 'The requested anchor is not available here, so the surface was placed in front of the user. No reply is needed.',
    });
  }
}
