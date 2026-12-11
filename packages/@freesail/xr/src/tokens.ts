// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Picking things up: the rules, for every renderer
 *
 * A token is something the user can pick up and move (a card, or a piece: a
 * ball, a block) into a container that takes it (move.ts). The hand movement
 * is handled entirely on the headset: grab, carry, release. Nothing of it
 * reaches the agent but the move itself, never a pose.
 *
 * These are the platform-neutral rules: when a grab is near or far, what
 * counts as a tap, when a release is over a container, how a token settles. A
 * renderer applies them to its own scene graph and input.
 */

import { atOpening } from './solids.js';

/**
 * How far in front of a container a token may be let go and count as put
 * there by hand, metres: about a piece's size, i.e. actually at it. Held
 * higher (over a table, say), the drop goes where the user sees it, along the
 * line from the eye: straight down from a raised hand is nearer the user than
 * what they lined it up with.
 */
export const DROP_DEPTH = 0.06;
/**
 * How high above a container whose opening faces up (lying flat, or tilted
 * no more than 45°) a token may be let go and still drop in, metres: held
 * over a bucket, it falls in, as a real marble would (21 Nov 2026: one let go a
 * hand's width over the right bucket went back, the eye's line through it
 * landing beyond the bucket).
 */
export const DROP_ABOVE = 0.25;
/** The least upward tilt of an opening (the cosine of its normal with up) for `DROP_ABOVE` to apply: 45°. */
export const DROP_ABOVE_TILT = Math.SQRT1_2;
/** Extra margin around a slot's rectangle for a drop, metres. */
export const DROP_MARGIN = 0.05;
/** Furthest a far drop can reach along the eye ray, metres. */
export const DROP_RAY_REACH = 6;
/** Settle speed, m/s; tokens move visibly but never jump. */
export const SETTLE_SPEED = 1.2;

/**
 * Near/far switch distances from the head, metres, with hysteresis. Inside
 * reach a token is grabbed by hand; beyond it, by ray or gaze + pinch.
 */
export const NEAR_ENTER = 0.7;
export const NEAR_EXIT = 0.8;

/**
 * Near/far switch distances from the nearest hand, metres, with hysteresis:
 * with a hand this close, things are grabbed by hand, and a ray can't reach
 * past them to something behind (14 Nov 2026: reaching for a red marble, the
 * ray went through it to a green one further off and lifted that).
 */
export const HAND_NEAR_ENTER = 0.25;
export const HAND_NEAR_EXIT = 0.35;

export type GrabMode = 'near' | 'far';

/**
 * Grab by hand within reach, by ray (or gaze) beyond it, with hysteresis so
 * it doesn't flicker at the boundary. Apply while the token is not held.
 */
export function nextGrabMode(current: GrabMode | null, distanceFromHead: number): GrabMode {
  if (current === null) return distanceFromHead < NEAR_ENTER ? 'near' : 'far';
  if (current !== 'near' && distanceFromHead < NEAR_ENTER) return 'near';
  if (current !== 'far' && distanceFromHead > NEAR_EXIT) return 'far';
  return current;
}



/**
 * Whether a point in a slot's local frame (x right, y up, z out of its face)
 * counts as dropped on it: at it, and at its opening, never behind it (see
 * solids.ts). `side` is which side the opening is (`openingSide`): its
 * front by default.
 */
export function inSlot(local: { x: number; y: number; z: number }, slotWidth: number, slotHeight: number, side: 1 | -1 = 1, depth = DROP_DEPTH): boolean {
  return Math.abs(local.x) <= slotWidth / 2 + DROP_MARGIN && Math.abs(local.y) <= slotHeight / 2 + DROP_MARGIN && side * local.z <= depth && atOpening(local, side);
}

/**
 * How far in front of its opening a container takes a drop, by how its
 * opening faces (`openingUp`: the opening's normal's upward part, -1 to 1):
 * one facing up takes anything let go over it, up to `DROP_ABOVE`.
 */
export function dropDepth(openingUp: number): number {
  return openingUp >= DROP_ABOVE_TILT ? DROP_ABOVE : DROP_DEPTH;
}

/**
 * How far a point in a container's frame is outside its rectangle, metres
 * (negative inside: how deep in). The drop margin makes neighbours' drop
 * areas overlap; this says which one the point is really over.
 */
export function outsideOf(local: { x: number; y: number }, width: number, height: number): number {
  return Math.max(Math.abs(local.x) - width / 2, Math.abs(local.y) - height / 2);
}

/** A container a drop is at, for choosing between two that are not one inside the other. */
export interface DropCandidate {
  /** How far the drop is outside it, metres (`outsideOf`, in world metres). */
  outside: number;
  /** Its area, square metres. */
  area: number;
}

