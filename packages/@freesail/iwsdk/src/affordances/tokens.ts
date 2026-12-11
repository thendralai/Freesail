// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail IWSDK — moving things into containers
 *
 * A token is something the user can pick up (a card, a piece); a container
 * that takes it is a drop target (a day, a gallery on the table, a socket).
 * The hand movement is handled entirely on the headset: grab, carry, release.
 * A release over a container that takes it asks the token's node to move
 * there; the host moves it in the surfaces' components and data, the
 * container then lays it out, and the agent hears one action. Never a pose.
 *
 * Where a token sits is where its parent lays it out (its home); this
 * system only carries it back there, with visible, comfort-limited motion.
 * While a token is carried, every container that would take it shows a faint
 * outline, and the one it would go into now a bright one (Meta: show every
 * state; hands have no haptics). A carried token stops against the panels
 * it meets (cards, days, trays) instead of passing through them, goes into a
 * container only through its front, and is drawn over everything while held.
 * The rules (near or far grab, taps, settling, panels) are @freesail/xr's.
 */

import {
  GrabSystem,
  DistanceGrabbable,
  Grabbed,
  Mesh,
  MeshBasicMaterial,
  MovementMode,
  OneHandGrabbable,
  TwoHandsGrabbable,
  Quaternion,
  Shape,
  ShapeGeometry,
  Vector3,
  createSystem,
  type Entity,
  type Object3D,
} from '@iwsdk/core';
import {
  DROP_MARGIN,
  DROP_RAY_REACH,
  meantOver,
  outsideOf,
  type DropCandidate,
  OPENING_SLACK,
  PIECE_SIZES,
  isPieceVariant,
  keepOutOfPanel,
  openingSide,
  sideOfPanel,
  TAP_MOVE,
  holdingHand,
  inSlot,
  dropDepth,
  DROP_DEPTH,
  isTap,
  nextGrabMode,
  nextGrabModeByHand,
  settleScale,
  settleStep,
  type GrabMode,
  type Vec3,
} from '@freesail/xr';
import { DROP_OUTLINE_NAME } from '../drawn.js';
import { FreesailSlot, FreesailToken } from '../ecs.js';
import { emitGesture } from '@freesail/xr';
import { targetOf } from './gesture-target.js';
import { pinchingHands } from './pinching-hands.js';
import { addGrabbable, dropGrabHandle } from './grab-handles.js';

/** A container a token was let go over. */
export interface DropTarget {
  surfaceId: string;
  /** The container's instance key. */
  key: string;
}

/** How a token reacts to being moved. Implemented by the token's node. */
export interface TokenHandler {
  /**
   * Let go over a container that takes its type: move into it. Returns
   * whether the move happened (the host may refuse it: scope, room, ...).
   */
  onDrop(target: DropTarget): boolean;
  /**
   * Whether it may go into that container (the host's full check: what the
   * container holds, scopes, room), for outlines and for choosing where a
   * drop goes. Without it, the container's component types decide.
   */
  canDrop?(target: DropTarget): boolean;
  /** Called when a grab starts. */
  onGrab?(): void;
  /**
   * A tap: picked up and let go at once without moving (a quick pinch, near or
   * far, or a quick grab). The token stays where it was; e.g. a card flips.
   */
  onTap?(): void;
  /** Turn to face the user while held, like a card brought up to read. Default false. */
  facesUserWhenHeld?: boolean;
  /**
   * Turn with the hand while held near, as a solid thing does (a ball, a
   * block). It is only handled, never read as a control. Default false.
   */
  turnsWithHand?: boolean;
  /**
   * Can be held with both hands at once, as in Meta's example of lifting a
   * ball (IWSDK's two-hands handle: one hand still lifts it alone). Never
   * scaled: a piece's size is its variant. Not for things that use the other
   * hand already (a card turns over with it). Default false.
   */
  twoHands?: boolean;
  /** Let go over a container that would not take it: e.g. a soft "no" sound. */
  onRefused?(): void;
  /**
   * Whether it can be picked up now (default yes). Not: neither hand nor ray
   * takes it, so a pinch on something inside it (a card in a day) lifts only
   * that (17 Nov 2026: a pinch on an entry lifted its day too).
   */
  grabbable?(): boolean;
}

