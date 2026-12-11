// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview FreesailXR — Freesail XR in an IWSDK world
 *
 * An XRHost (@freesail/xr) with an IWSDK platform. The host does everything
 * that isn't drawing: the gateway connection, surfaces, placement and
 * comfort, the environment block, the spatial model, points, gestures to
 * actions and the conversation. This file is the IWSDK side of the
 * XRPlatform contract:
 *
 * - each surface is a root transform entity (placed by the host) holding a
 *   content entity the renderer walk mounts components under, plus a grab
 *   bar entity for agent surfaces;
 * - the viewer's pose comes from the camera, the session's features from
 *   the XRSession, the room from XRPlane and XRMesh entities;
 * - a pinch at the room (nothing Freesail drew under the hand's ray) becomes
 *   `host.pointAt()`;
 * - IWSDK systems drive the frame, presses, tokens and slots, pointer rays
 *   and tickers.
 */

import type { Surface } from '@freesail/core';
import {
  DEFAULT_FRAME_RATE,
  pickFrameRate,
  TargetIdAllocator,
  WEBXR_LABELS,
  XRHost,
  grantedFeatures,
  type DeviceProfile,
  type GrantedFeatures,
  type LabelMeaning,
  type HandleState,
  type InstanceInfo,
  type ResolvedComponent,
  type SurfaceContent,
  type SurfaceHandleView,
  type SurfacePose,
  type SurfaceView,
  type SurfaceViewOptions,
  type Vec3,
  type ViewerPose,
  type XRHostOptions,
  type XRPlatform,
  pinchForPiece,
} from '@freesail/xr';
import {
  Box3,
  DistanceGrabbable,
  Grabbed,
  Group,
  Hovered,
  Matrix4,
  type Mesh,
  OneHandGrabbable,
  Pressed,
  TwoHandsGrabbable,
  Quaternion,
  Raycaster,
  RayInteractable,
  Vector3,
  XRMesh,
  XRPlane,
  createSystem,
  type Entity,
  type Object3D,
  type World,
} from '@iwsdk/core';
import { FreesailAnchor, FreesailId, FreesailSlot, FreesailSurface, FreesailToken } from './ecs.js';
import { registerCatalog, registry } from './registry.js';
import { SpatialSurfaceRenderer } from './render-tree.js';
import { readRoom } from './scene.js';
import { ViewCamera } from './affordances/camera.js';
import { PointMarkers } from './affordances/point-marker.js';
import { TokenSlotSystem, carrying, heldToken, pickablePositions } from './affordances/tokens.js';
import { GrabAtPinch, RayOffNearPieces } from './affordances/grab-at-pinch.js';
import { createSurfaceHandle, type SurfaceHandle } from './affordances/surface-handle.js';
import { pinchingHands, PINCH_GRACE_MS, type PinchingHands } from './affordances/pinching-hands.js';
import type { HandleAffordance, HandleAffordanceFactory } from './affordances/handle-affordance.js';
import { playCue } from './sounds.js';
import { ThumbSwipes, type HandButtons } from './affordances/thumb-swipes.js';
import { scrollAt, scrollInSight, swipeOn } from './affordances/scrollables.js';
import { FreesailPressable, PressSystem, registerPressable, unregisterPressable } from './affordances/press.js';
import { guardHands } from './affordances/hand-guard.js';
import { PointerRaySystem } from './affordances/pointer-ray.js';
import { NearFarSystem } from './affordances/near-far.js';
import { TickerSystem } from './affordances/ticker.js';
import { assistantCatalog, type AssistantOptions } from './assistant.js';
import { drawsSomething } from './drawn.js';
import { metaDeviceProfile } from './meta-devices.js';
import type { CatalogDefinition, SpatialComponent } from './types.js';

export interface FreesailXROptions extends XRHostOptions {
  world: World;
  /**
   * Makes each grab bar's affordance: the surface handler's own drawing and
   * input (`surfaceHandler`), such as Freesail Pro's helm
   * (`helmAffordance` from @freesail-pro/helm-iwsdk). Omit for none.
   */
  handleAffordance?: HandleAffordanceFactory;
  catalogs: CatalogDefinition[];
  /**
   * The assistant: the app's own component (or a ready-made one from @freesail/assistant-iwsdk),
   * placed like a surface and given the conversation. Omit for none.
   */
  assistant?: AssistantOptions;
  /**
   * Draws the notice that the agent changed a surface the user put away, with
   * a Show button (`noticeCard()` from @freesail/assistant-iwsdk, or the app's
   * own). Omit and the chest still marks what changed, with no notice.
   */
  notice?: SpatialComponent;
  /**
   * The app's own things in the room that the headset should place (a chest
   * to put surfaces away in, a lamp): components by name, drawn by the app.
   * Put one in the room with `setClientSurface('__name', ASSISTANT_CATALOG_ID,
   * [{ id: 'root', component: '<name>' }], { anchor: 'floor' })`; it is placed
   * like any surface, in a virtual scene or the user's own room, and the
   * agent never sees it.
   */
  fixtures?: Readonly<Record<string, SpatialComponent>>;
  /** Draw a clear ray from each hand to what it points at. Default true. */
  pointerRays?: boolean;
  /**
   * Horizontal field of view of the camera image, degrees, for marking where
   * the user pointed in a photo (browsers don't report it). Default 80.
   */
  cameraFov?: number;
  /**
   * The device, when the app knows it: a profile (a preset from
   * DEVICE_PROFILES or one made with `deviceProfile`), or a function of the
   * granted features. Default: a Meta device in Meta's browser, otherwise
   * `generic`.
   */
  device?: DeviceProfile | ((features: GrantedFeatures) => DeviceProfile);
  /** What this headset's semantic labels mean, added to WebXR's (WEBXR_LABELS). */
  roomLabels?: Readonly<Record<string, LabelMeaning>>;
  /**
   * The frame rate to ask the headset for, when it offers it. Default
   * `DEFAULT_FRAME_RATE` (90); `null` leaves the browser's default.
   */
  frameRate?: number | null;
}

/** Freesail XR in an IWSDK world: create it with the world and catalogs, then `start()`. */
export class FreesailXR extends XRHost {
  readonly world: World;

  constructor(options: FreesailXROptions) {
    super(options, new IwsdkPlatform(options));
    this.world = options.world;
  }
}

// =============================================================================
// The IWSDK platform
// =============================================================================

/** IWSDK's private multi-pointer, read to tell a pinch at the room from one at the UI. */
/** One of IWSDK's pointers (private), read to tell what it is on. */
interface IwsdkSubPointer {
  pointer: { getIntersection(): { object: { isVoidObject?: boolean } } | undefined };
}

interface IwsdkMultiPointer {
  ray?: IwsdkSubPointer;
  grab?: IwsdkSubPointer;
  touch?: IwsdkSubPointer;
  getActiveKind?(): string;
}

class IwsdkPlatform implements XRPlatform {
  readonly rendererName = 'iwsdk';
  readonly camera: ViewCamera;
  /** The host runs catalog functions from the registry the catalogs were registered in. */
  readonly functions = registry;
  private readonly world: World;
  private host: XRHost | null = null;
  private markers: PointMarkers | null = null;
  private readonly ids = new TargetIdAllocator<unknown>();
  /** The entity each anchor target was read from, by the reading's key. */
  private readonly sources = new Map<unknown, Entity>();
  private readonly feeler = new Raycaster();
  private planes: Iterable<Entity> = [];
  private meshes: Iterable<Entity> = [];
  /** A virtual scene's table, walls and floor (VR). */
  private anchors: Iterable<Entity> = [];
  private pinchSession: XRSession | undefined;
  private readonly onPinch = (e: XRInputSourceEvent) => this.pinched(e.inputSource);
  private referenceSpace: XRReferenceSpace | null = null;
  private readonly onReset = (e: XRReferenceSpaceEvent) => this.originMoved(e.transform);
  private readonly eye = new Vector3();
  private readonly forward = new Vector3();
  private readonly orientation = new Quaternion();
  private readonly labels: Readonly<Record<string, LabelMeaning>>;

  /** Each hand's grab taken where it pinches, not at the palm. */
  readonly grabAtPinch: GrabAtPinch;
  /** A hand near a piece to pick up has no ray. */
  readonly rayOffNearPieces: RayOffNearPieces;

  constructor(private readonly options: FreesailXROptions) {
    this.world = options.world;
    this.grabAtPinch = new GrabAtPinch(options.world, () => this.host?.preferences.grabAtFingertips ?? true);
    this.rayOffNearPieces = new RayOffNearPieces(options.world);
    this.labels = { ...WEBXR_LABELS, ...options.roomLabels };
    this.camera = new ViewCamera(options.world, options.cameraFov);
  }

  start(host: XRHost): void {
    this.host = host;
    const { world } = this;
    // Grab components are registered by IWSDK's GrabSystem when grabbing is on; register them anyway
    // so tokens can switch between near and far grab before (or without) it.
    for (const c of [FreesailId, FreesailSurface, FreesailSlot, FreesailToken, FreesailAnchor, RayInteractable, OneHandGrabbable, TwoHandsGrabbable, DistanceGrabbable, Grabbed]) {
      world.registerComponent(c);
    }
    world.registerComponent(FreesailPressable);
    // Hide a hand model whose joints don't make a hand (white spikes while tracking comes back).
    guardHands(world.scene);
    registerCatalog(assistantCatalog(this.options.assistant, () => host.conversation, host.permissionsControl, host.preferencesControl, this.options.notice, this.options.fixtures));
    for (const def of this.options.catalogs) registerCatalog(def);

    const platform = this;
    class FreesailFrameSystem extends createSystem({
      planes: { required: [XRPlane] },
      meshes: { required: [XRMesh] },
      anchors: { required: [FreesailAnchor] },
    }) {
      override update(delta: number): void {
        platform.planes = this.queries.planes.entities;
        platform.meshes = this.queries.meshes.entities;
        platform.anchors = this.queries.anchors.entities;
        platform.watchPinches();
        platform.grabAtPinch.update();
        platform.rayOffNearPieces.update();
        platform.readSwipes();
        platform.watchReferenceSpace();
        platform.markers?.tick(Math.min(delta, 0.1));
        host.frame(delta);
      }
    }
    world.registerSystem(FreesailFrameSystem);
    world.registerSystem(TokenSlotSystem);
    world.registerSystem(PressSystem);
    world.registerSystem(TickerSystem);
    // While a hand points at something out of reach, its ray keeps the pinch (see near-far.ts).
    world.registerSystem(NearFarSystem);
    if (this.options.pointerRays !== false) world.registerSystem(PointerRaySystem);
    this.markers = new PointMarkers(world.scene);
  }

  stop(): void {
    this.pinchSession?.removeEventListener('selectstart', this.onPinch);
    this.pinchSession = undefined;
    this.referenceSpace?.removeEventListener('reset', this.onReset);
    this.referenceSpace = null;
    this.host = null;
  }

  viewer(): ViewerPose {
    // The camera carries the real eye pose in and out of XR (the player rig's head
    // sits at the rig origin until a session starts).
    const camera = this.world.camera;
    camera.updateWorldMatrix(true, false);
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(this.forward);
    this.orientation.setFromRotationMatrix(camera.matrixWorld);
    return {
      head: { x: this.eye.x, y: this.eye.y, z: this.eye.z },
      forward: { x: this.forward.x, y: this.forward.y, z: this.forward.z },
      orientation: { x: this.orientation.x, y: this.orientation.y, z: this.orientation.z, w: this.orientation.w },
    };
  }

  features(): GrantedFeatures | null {
    const session = this.world.session;
    return session ? grantedFeatures(session as XRSession & { enabledFeatures?: string[] }) : null;
  }

  profile(features: GrantedFeatures): DeviceProfile {
    const device = this.options.device;
    if (typeof device === 'function') return device(features);
    return device ?? metaDeviceProfile(features, globalThis.navigator?.userAgent ?? '');
  }

  room() {
    return readRoom(this.planes, this.meshes, this.ids, this.labels, this.anchors, this.sources);
  }

  /**
   * Feel a target's real shape: a ray from `from` towards `towards` against
   * the geometry the headset has for it (a scanned mesh, a scene model).
   */
  tangentAt(targetId: string, from: Vec3, towards: Vec3): { point: Vec3; normal: Vec3 } | null {
    const key = this.ids.keyOf(targetId);
    const object = key === undefined ? undefined : this.sources.get(key)?.object3D;
    if (!object) return null;
    const origin = new Vector3(from.x, from.y, from.z);
    const direction = new Vector3(towards.x - from.x, towards.y - from.y, towards.z - from.z);
    if (direction.lengthSq() < 1e-9) return null;
    this.feeler.set(origin, direction.normalize());
    object.updateWorldMatrix(true, true);
    const hit = this.feeler.intersectObject(object, true).find((h) => h.face);
    if (!hit?.face) return null;
    const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    return { point: { x: hit.point.x, y: hit.point.y, z: hit.point.z }, normal: { x: normal.x, y: normal.y, z: normal.z } };
  }

  createSurfaceView(surface: Surface, options: SurfaceViewOptions): SurfaceView {
    return new IwsdkSurfaceView(this.world, surface, options, this.options.handleAffordance);
  }

  showPoint(at: Vec3, eye: Vec3): void {
    const e = new Vector3(eye.x, eye.y, eye.z);
    this.markers?.show(at, e, Math.max(0.3, e.distanceTo(new Vector3(at.x, at.y, at.z))));
  }

  /** Listen for pinches from the XR session (to notice pinches at the room). */
  private watchPinches(): void {
    const session = this.world.session ?? undefined;
    if (session === this.pinchSession) return;
    this.pinchSession?.removeEventListener('selectstart', this.onPinch);
    this.pinchSession = session;
    session?.addEventListener('selectstart', this.onPinch);
    if (session) this.askFrameRate(session);
  }

  /** Ask a new session for the frame rate the app wants, if the headset offers it. */
  private askFrameRate(session: XRSession): void {
    const wanted = this.options.frameRate === undefined ? DEFAULT_FRAME_RATE : this.options.frameRate;
    if (wanted === null) return;
    const s = session as XRSession & { supportedFrameRates?: Float32Array; updateTargetFrameRate?(rate: number): Promise<void> };
    const rate = pickFrameRate(wanted, s.supportedFrameRates);
    if (rate === null || !s.updateTargetFrameRate) return;
    s.updateTargetFrameRate(rate).catch(() => {
      // The headset keeps its own rate.
    });
  }

  /** Listen for the tracking origin moving (Quest moves it on waking from sleep). */
  private watchReferenceSpace(): void {
    const space = this.world.renderer.xr.getReferenceSpace();
    if (space === this.referenceSpace) return;
    this.referenceSpace?.removeEventListener('reset', this.onReset);
    this.referenceSpace = space;
    space?.addEventListener('reset', this.onReset);
  }

  /** The origin moved; `transform` (if the browser knows it) is where the new origin is in the old coordinates. */
  private originMoved(transform: XRRigidTransform | null | undefined): void {
    if (!transform) {
      this.host?.originMoved();
      return;
    }
    const { position: p, orientation: q } = transform;
    const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.z * q.z));
    this.host?.originMoved({ position: { x: p.x, y: p.y, z: p.z }, yaw });
  }

  private readonly swipes = new ThumbSwipes();

  /**
   * Thumb swipes scroll a list or card: forward and back a vertical one,
   * right and left a horizontal one, a page at a time (forward and right on,
   * back and left back). The one the hand's ray is on (a pinch the thumb
   * presses there only scrolls it too); with the ray on nothing, the one the
   * user is looking at; with the ray on anything else (a button), none, as
   * the thumb on the finger can also press the pinch. With the hand near a
   * card (the ray turned to a point), what the near pointer is on. Not while something is
   * carried or a helm is up (rule 5). 16 Nov 2026: with the ray resting on
   * the card being read, every swipe was ignored.
   */
  private readSwipes(): void {
    const sources = this.world.session?.inputSources;
    if (!sources) return;
    const swipes = this.swipes.read(sources as unknown as Iterable<HandButtons>);
    if (swipes.length === 0 || pinchingHands(this.world).helmUp) return;
    // Holding something: a swipe of the other hand is for it (scrolls or turns a held card); the
    // holding hand's own thumb does nothing (21 Nov 2026: a held card couldn't be scrolled or turned).
    const holding = carrying() ? heldToken() : null;
    if (carrying()) {
      for (const { hand, direction } of swipes) {
        if (!holding || hand === holding.holder) continue;
        const moved = swipeOn(holding.object, direction === 'forward' || direction === 'back', direction === 'forward' || direction === 'right' ? 1 : -1);
        if (moved !== null) playCue(moved ? 'detent' : 'refuse');
      }
      return;
    }
    for (const { hand, direction } of swipes) {
      const mp = (this.world.input as unknown as { multiPointers?: Record<string, IwsdkMultiPointer> } | undefined)?.multiPointers?.[hand];
      // The hand near a card (the ray turned to a point: touch or near grab), what that pointer is on;
      // else what the ray is on (21 Nov 2026: with the hand close, every swipe was ignored).
      const kind = mp?.getActiveKind?.();
      const near = kind === 'touch' || kind === 'grab' ? mp?.[kind]?.pointer.getIntersection() : undefined;
      const hit = near && !near.object.isVoidObject ? near : mp?.ray?.pointer.getIntersection();
      const vertical = direction === 'forward' || direction === 'back';
      const step = direction === 'forward' || direction === 'right' ? 1 : -1;
      let moved: boolean | null;
      if (hit && !hit.object.isVoidObject) {
        moved = scrollAt(hit.object as unknown as Object3D, vertical, step);
      } else {
        const { head, forward } = this.viewer();
        moved = scrollInSight(vertical, step, head, forward);
      }
      if (moved !== null) playCue(moved ? 'detent' : 'refuse');
    }
  }

  /** A pinch: at the room (nothing Freesail drew under the ray, not a near grab or touch) it picks out a spot. */
  private pinched(source: XRInputSource): void {
    const handedness = source.handedness;
    if (!this.host || (handedness !== 'left' && handedness !== 'right')) return;
    // Carrying something: the other hand's pinch turns it over.
    if (carrying()) return;
    const mp = (this.world.input as unknown as { multiPointers?: Record<string, IwsdkMultiPointer> } | undefined)?.multiPointers?.[handedness];
    // On a Freesail object (a card, the birdhouse), or a near grab or touch: that pinch is for the UI.
    const hit = mp?.ray?.pointer.getIntersection();
    if ((hit && !hit.object.isVoidObject) || mp?.getActiveKind?.() === 'grab' || mp?.getActiveKind?.() === 'touch') return;
    const raySpace = (this.world.player as unknown as { raySpaces?: Record<string, Object3D> } | undefined)?.raySpaces?.[handedness];
    if (!raySpace) return;
    raySpace.updateWorldMatrix(true, false);
    const origin = new Vector3().setFromMatrixPosition(raySpace.matrixWorld);
    const direction = new Vector3(0, 0, -1).transformDirection(raySpace.matrixWorld);
    this.host.pointAt({ x: origin.x, y: origin.y, z: origin.z }, { x: direction.x, y: direction.y, z: direction.z });
  }
}

