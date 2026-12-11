// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Shanmugam Sudalaimuthu
/**
 * @fileoverview Which hands are pinching, and where
 *
 * One per world (pinchingHands): the hands' pinches as the XR session tells
 * of them (a hand's pinch, a controller's trigger, gaze and pinch), where
 * each pinches, its pitch, and switching the hands' other pointers off while
 * one surface's affordance holds them (a helm).
 */

import { Vector3, type Object3D, type World } from '@iwsdk/core';
import type { Vec3 } from '@freesail/xr';

type Hand = 'left' | 'right';

/** A hand's pointers in IWSDK (its multi-pointer): switched off while a helm is up. */
interface SubPointers {
  toggleSubPointer?(kind: string, enabled: boolean): boolean;
  getSubPointerState?(kind: string): { registered: boolean } | undefined;
}
const POINTER_KINDS = ['ray', 'touch', 'grab'] as const;

/**
 * How long a pinch that drops still counts as held, ms, where asked (both
 * hands on a helm's rim): a pinch held hard flickers on Quest (measured on
 * the 3S, 16 Nov 2026), and each flicker ended the two-hand hold, so a pull
 * apart started again and the helm rarely broke (17 Nov 2026).
 */
export const PINCH_GRACE_MS = 200;
/** How long a hand's own pinch button may be up, with no selectend, before its pinch is taken as ended, ms (longer than a flicker). */
export const STUCK_PINCH_MS = 300;
/** How long a hand's last pinch point stands in while its fingertips can't be seen, ms (hands meeting hide each other's fingers). */
export const TIPS_HOLD_MS = 500;

/**
 * Which hands are pinching now (the XR session's select, the same for a hand
 * pinch, a controller's trigger and the Glasses' gaze and pinch), and where
 * each pinching hand pinches: between its thumb tip and index fingertip (the
 * tracked joints); for a controller where its ray starts, and for gaze and
 * pinch its grip (where the ray starts from the eyes).
 */
export class PinchingHands {
  private session: XRSession | null = null;
  private readonly down: Record<Hand, boolean> = { left: false, right: false };
  private readonly at = new Vector3();
  private readonly forward = new Vector3();
  /** Helms up now (see suspendPointers), and which of the hands' pointers were on before. */
  private suspended = 0;
  private readonly wasOn = new Map<string, boolean>();
  /**
   * Where and when each hand's latest pinch began (performance.now(), ms).
   * Where is read at the next frame (the joints are read in a frame).
   */
  private readonly starts: Partial<Record<Hand, { at: Vec3 | null; t: number }>> = {};
  private readonly onStart = (e: XRInputSourceEvent) => {
    this.set(e.inputSource.handedness, true);
    const hand = e.inputSource.handedness;
    if (hand === 'left' || hand === 'right') this.starts[hand] = { at: null, t: performance.now() };
  };
  private readonly onEnd = (e: XRInputSourceEvent) => {
    this.set(e.inputSource.handedness, false);
    const hand = e.inputSource.handedness;
    if (hand === 'left' || hand === 'right') this.upAt[hand] = performance.now();
  };
  /** When each hand's latest pinch ended (performance.now(), ms). */
  private readonly upAt: Record<Hand, number> = { left: -Infinity, right: -Infinity };
  /** Each tracked hand's last pinch point read from its joints, and when. */
  private readonly lastTips: Partial<Record<Hand, { at: Vec3; t: number }>> = {};

  constructor(private readonly world: World) {}

  private set(hand: XRHandedness, down: boolean): void {
    if (hand === 'left' || hand === 'right') this.down[hand] = down;
  }