/**
 * Of two containers side by side (neither inside the other) that a drop is
 * at, whether `a` is meant over `b`: the one it is over, or nearer to; over
 * both (they overlap), the smaller. Two sockets in a row are the same size,
 * so the one under the piece must win, not whichever was found first.
 */
export function meantOver(a: DropCandidate, b: DropCandidate): boolean {
  if (a.outside < 0 && b.outside < 0) return a.area < b.area;
  return a.outside < b.outside;
}

/**
 * How far a token settling towards its spot moves this frame, metres: at
 * least the settle speed, faster when far, never past the spot.
 */
export function settleStep(gap: number, dt: number): number {
  return Math.min(gap, Math.max(SETTLE_SPEED * dt, gap * (1 - Math.exp(-10 * dt))));
}

/**
 * One frame of a token easing back to its surface's own scale (local scale 1)
 * after moving between surfaces scaled for different distances.
 */
export function settleScale(scale: number, dt: number): number {
  return scale + (1 - scale) * (1 - Math.exp(-6 * dt));
}

/** What a piece can be: its form and size. A Socket is shaped for one of these. */
export const PIECE_VARIANTS = ['ball', 'ballSmall', 'marble', 'block', 'coin', 'peg', 'capsule'] as const;
export type PieceVariant = (typeof PIECE_VARIANTS)[number];

/** A piece's size, metres at the reference distance (its largest extent): a ball fills the hand, a marble is a fingertip. */
export const PIECE_SIZES: Record<PieceVariant, number> = {
  ball: 0.07,
  ballSmall: 0.05,
  marble: 0.03,
  block: 0.06,
  coin: 0.06,
  peg: 0.06,
  capsule: 0.045,
};

export function isPieceVariant(value: unknown): value is PieceVariant {
  return (PIECE_VARIANTS as readonly unknown[]).includes(value);
}

/**
 * How big a piece or a container is, as the agent says it: extra small to
 * extra large, `m` the usual size. The headset turns it into metres (and
 * keeps small things grabbable with a larger invisible hit area).
 */
export const SIZE_STEPS = ['xs', 's', 'm', 'l', 'xl'] as const;
export type SizeStep = (typeof SIZE_STEPS)[number];

/** Each size step as a share of the usual size. */
export const SIZE_SCALES: Record<SizeStep, number> = { xs: 0.6, s: 0.8, m: 1, l: 1.3, xl: 1.6 };

/** A size step from what the agent sent; `m` for anything else. */
export function sizeStep(value: unknown): SizeStep {
  return (SIZE_STEPS as readonly unknown[]).includes(value) ? (value as SizeStep) : 'm';
}

/** A size step as a share of the usual size. */
export function sizeScale(value: unknown): number {
  return SIZE_SCALES[sizeStep(value)];
}

/** A piece's size, metres (its largest extent), at its size step. */
export function pieceSize(variant: PieceVariant, step?: unknown): number {
  return PIECE_SIZES[variant] * sizeScale(step);
}

/** How thick a piece is going through an opening, metres: a capsule and a peg go in end first. */
export function pieceGirth(variant: PieceVariant, step?: unknown): number {
  const size = pieceSize(variant, step);
  return variant === 'capsule' ? size * 0.4 : variant === 'peg' ? size * 0.45 : size;
}

/** The kinds of container a Slot can be. */
export const SLOT_VARIANTS = ['tray', 'bucket', 'bottle'] as const;
export type SlotVariant = (typeof SLOT_VARIANTS)[number];

/**
 * How wide a bucket's and a bottle's mouth is at the usual size, metres: a bucket
 * takes a handful, a bottle's neck a marble with room to spare. Scaled by the
 * Slot's size step.
 */
export const SLOT_OPENINGS: Record<'bucket' | 'bottle', number> = { bucket: 0.138, bottle: 0.036 };
/** Room a piece needs to pass through an opening at the usual size, metres (scaled with the container). */
export const OPENING_CLEARANCE = 0.004;

/** Whether a piece passes the mouth of a bucket or a bottle, at their size steps. */
export function fitsOpening(slot: 'bucket' | 'bottle', slotStep: unknown, piece: PieceVariant, pieceStep: unknown): boolean {
  const scale = sizeScale(slotStep);
  return pieceGirth(piece, pieceStep) + OPENING_CLEARANCE * scale <= SLOT_OPENINGS[slot] * scale;
}

/**
 * What a kind of Slot can physically hold, whatever the agent's `holds`
 * says: a tray takes cards and any piece, a bucket any piece that passes its
 * mouth, and a bottle only a marble or a capsule that passes its neck. Sizes
 * are the Slot's and the piece's size steps (`m` when not given).
 */
