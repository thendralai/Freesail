// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Words flowing round a picture, as on a magazine page
 *
 * On a card, a small picture (an icon, an avatar, a small feature) followed
 * by a paragraph floats to one side of it, and the paragraph flows round it:
 * its first lines beside the picture, narrower, the rest at full width under
 * it. Floats take turns, left then right. A bigger picture stands alone,
 * centred across the column. The headset decides all of this (rule 1); the
 * agent sends a Column of Text and Image as ever.
 *
 * The renderer measures where its text breaks into lines; these rules say
 * which pictures float, how wide, and where the paragraph is split.
 */

/** A floating picture is no wider than this share of its column (drawn smaller if it would be). */
export const FLOAT_SHARE = 0.45;

/** Room between a floating picture and the words beside it, metres at the reference distance. */
export const FLOAT_GAP = 0.012;

/** Which way a picture floats: the side it is on, the words on the other. */
export type FloatSide = 'left' | 'right';

/** What a child of a column is, for floating: a picture that may float, words, or anything else. */
export type FloatKind = 'picture' | 'text' | 'other';

/** A picture and the paragraph that flows round it (indices among the children). */
export interface FloatPair {
  picture: number;
  text: number;
  side: FloatSide;
}

/** The pictures that float: each one directly followed by words; left, then right, then left. */
export function floatPairs(kinds: readonly FloatKind[]): FloatPair[] {
  const pairs: FloatPair[] = [];
  for (let i = 0; i + 1 < kinds.length; i++) {
    if (kinds[i] !== 'picture' || kinds[i + 1] !== 'text') continue;
    pairs.push({ picture: i, text: i + 1, side: pairs.length % 2 === 0 ? 'left' : 'right' });
    i++;
  }
  return pairs;
}

/** How wide a floating picture is drawn: its own width, or FLOAT_SHARE of the column if less. */
export function floatWidth(pictureWidth: number, columnWidth: number): number {
  return Math.min(pictureWidth, columnWidth * FLOAT_SHARE);
}

/**
 * Where a paragraph laid out beside a picture is split: the character its
 * first line under the picture starts with (every line whose top is above
 * the picture's bottom lies beside it). Null when all of it fits beside.
 * `lineStarts` are where each line starts, as the renderer laid it out.
 */
export function floatSplit(lineStarts: readonly number[], lineHeight: number, pictureHeight: number): number | null {
  if (lineHeight <= 0) return null;
  const beside = Math.max(1, Math.ceil(pictureHeight / lineHeight - 1e-6));
  return beside < lineStarts.length ? lineStarts[beside]! : null;
}
