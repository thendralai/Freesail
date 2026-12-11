// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { DROP_ABOVE, DROP_DEPTH, dropDepth, pinchForPiece, rayOffNearPieces, HAND_NEAR_ENTER, nextGrabModeByHand, PIECE_SIZES, PIECE_VARIANTS, SIZE_STEPS, SLOT_OPENINGS, holdingHand, inSlot, meantOver, outsideOf, isTap, pieceGirth, pieceSize, settleScale, sizeStep, slotCanHold, socketCanHold, turnsOver } from './tokens.js';

describe('settleScale', () => {
  it('eases a card carried from a near table to a far wall to the wall\'s scale, without jumping', () => {
    // On the wall (scaled 2.4x) a card from the table (1x) starts at 1/2.4 of local scale.
    let scale = 1 / 2.4;
    const first = settleScale(scale, 1 / 72);
    expect(first).toBeGreaterThan(scale);
    expect(first).toBeLessThan(scale + 0.05);
    for (let i = 0; i < 72; i++) scale = settleScale(scale, 1 / 72);
    expect(scale).toBeCloseTo(1, 2);
  });
});

describe('isTap', () => {
  it('a quick pinch or grab without moving is a tap; a carry is not', () => {
    expect(isTap(150, 0.005)).toBe(true);
    expect(isTap(600, 0.005)).toBe(false); // held: picked up to read
    expect(isTap(150, 0.08)).toBe(false); // flicked somewhere
  });
});

describe('dropDepth', () => {
  it('takes a drop from high over an opening facing up, never far in front of an upright one', () => {
    expect(dropDepth(1)).toBe(DROP_ABOVE);
    expect(dropDepth(Math.cos(Math.PI / 4) + 1e-6)).toBe(DROP_ABOVE);
    expect(dropDepth(0.5)).toBe(DROP_DEPTH);
    expect(dropDepth(0)).toBe(DROP_DEPTH);
    expect(dropDepth(-1)).toBe(DROP_DEPTH);
  });
  it('lets a marble held 20 cm over a flat bucket fall in', () => {
    expect(inSlot({ x: 0, y: 0, z: 0.2 }, 0.08, 0.08)).toBe(false);
    expect(inSlot({ x: 0, y: 0, z: 0.2 }, 0.08, 0.08, 1, dropDepth(1))).toBe(true);
    expect(inSlot({ x: 0, y: 0, z: 0.3 }, 0.08, 0.08, 1, dropDepth(1))).toBe(false);
  });
});

describe('inSlot', () => {
  it('counts a token let go at a container as put there, but not one held above it', () => {
    expect(inSlot({ x: 0.05, y: 0, z: 0.03 }, 0.2, 0.2)).toBe(true);
    expect(inSlot({ x: 0, y: 0, z: DROP_DEPTH + 0.01 }, 0.2, 0.2)).toBe(false);
    expect(inSlot({ x: 0, y: 0, z: 0.2 }, 0.2, 0.2)).toBe(false);
  });
});

describe('what a container can physically hold', () => {
  it('a tray takes cards and any piece, a bucket any piece, a bottle only what passes its neck', () => {
    expect(slotCanHold('tray', 'Card')).toBe(true);
    expect(slotCanHold('tray', 'Piece', 'block')).toBe(true);
    expect(slotCanHold('bucket', 'Piece', 'ball')).toBe(true);
    expect(slotCanHold('bucket', 'Card')).toBe(false);
    expect(slotCanHold('bottle', 'Piece', 'marble')).toBe(true);
    expect(slotCanHold('bottle', 'Piece', 'capsule')).toBe(true);
    expect(slotCanHold('bottle', 'Piece', 'ballSmall')).toBe(false);
  });

  it('sizes pieces from a fingertip marble to a ball that fills the hand', () => {
    expect(PIECE_SIZES.marble).toBeLessThan(PIECE_SIZES.ballSmall);
    expect(PIECE_SIZES.ballSmall).toBeLessThan(PIECE_SIZES.ball);
  });
});


