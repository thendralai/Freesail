// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Short interaction sounds for the components and the helm
 *
 * Hands get no haptics, so Meta asks for a short, distinct sound for every
 * successful interaction, and different sounds for different kinds. These are
 * made in code with Web Audio (no files): a snap when a piece fits, a soft
 * "no" when it doesn't, a light tick when one is picked up, and a button's
 * click as it goes down and a softer one as it springs back, and a lever's
 * clunk as it goes over (rising for on, falling for off). Panel controls
 * (Button, Toggle) give a lighter tap, with nothing physical in it. Silent where
 * there is no Web Audio (tests).
 *
 * Each sound comes from where it happens (the socket, the button, the dial):
 * it is played in three.js's shared audio context, whose listener IWSDK's
 * AudioSystem keeps on the player's head, through a panner at the object.
 */

import { AudioContext as ThreeAudio, Vector3, type Object3D } from '@iwsdk/core';

export type Cue = 'snap' | 'refuse' | 'pick' | 'press' | 'release' | 'switch-on' | 'switch-off' | 'detent' | 'tap' | 'lock' | 'unlock' | 'creak' | 'break' | 'save';

let context: AudioContext | null | undefined;

/** three.js's shared audio context (the one IWSDK's listener moves with the head), or null without Web Audio. */
function audio(): AudioContext | null {
  if (context === undefined) {
    try {
      context = typeof globalThis.AudioContext !== 'undefined' ? ThreeAudio.getContext() : null;
    } catch {
      context = null;
    }
  }
  return context;
}

/** Play cues in `ctx` instead (tests, or an app with its own context); null silences them. */
export function setCueAudio(ctx: AudioContext | null): void {
  context = ctx;
}

/**
 * How a cue fades with distance: full within a metre, and only gently
 * quieter beyond (a wall at 2.5 m is still clearly heard), so it says where
 * without getting lost.
 */
const CUE_REF_DISTANCE = 1;
const CUE_ROLLOFF = 0.5;

/** How long a cue's panner is kept, ms: longer than the longest cue. */
const CUE_LIFETIME_MS = 600;

const where = new Vector3();

/** Where a cue goes: through a panner at `at` (world), or straight out when it has no place. */
function output(a: AudioContext, at?: Object3D): AudioNode {
  if (!at) return a.destination;
  at.updateWorldMatrix(true, false);
  at.getWorldPosition(where);
  const panner = a.createPanner();
  panner.panningModel = 'HRTF';
  panner.distanceModel = 'inverse';
  panner.refDistance = CUE_REF_DISTANCE;
  panner.rolloffFactor = CUE_ROLLOFF;
  panner.positionX.value = where.x;
  panner.positionY.value = where.y;
  panner.positionZ.value = where.z;
  panner.connect(a.destination);
  setTimeout(() => panner.disconnect(), CUE_LIFETIME_MS);
  return panner;
}

/** One tone: a sweep from `from` to `to` Hz over `ms`, starting `at` seconds from now. */
function tone(a: AudioContext, out: AudioNode, type: OscillatorType, from: number, to: number, ms: number, level: number, at = 0): void {
  const start = a.currentTime + at;
  const end = start + ms / 1000;
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, start);
  osc.frequency.exponentialRampToValueAtTime(to, end);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(level, start + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);
  osc.connect(gain).connect(out);
  osc.start(start);
  osc.stop(end + 0.02);
}

/** Play `cue`, from `at` (the object it happened to) when given. */
export function playCue(cue: Cue, at?: Object3D): void {
  const a = audio();
  if (!a) return;
  if (a.state === 'suspended') void a.resume();
  const out = output(a, at);
  switch (cue) {
    case 'snap':
      // A click and a small thunk: it went in.
      tone(a, out, 'triangle', 2400, 1200, 35, 0.25);
      tone(a, out, 'sine', 220, 120, 90, 0.35, 0.01);
      break;
    case 'refuse':
      // Two soft low notes, falling: it doesn't fit.
      tone(a, out, 'sine', 300, 260, 90, 0.2);
      tone(a, out, 'sine', 240, 190, 120, 0.2, 0.11);
      break;
    case 'pick':
      tone(a, out, 'sine', 900, 1300, 30, 0.12);
      break;
    case 'press':
      tone(a, out, 'square', 1600, 700, 22, 0.12);
      tone(a, out, 'sine', 160, 110, 50, 0.3, 0.005);
      break;
    case 'release':
      tone(a, out, 'triangle', 1100, 1500, 25, 0.1);
      break;
    case 'tap':
      // A panel control (Button, Toggle): a light click, no body to it, as on a flat screen.
      tone(a, out, 'triangle', 1800, 1300, 18, 0.1);
      break;
    case 'detent':
      // A dial's click at each step: short and quiet, as it may come many times a second.
      tone(a, out, 'square', 2600, 1900, 9, 0.06);
      break;
    case 'switch-on':
      // A clunk, then a small rising note: it went over to on.
      tone(a, out, 'sine', 180, 120, 70, 0.35);
      tone(a, out, 'triangle', 700, 1050, 60, 0.12, 0.05);
      break;
    case 'switch-off':
      tone(a, out, 'sine', 180, 120, 70, 0.35);
      tone(a, out, 'triangle', 900, 600, 60, 0.12, 0.05);
      break;
    case 'lock':
      // The helm's orientation locked: a firm latch, then a short high note settling down.
      tone(a, out, 'square', 1400, 900, 18, 0.12);
      tone(a, out, 'sine', 140, 100, 60, 0.3, 0.01);
      tone(a, out, 'triangle', 1500, 1200, 70, 0.1, 0.06);
      break;
    case 'creak':
      // Pulled apart, it starts to give: a low, wavering groan.
      tone(a, out, 'sawtooth', 95, 70, 260, 0.12);
      tone(a, out, 'sine', 140, 110, 260, 0.1, 0.03);
      break;
    case 'break':
      // It breaks: a sharp crack, a burst of noise-like high tones, and a low thud.
      tone(a, out, 'square', 3200, 600, 40, 0.3);
      tone(a, out, 'sawtooth', 2200, 300, 90, 0.2, 0.01);
      tone(a, out, 'sine', 120, 50, 160, 0.4, 0.02);
      break;
    case 'save':
      // Saved: a soft, warm chime rising, two notes and a bright touch.
      tone(a, out, 'sine', 660, 660, 160, 0.18);
      tone(a, out, 'sine', 990, 990, 260, 0.16, 0.11);
      tone(a, out, 'triangle', 1980, 1980, 140, 0.05, 0.11);
      break;
    case 'unlock':
      // Free again: a lighter latch, then a note rising.
      tone(a, out, 'square', 1200, 1600, 14, 0.1);
      tone(a, out, 'triangle', 900, 1400, 70, 0.1, 0.04);
      break;
  }
}