/** One surface in the world: a root the host places, content that stands up or lies flat, and a grab bar. */
/** How often a surface is looked at again for whether anything of it is drawn, ms. */
const DRAWN_CHECK_MS = 250;

class IwsdkSurfaceView implements SurfaceView {
  private readonly root: Entity;
  private readonly contentEntity: Entity;
  private readonly renderer: SpatialSurfaceRenderer;
  readonly handle?: IwsdkHandle;
  private drawnNow = true;
  private drawnCheckedAt = -Infinity;
  /** It holds a solid thing (worked out on each render, asked every frame). */
  private solid = false;

  constructor(world: World, surface: Surface, options: SurfaceViewOptions, handleAffordance?: HandleAffordanceFactory) {
    const rootObj = new Group();
    rootObj.name = `freesail:${String(surface.id)}`;
    rootObj.visible = false; // until first placed
    this.root = world.createTransformEntity(rootObj, { persistent: true });
    this.root.addComponent(FreesailSurface, { surfaceId: surface.id as string });
    this.contentEntity = world.createTransformEntity(new Group(), { parent: this.root, persistent: true });
    this.renderer = new SpatialSurfaceRenderer({
      surfaceId: surface.id,
      catalogId: surface.catalogId,
      registry,
      root: this.contentEntity,
      createEntity: (object3D, parent, tag) => {
        // Persistent: Freesail surfaces outlive scene level changes; the renderer owns their lifetime.
        const entity = world.createTransformEntity(object3D, { parent, persistent: true });
        entity.addComponent(FreesailId, { surfaceId: surface.id as string, componentId: tag.componentId as string, key: tag.key, component: tag.component });
        return entity;
      },
      dispatch: options.dispatch,
      onDataChange: options.onDataChange,
      move: options.move,
      canMove: options.canMove,
      runFunction: options.runFunction,
    });
    if (options.carriable) this.handle = new IwsdkHandle(world, handleAffordance);
  }