  /** Follow the world's session (a new one after leaving and coming back). Called every frame, so no pinch is missed. */
  watch(): void {
    const session = this.world.session ?? null;
    if (session === this.session) return;
    this.session?.removeEventListener('selectstart', this.onStart);
    this.session?.removeEventListener('selectend', this.onEnd);
    this.session?.removeEventListener('inputsourceschange', this.onSources);
    this.session = session;
    this.down.left = this.down.right = false;
    session?.addEventListener('selectstart', this.onStart);
    session?.addEventListener('selectend', this.onEnd);
    session?.addEventListener('inputsourceschange', this.onSources);
  }

  /** A hand that went (its tracking lost mid-pinch) stops pinching: no selectend comes for it. */
  private readonly onSources = (e: XRInputSourcesChangeEvent) => {
    for (const source of e.removed) {
      const hand = source.handedness;
      if ((hand === 'left' || hand === 'right') && this.down[hand]) {
        this.down[hand] = false;
        this.upAt[hand] = performance.now();
      }
    }
  };
  /** Since when each pinching hand's own pinch button has been up (no selectend yet), ms. */
  private readonly upSince: Partial<Record<Hand, number>> = {};

  /**
   * A pinch whose end never came (17 Nov 2026: a hand lost while two hands
   * held a helm stayed "pinching", and the helm stayed up, holding its
   * surface): ended once the hand's own pinch button has been up longer than
   * a flicker, or the hand has gone.
   */
  private settle(hand: Hand): void {
    if (!this.down[hand]) {
      delete this.upSince[hand];
      return;
    }
    const source = this.session ? Array.from(this.session.inputSources).find((s) => s.handedness === hand) : undefined;
    const now = performance.now();
    const button = source?.gamepad?.buttons[0];
    const up = !source || (button !== undefined && !button.pressed);
    if (!up) {
      delete this.upSince[hand];
      return;
    }
    this.upSince[hand] ??= now;
    if (!source || now - this.upSince[hand]! > STUCK_PINCH_MS) {
      this.down[hand] = false;
      this.upAt[hand] = now;
      delete this.upSince[hand];
    }
  }

  /** Whether a hand pinches now; with `graceMs`, a pinch that ended less than that ago still counts (a flicker). */
  /** When the hand's latest pinch began (performance.now ms), or undefined if it hasn't pinched. */
  startedAt(hand: Hand): number | undefined {
    return this.starts[hand]?.t;
  }

  pinching(hand: Hand, graceMs = 0): boolean {
    this.watch();
    this.settle(hand);
    return this.down[hand] || (graceMs > 0 && performance.now() - this.upAt[hand] < graceMs);
  }

  /**
   * A hand whose pinch began in the last `withinMs` where `test` says (a
   * pinch made right at something, by hand), and is still on; each pinch is
   * given once (`taken` remembers which were). Null when none.
   */
  pinchedAt(test: (at: Vec3) => boolean, taken: Record<Hand, number>, withinMs = 400): Hand | null {
    this.watch();
    const now = performance.now();
    for (const hand of ['right', 'left'] as const) {
      const start = this.starts[hand];
      if (!start || !this.down[hand] || start.t <= taken[hand] || now - start.t > withinMs) continue;
      start.at ??= this.position(hand);
      if (!start.at || !test(start.at)) continue;
      taken[hand] = start.t;
      return hand;
    }
    return null;
  }

  /** The hand pinching now that is nearest `near` (world), or null when none is. */
  pick(near: Vec3): Hand | null {
    this.watch();
    let best: { hand: Hand; d: number } | null = null;
    for (const hand of ['left', 'right'] as const) {
      if (!this.down[hand]) continue;
      const at = this.position(hand);
      const d = at ? Math.hypot(at.x - near.x, at.y - near.y, at.z - near.z) : Infinity;
      if (!best || d < best.d) best = { hand, d };
    }
    return best?.hand ?? null;
  }

