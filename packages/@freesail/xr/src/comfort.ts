// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR: size by meaning, scaled by distance
 *
 * Catalogs never hard-code how big things are in the room. They lay content
 * out as it should look from the reference distance (1 m) and give text and
 * media semantic roles (the A2UI standard catalog's variants: `h1` to
 * `caption`, `icon` to `header`). This module gives each role an angular
 * size in dmm (distance-independent millimetres: 1 dmm is 1 mm seen from
 * 1 m, a milliradian), and works out how much a renderer scales a surface for
 * where it actually is: a near table, a far wall, a slanted view.
 *
 * Meta's hands UI guidance: "maintain its angular size rather than its
 * physical size". The agent never sees any of this (comfort is silent).
 */

import { clamp, dot, normalize, sub, type Vec3 } from './math.js';

/** Components are laid out as seen from this distance, metres: 1 metre of layout is 1000 dmm. */
export const REFERENCE_DISTANCE = 1;

/** Semantic text roles (the A2UI standard catalog's Text variants). */
export const TEXT_ROLES = ['h1', 'h2', 'h3', 'h4', 'h5', 'body', 'caption'] as const;
export type TextRole = (typeof TEXT_ROLES)[number];

/** Semantic media sizes (the A2UI standard catalog's Image variants). */
export const MEDIA_ROLES = ['icon', 'avatar', 'smallFeature', 'mediumFeature', 'largeFeature', 'header'] as const;
export type MediaRole = (typeof MEDIA_ROLES)[number];

/**
 * Font size per text role, dmm, for a typical headset (the renderer scales
 * whole surfaces by the device's sizeScale). From the Material type scale in
 * dp, converted at Android XR's 0.868 dp per dmm.
 */
const TEXT_DMM: Record<TextRole, number> = {
  h1: 41,
  h2: 37,
  h3: 32,
  h4: 28,
  h5: 25,
  body: 18,
  caption: 14,
};

/** Largest side of a media element per role, dmm (about 2.3 degrees for an icon to 34 for a header). */
const MEDIA_DMM: Record<MediaRole, number> = {
  icon: 40,
  avatar: 70,
  smallFeature: 150,
  mediumFeature: 300,
  largeFeature: 480,
  header: 600,
};

/** Smallest comfortable interactive target, dmm: 2.5 degrees (Meta: 2.5 to 3 for touch and ray). */
export const MIN_HIT_DMM = Math.round(((2.5 * Math.PI) / 180) * 1000);

/**
 * Smallest area a hand can hit something by, dmm: 5 degrees, twice Meta's
 * smallest target, as hand tracking wavers (Meta: make colliders bigger than
 * what is drawn). A small part (a marble, a lever's knob) gets an invisible
 * hit area this size; what is drawn keeps its own size.
 */
export const HIT_AREA_DMM = Math.round(((5 * Math.PI) / 180) * 1000);

/** Font size for a text role, dmm (millimetres of layout at the reference distance). */
export function textSize(role: TextRole): number {
  return TEXT_DMM[role];
}

/** Largest side for a media role, dmm. Never smaller than a comfortable hit target. */
export function mediaSize(role: MediaRole): number {
  return Math.max(MEDIA_DMM[role], MIN_HIT_DMM);
}

export function isTextRole(value: unknown): value is TextRole {
  return typeof value === 'string' && (TEXT_ROLES as readonly string[]).includes(value);
}

export function isMediaRole(value: unknown): value is MediaRole {
  return typeof value === 'string' && (MEDIA_ROLES as readonly string[]).includes(value);
}

/** View scale limits: content never shrinks or grows past these. */
export const VIEW_SCALE_MIN = 0.45;
export const VIEW_SCALE_MAX = 3;

export interface ViewScaleInput {
  /** From the eyes to the content, metres. */
  distance: number;
  /** Angle between the line of sight and the content's normal, radians (0 = face on). */
  obliquity?: number;
  /** The content's width at the reference distance, metres. */
  contentWidth?: number;
  /** Room on the target (e.g. the wall's width), metres. */
  maxWidth?: number;
  /**
   * Room up and down on the target, metres: on a wall, from the line of sight
   * over a table in front of it to near its top, so no part of it is hidden
   * behind the table. Drawn smaller to fit, to no less than MIN_ANGLE_SHRINK.
   */
  maxHeight?: number;
  /** The device's size multiplier (DeviceProfile.sizeScale). Default 1. */
  sizeScale?: number;
  /** The content's height at the reference distance, metres (with contentWidth, to keep the whole surface within MAX_SURFACE_ANGLE). */
  contentHeight?: number;
}

/**
 * The most a whole surface may take up as seen, degrees across and up and
 * down: about what is taken in without turning the head. Content made bigger
 * than that is drawn smaller, to no less than MIN_ANGLE_SHRINK of its usual
 * size (text stays readable); still too big there, it stays that size.
 */
export const MAX_SURFACE_ANGLE = { width: 40, height: 36 };
/** The least a too-big surface is shrunk to, as a share of its usual size. */
export const MIN_ANGLE_SHRINK = 0.6;

/**
 * The least a surface is shrunk to fit its target (a wall's width), as a
 * fraction of its usual size: the same floor as for a too-big surface (15 Nov
 * 2026: at 0.85, surfaces were refused by the narrow wall segments a real room
 * is read as).
 */
export const MIN_FIT_SHRINK = MIN_ANGLE_SHRINK;