  render(surface: Surface): void {
    this.renderer.render(surface);
    this.solid = this.renderer.holdsSolids();
    this.drawnCheckedAt = -Infinity;
  }

  relayout(): boolean {
    return this.renderer.relayout();
  }

  fitHeight(budget: number | null): void {
    this.renderer.fitHeight(budget);
  }

  content(): SurfaceContent | undefined {
    const node = this.renderer.rootNode();
    if (!node) return undefined;
    const behind = this.behind();
    return { size: node.size, sizing: node.sizing, ...(node.origin ? { origin: node.origin } : {}), drawn: this.drawn(), ...(this.solid ? { solid: true } : {}), ...(behind > 0 ? { behind } : {}) };
  }

  private behindCheckedAt = -Infinity;
  private behindNow = 0;

  /**
   * How far what is drawn reaches behind its face (its local -z), metres
   * before its scale: the furthest of its meshes' boxes, unseen hit areas left
   * out. Looked at again at most every DRAWN_CHECK_MS.
   */
  private behind(): number {
    const now = performance.now();
    if (now - this.behindCheckedAt < DRAWN_CHECK_MS) return this.behindNow;
    this.behindCheckedAt = now;
    const content = this.contentEntity.object3D;
    return (this.behindNow = content ? depthBehind(content) : 0);
  }

