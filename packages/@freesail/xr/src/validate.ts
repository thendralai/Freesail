// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR — validation and normalisation
 *
 * Validates agent-written `spatial` blocks and builds `environment` blocks
 * from whitelisted fields only, so no pose or geometry can leak upstream.
 */

import {
  ANCHOR_KEYWORDS,
  ANCHOR_KINDS,
  DEFAULT_ANCHOR,
  DEVICE_PROFILE_ID_PATTERN,
  DEVICE_TRAITS,
  INPUT_MODES,
  SURFACE_ORIENTATIONS,
  type AnchorKind,
  type AnchorRequest,
  type AnchorSpec,
  type AnchorTarget,
  type DeviceProfileId,
  type DeviceTrait,
  type Environment,
  type InputMode,
  type PointedAt,
  type SpatialBlock,
  type SurfaceOrientation,
} from './types.js';

/** Anchor target ids and surface ids: short, alphanumeric with `_` or `-`. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isAnchorKind(value: unknown): value is AnchorKind {
  return typeof value === 'string' && (ANCHOR_KINDS as readonly string[]).includes(value);
}

export function isSurfaceOrientation(value: unknown): value is SurfaceOrientation {
  return typeof value === 'string' && (SURFACE_ORIENTATIONS as readonly string[]).includes(value);
}

function validateAnchor(anchor: unknown): string | null {
  if (typeof anchor === 'string') {
    return ID_PATTERN.test(anchor)
      ? null
      : `anchor "${anchor}" is not a valid anchor or target id`;
  }
  if (isPlainObject(anchor)) {
    const keys = Object.keys(anchor);
    if (keys.length !== 1 || keys[0] !== 'beside') {
      return 'anchor object must be exactly { "beside": "<surfaceId>" }';
    }
    const beside = anchor['beside'];
    if (typeof beside !== 'string' || !(ID_PATTERN.test(beside) || /^__[A-Za-z0-9]+$/.test(beside))) {
      return 'anchor.beside must be a surface id';
    }
    return null;
  }
  return 'anchor must be a string or { "beside": "<surfaceId>" }';
}

/**
 * Validate a `spatial` block as written by the agent. Only `anchor`,
 * `primary` and `orientation` are allowed; anything else (positions,
 * offsets, scale) is rejected.
 */
export function validateSpatialBlock(value: unknown): ValidationResult<SpatialBlock> {
  if (!isPlainObject(value)) {
    return { ok: false, error: 'spatial must be an object with optional "anchor", "primary" and "orientation"' };
  }
  if (value['role'] !== undefined && value['role'] !== null) {
    return { ok: false, error: 'spatial has no "role" any more: give "primary": true for the main surface on its anchor, and leave it out for the others.' };
  }
  const extra = Object.keys(value).filter((k) => k !== 'anchor' && k !== 'primary' && k !== 'orientation' && k !== 'role');
  if (extra.length > 0) {
    return {
      ok: false,
      error: `spatial accepts only "anchor", "primary" and "orientation"; unexpected: ${extra.join(', ')}. ` +
        'Placement, position and scale are decided by the headset.',
    };
  }
  const block: SpatialBlock = {};
  if (value['anchor'] !== undefined) {
    const err = validateAnchor(value['anchor']);
    if (err) return { ok: false, error: err };
    block.anchor = value['anchor'] as AnchorSpec;
  }
  if (value['primary'] !== undefined && value['primary'] !== null) {
    if (typeof value['primary'] !== 'boolean') return { ok: false, error: 'primary must be true or false' };
    if (value['primary']) block.primary = true;
  }
  if (value['orientation'] !== undefined && value['orientation'] !== null) {
    if (!isSurfaceOrientation(value['orientation'])) {
      return { ok: false, error: `orientation must be one of: ${SURFACE_ORIENTATIONS.join(', ')} (or left out, for the headset to decide)` };
    }
    block.orientation = value['orientation'];
  }
  return { ok: true, value: block };
}

/** Normalise an anchor spec (defaulting to `user`) into an AnchorRequest. */
export function parseAnchor(anchor: AnchorSpec | undefined): AnchorRequest {
  const spec = anchor ?? DEFAULT_ANCHOR;
  if (typeof spec === 'object') return { type: 'beside', surfaceId: spec.beside };
  if (spec === 'user' || spec === 'hand') return { type: spec };
  if (isAnchorKind(spec)) return { type: 'kind', kind: spec };
  return { type: 'target', id: spec };
}

/** What a `spatial` block asks for, with the defaults filled in. */
export interface ResolvedSpatial {
  anchor: AnchorRequest;
  /** The main surface on its anchor. */
  primary: boolean;
  /** Asked for upright or lying down; undefined leaves it to the headset. */
  orientation: SurfaceOrientation | undefined;
}

/** Fill in defaults: anchor `user`, not primary, orientation the headset's. A kept surface's `role: "primary"` reads as primary. */
export function resolveSpatialBlock(block: SpatialBlock | undefined): ResolvedSpatial {
  return {
    anchor: parseAnchor(block?.anchor),
    primary: block?.primary === true || (block?.primary === undefined && block?.role === 'primary'),
    orientation: isSurfaceOrientation(block?.orientation) ? block!.orientation : undefined,
  };
}

export interface BuildEnvironmentInput {
  profile: DeviceProfileId;
  input: readonly InputMode[];
  voice: boolean;
  traits?: readonly DeviceTrait[];
  /** Points picked out since the last turn (extra fields are dropped). */
  pointed?: readonly PointedAt[];
  anchorTargets: readonly AnchorTarget[];
  selected?: string | null;
}

