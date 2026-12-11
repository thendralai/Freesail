// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Spatial environment for agent prompts
 *
 * Spatial clients attach a compact `environment` block (device, anchor
 * target names, selection) to every action. It is small, but it would still
 * cost tokens on every turn, so the tracker only puts the stable part
 * (device and anchor targets) into the prompt when it has changed.
 */

/** The environment block as received from a spatial client. Names only. */
export interface ActionEnvironment {
  device?: { profile?: string; input?: string[]; voice?: boolean; traits?: string[] };
  anchorTargets?: Array<{ id: string; kind?: string; available?: boolean }>;
  selected?: string;
  /** Spots the user picked out since their last turn, oldest first. */
  pointed?: Array<{ id: string; on?: string; label?: string; secondsAgo?: number }>;
}

/** Tracks the last environment shown to the LLM for one session. */
export class EnvironmentTracker {
  private last: string | null = null;

  /**
   * Prompt text for the stable part of the environment if it changed since
   * the last call, otherwise null. Selection is not included; see `selection()`.
   */
  describeIfChanged(env: ActionEnvironment | undefined): string | null {
    if (!env || typeof env !== 'object') return null;
    const key = JSON.stringify({ device: env.device ?? null, anchorTargets: env.anchorTargets ?? [] });
    if (key === this.last) return null;
    this.last = key;
    return describeEnvironment(env);
  }

  /** Forget what was shown (e.g. after the conversation history is cleared). */
  reset(): void {
    this.last = null;
  }
}

/** What each device trait means for the agent, in plain words. */
const TRAIT_NOTES: Record<string, string> = {
  passthrough: 'They can see their room (passthrough), so you can refer to real things in it.',
  'narrow-view': 'Their field of view is narrow: keep surfaces few and compact.',
};

/** One-line description of the device and anchor targets. */
export function describeEnvironment(env: ActionEnvironment): string {
  const d = env.device;
  const device = d
    ? `${d.profile ?? 'unknown device'}${d.input?.length ? ` (${d.input.join(', ')}${d.voice ? ', voice' : ''})` : d.voice ? ' (voice)' : ''}`
    : 'unknown device';
  const name = (t: { id: string; kind?: string }) => (t.kind ? `${t.id} (${t.kind})` : t.id);
  const all = env.anchorTargets ?? [];
  const targets = all.filter((t) => t.available !== false).map(name);
  const unusable = all.filter((t) => t.available === false).map(name);
  const traits = (d?.traits ?? []).map((t) => TRAIT_NOTES[t]).filter((n): n is string => !!n);
  const notNow = unusable.length ? ` Beside or behind the user right now, so not usable for new surfaces: ${unusable.join(', ')}.` : '';
  return `[Environment] The user is in a headset: ${device}.${traits.map((n) => ` ${n}`).join('')} Anchor targets you can attach surfaces to: ${targets.length ? targets.join(', ') : 'user'}.${notNow}`;
}

/**
 * What the user pointed at before this turn, or ''. A point is context, not a
 * request: the words decide whether it matters ("what is this?").
 */
export function describePointing(env: ActionEnvironment | undefined): string {
  const points = env?.pointed ?? [];
  if (points.length === 0) return '';
  const each = points.map((p) => {
    // The label is the device's name for the thing (a couch, a desk); `on` is the anchor target it is on.
    const what = p.label && p.on ? `a spot on the ${p.label} (${p.on})` : p.label ? `the ${p.label}` : p.on ? `a spot on ${p.on}` : 'a spot in the room';
    const when = typeof p.secondsAgo === 'number' ? `, ${Math.round(p.secondsAgo)} s before` : '';
    return `${p.id} (${what}${when})`;
  });
  return ` Recently the user pointed at ${each.join(', then ')}. If their words refer to it ("this", "that", "here"), it is what they mean.`;
}

/** Short selection note for an action, or '' when nothing is selected. */
export function describeSelection(env: ActionEnvironment | undefined): string {
  return env?.selected ? ` The user's current selection is "${env.selected}".` : '';
}

/**
 * A prompt line as it may be kept in a thread: without the environment line
 * (device and anchor targets), what the user pointed at, or spatial notes.
 * Threads keep what was said and done, never the room (rule 2).
 */
export function withoutRoom(text: string): string {
  return text
    .split('\n')
    .filter((line) => !line.startsWith('[Environment]') && !line.startsWith('[Spatial]'))
    .join('\n')
    .replace(/ Recently the user pointed at .*? it is what they mean\./g, '')
    .trim();
}