  /**
   * Whether anything of it is drawn, looked at again at most every
   * DRAWN_CHECK_MS (content() is asked every frame; Horizon Kit draws text a
   * moment after it is mounted, once its font is in).
   */
  private drawn(): boolean {
    const now = performance.now();
    if (now - this.drawnCheckedAt >= DRAWN_CHECK_MS) {
      this.drawnCheckedAt = now;
      const content = this.contentEntity.object3D;
      this.drawnNow = content ? drawsSomething(content) : false;
    }
    return this.drawnNow;
  }

  get rootKey(): string | null {
    return this.renderer.rootKeyId;
  }

  resolved(key: string): ResolvedComponent | undefined {
    return this.renderer.resolved(key);
  }

  instance(key: string): InstanceInfo | undefined {
    return this.renderer.instance(key);
  }

  keyOf(ref: { componentId?: string; path?: string }): string | undefined {
    return this.renderer.keyOf(ref);
  }

  setPose(pose: SurfacePose, scale: number): void {
    const root = this.root.object3D;
    const content = this.contentEntity.object3D;
    if (!root || !content) return;
    root.position.set(pose.position.x, pose.position.y, pose.position.z);
    root.rotation.set(0, pose.yaw, 0);
    // Flat surfaces lie face up with their top edge away from the user; one on a slope leans back along it.
    content.rotation.set(pose.presentation === 'flat' ? -Math.PI / 2 : -(pose.pitch ?? 0), 0, 0);
    content.scale.setScalar(scale);
    root.visible = true;
  }