/**
 * Build an `environment` block from whitelisted fields only. Extra properties
 * on the inputs (poses, extents, distances) are dropped, never copied.
 */
export function buildEnvironment(input: BuildEnvironmentInput): Environment {
  const anchorTargets: AnchorTarget[] = [];
  const seen = new Set<string>();
  for (const t of input.anchorTargets) {
    if (!ID_PATTERN.test(t.id) || seen.has(t.id)) continue;
    seen.add(t.id);
    const kind = t.kind;
    const validKind = isAnchorKind(kind) || (ANCHOR_KEYWORDS as readonly string[]).includes(kind as string) || kind === 'point';
    anchorTargets.push({ id: t.id, ...(validKind ? { kind } : {}), ...(t.available === false ? { available: false as const } : {}) });
  }
  const traits = DEVICE_TRAITS.filter((t) => input.traits?.includes(t));
  const env: Environment = {
    device: {
      profile: DEVICE_PROFILE_ID_PATTERN.test(input.profile) ? input.profile : 'generic',
      input: INPUT_MODES.filter((m) => input.input.includes(m)),
      voice: input.voice === true,
      ...(traits.length > 0 ? { traits } : {}),
    },
    anchorTargets,
  };
  if (input.selected) env.selected = input.selected;
  const pointed = (input.pointed ?? []).filter((p) => ID_PATTERN.test(p.id)).map((p) => ({
    id: p.id,
    ...(p.on && ID_PATTERN.test(p.on) ? { on: p.on } : {}),
    ...(p.label ? { label: cleanLabel(p.label) } : {}),
    secondsAgo: Math.max(0, Math.round(p.secondsAgo)),
  }));
  if (pointed.length > 0) env.pointed = pointed;
  return env;
}

/** Labels are short names (a couch, a toy): no line breaks, at most 40 characters. */
function cleanLabel(label: string): string {
  return label.replace(/\s+/g, ' ').trim().slice(0, 40);
}

/** Check that an incoming value has the Environment shape and nothing more. */
export function validateEnvironment(value: unknown): ValidationResult<Environment> {
  if (!isPlainObject(value)) return { ok: false, error: 'environment must be an object' };
  const extra = Object.keys(value).filter((k) => !['device', 'anchorTargets', 'selected', 'pointed'].includes(k));
  if (extra.length > 0) return { ok: false, error: `environment has unexpected keys: ${extra.join(', ')}` };

  const device = value['device'];
  if (!isPlainObject(device)) return { ok: false, error: 'environment.device must be an object' };
  const deviceExtra = Object.keys(device).filter((k) => !['profile', 'input', 'voice', 'traits'].includes(k));
  if (deviceExtra.length > 0) return { ok: false, error: `environment.device has unexpected keys: ${deviceExtra.join(', ')}` };
  if (typeof device['profile'] !== 'string' || !DEVICE_PROFILE_ID_PATTERN.test(device['profile'])) {
    return { ok: false, error: 'environment.device.profile must be a profile id such as "quest-3s" or "generic"' };
  }
  const traits = device['traits'];
  if (traits !== undefined && (!Array.isArray(traits) || !traits.every((t) => (DEVICE_TRAITS as readonly string[]).includes(t)))) {
    return { ok: false, error: `environment.device.traits must list only: ${DEVICE_TRAITS.join(', ')}` };
  }
  const inputModes = device['input'];
  if (!Array.isArray(inputModes) || !inputModes.every((m) => (INPUT_MODES as readonly string[]).includes(m))) {
    return { ok: false, error: `environment.device.input must list only: ${INPUT_MODES.join(', ')}` };
  }
  if (typeof device['voice'] !== 'boolean') return { ok: false, error: 'environment.device.voice must be a boolean' };

  const targets = value['anchorTargets'];
  if (!Array.isArray(targets)) return { ok: false, error: 'environment.anchorTargets must be an array' };
  for (const t of targets) {
    if (!isPlainObject(t) || typeof t['id'] !== 'string' || !ID_PATTERN.test(t['id'])) {
      return { ok: false, error: 'each anchor target needs a valid "id"' };
    }
    const tExtra = Object.keys(t).filter((k) => k !== 'id' && k !== 'kind' && k !== 'available');
    if (tExtra.length > 0) return { ok: false, error: `anchor target "${t['id']}" has unexpected keys: ${tExtra.join(', ')}` };
    if (t['available'] !== undefined && t['available'] !== false) return { ok: false, error: `anchor target "${t['id']}": available may only be false` };
  }
  if (value['selected'] !== undefined && typeof value['selected'] !== 'string') {
    return { ok: false, error: 'environment.selected must be a string' };
  }
  const pointed = value['pointed'];
  if (pointed !== undefined) {
    if (!Array.isArray(pointed)) return { ok: false, error: 'environment.pointed must be an array' };
    for (const p of pointed) {
      if (!isPlainObject(p) || typeof p['id'] !== 'string' || !ID_PATTERN.test(p['id']) || typeof p['secondsAgo'] !== 'number') {
        return { ok: false, error: 'each pointed entry needs a valid "id" and "secondsAgo"' };
      }
      const pExtra = Object.keys(p).filter((k) => !['id', 'on', 'label', 'secondsAgo'].includes(k));
      if (pExtra.length > 0) return { ok: false, error: `pointed "${p['id']}" has unexpected keys: ${pExtra.join(', ')}` };
    }
  }
  return { ok: true, value: value as unknown as Environment };
}
