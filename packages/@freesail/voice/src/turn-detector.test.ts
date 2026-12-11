// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { TurnDetector, pcmLevel } from './turn-detector.js';

/** Feed `level` every 80 ms from `from` for `ms`; returns the events with their times. */
function run(d: TurnDetector, level: number, from: number, ms: number): Array<[string, number]> {
  const events: Array<[string, number]> = [];
  for (let t = from; t < from + ms; t += 80) {
    const e = d.feed(level, t);
    if (e) events.push([e, t]);
  }
  return events;
}

describe('TurnDetector', () => {
  it('hears the user start talking after a moment of speech, and end the turn after a pause', () => {
    const d = new TurnDetector();
    expect(run(d, 0.005, 0, 2000)).toEqual([]);
    const start = run(d, 0.1, 2000, 1500);
    expect(start).toHaveLength(1);
    expect(start[0]![0]).toBe('speech');
    expect(start[0]![1]).toBeGreaterThanOrEqual(2240);
    // A pause between words, even a second and a half, is not the end.
    expect(run(d, 0.005, 3500, 1500)).toEqual([]);
    expect(run(d, 0.1, 5000, 500)).toEqual([]);
    const end = run(d, 0.005, 5500, 2500);
    expect(end[0]).toEqual(['end', 7500]);
  });

  it('follows a noisy room: a steady hum is not speech, but talking over it is', () => {
    const d = new TurnDetector();
    expect(run(d, 0.03, 0, 4000)).toEqual([]);
    expect(run(d, 0.12, 4000, 600).map(([e]) => e)).toEqual(['speech']);
  });

  it('a click or a cough is not talking', () => {
    const d = new TurnDetector();
    run(d, 0.005, 0, 1000);
    expect(run(d, 0.2, 1000, 160)).toEqual([]);
    expect(run(d, 0.005, 1160, 1000)).toEqual([]);
    expect(d.heardSpeech).toBe(false);
  });

  it('hears quiet speech from a quiet microphone (judged against the room, not a fixed level)', () => {
    const d = new TurnDetector();
    run(d, 0.0008, 0, 1500);
    expect(run(d, 0.006, 1500, 600).map(([e]) => e)).toEqual(['speech']);
    expect(d.levels.loudest).toBeCloseTo(0.006);
    expect(d.levels.background).toBeLessThan(0.001);
  });

  it('a short dip between syllables does not restart the count', () => {
    const d = new TurnDetector();
    run(d, 0.002, 0, 1000);
    // 160 ms of voice, an 80 ms gap, 160 ms more: one start of talking.
    const events = [...run(d, 0.05, 1000, 160), ...run(d, 0.002, 1160, 80), ...run(d, 0.05, 1240, 160)];
    expect(events.map(([e]) => e)).toEqual(['speech']);
  });

  it('says whether anything rose above the room, even too briefly to be talking', () => {
    const d = new TurnDetector();
    run(d, 0.002, 0, 1000);
    expect(d.heardAnything).toBe(false);
    run(d, 0.05, 1000, 80);
    expect(d.heardSpeech).toBe(false);
    expect(d.heardAnything).toBe(true);
  });

  it('measures a frame\'s loudness', () => {
    const half = new Int16Array(1920).fill(16384);
    expect(pcmLevel(half.buffer)).toBeCloseTo(0.5, 3);
    expect(pcmLevel(new ArrayBuffer(0))).toBe(0);
  });
});