  private textTurn = 0;

  /** Turn its loose words back by `angle` (it is spun that far while lying flat), so they read from the user's side. */
  turnText(angle: number): void {
    // Unspun and unchanged: nothing to do. Spun, words drawn since (a new label) are turned too.
    if (angle === 0 && this.textTurn === 0) return;
    this.textTurn = angle;
    this.contentEntity.object3D?.traverse((o) => {
      if (o.userData['freesailFacesUser']) o.rotation.z = -angle;
    });
  }

  dispose(): void {
    this.handle?.dispose();
    this.renderer.dispose();
    this.contentEntity.destroy();
    this.root.destroy();
  }
}

/**
 * How far what is drawn under `content` reaches behind its face (its local
 * -z), metres in its own units: the furthest of its meshes' boxes. Unseen hit
 * areas and hidden things are left out.
 */
export function depthBehind(content: Object3D): number {
  content.updateWorldMatrix(true, true);
  const toLocal = new Matrix4().copy(content.matrixWorld).invert();
  const box = new Box3();
  const local = new Matrix4();
  let deepest = 0;
  content.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || !mesh.geometry || mesh.name === 'hit-area') return;
    const material = mesh.material as { visible?: boolean } | undefined;
    if (material?.visible === false) return;
    for (let p: Object3D | null = mesh; p && p !== content; p = p.parent) if (!p.visible) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    box.copy(mesh.geometry.boundingBox!).applyMatrix4(local.multiplyMatrices(toLocal, mesh.matrixWorld));
    if (Number.isFinite(box.min.z)) deepest = Math.max(deepest, -box.min.z);
  });
  return deepest;
}