interface TokenState {
  handler: TokenHandler;
  /** Where its parent lays it out. */
  homeParent: Object3D | null;
  home: Vector3;
  /** When and where the current grab began (for telling a tap from a carry). */
  grabbedAt: number;
  grabbedFrom: Vector3;
  /** The hand holding it, when known (one hand was pressing as the grab began). */
  holder: 'left' | 'right' | null;
  /** Held, since when no hand that could hold it has been pressing (ms), for letting go of a stuck grab. */
  upSince?: number;
  /**
   * A let-go waiting to act (TAP_SETTLE_MS): the tap or the drop, cancelled if
   * it is picked up again meanwhile (a flicker of the pinch, not a let-go).
   */
  pendingRelease?: ReturnType<typeof setTimeout>;
  /** Turned over during this grab, so letting go is not also a tap. */
  turned: boolean;
  /** Where it was last frame while carried (world), to tell which side of each panel it is on. */
  carriedAt: Vector3 | null;
  /** While held: the parts drawn over everything, and their own draw order to go back to. */
  raised: Array<[Object3D, number]>;
}

const tokens = new WeakMap<Entity, TokenState>();
/** Tokens registered now (a pinch near one is for it, not a grab bar). */
const live = new Set<Entity>();
/** Tokens held now. */
const held = new Set<Entity>();

/**
 * Register a token entity. Its node calls this on mount. The token starts
 * far-grabbable; the system switches to a hand grab within reach.
 */
export function registerToken(entity: Entity, handler: TokenHandler): void {
  tokens.set(entity, { handler, homeParent: entity.object3D?.parent ?? null, home: new Vector3(), grabbedAt: 0, grabbedFrom: new Vector3(), holder: null, turned: false, carriedAt: null, raised: [] });
  setGrabMode(entity, 'far');
  live.add(entity);
}

/**
 * Where the things to pick up are now (world): registered, showing and
 * taking a grab. A pinch near one is for it, never a grab bar behind or
 * under it (see pinchForPiece).
 */
export function pickablePositions(): Vec3[] {
  const out: Vec3[] = [];
  for (const entity of live) {
    const obj = entity.object3D;
    if (!obj || grabMode(entity) === null) continue;
    let shown = true;
    for (let o: Object3D | null = obj; o; o = o.parent) if (!o.visible) { shown = false; break; }
    if (!shown) continue;
    obj.getWorldPosition(pickableAt);
    out.push({ x: pickableAt.x, y: pickableAt.y, z: pickableAt.z });
  }
  return out;
}
const pickableAt = new Vector3();

/** Whether a token turns with the hand while held near. */
function turnsWithHand(entity: Entity): boolean {
  return tokens.get(entity)?.handler.turnsWithHand === true;
}

/** Whether a token can be held with both hands. */
function twoHanded(entity: Entity): boolean {
  return tokens.get(entity)?.handler.twoHands === true;
}

function grabMode(entity: Entity): GrabMode | null {
  // Only a two-handed token is asked about the two-hands handle (a world need not register it otherwise).
  if (entity.hasComponent(OneHandGrabbable) || (twoHanded(entity) && entity.hasComponent(TwoHandsGrabbable))) return 'near';
  if (entity.hasComponent(DistanceGrabbable)) return 'far';
  return null;
}

/**
 * IWSDK allows one grab component per entity, so near and far are swapped, never combined; null:
 * neither (not to be picked up now). The old grab's handle goes with it (see grab-handles.ts).
 */
function setGrabMode(entity: Entity, mode: GrabMode | null): void {
  if (grabMode(entity) === mode) return;
  if (entity.hasComponent(OneHandGrabbable)) entity.removeComponent(OneHandGrabbable);
  if (twoHanded(entity) && entity.hasComponent(TwoHandsGrabbable)) entity.removeComponent(TwoHandsGrabbable);
  if (entity.hasComponent(DistanceGrabbable)) entity.removeComponent(DistanceGrabbable);
  dropGrabHandle(entity);
  if (mode === 'near') {
    addGrabbable(entity, () => {
      if (twoHanded(entity)) entity.addComponent(TwoHandsGrabbable, { rotate: turnsWithHand(entity), translate: true, scale: false });
      else entity.addComponent(OneHandGrabbable, { rotate: turnsWithHand(entity), translate: true });
    });
  } else if (mode === 'far') {
    addGrabbable(entity, () => entity.addComponent(DistanceGrabbable, {
      rotate: false,
      translate: true,
      scale: false,
      movementMode: MovementMode.MoveFromTarget,
    }));
  }
}

