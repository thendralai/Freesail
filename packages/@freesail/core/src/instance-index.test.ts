// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { InstanceIndex, describeInstance, instanceKey } from './instance-index.js';
import type { MovingThing } from './move.js';

const card = { surfaceId: 's', componentId: 'task', type: 'Card', declarations: { movable: true } };
const slot = { surfaceId: 's', componentId: 'mon', type: 'Slot', key: 'mon', parentKey: 'root', declarations: { accepts: ['Card'] } };
const thing = (componentId: string, path?: string): MovingThing => ({ type: 'Card', props: {}, scope: 'local', surfaceId: 's', catalogId: 'c', componentId, ...(path ? { path } : {}) });

describe('describeInstance', () => {
  it('lets a card move only where it has somewhere to go: in a container that takes it, or with a moveScope', () => {
    const inSlot = describeInstance({ ...card, key: 'task@/mon/0', parentKey: 'mon', path: '/mon/0', props: {}, parentAccepts: ['Card'] });
    expect(inSlot.instance.movable).toBe(true);
    expect(inSlot.attrs).toEqual({ 'data-fs-surface': 's', 'data-fs-key': 'task@/mon/0', 'data-fs-parent': 'mon', 'data-fs-movable': '' });
    expect(describeInstance({ ...card, key: 'task', parentKey: 'col', props: {}, parentAccepts: [] }).instance.movable).toBe(false);
    expect(describeInstance({ ...card, key: 'task', parentKey: 'col', props: { moveScope: 'global' } }).instance.movable).toBe(true);
    // A type that doesn't move never does.
    expect(describeInstance({ ...card, declarations: {}, key: 'task', parentKey: 'mon', props: {}, parentAccepts: ['Card'] }).instance.movable).toBe(false);
  });

  it('makes a container take what its type accepts, narrowed by holds, up to its capacity', () => {
    const { instance, attrs } = describeInstance({ ...slot, props: { holds: ['/mon/*', 'task_*'], capacity: 3 }, held: 2 });
    expect(attrs['data-fs-container']).toBe('');
    expect(instance.room).toBe(1);
    expect(instance.takes(thing('task', '/mon/4'))).toBe(true);
    expect(instance.takes(thing('task_milk'))).toBe(true);
    expect(instance.takes(thing('task', '/tue/0'))).toBe(false);
    expect(instance.takes({ ...thing('task_milk'), type: 'Piece' })).toBe(false);
  });

  it('sends a moved card\'s own action with the move in its context', () => {
    const sent: Array<{ name: string; context: Record<string, unknown> }> = [];
    const { instance } = describeInstance({
      ...card, key: 'task@/mon/0', parentKey: 'mon', path: '/mon/0', props: {}, parentAccepts: ['Card'],
      action: { event: { name: 'task_moved', context: { id: { path: 'id' } } } },
      sendAction: (name, context) => sent.push({ name, context }),
    });
    const move = { from: { surfaceId: 's', parent: 'mon' }, to: { surfaceId: 's', parent: 'tue', index: 0 } };
    instance.moved!(move);
    expect(sent).toEqual([{ name: 'task_moved', context: { id: { path: 'id' }, move } }]);
    // No action of its own: nothing to send.
    expect(describeInstance({ ...card, key: 'k', parentKey: 'mon', props: {}, parentAccepts: ['Card'] }).instance.moved).toBeUndefined();
  });
});

describe('InstanceIndex', () => {
  it('finds a component or a list item when exactly one is drawn, and forgets a surface drawn afresh', () => {
    const index = new InstanceIndex();
    const info = (componentId: string, parentKey: string | null, path?: string) => describeInstance({ ...card, componentId, key: instanceKey(componentId, path), parentKey, props: {}, ...(path ? { path } : {}) }).instance;
    index.record('s', 'mon', info('mon', 'root'));
    index.record('s', instanceKey('task', '/mon/0'), info('task', 'mon', '/mon/0'));
    index.record('s', instanceKey('task', '/mon/1'), info('task', 'mon', '/mon/1'));
    expect(index.keyOf('s', { componentId: 'mon' })).toBe('mon');
    expect(index.keyOf('s', { path: '/mon/1' })).toBe('task@/mon/1');
    // Two of them are drawn from the template: by id alone, neither.
    expect(index.keyOf('s', { componentId: 'task' })).toBeUndefined();
    expect(index.childrenOf('s', 'mon')).toEqual(['task@/mon/0', 'task@/mon/1']);
    index.begin('s');
    expect(index.instance('s', 'mon')).toBeUndefined();
  });
});