/**
 * How near the bar a pinch by hand counts as at it, metres in the bar's own
 * frame (before its scale): its hit area (15 by 5 cm) and 2 cm more round it.
 */
const BAR_REACH = { along: 0.095, across: 0.045 };

/**
 * The grab bar: pinched by hand within reach, by ray (or gaze) beyond it. It
 * is not carried itself: the host's surface handler moves the surface by what
 * the pinching hand does, and may draw more through the bar's affordance
 * (Freesail Pro's helm draws its wheel).
 */
class IwsdkHandle implements SurfaceHandleView {
  private readonly entity: Entity;
  private readonly visual: SurfaceHandle;
  private readonly hands: PinchingHands;
  private readonly at = new Vector3();
  private readonly probe = new Vector3();
  /** Pinches already given to this bar (by when they began), so one pinch takes it once. */
  private readonly taken = { left: 0, right: 0 };
  /** The hand that pinched the bar, while it pinches. */
  private hand: 'left' | 'right' | null = null;
  /** The surface handler's own drawing and input (the helm), if the app gave a factory. */
  readonly affordance: HandleAffordance | undefined;

  constructor(world: World, affordance?: HandleAffordanceFactory) {
    this.hands = pinchingHands(world);
    this.visual = createSurfaceHandle();
    this.entity = world.createTransformEntity(this.visual.object, { persistent: true });
    // By a ray (or gaze) and a pinch, near or far. A pinch made right at it by hand is told by where
    // the hand was when the pinch began (not IWSDK's near grab: that makes rays pass through what
    // has it, and the ray must always work). The bar itself never moves (the handler does the moving).
    this.entity.addComponent(RayInteractable);
    // Pinched: the hand that is pinching (the one nearest the bar, if both are) takes it.
    registerPressable(this.entity, { onPressStart: () => this.take() });
    this.affordance = affordance?.({ world, hands: this.hands, holder: () => this.hand });
  }

