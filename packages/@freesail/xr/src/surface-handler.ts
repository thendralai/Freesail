// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview What a pinch on a surface's grab bar does
 *
 * The host draws every surface with a grab bar and places it; what the user
 * does with the bar is a SurfaceHandler's. The host asks the handler once a
 * frame for each surface with a bar, gives it the surface (HeldSurface) and
 * what it may do with it (SurfaceMoves), and leaves the surface's placement
 * to it while it is carried. Two handlers come with Freesail XR:
 *
 * - PlainCarry (the default): the surface follows the pinch and stays where
 *   it is let go, settling onto a table or wall within reach, or into the chest.
 * - Freesail Pro's HelmHandler (`@freesail-pro/helm`): the ship's wheel.
 *
 * A handler never decides where a surface may be: the host's moves keep
 * every comfort rule (reach, walls, tables, the floor, sight lines), and the
 * agent hears only where it went, never a pose.
 */

import type { SurfaceId } from '@freesail/core';
import type { Vec3 } from './math.js';
import type { SurfacePose, ViewerState } from './placement.js';
import type { Tilt } from './handling.js';
import type { SurfaceHandleView } from './host.js';
import type { PutAwayKind } from './put-away.js';

/** A surface with a grab bar, as a handler sees it. */
export interface HeldSurface {
  readonly surfaceId: SurfaceId;
  /** The app's own thing (an `__` id): carried, but never put away by a gesture. */
  readonly appOwned: boolean;
  /** Its grab bar, as the platform draws it: where the hand pinching it is, and what the handler draws. */
  readonly handle: SurfaceHandleView;
  /** Where it is now (null until first placed). */
  readonly pose: SurfacePose | null;
  /** Where it is going (it eases there); null while not placed. */
  readonly target: SurfacePose | null;
  /** Upright, slanted or flat, as it is going: the user's turn, else as placed. */
  readonly tilt: Tilt;
  /** Being carried right now. */
  readonly carrying: boolean;
  /** Where its grab bar rests (world), else its middle. */
  readonly barAt: Vec3;
  /** Whether the user may stand it up or lay it down (not a thing built up from its base, nor solid controls). */
  readonly canTurn: boolean;
  /** How far the user spun it about its centre, radians. */
  spin: number;
  /** The user's turn: wins over the agent's orientation until the agent asks for another. */
  userTilt: Tilt | undefined;
}

/** A surface thrown: where from, how fast, and where it is aimed (a table or wall, or on along the throw). */
export interface Throw {
  from: Vec3;
  velocity: Vec3;
  aim: Vec3;
}

/** What the host does for a handler. Every move keeps the comfort rules. */
export interface SurfaceMoves {
  /** The host's clock, seconds. */
  readonly clock: number;
  /** Where the user's eyes are and which way they face. */
  readonly viewer: ViewerState;
  /** The furthest a surface is carried or thrown from the user, metres. */
  readonly maxDistance: number;
  /** The middles of the tables and walls something may be thrown at (world). */
  throwTargets(): Vec3[];
  /** Carry it so its grab bar is at `bar` (world), clamped to reach, out of walls and tables, clear of the floor, its bar in sight. */
  carryBarTo(surface: HeldSurface, bar: Vec3): void;
  /** Draw it again where it is (while it waits, carried, for the hand to come back). */
  redraw(surface: HeldSurface): void;
  /** Stand it up or lay it down where it is (upright, slanted or flat). `tell`: the agent hears of it now. */
  turnTo(surface: HeldSurface, tilt: Tilt, tell: boolean): void;
  /** Whether, carried, its grab bar is over a place to put it away (the chest). */
  overPlace(surface: HeldSurface): boolean;
  /**
   * Let it go: thrown, it lands on what it was thrown at (or goes in the
   * chest); carried, it settles where it is, or goes into the place it is
   * over. The agent hears where it went. Returns true when it was put away.
   */
  letGo(surface: HeldSurface, thrown?: Throw): boolean;
  /** Put it away now: `chest` keeps it (hidden, whole and live), `trash` deletes it. The agent is told. */
  putAway(surface: HeldSurface, kind: PutAwayKind): void;
  /** The agent hears the user turned it (once, on letting go). */
  tellTurned(surface: HeldSurface, tilt: Tilt): void;
}

/** What a handler is showing for a surface: held in the hand, waiting a moment after a let-go, or nothing. */
export type HandlerShowing = 'held' | 'lingering' | null;

/** What a pinch on a surface's grab bar does. */
export interface SurfaceHandler {
  /**
   * Whether its own affordance stands in for the grab bar while showing (the
   * helm's wheel does: the bar hides). False: the bar stays, drawn held.
   */
  readonly hidesBar: boolean;
  /**
   * One frame for a surface with a grab bar: its bar pinched (`surface.handle.heldAt()`)
   * or not. Returns true while the surface is carried, or was put away this
   * frame: the host then leaves its placement to the handler.
   */
  frame(surface: HeldSurface, moves: SurfaceMoves): boolean;
  /** What it is showing for the surface. */
  showing(surface: HeldSurface): HandlerShowing;
}
