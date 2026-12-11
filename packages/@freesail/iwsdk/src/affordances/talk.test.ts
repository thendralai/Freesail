// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, beforeEach } from 'vitest';
import { Group, PokeInteractable, Pressed, RayInteractable, World, type Entity } from '@iwsdk/core';
import type { Conversation } from '@freesail/voice';
import { FreesailPressable, PressSystem } from './press.js';
import { registerTalkTarget } from './talk.js';

describe('registerTalkTarget', () => {
  let world: World;
  let entity: Entity;
  let calls: string[];
  const conversation = {
    hold: () => calls.push('hold'),
    release: () => calls.push('release'),
    toggle: () => calls.push('toggle'),
  } as unknown as Conversation;
  const press = () => entity.addComponent(Pressed);
  const letGo = () => entity.removeComponent(Pressed);

  beforeEach(() => {
    calls = [];
    world = new World();
    for (const c of [FreesailPressable, RayInteractable, PokeInteractable, Pressed]) world.registerComponent(c);
    world.registerSystem(PressSystem);
    entity = world.createTransformEntity(new Group());
  });

  it('is near and far operable: poke, and point and pinch', () => {
    registerTalkTarget(entity, conversation);
    expect(entity.hasComponent(RayInteractable)).toBe(true);
    expect(entity.hasComponent(PokeInteractable)).toBe(true);
  });

  it('hold: talks while pressed and sends on letting go', () => {
    registerTalkTarget(entity, conversation);
    press();
    expect(calls).toEqual(['hold']);
    letGo();
    expect(calls).toEqual(['hold', 'release']);
  });

  it('toggle: each press switches, letting go does nothing', () => {
    let pressed = 0;
    registerTalkTarget(entity, conversation, { mode: 'toggle', onPress: () => pressed++ });
    press();
    letGo();
    press();
    letGo();
    expect(calls).toEqual(['toggle', 'toggle']);
    expect(pressed).toBe(2);
  });

  it('can be undone', () => {
    const undo = registerTalkTarget(entity, conversation);
    undo();
    press();
    expect(calls).toEqual([]);
  });
});