  /** Pinches refused for being at a piece (by when they began), so a press held on isn't taken later. */
  private readonly refused = { left: 0, right: 0 };

  /** The pinching hand nearest the bar takes it; failing that, the hand whose ray is on it. */
  private take(): void {
    const obj = this.entity.object3D;
    if (!obj) return;
    obj.getWorldPosition(this.at);
    const hand = this.hands.pick({ x: this.at.x, y: this.at.y, z: this.at.z }) ?? this.hands.aimedAt(obj);
    if (!hand) return;
    // Pinched by ray while reaching for a piece (a marble in front of the cards): the piece's.
    const started = this.hands.startedAt(hand) ?? 0;
    if (started !== 0 && this.refused[hand] === started) return;
    const at = this.hands.position(hand, true);
    if (at && this.forPiece(at)) {
      this.refused[hand] = started;
      return;
    }
    this.hand = hand;
    this.affordance?.taken?.(hand, true);
  }

  /** Whether a pinch at `at` (world) is for a piece to pick up there rather than this bar (see pinchForPiece). */
  private forPiece(at: Vec3): boolean {
    const obj = this.entity.object3D;
    if (!obj) return false;
    obj.getWorldPosition(this.at);
    const halfLength = BAR_REACH.along * obj.getWorldScale(this.probe).x;
    const toBar = Math.max(0, Math.hypot(at.x - this.at.x, at.y - this.at.y, at.z - this.at.z) - halfLength);
    return pinchForPiece(at, toBar, pickablePositions());
  }

