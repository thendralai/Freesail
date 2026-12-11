// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { Group, Pressed, World } from '@iwsdk/core';
import { onGesture, type SpatialGesture } from '@freesail/xr';
import { FreesailId } from '../ecs.js';
import { FreesailPressable, PressSystem, registerPressable } from './press.js';
import { targetName } from './gesture-target.js';

describe('gestures from IWSDK input', () => {
  it('reports presses on Freesail entities, with what they were on and how long', () => {
    const world = new World();
    for (const c of [FreesailId, FreesailPressable, Pressed]) world.registerComponent(c);
    world.registerSystem(PressSystem);
    const e = world.createTransformEntity(new Group());
    e.addComponent(FreesailId, { surfaceId: '__assistant', componentId: 'root', key: 'root', component: 'Assistant' });
    registerPressable(e, {});
    const seen: SpatialGesture[] = [];
    const stop = onGesture((g) => seen.push(g));
    e.addComponent(Pressed);
    e.removeComponent(Pressed);
    stop();
    expect(seen.map((g) => g.kind)).toEqual(['press', 'release']);
    expect(seen[0]!.target).toEqual({ surfaceId: '__assistant', componentId: 'root', key: 'root', component: 'Assistant' });
    expect(seen[1]!.heldMs).toBeGreaterThanOrEqual(0);
    expect(targetName(e)).toBe('__assistant/root');
  });
});