describe('turning a held thing over with the other hand', () => {
  it('knows the holding hand only when one hand was pressing', () => {
    expect(holdingHand({ left: true, right: false })).toBe('left');
    expect(holdingHand({ left: false, right: true })).toBe('right');
    expect(holdingHand({ left: true, right: true })).toBeNull();
    expect(holdingHand({ left: false, right: false })).toBeNull(); // gaze and pinch
  });

  it('turns it over on a pinch from the other hand, unless aimed at something else', () => {
    expect(turnsOver('left', 'right', false)).toBe(true);
    expect(turnsOver('left', 'left', false)).toBe(false);
    expect(turnsOver('left', 'right', true)).toBe(false);
    expect(turnsOver(null, 'right', false)).toBe(false);
  });
});

describe('choosing between containers side by side', () => {
  // Two marble sockets in a row, 5.2 cm across, centres 5.2 cm apart: their drop areas overlap.
  const cell = 0.052;
  const at = (x: number, centre: number) => ({ outside: outsideOf({ x: x - centre, y: 0 }, cell, cell), area: cell * cell });

  it('measures how far a point is outside, negative inside', () => {
    expect(outsideOf({ x: 0, y: 0 }, 0.1, 0.1)).toBeCloseTo(-0.05);
    expect(outsideOf({ x: 0.08, y: 0 }, 0.1, 0.1)).toBeCloseTo(0.03);
  });

  it('picks the socket the piece is over, whichever was found first', () => {
    const x = 0.06; // over the right-hand socket
    expect(meantOver(at(x, cell), at(x, 0))).toBe(true);
    expect(meantOver(at(x, 0), at(x, cell))).toBe(false);
  });

  it('in the gap between two, picks the nearer', () => {
    // Sockets at 0 and -0.07: their edges are at -0.026 and -0.044.
    expect(meantOver(at(-0.03, 0), at(-0.03, -0.07))).toBe(true);
    expect(meantOver(at(-0.042, 0), at(-0.042, -0.07))).toBe(false);
  });

  it('over two that overlap, picks the smaller', () => {
    expect(meantOver({ outside: -0.01, area: 0.01 }, { outside: -0.05, area: 0.2 })).toBe(true);
  });
});

describe('sizes: xs to xl, and what fits through an opening', () => {
  it('reads size steps, m by default, and scales pieces by them', () => {
    expect(sizeStep('xl')).toBe('xl');
    expect(sizeStep('huge')).toBe('m');
    expect(sizeStep(undefined)).toBe('m');
    expect(pieceSize('marble')).toBeCloseTo(PIECE_SIZES.marble);
    expect(pieceSize('ball', 'xs')).toBeLessThan(pieceSize('ball', 's'));
    expect(pieceSize('ball', 'l')).toBeLessThan(pieceSize('ball', 'xl'));
  });

  it('a bottle takes a marble or a capsule of its size or smaller, never one too big for its neck', () => {
    // The bug of 13 Nov: the neck was narrower than a marble.
    expect(SLOT_OPENINGS.bottle).toBeGreaterThan(PIECE_SIZES.marble);
    expect(slotCanHold('bottle', 'Piece', 'marble')).toBe(true);
    expect(slotCanHold('bottle', 'Piece', 'capsule')).toBe(true);
    expect(slotCanHold('bottle', 'Piece', 'ball')).toBe(false);
    expect(slotCanHold('bottle', 'Piece', 'marble', { slot: 'm', piece: 'xl' })).toBe(false);
    expect(slotCanHold('bottle', 'Piece', 'marble', { slot: 'xl', piece: 'xl' })).toBe(true);
    expect(slotCanHold('bottle', 'Piece', 'marble', { slot: 'l', piece: 's' })).toBe(true);
  });

  it('at every size, a bucket or bottle takes each piece it holds at the same size', () => {
    for (const step of SIZE_STEPS) {
      for (const v of PIECE_VARIANTS) expect(slotCanHold('bucket', 'Piece', v, { slot: step, piece: step }), `bucket ${step} ${v}`).toBe(true);
      for (const v of ['marble', 'capsule'] as const) expect(slotCanHold('bottle', 'Piece', v, { slot: step, piece: step }), `bottle ${step} ${v}`).toBe(true);
    }
    // A capsule and a peg go in end first.
    expect(pieceGirth('capsule')).toBeLessThan(pieceSize('capsule'));
  });

  it('a bucket refuses a piece too big for its mouth; a tray takes anything', () => {
    expect(slotCanHold('bucket', 'Piece', 'ball', { slot: 'xs', piece: 'xl' })).toBe(false);
    expect(slotCanHold('tray', 'Piece', 'ball', { slot: 'xs', piece: 'xl' })).toBe(true);
  });

  it('a socket takes its own variant, no bigger than it', () => {
    expect(socketCanHold('marble', 'm', 'marble', 'm')).toBe(true);
    expect(socketCanHold('marble', 'm', 'marble', 's')).toBe(true);
    expect(socketCanHold('marble', 'm', 'marble', 'l')).toBe(false);
    expect(socketCanHold('marble', 'm', 'ball', 'xs')).toBe(false);
  });
});

