// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { EnvironmentTracker, describeEnvironment, describePointing, describeSelection, withoutRoom, type ActionEnvironment } from './environment.js';

const env: ActionEnvironment = {
  device: { profile: 'quest-3s', input: ['hands', 'controllers'], voice: true },
  anchorTargets: [{ id: 'user' }, { id: 'table-1', kind: 'table' }, { id: 'wall-1', kind: 'wall' }],
  selected: 'card_boiler',
};

describe('EnvironmentTracker', () => {
  it('describes the environment the first time, then only when it changes', () => {
    const t = new EnvironmentTracker();
    expect(t.describeIfChanged(env)).toBe(
      '[Environment] The user is in a headset: quest-3s (hands, controllers, voice). Anchor targets you can attach surfaces to: user, table-1 (table), wall-1 (wall).'
    );
    expect(t.describeIfChanged({ ...env })).toBeNull();
    // A selection change alone costs no environment tokens.
    expect(t.describeIfChanged({ ...env, selected: 'card_mot' })).toBeNull();
    const changed = t.describeIfChanged({ ...env, anchorTargets: [...env.anchorTargets!, { id: 'wall-2', kind: 'wall' }] });
    expect(changed).toContain('wall-2 (wall)');
  });

  it('ignores actions without an environment (2D clients)', () => {
    const t = new EnvironmentTracker();
    expect(t.describeIfChanged(undefined)).toBeNull();
  });

  it('describes again after reset', () => {
    const t = new EnvironmentTracker();
    t.describeIfChanged(env);
    t.reset();
    expect(t.describeIfChanged(env)).not.toBeNull();
  });
});

describe('describeEnvironment / describeSelection', () => {
  it('explains the device traits in plain words, whatever the device is called', () => {
    const text = describeEnvironment({ ...env, device: { profile: 'galaxy-xr', input: ['hands'], voice: true, traits: ['passthrough', 'narrow-view'] } });
    expect(text).toContain('galaxy-xr (hands, voice). They can see their room (passthrough)');
    expect(text).toContain('field of view is narrow');
    expect(describeEnvironment(env)).not.toContain('passthrough');
  });
  it('lists the targets beside or behind the user apart, as not usable now', () => {
    const text = describeEnvironment({ ...env, anchorTargets: [{ id: 'user' }, { id: 'wall-1', kind: 'wall' }, { id: 'wall-2', kind: 'wall', available: false }] });
    expect(text).toContain('attach surfaces to: user, wall-1 (wall).');
    expect(text).toContain('not usable for new surfaces: wall-2 (wall).');
  });
  it('handles sparse blocks', () => {
    expect(describeEnvironment({})).toContain('unknown device');
    expect(describeEnvironment({})).toContain(': user.');
  });
  it('describes what the user pointed at before the turn, oldest first, and nothing when they did not', () => {
    const text = describePointing({ pointed: [{ id: 'point-1', on: 'table-1', secondsAgo: 4.2 }, { id: 'point-2', label: 'red toy car', secondsAgo: 1 }] });
    expect(text).toBe(' Recently the user pointed at point-1 (a spot on table-1, 4 s before), then point-2 (the red toy car, 1 s before). If their words refer to it ("this", "that", "here"), it is what they mean.');
    expect(describePointing({ pointed: [{ id: 'point-3', on: 'table-1', label: 'desk', secondsAgo: 2 }] })).toContain('point-3 (a spot on the desk (table-1), 2 s before)');
    expect(describePointing(env)).toBe('');
    expect(describePointing(undefined)).toBe('');
  });

  it('mentions the selection only when present', () => {
    expect(describeSelection(env)).toBe(' The user\'s current selection is "card_boiler".');
    expect(describeSelection({ ...env, selected: undefined })).toBe('');
  });
});

describe('withoutRoom: what a thread may keep of a prompt', () => {
  it('drops the environment, spatial notes and pointing, keeping the words', () => {
    const env = { device: { profile: 'quest-3s' }, anchorTargets: [{ id: 'table-1', kind: 'table' }], pointed: [{ id: 'point-1', label: 'couch', on: 'table-1', secondsAgo: 2 }] } as never;
    const prompt = `${describeEnvironment(env)}\n[Spatial] The user moved "cards" onto the table (table-1).\n[Voice] The user said: "put this here"${describePointing(env)}`;
    expect(withoutRoom(prompt)).toBe('[Voice] The user said: "put this here"');
  });
});
