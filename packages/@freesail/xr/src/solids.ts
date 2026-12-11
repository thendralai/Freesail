// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Carried things do not pass through panels
 *
 * A card, a day on the wall or a tray is a solid panel. Something carried
 * by hand or by ray (a card, a ball) stops against a panel's face rather
 * than passing through it and vanishing behind it, the way a real card
 * stops against a real board. A container (`Slot`, `Socket`) is entered
 * only through its opening, its front: a ball goes onto a tray from above,
 * never from below.
 *
 * Positions here are in the panel's own frame: x right, y up, z out of its
 * face, origin at its centre. A renderer turns its scene into that frame
 * each frame and applies the result.
 */

/** Gap kept between a carried thing and a face it rests against, metres. */
export const SOLID_CONTACT = 0.002;
/** How far behind its face something still counts as at a container's opening, metres (rounding). */
export const OPENING_SLACK = 0.004;

/** A flat solid panel: its size, metres. */
export interface FlatSolid {
  width: number;
  height: number;
}

type Local = { x: number; y: number; z: number };

/** Which side of a panel something is on: 1 in front (or in its plane), -1 behind. */
export function sideOfPanel(local: Local): 1 | -1 {
  return local.z >= 0 ? 1 : -1;
}

/**
 * Where a carried thing goes, given where the hand puts it (`wanted`) and the
 * side of the panel it was on last frame: unchanged unless that would take
 * it into or through the panel's face, in which case it rests against the
 * face on its own side. `extent` is how far the thing reaches towards the
 * panel from its centre (half its depth along the panel's normal).
 */
export function keepOutOfPanel(wanted: Local, side: 1 | -1, panel: FlatSolid, extent: number): Local {
  if (Math.abs(wanted.x) > panel.width / 2 || Math.abs(wanted.y) > panel.height / 2) return wanted;
  const rest = extent + SOLID_CONTACT;
  if (side > 0 && wanted.z < rest) return { ...wanted, z: rest };
  if (side < 0 && wanted.z > -rest) return { ...wanted, z: -rest };
  return wanted;
}

/** A container whose face is tilted less than this from vertical is upright (its normal's height, 0..1). */
export const UPRIGHT_NORMAL_Y = 0.7;

/**
 * Which side of a container is its opening: its front (+Z, 1), except that
 * an upright one (a socket on a wall, a card standing) opens on the side the
 * user sees, whichever way it ended up facing: a socket that turned its back
 * would otherwise take things only from behind. One lying down keeps its top
 * (a tray takes things from above, never from below). `normalY` is the
 * height of its +Z in the world (0 upright, 1 facing up); `eyeZ` is where the
 * eye is in its frame.
 */
export function openingSide(normalY: number, eyeZ: number): 1 | -1 {
  return Math.abs(normalY) < UPRIGHT_NORMAL_Y && eyeZ < 0 ? -1 : 1;
}

/** Whether a point in a container's frame is on the side of its opening (`side`, its front by default), so it can go in. */
export function atOpening(local: Local, side: 1 | -1 = 1): boolean {
  return side * local.z >= -OPENING_SLACK;
}
