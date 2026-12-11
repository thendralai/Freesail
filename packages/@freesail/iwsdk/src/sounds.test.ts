// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, afterEach } from 'vitest';
import { Group } from '@iwsdk/core';
import { playCue, setCueAudio } from './sounds.js';

/** Just enough of Web Audio to see where a cue is sent. */
function fakeAudio() {
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} });
  const destination = { name: 'destination' };
  const panners: Array<Record<string, unknown> & { into?: unknown; inputs: unknown[] }> = [];
  const gains: Array<{ into?: unknown }> = [];
  const ctx = {
    currentTime: 0,
    state: 'running',
    destination,
    createOscillator: () => ({ type: '', frequency: param(), connect: (g: unknown) => g, start() {}, stop() {} }),
    createGain: () => {
      const g: { gain: ReturnType<typeof param>; into?: unknown; connect: (n: unknown) => unknown } = {
        gain: param(),
        connect: (n: unknown) => { g.into = n; (n as { inputs?: unknown[] }).inputs?.push(g); return n; },
      };
      gains.push(g);
      return g;
    },
    createPanner: () => {
      const p: Record<string, unknown> & { into?: unknown; inputs: unknown[] } = {
        positionX: param(), positionY: param(), positionZ: param(), inputs: [],
        connect: (n: unknown) => { p.into = n; return n; },
        disconnect() {},
      };
      panners.push(p);
      return p;
    },
  };
  return { ctx, destination, panners, gains };
}

describe('interaction cues', () => {
  afterEach(() => setCueAudio(null));

  it('come from the object they happened to: a panner at its place in the world', () => {
    const { ctx, destination, panners, gains } = fakeAudio();
    setCueAudio(ctx as unknown as AudioContext);
    const button = new Group();
    button.position.set(0.3, 0.75, -0.6);
    playCue('press', button);
    expect(panners).toHaveLength(1);
    const p = panners[0]!;
    expect([(p['positionX'] as { value: number }).value, (p['positionY'] as { value: number }).value, (p['positionZ'] as { value: number }).value]).toEqual([0.3, 0.75, -0.6]);
    expect(p['panningModel']).toBe('HRTF');
    expect(p.into).toBe(destination);
    expect(gains.every((g) => g.into === p)).toBe(true);
  });

  it('play straight out when they have no place', () => {
    const { ctx, destination, panners, gains } = fakeAudio();
    setCueAudio(ctx as unknown as AudioContext);
    playCue('snap');
    expect(panners).toHaveLength(0);
    expect(gains.length).toBeGreaterThan(0);
    expect(gains.every((g) => g.into === destination)).toBe(true);
  });
});