  heldAt(): Vec3 | null {
    // Listening for pinches every frame, so the one on the bar is known when the bar is pressed.
    this.hands.watch();
    // Pressed by a ray: tried every frame while it lasts, as the headset may tell of the press and
    // of the pinch in either order.
    const pressed = this.entity.hasComponent(Pressed);
    if (!this.hand && pressed) this.take();
    // A pinch made right at the bar, or at the affordance (the helm, while it lingers after a let-go).
    if (!this.hand) {
      let atBar = true;
      this.hand = this.hands.pinchedAt((at) => {
        if (this.atBar(at)) return !this.forPiece(at) && (atBar = true);
        if (!this.affordance?.takes?.(at)) return false;
        atBar = false;
        return true;
      }, this.taken);
      if (this.hand) this.affordance?.taken?.(this.hand, atBar);
    }
    if (!this.hand) return null;
    // Until that hand lets go (wherever the ray has gone meanwhile); with another hand on the
    // affordance too, a flicker of its pinch isn't a let-go.
    if (!this.hands.pinching(this.hand, this.affordance?.steadies?.() ? PINCH_GRACE_MS : 0) && !pressed) {
      this.hand = null;
      return null;
    }
    return this.hands.position(this.hand, true);
  }

  /** Whether a point (world) is at the bar: within its hit area, and a little more. */
  private atBar(at: Vec3): boolean {
    const obj = this.entity.object3D;
    if (!obj?.visible) return false;
    obj.updateWorldMatrix(true, false);
    const local = obj.worldToLocal(this.probe.set(at.x, at.y, at.z));
    return Math.abs(local.x) <= BAR_REACH.along && Math.abs(local.y) <= BAR_REACH.across && Math.abs(local.z) <= BAR_REACH.across;
  }

  heldBy(): 'left' | 'right' | null {
    return this.hand;
  }

  hovered(): boolean {
    return this.entity.hasComponent(Hovered);
  }

  place(position: Vec3, yaw: number, scale: number, visible: boolean, upright = false): void {
    const obj = this.entity.object3D;
    if (!obj) return;
    obj.visible = visible;
    if (!visible) return;
    obj.position.set(position.x, position.y, position.z);
    // At a tall surface's side the bar stands up; else it lies along the surface's edge.
    obj.rotation.set(0, yaw, upright ? Math.PI / 2 : 0);
    obj.scale.setScalar(scale);
  }

  heldPitch(): number | null {
    return this.hand ? this.hands.pitch(this.hand) : null;
  }

  setState(state: HandleState): void {
    this.visual.setState(state);
    this.affordance?.setState?.(state);
  }

  dispose(): void {
    unregisterPressable(this.entity);
    this.affordance?.dispose();
    this.entity.destroy();
    this.visual.dispose();
  }
}
