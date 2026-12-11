// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview When the user starts and stops talking, from how loud the
 * microphone is
 *
 * For conversations without push-to-talk. It follows the room's background
 * level (which rises and falls), calls it speech when the level stays well
 * above that for a moment, and calls the turn over after a pause. Cheap: one
 * loudness number per audio frame, no model.
 */

export interface TurnDetectorOptions {
  /** Loud enough for this long counts as starting to talk, ms. */
  minSpeechMs?: number;
  /** Quiet for this long after talking ends the turn, ms. Default 2 s, as Meta's Voice SDK. */
  endSilenceMs?: number;
}

/**
 * Loudness (RMS, 0..1) never counted as speech, however quiet the room: just
 * above a noise-suppressed silence. Speech is judged against the room, not a
 * fixed level: microphones differ a lot (on a Quest 3S, with the browser's
 * noise suppression, quiet speech can sit near 0.005).
 */
const MIN_SPEECH_LEVEL = 0.002;
/** Speech is this many times the background level; a quieter spell after it is this many times. */
const SPEECH_RATIO = 2.5;
const PAUSE_RATIO = 1.8;
/** The first moment after the mic opens is spent learning the room's background level, ms. */
const CALIBRATE_MS = 300;
/** A dip this short while starting to talk (between syllables) does not restart the count, ms. */
const DIP_MS = 200;

export type TurnEvent = 'speech' | 'end';

export class TurnDetector {
  private readonly minSpeechMs: number;
  private readonly endSilenceMs: number;
  /** The room's background level, and when the first frame came. */
  private floor = 0.01;
  private firstAt: number | null = null;
  private loudSince: number | null = null;
  private lastLoudAt = 0;
  private quietSince: number | null = null;
  private speaking = false;
  private _loudest = 0;
  private anythingLoud = false;

  constructor(options: TurnDetectorOptions = {}) {
    this.minSpeechMs = options.minSpeechMs ?? 250;
    this.endSilenceMs = options.endSilenceMs ?? 2000;
  }

  /** Whether the user has started talking this turn. */
  get heardSpeech(): boolean {
    return this.speaking;
  }

  /** Whether anything at all rose above the room, even too briefly to call it talking. */
  get heardAnything(): boolean {
    return this.anythingLoud;
  }

  /** The loudest frame so far, and the room's background level (for diagnosis). */
  get levels(): { loudest: number; background: number } {
    return { loudest: this._loudest, background: this.floor };
  }

  /**
   * One frame's loudness at time `at` (ms). Returns 'speech' when the user
   * starts talking, 'end' when they have stopped, otherwise null.
   */
  feed(level: number, at: number): TurnEvent | null {
    this._loudest = Math.max(this._loudest, level);
    if (this.firstAt === null) {
      this.firstAt = at;
      this.floor = level;
      return null;
    }
    if (at - this.firstAt < CALIBRATE_MS) {
      this.floor += (level - this.floor) * 0.5;
      return null;
    }
    if (!this.speaking) {
      const loud = level > Math.max(MIN_SPEECH_LEVEL, this.floor * SPEECH_RATIO);
      if (!loud) {
        // A short dip between syllables: still starting to talk.
        if (this.loudSince !== null && at - this.lastLoudAt <= DIP_MS) return null;
        // Follow the background: fall quickly, rise slowly (so soft speech does not raise it).
        this.floor += (level - this.floor) * (level < this.floor ? 0.3 : 0.02);
        this.loudSince = null;
        return null;
      }
      this.anythingLoud = true;
      this.lastLoudAt = at;
      this.loudSince ??= at;
      if (at - this.loudSince < this.minSpeechMs) return null;
      this.speaking = true;
      this.quietSince = null;
      return 'speech';
    }
    const pause = level < Math.max(MIN_SPEECH_LEVEL, this.floor * PAUSE_RATIO);
    if (!pause) {
      this.quietSince = null;
      return null;
    }
    this.quietSince ??= at;
    return at - this.quietSince >= this.endSilenceMs ? 'end' : null;
  }
}

/** Loudness of a frame of 16-bit PCM, as RMS from 0 to 1. */
export function pcmLevel(pcm: ArrayBuffer): number {
  const samples = new Int16Array(pcm);
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]! / 32768;
    sum += s * s;
  }
  return Math.sqrt(sum / samples.length);
}
