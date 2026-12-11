// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import {
  validateSpatialBlock,
  parseAnchor,
  resolveSpatialBlock,
  buildEnvironment,
  validateEnvironment,
  isAnchorKind,
  isSurfaceOrientation,
  type Environment,
} from './index.js';

// ---------------------------------------------------------------------------
// validateSpatialBlock
// ---------------------------------------------------------------------------

describe('validateSpatialBlock', () => {
  it('accepts an empty block', () => {
    expect(validateSpatialBlock({})).toEqual({ ok: true, value: {} });
  });

  it.each(['user', 'hand', 'table', 'wall', 'floor', 'table-1', 'wall_2'])('accepts anchor "%s"', (anchor) => {
    expect(validateSpatialBlock({ anchor })).toEqual({ ok: true, value: { anchor } });
  });

  it('accepts a beside anchor', () => {
    const r = validateSpatialBlock({ anchor: { beside: 'week_strip' } });
    expect(r.ok).toBe(true);
  });

  it('accepts beside a client-managed surface', () => {
    expect(validateSpatialBlock({ anchor: { beside: '__assistant' } }).ok).toBe(true);
  });

  it.each([['position'], ['rotation'], ['scale'], ['offset']])('rejects "%s" with a hint that the headset places surfaces', (key) => {
    const r = validateSpatialBlock({ anchor: 'table', [key]: [0, 1, 0] });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain(key);
      expect(r.error).toContain('headset');
    }
  });

  it('accepts primary and an orientation, and nothing else for either', () => {
    expect(validateSpatialBlock({ anchor: 'table', primary: true, orientation: 'vertical' })).toEqual({ ok: true, value: { anchor: 'table', primary: true, orientation: 'vertical' } });
    // Not primary is the default: it isn't kept.
    expect(validateSpatialBlock({ primary: false })).toEqual({ ok: true, value: {} });
    expect(validateSpatialBlock({ primary: 'yes' }).ok).toBe(false);
    expect(validateSpatialBlock({ orientation: 'sideways' }).ok).toBe(false);
  });

  it('refuses the old role, saying what to give instead', () => {
    const r = validateSpatialBlock({ role: 'primary' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('"primary": true');
  });

  it('rejects malformed anchors', () => {
    expect(validateSpatialBlock({ anchor: '' }).ok).toBe(false);
    expect(validateSpatialBlock({ anchor: 'has space' }).ok).toBe(false);
    expect(validateSpatialBlock({ anchor: 42 }).ok).toBe(false);
    expect(validateSpatialBlock({ anchor: { beside: 'a', above: 'b' } }).ok).toBe(false);
    expect(validateSpatialBlock({ anchor: { near: 'a' } }).ok).toBe(false);
  });

  it('rejects non-objects', () => {
    expect(validateSpatialBlock(null).ok).toBe(false);
    expect(validateSpatialBlock('table').ok).toBe(false);
    expect(validateSpatialBlock([]).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// parseAnchor / resolveSpatialBlock
// ---------------------------------------------------------------------------

describe('parseAnchor', () => {
  it('defaults to user', () => {
    expect(parseAnchor(undefined)).toEqual({ type: 'user' });
  });
  it('maps keywords, kinds, targets and beside', () => {
    expect(parseAnchor('hand')).toEqual({ type: 'hand' });
    expect(parseAnchor('table')).toEqual({ type: 'kind', kind: 'table' });
    expect(parseAnchor('wall')).toEqual({ type: 'kind', kind: 'wall' });
    expect(parseAnchor('table-1')).toEqual({ type: 'target', id: 'table-1' });
    expect(parseAnchor({ beside: 'cards' })).toEqual({ type: 'beside', surfaceId: 'cards' });
  });
});

describe('resolveSpatialBlock', () => {
  it('fills defaults', () => {
    expect(resolveSpatialBlock(undefined)).toEqual({ anchor: { type: 'user' }, primary: false, orientation: undefined });
    expect(resolveSpatialBlock({ primary: true, orientation: 'vertical' })).toEqual({ anchor: { type: 'user' }, primary: true, orientation: 'vertical' });
  });

  it('reads a surface kept before `primary`: its role "primary" is primary, any other is not', () => {
    expect(resolveSpatialBlock({ anchor: 'table', role: 'primary' }).primary).toBe(true);
    expect(resolveSpatialBlock({ anchor: 'table', role: 'tool' }).primary).toBe(false);
  });
});

describe('type guards', () => {
  it('isAnchorKind', () => {
    expect(isAnchorKind('table')).toBe(true);
    expect(isAnchorKind('user')).toBe(false);
  });
  it('isSurfaceOrientation', () => {
    expect(isSurfaceOrientation('horizontal')).toBe(true);
    expect(isSurfaceOrientation('default')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// buildEnvironment / validateEnvironment
// ---------------------------------------------------------------------------

describe('buildEnvironment', () => {
  it('builds the documented example', () => {
    const env = buildEnvironment({
      profile: 'quest-3s',
      input: ['hands', 'controllers'],
      voice: true,
      anchorTargets: [{ id: 'user' }, { id: 'hand' }, { id: 'table-1', kind: 'table' }, { id: 'wall-1', kind: 'wall' }],
      selected: 'step-3',
    });
    expect(env).toEqual({
      device: { profile: 'quest-3s', input: ['hands', 'controllers'], voice: true },
      anchorTargets: [{ id: 'user' }, { id: 'hand' }, { id: 'table-1', kind: 'table' }, { id: 'wall-1', kind: 'wall' }],
      selected: 'step-3',
    });
    expect(validateEnvironment(env).ok).toBe(true);
  });

  it('carries a target marked unavailable (beside or behind the user), and only as false', () => {
    const env = buildEnvironment({ profile: 'quest-3s', input: ['hands'], voice: true, anchorTargets: [{ id: 'wall-2', kind: 'wall', available: false }] });
    expect(env.anchorTargets).toEqual([{ id: 'wall-2', kind: 'wall', available: false }]);
    expect(validateEnvironment(env).ok).toBe(true);
    const wrong = { ...env, anchorTargets: [{ id: 'wall-2', available: true }] };
    expect(validateEnvironment(wrong).ok).toBe(false);
  });

  it('drops poses and geometry attached to inputs', () => {
    const leakyTarget = { id: 'table-1', kind: 'table' as const, position: [1, 0.7, -0.5], extent: [1.2, 0.6] };
    const env = buildEnvironment({
      profile: 'quest-3s',
      input: ['hands'],
      voice: false,
      anchorTargets: [leakyTarget],
    });
    expect(env.anchorTargets).toEqual([{ id: 'table-1', kind: 'table' }]);
    expect(JSON.stringify(env)).not.toContain('position');
    expect(JSON.stringify(env)).not.toContain('extent');
  });

  it('dedupes and drops invalid target ids and kinds', () => {
    const env = buildEnvironment({
      profile: 'quest-3s',
      input: ['hands'],
      voice: false,
      anchorTargets: [{ id: 'table-1', kind: 'table' }, { id: 'table-1', kind: 'table' }, { id: 'bad id' }, { id: 'couch-1', kind: 'couch' as never }],
    });
    expect(env.anchorTargets).toEqual([{ id: 'table-1', kind: 'table' }, { id: 'couch-1' }]);
  });

  it('takes any well-formed profile id (ids are open), falls back to generic otherwise, and omits empty selection', () => {
    const env = buildEnvironment({ profile: 'vision-pro', input: ['gaze', 'mouse' as never], voice: true, anchorTargets: [], selected: null });
    expect(env.device).toEqual({ profile: 'vision-pro', input: ['gaze'], voice: true });
    expect('selected' in env).toBe(false);
    expect(buildEnvironment({ profile: 'Vision Pro!', input: [], voice: false, anchorTargets: [] }).device.profile).toBe('generic');
  });

  it('carries the points made since the last turn as names only, dropping anything else', () => {
    const env = buildEnvironment({
      profile: 'quest-3s', input: ['hands'], voice: true, anchorTargets: [],
      pointed: [
        { id: 'point-1', on: 'table-1', secondsAgo: 3.4, position: { x: 1, y: 2, z: 3 } } as never,
        { id: 'point-2', label: 'red\ntoy   car', secondsAgo: 1 },
        { id: 'not an id', secondsAgo: 0 },
      ],
    });
    expect(env.pointed).toEqual([{ id: 'point-1', on: 'table-1', secondsAgo: 3 }, { id: 'point-2', label: 'red toy car', secondsAgo: 1 }]);
    expect('pointed' in buildEnvironment({ profile: 'generic', input: [], voice: false, anchorTargets: [], pointed: [] })).toBe(false);
  });

  it('carries only known traits, and none when there are none', () => {
    const env = buildEnvironment({ profile: 'quest-3s', input: ['hands'], voice: true, traits: ['passthrough', 'x-ray' as never], anchorTargets: [] });
    expect(env.device.traits).toEqual(['passthrough']);
    expect('traits' in buildEnvironment({ profile: 'generic', input: [], voice: false, traits: [], anchorTargets: [] }).device).toBe(false);
  });

  it('stays well under 1 KB for a typical room', () => {
    const env = buildEnvironment({
      profile: 'quest-3s',
      input: ['hands', 'controllers'],
      voice: true,
      anchorTargets: [
        { id: 'user' }, { id: 'hand' },
        { id: 'table-1', kind: 'table' }, { id: 'table-2', kind: 'table' },
        { id: 'wall-1', kind: 'wall' }, { id: 'wall-2', kind: 'wall' }, { id: 'wall-3', kind: 'wall' }, { id: 'wall-4', kind: 'wall' },
        { id: 'floor-1', kind: 'floor' },
      ],
      selected: 'card_boiler',
    });
    expect(JSON.stringify(env).length).toBeLessThan(1024);
  });
});

describe('validateEnvironment', () => {
  const good: Environment = {
    device: { profile: 'meta-vr-glasses', input: ['gaze', 'hands'], voice: true },
    anchorTargets: [{ id: 'user' }],
  };

  it('accepts a well-formed block, with any profile id and known traits', () => {
    expect(validateEnvironment(good).ok).toBe(true);
    expect(validateEnvironment({ ...good, device: { ...good.device, profile: 'galaxy-xr', traits: ['passthrough'] } }).ok).toBe(true);
  });

  it('rejects head or hand poses anywhere', () => {
    expect(validateEnvironment({ ...good, headPose: [0, 1.6, 0] }).ok).toBe(false);
    expect(validateEnvironment({ ...good, device: { ...good.device, handPose: {} } }).ok).toBe(false);
    expect(validateEnvironment({ ...good, anchorTargets: [{ id: 'table-1', position: [0, 0, 0] }] }).ok).toBe(false);
  });

  it('rejects bad shapes', () => {
    expect(validateEnvironment(null).ok).toBe(false);
    expect(validateEnvironment({ ...good, device: { ...good.device, profile: 'Not An Id' } }).ok).toBe(false);
    expect(validateEnvironment({ ...good, device: { ...good.device, traits: ['x-ray'] } }).ok).toBe(false);
    expect(validateEnvironment({ ...good, pointed: [{ id: 'point-1', secondsAgo: 2, position: [0, 0, 0] }] }).ok).toBe(false);
    expect(validateEnvironment({ ...good, pointed: [{ id: 'point-1', on: 'table-1', secondsAgo: 2 }] }).ok).toBe(true);
    expect(validateEnvironment({ ...good, device: { ...good.device, input: ['mouse'] } }).ok).toBe(false);
    expect(validateEnvironment({ ...good, device: { ...good.device, voice: 'yes' } }).ok).toBe(false);
    expect(validateEnvironment({ ...good, anchorTargets: 'user' }).ok).toBe(false);
    expect(validateEnvironment({ ...good, selected: 3 }).ok).toBe(false);
  });
});