export function slotCanHold(variant: SlotVariant, type: string, pieceVariant?: string, sizes: { slot?: unknown; piece?: unknown } = {}): boolean {
  if (variant === 'tray') return type === 'Card' || type === 'Piece';
  if (type !== 'Piece' || !isPieceVariant(pieceVariant)) return false;
  if (variant === 'bottle' && pieceVariant !== 'marble' && pieceVariant !== 'capsule') return false;
  return fitsOpening(variant, sizes.slot, pieceVariant, sizes.piece);
}

/** Whether a piece fits a Socket shaped for `socketVariant` at `socketStep`: that variant, no bigger. */
export function socketCanHold(socketVariant: PieceVariant, socketStep: unknown, pieceVariant: unknown, pieceStep: unknown): boolean {
  return pieceVariant === socketVariant && sizeScale(pieceStep) <= sizeScale(socketStep);
}

/** Longest press that still counts as a tap, ms, and the furthest it may move, metres. */
export const TAP_MS = 350;
export const TAP_MOVE = 0.025;

/** Whether a grab that lasted `ms` and moved the token `moved` metres was a tap. */
export function isTap(ms: number, moved: number): boolean {
  return ms < TAP_MS && moved < TAP_MOVE;
}

/**
 * The hand holding a token, from which hands were pressing (pinching or
 * squeezing) when the grab began: the one pressing, or null when both were
 * (or neither, as with gaze), so the other hand's pinch is not mistaken.
 */
export function holdingHand(pressing: { left: boolean; right: boolean }): 'left' | 'right' | null {
  if (pressing.left === pressing.right) return null;
  return pressing.left ? 'left' : 'right';
}

/**
 * Whether a pinch turns the held token over: it comes from the hand not
 * holding it (Meta: rotate by hand position, never wrist roll; the second
 * hand turns it, as when turning a card over to read its back), and is not
 * aimed at something else Freesail drew (a button, another card).
 */
export function turnsOver(holder: 'left' | 'right' | null, pinchHand: 'left' | 'right', aimedElsewhere: boolean): boolean {
  return holder !== null && pinchHand !== holder && !aimedElsewhere;
}

/**
 * Grab by hand when a hand is near it, by ray (or gaze) when none is, with
 * hysteresis. `handDistance`: from the nearest tracked hand, metres; null
 * when no hand is tracked, and then by the head's distance (`nextGrabMode`).
 */
export function nextGrabModeByHand(current: GrabMode | null, handDistance: number | null, headDistance: number): GrabMode {
  if (handDistance === null) return nextGrabMode(current, headDistance);
  if (current === null) return handDistance < HAND_NEAR_ENTER ? 'near' : 'far';
  if (current !== 'near' && handDistance < HAND_NEAR_ENTER) return 'near';
  if (current !== 'far' && handDistance > HAND_NEAR_EXIT) return 'far';
  return current;
}


/**
 * Whether a pinch at `pinch` (world) is for a piece rather than a grab bar
 * `barDistance` metres from it: a piece to pick up within RAY_OFF_NEAR of the
 * pinch (where the hand's ray is off), and nearer it than the bar is (22 Nov
 * 2026: reaching for a marble, the pinch fell on the cards' grab bar behind
 * it, by ray, and up came their helm; at a hand's reach, 25 cm, a hand over
 * the game could no longer press the cards' bar by ray at all).
 */
export function pinchForPiece(pinch: { x: number; y: number; z: number }, barDistance: number, pieces: ReadonlyArray<{ x: number; y: number; z: number }>): boolean {
  for (const p of pieces) {
    const d = Math.hypot(p.x - pinch.x, p.y - pinch.y, p.z - pinch.z);
    if (d < RAY_OFF_NEAR && d < barDistance) return true;
  }
  return false;
}


/** How near a piece a hand's ray goes off, and how far clear of them all it comes back, metres (22 Nov 2026). */
export const RAY_OFF_NEAR = 0.12;
export const RAY_ON_CLEAR = 0.15;

/**
 * Whether a hand's ray is off for being near a piece to pick up: within
 * RAY_OFF_NEAR of one, until it is past RAY_ON_CLEAR from all of them
 * (`nearest`: the nearest piece's distance from where the hand pinches,
 * metres; null with none). A ray then never runs on past the piece in hand
 * into the room beyond (22 Nov 2026: a hand at a marble, its ray beyond the
 * buckets).
 */
export function rayOffNearPieces(wasOff: boolean, nearest: number | null): boolean {
  if (nearest === null) return false;
  return wasOff ? nearest <= RAY_ON_CLEAR : nearest < RAY_OFF_NEAR;
}
