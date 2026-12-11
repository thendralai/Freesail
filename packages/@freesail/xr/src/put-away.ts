// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR: putting surfaces away (a chest, a trash can)
 *
 * The user carries a surface by its grab bar and drops it into one of the
 * app's places:
 *
 * - The chest hides it (`SurfaceManager.setHidden`): it is kept whole and
 *   live, with the surface, from session to session, until the user takes it
 *   out. The agent reads and changes it as usual; a change brings a notice
 *   with a Show button instead of the surface itself.
 * - The trash can deletes it at once.
 *
 * The places themselves are the app's, as are how they look and how the
 * chest's contents are listed. Nothing here reaches the gateway (rule 2).
 */

import type { Vec3 } from './math.js';

/** Where a surface can be put away. */
export type PutAwayKind = 'chest' | 'trash';

/** A place the user can drop a carried surface into: the app's (a chest, a trash can). */
export interface PutAwayPlace {
  kind: PutAwayKind;
  /** Whether a surface let go with its grab bar at `point` (world) goes in. */
  contains(point: Vec3): boolean;
  /** Where it is (world): a surface thrown towards it goes in. Optional: without it, only dropping in works. */
  at?(): Vec3;
  /** A carried surface is over it (true), or no longer is (false): show that it will go in. */
  highlight?(on: boolean): void;
  /**
   * The chest: where notices about what is in it appear, beside this spot
   * (world), since that is where the surfaces are. Without it, they appear
   * beside the assistant. Never sent to the agent.
   */
  noticeAt?(): Vec3;
  /** A surface went in (carried, thrown or saved there by the user): show it was taken in. */
  received?(): void;
}

/** What a list of the chest's contents shows. */
export interface ChestItem {
  surfaceId: string;
  title: string;
  /** When it was put away, ms since the epoch. */
  at: number;
  /** The agent changed it since it was put away, and the user hasn't looked yet. */
  changed: boolean;
}

/** What happened to a hidden surface: the agent changed it, or deleted it. */
export type NoticeKind = 'changed' | 'deleted';

/** A notice to the user about a surface they hid. */
export interface SurfaceNotice {
  surfaceId: string;
  title: string;
  kind: NoticeKind;
}

/** What to call a surface in a list: now in core, shared by every renderer. */
export { surfaceTitle } from '@freesail/core';

/** How long a surface's changes must settle before the notice shows, seconds (an update often comes in parts). */
export const NOTICE_SETTLE = 1.2;
/** How long a notice stays up, seconds; the chest keeps its mark after. */
export const NOTICE_LINGER = 15;

/**
 * The notices about hidden surfaces: one a surface, shown once the agent's
 * changes to it have settled, for a while. Driven by the frame clock.
 */
export class NoticeBoard {
  private readonly pending = new Map<string, { notice: SurfaceNotice; at: number }>();
  private readonly shown = new Map<string, { notice: SurfaceNotice; until: number }>();

  /** Something happened to a hidden surface (again): its notice waits for it to settle. */
  note(notice: SurfaceNotice, now: number): void {
    this.pending.set(notice.surfaceId, { notice, at: now });
  }

  /** Take a surface's notice down (the user showed it, or dismissed the notice). */
  drop(surfaceId: string): boolean {
    const had = this.shown.has(surfaceId);
    this.pending.delete(surfaceId);
    this.shown.delete(surfaceId);
    return had;
  }

  /** Move settled notices up and old ones out; returns whether what is shown changed. */
  tick(now: number): boolean {
    let changed = false;
    for (const [id, { notice, at }] of this.pending) {
      if (now - at < NOTICE_SETTLE) continue;
      this.pending.delete(id);
      this.shown.delete(id);
      this.shown.set(id, { notice, until: now + NOTICE_LINGER });
      changed = true;
    }
    for (const [id, { until }] of this.shown) {
      if (now < until) continue;
      this.shown.delete(id);
      changed = true;
    }
    return changed;
  }

  /** What is shown, newest last. */
  list(): SurfaceNotice[] {
    return [...this.shown.values()].map((s) => s.notice);
  }
}