/**
 * Grab by hand within reach, by ray (or gaze) beyond it, with hysteresis.
 * Call each frame while the entity is not held.
 */
export function chooseGrabMode(entity: Entity, distanceFromHead: number): void {
  setGrabMode(entity, nextGrabMode(grabMode(entity), distanceFromHead));
}

export function unregisterToken(entity: Entity): void {
  tokens.delete(entity);
  live.delete(entity);
}

/**
 * Set where a child sits in its layout. For tokens this is their home, where
 * they settle when not held; other entities move there at once.
 */
export function setLayoutPosition(entity: Entity, x: number, y: number, z: number): void {
  const state = tokens.get(entity);
  const obj = entity.object3D;
  if (!obj) return;
  if (!state) {
    obj.position.set(x, y, z);
    return;
  }
  state.home.set(x, y, z);
  if (!state.homeParent) state.homeParent = obj.parent;
  // First layout: appear in place rather than flying in from the origin.
  if (obj.userData['freesailPlaced'] !== true && obj.parent === state.homeParent) {
    obj.position.set(x, y, z);
    obj.userData['freesailPlaced'] = true;
  }
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Whether a token is currently held. */
export function isHeld(entity: Entity): boolean {
  return entity.hasComponent(Grabbed);
}

/** IWSDK's private multi-pointer, read to tell what a hand is aimed at. */
interface MultiPointer {
  ray?: { pointer: { getIntersection(): { object: Object3D & { isVoidObject?: boolean } } | undefined } };
  getActiveKind?(): 'ray' | 'grab' | 'touch' | null;
}

/** What is held now, and by which hand (the first, if two are): a swipe of the other hand is for it. */
export function heldToken(): { object: Object3D; holder: 'left' | 'right' | null } | null {
  for (const entity of held) {
    const state = tokens.get(entity);
    if (entity.object3D && state) return { object: entity.object3D, holder: state.holder };
  }
  return null;
}

/** Whether a token is being carried (a pinch then is for it, not at the room). */
export function carrying(): boolean {
  return carried > 0;
}
let carried = 0;

const tokenWorld = new Vector3();
const local = new Vector3();
const identity = new Quaternion();

const faceFrom = new Quaternion();
const faceTo = new Quaternion();

/** Turn `obj` (front +Z) smoothly to face `point`, whatever its parent's rotation. */
function faceTowards(obj: Object3D, point: Vector3, dt: number): void {
  faceFrom.copy(obj.quaternion);
  obj.lookAt(point);
  faceTo.copy(obj.quaternion);
  obj.quaternion.copy(faceFrom).slerp(faceTo, 1 - Math.exp(-12 * dt));
}

const rayDir = new Vector3();
const slotNormal = new Vector3();
const slotPos = new Vector3();
const hit = new Vector3();
const hitWorld = new Vector3();

/** A container's area, square metres. */
function area(slot: Entity): number {
  return (slot.getValue(FreesailSlot, 'width') ?? 0) * (slot.getValue(FreesailSlot, 'height') ?? 0);
}

/**
 * Of two containers a drop is at (world `point`), whether `a` is the one
 * meant over `b`: the inner one when one holds the other (a socket in its
 * row, a day in the week); side by side, the one it is over or nearer to
 * (their drop margins overlap), and over both, the smaller.
 */
function innerOf(a: Entity, b: Entity, point: Vector3): boolean {
  if (a.object3D && b.object3D) {
    if (within(a.object3D, b.object3D)) return true;
    if (within(b.object3D, a.object3D)) return false;
  }
  return meantOver(candidate(a, point), candidate(b, point));
}

const candidatePoint = new Vector3();

/** How far `point` is outside a container (world metres), and its area. */
function candidate(slot: Entity, point: Vector3): DropCandidate {
  const obj = slot.object3D;
  if (!obj) return { outside: Infinity, area: area(slot) };
  obj.updateWorldMatrix(true, false);
  const scale = obj.getWorldScale(candidatePoint).x;
  candidatePoint.copy(point);
  obj.worldToLocal(candidatePoint);
  const width = slot.getValue(FreesailSlot, 'width') ?? 0;
  const height = slot.getValue(FreesailSlot, 'height') ?? 0;
  return { outside: outsideOf(candidatePoint, width, height) * scale, area: area(slot) };
}

/**
 * Far drop: the container the user sees the token over. Casts a ray from the
 * eye through the token and returns the nearest container it crosses (the
 * innermost, when containers are nested).
 */
function slotAlongEyeRay(eye: Vector3, point: Vector3, slots: Iterable<Entity>): Entity | null {
  rayDir.copy(point).sub(eye);
  if (rayDir.lengthSq() < 1e-6) return null;
  const reach = rayDir.length();
  rayDir.normalize();
  let best: Entity | null = null;
  let bestT = Infinity;
  for (const slot of slots) {
    const obj = slot.object3D;
    if (!obj) continue;
    obj.updateWorldMatrix(true, false);
    slotPos.setFromMatrixPosition(obj.matrixWorld);
    slotNormal.set(0, 0, 1).transformDirection(obj.matrixWorld);
    // Only into its opening: the eye must see it (an upright one opens towards the eye, whichever way it faces).
    local.copy(eye);
    obj.worldToLocal(local);
    if (openingSide(slotNormal.y, local.z) < 0) slotNormal.negate();
    const denom = rayDir.dot(slotNormal);
    if (denom > -1e-4) continue;
    const t = slotPos.clone().sub(eye).dot(slotNormal) / denom;
    // Beyond the token as the user sees it: one it is behind does not count.
    if (t <= 0 || t > DROP_RAY_REACH || t < reach - OPENING_SLACK) continue;
    hit.copy(eye).addScaledVector(rayDir, t);
    hitWorld.copy(hit);
    obj.worldToLocal(hit);
    const halfW = (slot.getValue(FreesailSlot, 'width') ?? 0) / 2 + DROP_MARGIN;
    const halfH = (slot.getValue(FreesailSlot, 'height') ?? 0) / 2 + DROP_MARGIN;
    if (Math.abs(hit.x) > halfW || Math.abs(hit.y) > halfH) continue;
    // Nested containers share a plane: the inner one (smaller) is meant. Otherwise the nearest.
    const sharesPlane = best !== null && Math.abs(t - bestT) < 0.02;
    if (sharesPlane ? innerOf(slot, best!, hitWorld) : t < bestT) {
      bestT = t;
      best = slot;
    }
  }
  return best;
}

/**
 * Find the container a world point is physically at (near drop), the
 * innermost when nested, or null. An upright one opens on the side the eye
 * is on.
 */
function slotAt(point: Vector3, slots: Iterable<Entity>, eye: Vector3): Entity | null {
  let best: Entity | null = null;
  for (const slot of slots) {
    const obj = slot.object3D;
    if (!obj) continue;
    obj.updateWorldMatrix(true, false);
    local.copy(eye);
    obj.worldToLocal(local);
    const up = slotNormal.set(0, 0, 1).transformDirection(obj.matrixWorld).y;
    const side = openingSide(up, local.z);
    // Over an opening that faces up, a drop falls in from higher (world metres, so in its frame unscaled).
    const reach = dropDepth(side * up);
    const depth = reach === DROP_DEPTH ? DROP_DEPTH : reach / obj.getWorldScale(slotPos).x;
    local.copy(point);
    obj.worldToLocal(local);
    if (inSlot(local, slot.getValue(FreesailSlot, 'width') ?? 0, slot.getValue(FreesailSlot, 'height') ?? 0, side, depth)) {
      if (!best || innerOf(slot, best, point)) best = slot;
    }
  }
  return best;
}

/**
 * Added to a held token's draw order: see-through panels are ordered by
 * distance, so a card carried just in front of a day could draw behind it.
 */
const HELD_DRAW_ORDER = 100;

/** Draw `obj` over everything while it is held (keeping the order among its own parts). */
function raise(obj: Object3D): Array<[Object3D, number]> {
  const raised: Array<[Object3D, number]> = [];
  obj.traverse((o) => {
    raised.push([o, o.renderOrder]);
    o.renderOrder += HELD_DRAW_ORDER;
  });
  return raised;
}

const panelNormal = new Vector3();
const tokenRight = new Vector3();
const tokenUp = new Vector3();
const tokenOut = new Vector3();
const wanted = new Vector3();
const wantedLocal = new Vector3();
const lastLocal = new Vector3();

/** A flat token's depth, metres in its own frame: a card is a thin slab. */
const CARD_DEPTH = 0.006;

/**
 * How far a token reaches from its centre along `normal` (world), metres: a
 * card by its face and how it is turned (a card held edge-on reaches further),
 * a piece by its size.
 */
function reachAlong(token: Entity, obj: Object3D, normal: Vector3): number {
  const scale = obj.getWorldScale(tokenWorld).x;
  const width = token.getValue(FreesailToken, 'width') ?? 0;
  if (width > 0) {
    const height = token.getValue(FreesailToken, 'height') ?? 0;
    tokenRight.set(1, 0, 0).transformDirection(obj.matrixWorld);
    tokenUp.set(0, 1, 0).transformDirection(obj.matrixWorld);
    tokenOut.set(0, 0, 1).transformDirection(obj.matrixWorld);
    return scale * (Math.abs(normal.dot(tokenRight)) * width / 2 + Math.abs(normal.dot(tokenUp)) * height / 2 + Math.abs(normal.dot(tokenOut)) * CARD_DEPTH / 2);
  }
  const size = token.getValue(FreesailToken, 'size') ?? 0;
  if (size > 0) return scale * size / 2;
  const kind = token.getValue(FreesailToken, 'kind') ?? '';
  return scale * (isPieceVariant(kind) ? PIECE_SIZES[kind] : PIECE_SIZES.ball) / 2;
}

/** Whether `obj` and everything above it are visible (a list hides the items it has scrolled past). */
function shown(obj: Object3D): boolean {
  for (let o: Object3D | null = obj; o; o = o.parent) if (!o.visible) return false;
  return true;
}

/** Whether `obj` is `ancestor` or inside it. */
function within(obj: Object3D, ancestor: Object3D): boolean {
  for (let o: Object3D | null = obj; o; o = o.parent) if (o === ancestor) return true;
  return false;
}

const listed = (csv: string | undefined) => (csv ? csv.split(',').filter(Boolean) : []);

/** The outline's look: faint where it could go, bright where it would go now. */
const OUTLINE = { width: 0.006, inset: 0.01, faint: 0.3, bright: 0.95, color: 0x7fb2ff };

/** A container's outline: a thin frame just in front of its face, sized to it. */
interface Outline {
  mesh: Mesh;
  width: number;
  height: number;
}

function frameGeometry(width: number, height: number): ShapeGeometry {
  const w = width / 2 + OUTLINE.inset;
  const h = height / 2 + OUTLINE.inset;
  const t = OUTLINE.width;
  const outer = new Shape().moveTo(-w, -h).lineTo(w, -h).lineTo(w, h).lineTo(-w, h).lineTo(-w, -h);
  const hole = new Shape().moveTo(-w + t, -h + t).lineTo(-w + t, h - t).lineTo(w - t, h - t).lineTo(w - t, -h + t).lineTo(-w + t, -h + t);
  outer.holes.push(hole);
  return new ShapeGeometry(outer);
}

/**
 * Carries tokens back to where their containers lay them out, and turns each
 * release over a container into one move. Register once per world.
 */
/** How long a let-go waits before it acts, ms: picked up again sooner, the pinch only flickered. */
export const TAP_SETTLE_MS = 500;
let releaseSettle = TAP_SETTLE_MS;
/** Set how long a let-go waits (0: it acts at once, as in tests with no hands to flicker). */
export function settleReleases(ms: number): void {
  releaseSettle = Math.max(0, ms);
}
/** How long a held token's hand may stop pinching or squeezing before the grab is taken as ended, ms (longer than a flicker). */
export const STUCK_GRAB_MS = 300;

export class TokenSlotSystem extends createSystem({
  tokens: { required: [FreesailToken] },
  held: { required: [FreesailToken, Grabbed] },
  slots: { required: [FreesailSlot] },
}) {
  override init(): void {
    this.queries.slots.subscribe('disqualify', (slot) => {
      const outline = this.outlines.get(slot);
      if (!outline) return;
      outline.mesh.removeFromParent();
      outline.mesh.geometry.dispose();
      (outline.mesh.material as MeshBasicMaterial).dispose();
      this.outlines.delete(slot);
    });
    this.queries.held.subscribe('qualify', (entity) => {
      held.add(entity);
      const state = tokens.get(entity);
      if (!state) return;
      carried++;
      // Picked up again just after letting go: the pinch flickered (Quest drops a held pinch for a
      // moment, 16 Nov 2026), so that was no tap; the hold carries on (17 Nov 2026: a held card
      // turned over about every quarter second).
      if (state.pendingRelease !== undefined) {
        clearTimeout(state.pendingRelease);
        delete state.pendingRelease;
        if (entity.object3D) state.raised = raise(entity.object3D);
        return;
      }
      state.grabbedAt = now();
      entity.object3D?.getWorldPosition(state.grabbedFrom);
      state.holder = holdingHand({ left: this.pressing('left'), right: this.pressing('right') });
      state.turned = false;
      state.carriedAt = null;
      if (entity.object3D) state.raised = raise(entity.object3D);
      emitGesture({ kind: 'grab', target: targetOf(entity) });
      state.handler.onGrab?.();
    });
    this.queries.held.subscribe('disqualify', (entity) => {
      held.delete(entity);
      const state = tokens.get(entity);
      const obj = entity.object3D;
      if (!state) return;
      carried = Math.max(0, carried - 1);
      // Where it was last carried (kept out of panels): the hand often sinks into the surface as it
      // lets go, and the drop is decided where the user saw it, where the outline was worked out.
      const lastCarried = state.carriedAt;
      state.carriedAt = null;
      for (const [o, order] of state.raised) o.renderOrder = order;
      state.raised = [];
      if (!obj) return;
      const at = lastCarried ? lastCarried.clone() : obj.getWorldPosition(new Vector3());
      const heldMs = Math.round(now() - state.grabbedAt);
      // It acts once it is clearly let go: picked up again within TAP_SETTLE_MS, the pinch only
      // flickered, and the hold carries on (it stays where it was meanwhile).
      if (releaseSettle === 0) {
        this.letGo(entity, state, at, heldMs);
        return;
      }
      state.pendingRelease = setTimeout(() => {
        delete state.pendingRelease;
        this.letGo(entity, state, at, heldMs);
      }, releaseSettle);
    });
  }

  /** Let go (after TAP_SETTLE_MS): a tap does its action and settles back; else it is dropped where it was, into a container that takes it. */
  private letGo(entity: Entity, state: TokenState, at: Vector3, heldMs: number): void {
    const obj = entity.object3D;
    if (!obj) return;
    tokenWorld.copy(at);
    const moved = tokenWorld.distanceTo(state.grabbedFrom) >= TAP_MOVE;
    if (state.handler.onTap && !state.turned && isTap(heldMs, tokenWorld.distanceTo(state.grabbedFrom))) {
      emitGesture({ kind: 'tap', target: targetOf(entity), heldMs });
      state.handler.onTap();
      return;
    }
    // Near: let go at a container. Far: let go where the user sees it over one. Never into itself.
    this.camera.getWorldPosition(this.eyePos);
    const others = [...this.queries.slots.entities].filter((s) => s.object3D && !within(s.object3D, obj));
    // The innermost container under it decides: if it won't take it, it doesn't fall through to an outer one.
    const over = slotAt(tokenWorld, others, this.eyePos) ?? slotAlongEyeRay(this.eyePos, tokenWorld, others);
    const slot = over && this.welcomes(over, entity) ? over : null;
    // Its own container: it goes back (nothing to move).
    const home = slot?.object3D && state.homeParent && within(state.homeParent, slot.object3D) && !this.innerSlotBetween(state.homeParent, slot.object3D);
    let into: { surfaceId: string; componentId: string } | null = null;
    if (slot && !home) {
      const target = { surfaceId: slot.getValue(FreesailSlot, 'surfaceId') ?? '', key: slot.getValue(FreesailSlot, 'key') ?? '' };
      if (state.handler.onDrop(target)) into = { surfaceId: target.surfaceId, componentId: targetOf(slot)?.componentId ?? target.key };
      else state.handler.onRefused?.();
    } else if (!slot && over) {
      // Over a container that will not take it (a ball at a square hole): it won't go in.
      state.handler.onRefused?.();
    }
    emitGesture({ kind: 'drop', target: targetOf(entity), heldMs, dropped: { into, moved } });
  }

  /**
   * A grab whose end never came (a hand lost mid-pinch: 17 Nov 2026, cards
   * stayed on the user's hand): let go once the hand holding it (either, if
   * not known) has not pinched or squeezed for longer than a flicker.
   * Returns true when it let go.
   */
  private letGoIfStuck(entity: Entity, state: TokenState): boolean {
    const pressing = state.holder ? this.pressing(state.holder) : this.pressing('left') || this.pressing('right');
    if (pressing) {
      delete state.upSince;
      return false;
    }
    state.upSince ??= now();
    if (now() - state.upSince < STUCK_GRAB_MS) return false;
    delete state.upSince;
    try {
      this.world.getSystem(GrabSystem)?.forceRelease(entity);
    } catch { /* no grab system (tests) */ }
    return true;
  }

  /** Whether a hand (or controller) is pinching or squeezing. */
  private pressing(hand: 'left' | 'right'): boolean {
    const pad = this.input?.xr?.gamepads[hand];
    return !!pad && (pad.getSelecting() || pad.getButtonPressed('xr-standard-squeeze'));
  }

  private readonly headPos = new Vector3();
  /** Where the tracked hands pinch this frame (world). */
  private hands: Vector3[] = [];
  private readonly eyePos = new Vector3();
  private readonly outlines = new Map<Entity, Outline>();

  /** Show where the carried token could go (faint) and would go now (bright); hide them otherwise. */
  private showOutlines(): void {
    let held: Entity | undefined;
    for (const e of this.queries.held.entities) { held = e; break; }
    const obj = held?.object3D;
    let target: Entity | null = null;
    const welcoming = new Set<Entity>();
    if (held && obj) {
      for (const s of this.queries.slots.entities) if (s.object3D && !within(s.object3D, obj) && this.welcomes(s, held)) welcoming.add(s);
      obj.getWorldPosition(tokenWorld);
      this.camera.getWorldPosition(this.eyePos);
      const others = [...this.queries.slots.entities].filter((s) => s.object3D && !within(s.object3D, obj));
      const over = slotAt(tokenWorld, others, this.eyePos) ?? slotAlongEyeRay(this.eyePos, tokenWorld, others);
      target = over && welcoming.has(over) ? over : null;
    }
    for (const slot of this.queries.slots.entities) {
      const show = welcoming.has(slot);
      let outline = this.outlines.get(slot);
      if (!show) {
        if (outline) outline.mesh.visible = false;
        continue;
      }
      const width = slot.getValue(FreesailSlot, 'width') ?? 0;
      const height = slot.getValue(FreesailSlot, 'height') ?? 0;
      if (!outline) {
        const mesh = new Mesh(frameGeometry(width, height), new MeshBasicMaterial({ color: OUTLINE.color, transparent: true, opacity: OUTLINE.faint, depthWrite: false }));
        mesh.name = DROP_OUTLINE_NAME;
        mesh.position.z = 0.004;
        mesh.renderOrder = 10;
        slot.object3D!.add(mesh);
        outline = { mesh, width, height };
        this.outlines.set(slot, outline);
      } else if (Math.abs(outline.width - width) > 1e-3 || Math.abs(outline.height - height) > 1e-3) {
        outline.mesh.geometry.dispose();
        outline.mesh.geometry = frameGeometry(width, height);
        outline.width = width;
        outline.height = height;
      }
      outline.mesh.visible = true;
      (outline.mesh.material as MeshBasicMaterial).opacity = slot === target ? OUTLINE.bright : OUTLINE.faint;
    }
  }

  /**
   * A carried token stops against the face of every panel it meets (containers,
   * and flat tokens such as cards), on the side it came from, instead of
   * passing through and vanishing behind it.
   */
  private keepOutOfPanels(token: Entity, obj: Object3D, state: TokenState): void {
    obj.updateWorldMatrix(true, false);
    obj.getWorldPosition(wanted);
    if (!state.carriedAt) {
      state.carriedAt = wanted.clone();
      return;
    }
    let moved = false;
    const visit = (panel: Entity, width: number, height: number) => {
      const pobj = panel.object3D;
      if (!pobj || width <= 0 || height <= 0 || within(pobj, obj) || !shown(pobj)) return;
      pobj.updateWorldMatrix(true, false);
      const scale = pobj.getWorldScale(slotPos).x;
      if (scale <= 1e-6) return;
      panelNormal.set(0, 0, 1).transformDirection(pobj.matrixWorld);
      wantedLocal.copy(wanted);
      pobj.worldToLocal(wantedLocal);
      lastLocal.copy(state.carriedAt!);
      pobj.worldToLocal(lastLocal);
      const out = keepOutOfPanel(wantedLocal, sideOfPanel(lastLocal), { width, height }, reachAlong(token, obj, panelNormal) / scale);
      if (out.z === wantedLocal.z) return;
      wantedLocal.z = out.z;
      wanted.copy(pobj.localToWorld(wantedLocal));
      moved = true;
    };
    for (const slot of this.queries.slots.entities) visit(slot, slot.getValue(FreesailSlot, 'width') ?? 0, slot.getValue(FreesailSlot, 'height') ?? 0);
    for (const other of this.queries.tokens.entities) {
      if (other !== token) visit(other, other.getValue(FreesailToken, 'width') ?? 0, other.getValue(FreesailToken, 'height') ?? 0);
    }
    if (moved && obj.parent) {
      wantedLocal.copy(wanted);
      obj.parent.worldToLocal(wantedLocal);
      obj.position.copy(wantedLocal);
      obj.updateWorldMatrix(false, true);
    }
    state.carriedAt.copy(wanted);
  }

  /** Whether a container lies between `obj` and `ancestor` (then `ancestor` is not its own container). */
  private innerSlotBetween(obj: Object3D, ancestor: Object3D): boolean {
    for (let o: Object3D | null = obj; o && o !== ancestor; o = o.parent) {
      for (const s of this.queries.slots.entities) if (s.object3D === o) return true;
    }
    return false;
  }

  /** Whether `slot` would take `token`: its component types first (cheap), then the host's full check. */
  private welcomes(slot: Entity, token: Entity): boolean {
    if (!listed(slot.getValue(FreesailSlot, 'accepts') ?? '').includes(token.getValue(FreesailToken, 'type') ?? '')) return false;
    const handler = tokens.get(token)?.handler;
    return handler?.canDrop?.({ surfaceId: slot.getValue(FreesailSlot, 'surfaceId') ?? '', key: slot.getValue(FreesailSlot, 'key') ?? '' }) ?? true;
  }

  override update(delta: number): void {
    const dt = Math.min(delta, 0.1);
    this.player.head.getWorldPosition(this.headPos);
    // Where the hands are (their pinch points), for choosing near or far grab.
    const pinching = pinchingHands(this.world);
    pinching.watch();
    this.hands = (['left', 'right'] as const).map((h) => pinching.position(h)).filter((p): p is NonNullable<typeof p> => p !== null).map((p) => new Vector3(p.x, p.y, p.z));
    this.showOutlines();
    for (const entity of this.queries.tokens.entities) {
      const obj = entity.object3D;
      const state = tokens.get(entity);
      if (!obj || !state) continue;
      if (isHeld(entity)) {
        if (this.letGoIfStuck(entity, state)) continue;
        // Brought up to read: turn to face the user (by where the hand holds it, never wrist roll).
        if (state.handler.facesUserWhenHeld) faceTowards(obj, this.headPos, dt);
        this.keepOutOfPanels(entity, obj, state);
        continue;
      }

      // Just let go: it stays where it is until the let-go acts (or it is picked up again).
      if (state.pendingRelease !== undefined) continue;
      // Near or far grab by how near a hand is (never while held): with a hand close, it is grabbed
      // by hand and a ray can't pass it to something behind.
      obj.getWorldPosition(tokenWorld);
      const handDistance = this.hands.length > 0 ? Math.min(...this.hands.map((h) => tokenWorld.distanceTo(h))) : null;
      if (state.handler.grabbable?.() === false) setGrabMode(entity, null);
      else setGrabMode(entity, nextGrabModeByHand(grabMode(entity), handDistance, tokenWorld.distanceTo(this.headPos)));

      // Back to where its container lays it out.
      const parent = state.homeParent;
      if (!parent) continue;
      if (obj.parent !== parent) parent.attach(obj); // keep world pose, then settle
      const gap = obj.position.distanceTo(state.home);
      if (gap > 1e-4) obj.position.lerp(state.home, settleStep(gap, dt) / gap);
      if (obj.quaternion.angleTo(identity) > 1e-3) obj.quaternion.slerp(identity, 1 - Math.exp(-10 * dt));
      // Carried between surfaces of different view scales (a near table, a far wall), the token
      // keeps its world size when reparented; let it settle to its new surface's scale.
      if (Math.abs(obj.scale.x - 1) > 1e-3) obj.scale.setScalar(settleScale(obj.scale.x, dt));
    }
  }
}