/**
 * Beyond this distance a surface no longer keeps its angular size: its real
 * size grows only half as fast as the distance, so far things look somewhat
 * smaller (Android XR's rule: constant between 0.75 and 1.75 m, then 0.5 m
 * per m). 15 Nov 2026: surfaces on a wall 2.7 m off were too large.
 */
export const FAR_FROM = 1.75;
export const FAR_GROWTH = 0.5;

/** The distance a surface is sized as if seen from: its own up to FAR_FROM, then growing at FAR_GROWTH. */
export function sizingDistance(distance: number): number {
  return distance <= FAR_FROM ? distance : FAR_FROM + (distance - FAR_FROM) * FAR_GROWTH;
}

/** A surface's usual scale where it is, before any shrinking: its angular size kept (see sizingDistance), a little more seen at a slant. */
export function usualScale({ distance, obliquity = 0, sizeScale = 1 }: Pick<ViewScaleInput, 'distance' | 'obliquity' | 'sizeScale'>): number {
  // Foreshortening: compensate part of it (full compensation looks distorted face on).
  return ((sizingDistance(distance) / REFERENCE_DISTANCE) * sizeScale) / Math.sqrt(Math.max(Math.cos(obliquity), 0.6));
}

/** The least a surface is drawn where it is, shrunk for whatever reason: MIN_ANGLE_SHRINK of its usual scale, and never below VIEW_SCALE_MIN. */
export function leastScale(input: Pick<ViewScaleInput, 'distance' | 'obliquity' | 'sizeScale'>): number {
  return Math.min(VIEW_SCALE_MAX, Math.max(VIEW_SCALE_MIN, usualScale(input) * MIN_ANGLE_SHRINK));
}

/**
 * How much to scale content laid out for the reference distance so it keeps
 * its angular size where it is. Seen at a slant it grows a little more (text
 * turned away reads worse); it fits its target, but never by shrinking past
 * `leastScale` (readability wins).
 */
export function viewScale({ distance, obliquity = 0, contentWidth, contentHeight, maxWidth, maxHeight, sizeScale = 1 }: ViewScaleInput): number {
  const usual = usualScale({ distance, obliquity, sizeScale });
  // Every shrink below (too big to take in, too wide or tall for its target) stops at the same
  // floor, a share of its usual size: never one shrink on top of another (20 Nov 2026: the journal
  // on a far wall went to under half its size).
  const least = leastScale({ distance, obliquity, sizeScale });
  // Never bigger, as seen, than can be taken in without turning the head.
  const fits = (content: number | undefined, deg: number) => (content && content > 0 ? (2 * distance * Math.tan((deg * Math.PI) / 360)) / content : Infinity);
  const most = Math.min(fits(contentWidth, MAX_SURFACE_ANGLE.width), fits(contentHeight, MAX_SURFACE_ANGLE.height));
  let s = clamp(Math.max(Math.min(usual, most), least), VIEW_SCALE_MIN, VIEW_SCALE_MAX);
  // Fits its target (a wall's width).
  if (contentWidth && maxWidth && contentWidth * s > maxWidth) s = Math.min(s, Math.max(least, maxWidth / contentWidth));
  // Between a table's line of sight and the wall's top.
  if (contentHeight && maxHeight && maxHeight > 0 && contentHeight * s > maxHeight) s = Math.min(s, Math.max(least, maxHeight / contentHeight));
  return s;
}

/** The angle between the line of sight from `eye` and a surface at `position` facing `normal`, radians. */
export function obliquity(eye: Vec3, position: Vec3, normal: Vec3): number {
  const toEye = normalize(sub(eye, position));
  return Math.acos(clamp(Math.abs(dot(toEye, normalize(normal))), 0, 1));
}

/** Rescale only when the needed scale changed by more than this fraction (no creeping as the user shifts). */
export const RESCALE_THRESHOLD = 0.15;

/** Whether content at `current` scale should move to `next`. */
export function needsRescale(current: number, next: number): boolean {
  return Math.abs(next - current) / current > RESCALE_THRESHOLD;
}

/**
 * How far the user must move (across the floor), metres, before content on
 * walls is resized for the new viewpoint: walking somewhere, not leaning (17
 * Nov 2026: leaning forward to a card on the table, seated, shrank a surface on
 * the wall at 0.5).
 */
export const VIEWPOINT_MOVE = 0.9;
/** How far the head must rise or fall (sitting down, standing up), metres, for the same. */
export const VIEWPOINT_RISE = 0.25;

/**
 * Whether the user now sees things from a new viewpoint: walked away, came
 * closer, sat down or stood up, rather than leaning or shifting in a seat.
 */
export function viewpointMoved(from: Vec3, to: Vec3): boolean {
  return Math.hypot(to.x - from.x, to.z - from.z) > VIEWPOINT_MOVE || Math.abs(to.y - from.y) > VIEWPOINT_RISE;
}

/**
 * The frame rate a renderer asks the headset for, frames a second: steady
 * frames matter as much as fast ones. Quest 3 and 3S offer 72, 90 and 120;
 * IWSDK 1.0's reference apps hold 90 on Quest 3.
 */
export const DEFAULT_FRAME_RATE = 90;

/**
 * The rate to ask for: the wanted one if the headset offers it, else the
 * highest it offers below it, else none (leave the browser's default).
 */
export function pickFrameRate(wanted: number, supported: ArrayLike<number> | undefined): number | null {
  const rates = Array.from(supported ?? []);
  if (rates.includes(wanted)) return wanted;
  const below = rates.filter((r) => r < wanted);
  return below.length ? Math.max(...below) : null;
}