describe('near or far grab by the hand', () => {
  it('is near with a hand close (so a ray cannot reach past it), far when the hand is away, with give at the edge', () => {
    expect(nextGrabModeByHand(null, 0.1, 0.5)).toBe('near');
    expect(nextGrabModeByHand(null, 0.5, 0.5)).toBe('far');
    // Within reach of the head but no hand near: a ray takes it (it used to be near-only, and rays passed through).
    expect(nextGrabModeByHand('near', 0.5, 0.5)).toBe('far');
    expect(nextGrabModeByHand('near', HAND_NEAR_ENTER + 0.05, 0.5)).toBe('near');
    expect(nextGrabModeByHand('far', HAND_NEAR_ENTER + 0.05, 0.5)).toBe('far');
    // No hands tracked: by the head's distance, as before.
    expect(nextGrabModeByHand(null, null, 0.5)).toBe('near');
    expect(nextGrabModeByHand(null, null, 1.2)).toBe('far');
  });
});


describe('a pinch near a piece is for it, not a grab bar', () => {
  const marble = { x: 0, y: 0.8, z: -0.5 };
  it('reaching for a marble, a bar further off (pressed by ray, or under it) gives way', () => {
    expect(pinchForPiece({ x: 0.03, y: 0.8, z: -0.5 }, 0.4, [marble])).toBe(true);
    expect(pinchForPiece({ x: 0.03, y: 0.8, z: -0.5 }, 0.06, [marble])).toBe(true);
  });
  it('at the bar itself, or with no piece within reach, the bar takes it', () => {
    expect(pinchForPiece({ x: 0, y: 0.8, z: -0.42 }, 0, [marble])).toBe(false);
    expect(pinchForPiece({ x: 0.15, y: 0.8, z: -0.5 }, 0.4, [marble])).toBe(false);
    // Nearer the bar than the piece: the bar's.
    expect(pinchForPiece({ x: 0.1, y: 0.8, z: -0.5 }, 0.05, [marble])).toBe(false);
    expect(pinchForPiece({ x: 0.03, y: 0.8, z: -0.5 }, 0.4, [])).toBe(false);
  });
});

describe("a hand near a piece has no ray", () => {
  it('goes off within 12 cm of a piece, and comes back past 15 cm', () => {
    expect(rayOffNearPieces(false, 0.1)).toBe(true);
    expect(rayOffNearPieces(false, 0.13)).toBe(false);
    expect(rayOffNearPieces(true, 0.14)).toBe(true);
    expect(rayOffNearPieces(true, 0.16)).toBe(false);
    expect(rayOffNearPieces(true, null)).toBe(false);
  });
});