  /** The hand whose ray (or near grab) is on `object` or something in it, if any. */
  aimedAt(object: Object3D): Hand | null {
    const pointers = (this.world.input as unknown as { multiPointers?: Record<string, { ray?: { pointer: { getIntersection(): { object: Object3D } | undefined } }; grab?: { pointer: { getIntersection(): { object: Object3D } | undefined } } }> } | undefined)?.multiPointers;
    for (const hand of ['right', 'left'] as const) {
      const mp = pointers?.[hand];
      for (const hit of [mp?.ray?.pointer.getIntersection(), mp?.grab?.pointer.getIntersection()]) {
        for (let o: Object3D | null | undefined = hit?.object; o; o = o.parent) if (o === object) return hand;
      }
    }
    return null;
  }

  /**
   * How far a hand points above level, radians (its grip's forward, out of
   * the fist: tipping the fingers up raises it), or null when it isn't tracked.
   */
  pitch(hand: Hand): number | null {
    const player = this.world.player as unknown as { gripSpaces?: Record<string, Object3D> } | undefined;
    const grip = player?.gripSpaces?.[hand];
    if (!grip) return null;
    grip.updateWorldMatrix(true, false);
    this.forward.set(0, 0, -1).transformDirection(grip.matrixWorld);
    return Math.asin(Math.max(-1, Math.min(1, this.forward.y)));
  }

  /**
   * While a helm is up (held, or lingering to be taken again), only its
   * surface reacts: the hands' rays, touch and near grab are off, so nothing
   * else is hovered, pressed or grabbed meanwhile (and the ray isn't drawn).
   * Counted, so two surfaces' helms don't undo each other; what was on
   * before comes back as it was.
   */
  /** Whether a helm is up now (its surface alone reacts). */
  get helmUp(): boolean {
    return this.suspended > 0;
  }

  suspendPointers(suspend: boolean): void {
    this.suspended = Math.max(0, this.suspended + (suspend ? 1 : -1));
    const pointers = (this.world.input as unknown as { multiPointers?: Record<Hand, SubPointers> } | undefined)?.multiPointers;
    for (const hand of ['left', 'right'] as const) {
      const mp = pointers?.[hand];
      if (!mp?.toggleSubPointer) continue;
      for (const kind of POINTER_KINDS) {
        const key = `${hand}:${kind}`;
        if (this.suspended > 0 && !this.wasOn.has(key)) {
          const on = mp.getSubPointerState?.(kind)?.registered ?? false;
          this.wasOn.set(key, on);
          if (on) mp.toggleSubPointer(kind, false);
        } else if (this.suspended === 0 && this.wasOn.has(key)) {
          if (this.wasOn.get(key)) mp.toggleSubPointer(kind, true);
          this.wasOn.delete(key);
        }
      }
    }
  }

  /**
   * Where a hand pinches (world): between its thumb tip and index fingertip,
   * read from the tracked joints in this frame; for a controller, or a hand
   * whose joints can't be read now, where its ray starts (its grip, for gaze
   * and pinch). Null when it isn't tracked.
   */
  position(hand: Hand, holdTips = false): Vec3 | null {
    const source = this.session ? Array.from(this.session.inputSources).find((s) => s.handedness === hand) : undefined;
    const tips = source?.hand ? this.pinchPoint(source) : null;
    if (tips) {
      this.lastTips[hand] = { at: tips, t: performance.now() };
      return tips;
    }
    // `holdTips`: a tracked hand whose fingertips are hidden for a moment stays where they last were
    // (not its ray's start, a jump of several centimetres).
    const last = this.lastTips[hand];
    if (holdTips && source?.hand && last && performance.now() - last.t < TIPS_HOLD_MS) return last.at;
    const player = this.world.player as unknown as { raySpaces?: Record<string, Object3D>; gripSpaces?: Record<string, Object3D> } | undefined;
    // Gaze and pinch: the ray comes from the eyes; the hand is its grip.
    const space = source?.targetRayMode === 'transient-pointer' ? player?.gripSpaces?.[hand] : player?.raySpaces?.[hand] ?? player?.gripSpaces?.[hand];
    if (!space) return null;
    space.updateWorldMatrix(true, false);
    this.at.setFromMatrixPosition(space.matrixWorld);
    return { x: this.at.x, y: this.at.y, z: this.at.z };
  }

