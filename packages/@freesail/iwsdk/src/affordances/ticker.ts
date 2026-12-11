// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Per-frame callbacks for local behaviour that needs animation (doors,
 * characters, lip sync). Everything continuous stays on the headset; nothing
 * here reaches the agent.
 */

import { Vector3, createSystem } from '@iwsdk/core';

export interface TickContext {
  /** Seconds since the last frame (capped). */
  dt: number;
  /** The viewer's eye position, world space. */
  head: Vector3;
  /** True while an immersive XR session is running. */
  immersive: boolean;
}

export type Ticker = (ctx: TickContext) => void;

const tickers = new Set<Ticker>();

/** Run `fn` every frame until the returned function is called. */
export function registerTicker(fn: Ticker): () => void {
  tickers.add(fn);
  return () => tickers.delete(fn);
}

export class TickerSystem extends createSystem({}) {
  private readonly head = new Vector3();

  override update(delta: number): void {
    if (tickers.size === 0) return;
    this.camera.getWorldPosition(this.head);
    const ctx: TickContext = { dt: Math.min(delta, 0.1), head: this.head, immersive: this.world.session != null };
    for (const t of tickers) {
      try {
        t(ctx);
      } catch (err) {
        console.error('[Freesail] ticker failed:', err);
      }
    }
  }
}