  /** A tracked hand's index fingertip (world), or null when it isn't a tracked hand or can't be read now. */
  fingertip(hand: Hand): Vec3 | null {
    const source = this.session ? Array.from(this.session.inputSources).find((s) => s.handedness === hand) : undefined;
    return source?.hand ? this.joint(source, 'index-finger-tip') : null;
  }

  /** One joint of a tracked hand (world), or null. */
  private joint(source: XRInputSource, name: XRHandJoint): Vec3 | null {
    const xr = (this.world.renderer as unknown as { xr?: { getFrame?(): XRFrame | null; getReferenceSpace?(): XRReferenceSpace | null } }).xr;
    const frame = xr?.getFrame?.();
    const space = xr?.getReferenceSpace?.();
    const joint = source.hand?.get(name);
    if (!frame || !space || !joint || !frame.getJointPose) return null;
    const pose = frame.getJointPose(joint, space);
    if (!pose) return null;
    const p = pose.transform.position;
    this.at.set(p.x, p.y, p.z);
    const rig = this.world.player as unknown as Object3D | undefined;
    if (rig?.matrixWorld) {
      rig.updateWorldMatrix(true, false);
      this.at.applyMatrix4(rig.matrixWorld);
    }
    return { x: this.at.x, y: this.at.y, z: this.at.z };
  }

  /** Between the thumb tip and the index fingertip of a tracked hand (world), or null when the joints can't be read now. */
  /**
   * Where a tracked hand pinches (between thumb and index tips, in the
   * player's space), or where it last did within TIPS_HOLD_MS while the tips
   * are hidden; null for a controller or a hand gone longer.
   */
  tips(hand: Hand): Vec3 | null {
    const source = this.session ? Array.from(this.session.inputSources).find((s) => s.handedness === hand) : undefined;
    if (!source?.hand) return null;
    const tips = this.pinchPoint(source);
    if (tips) {
      const at = { x: tips.x, y: tips.y, z: tips.z };
      this.lastTips[hand] = { at, t: performance.now() };
      return at;
    }
    const last = this.lastTips[hand];
    return last && performance.now() - last.t < TIPS_HOLD_MS ? last.at : null;
  }

  private pinchPoint(source: XRInputSource): Vec3 | null {
    const xr = (this.world.renderer as unknown as { xr?: { getFrame?(): XRFrame | null; getReferenceSpace?(): XRReferenceSpace | null } }).xr;
    const frame = xr?.getFrame?.();
    const space = xr?.getReferenceSpace?.();
    const hand = source.hand;
    if (!frame || !space || !hand || !frame.getJointPose) return null;
    const thumb = hand.get('thumb-tip');
    const index = hand.get('index-finger-tip');
    const a = thumb ? frame.getJointPose(thumb, space) : undefined;
    const b = index ? frame.getJointPose(index, space) : undefined;
    if (!a || !b) return null;
    const p = a.transform.position;
    const q = b.transform.position;
    this.at.set((p.x + q.x) / 2, (p.y + q.y) / 2, (p.z + q.z) / 2);
    // From the tracking space to the world: through the player's rig (where the user is placed).
    const rig = this.world.player as unknown as Object3D | undefined;
    if (rig?.matrixWorld) {
      rig.updateWorldMatrix(true, false);
      this.at.applyMatrix4(rig.matrixWorld);
    }
    return { x: this.at.x, y: this.at.y, z: this.at.z };
  }
}

const perWorld = new WeakMap<World, PinchingHands>();

/** The world's pinching hands (one tracker for all of its surfaces). */
export function pinchingHands(world: World): PinchingHands {
  let hands = perWorld.get(world);
  if (!hands) {
    hands = new PinchingHands(world);
    perWorld.set(world, hands);
  }
  return hands;
}
