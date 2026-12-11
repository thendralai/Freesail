// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import type { A2UIComponent } from './protocol.js';
import { boundPaths, checkMove, listItem, matchesHolds, moveChild, planMove, subtree, type MoveTarget, type MovingThing } from './move.js';

const card: MovingThing = { type: 'Card', props: {}, scope: 'local', surfaceId: 'cards', catalogId: 'xr', componentId: 'fruit' };
const day: MoveTarget = { takes: (t) => t.type === 'Card', scope: 'local', surfaceId: 'cards', catalogId: 'xr', room: Infinity, hasComponent: () => false };

describe('checkMove', () => {
  it('lets a card onto something that holds cards, in its own surface', () => {
    expect(checkMove(card, day)).toBeNull();
  });

  it('refuses what the target does not hold (a block at a ball socket), or has no room for', () => {
    expect(checkMove({ ...card, type: 'Piece' }, day)).toBe('not-accepted');
    const ballSocket = { ...day, takes: (t: MovingThing) => t.type === 'Piece' && t.props['variant'] === 'ball' };
    expect(checkMove({ ...card, type: 'Piece', props: { variant: 'ball' } }, ballSocket)).toBeNull();
    expect(checkMove({ ...card, type: 'Piece', props: { variant: 'block' } }, ballSocket)).toBe('not-accepted');
    expect(checkMove(card, { ...day, room: 0 })).toBe('full');
  });

  it('crosses surfaces only when both sides allow it, and never catalogs', () => {
    const wall = { ...day, surfaceId: 'week' };
    expect(checkMove(card, wall)).toBe('scope');
    expect(checkMove({ ...card, scope: 'global' }, wall)).toBe('scope');
    expect(checkMove({ ...card, scope: 'global' }, { ...wall, scope: 'global' })).toBeNull();
    expect(checkMove(card, { ...day, catalogId: 'other' })).toBe('catalog');
  });

  it('moves lists to lists (whatever the templates are called), and fixed children to fixed ones', () => {
    const item = { ...card, fromList: true };
    expect(checkMove(item, { ...day, list: true })).toBeNull();
    expect(checkMove(item, day)).toBe('kind');
    expect(checkMove(card, { ...day, list: true })).toBe('kind');
  });

  it('refuses a fixed child whose id is already used in the target surface', () => {
    const wall = { ...day, surfaceId: 'week', scope: 'global' as const, hasComponent: (id: string) => id === 'fruit' };
    expect(checkMove({ ...card, scope: 'global' }, wall)).toBe('id-clash');
  });
});

describe('what travels with a move', () => {
  const components = new Map<string, A2UIComponent>([
    ['root', { id: 'root', component: 'Column', children: ['fruit', 'mum', 'list'] }],
    ['fruit', { id: 'fruit', component: 'Card', title: { path: '/fruit/title' }, detail: { path: '/theme/tagline' }, children: ['pic'] }],
    ['pic', { id: 'pic', component: 'Image', url: { path: '/fruit/picture' } }],
    ['mum', { id: 'mum', component: 'Card', title: 'Call mum', detail: { path: '/theme/tagline' } }],
    ['list', { id: 'list', component: 'FluidGrid', children: { componentId: 'task', path: '/tasks' } }],
    ['task', { id: 'task', component: 'Card', title: { path: 'title' }, action: { event: { name: 'moved', context: { id: { path: 'id' } } } } }],
  ] as Array<[string, A2UIComponent]>);

  it('finds a component and everything under it', () => {
    expect([...subtree(components, 'fruit')].sort()).toEqual(['fruit', 'pic']);
    expect([...subtree(components, 'list')].sort()).toEqual(['list', 'task']);
  });

  it('finds the absolute paths a component binds, and the list its template is made from (never relative ones)', () => {
    expect(boundPaths(components.get('fruit')!).sort()).toEqual(['/fruit/title', '/theme/tagline']);
    expect(boundPaths(components.get('list')!)).toEqual(['/tasks']);
    expect(boundPaths(components.get('task')!)).toEqual([]);
  });

  it('moves the data only what moves uses, and copies what others still use', () => {
    const plan = planMove(components, 'fruit');
    expect(plan.travel).toEqual(['/fruit/picture', '/fruit/title']);
    expect(plan.copy).toEqual(['/theme/tagline']);
    expect(plan.components).toEqual({ travel: ['fruit', 'pic'], copy: [] });
  });

  it('copies a template component that a container staying behind also uses', () => {
    const shared = new Map(components);
    shared.set('other', { id: 'other', component: 'Row', children: { componentId: 'task', path: '/later' } } as A2UIComponent);
    expect(planMove(shared, 'list').components).toEqual({ travel: ['list'], copy: ['task'] });
  });
});

describe('list items and children', () => {
  it('reads a list item\'s place from its path', () => {
    expect(listItem('/tasks/2')).toEqual({ list: '/tasks', index: 2 });
    expect(listItem('/days/2026-10-31/0')).toEqual({ list: '/days/2026-10-31', index: 0 });
    expect(listItem('/tasks')).toBeNull();
  });

  it('moves a child between children lists, or within one, at the drop position', () => {
    expect(moveChild(['a', 'b'], ['c'], 'b', 0, false)).toEqual({ from: ['a'], to: ['b', 'c'] });
    expect(moveChild(['a', 'b', 'c'], [], 'a', 2, true)).toEqual({ from: ['b', 'c', 'a'], to: ['b', 'c', 'a'] });
    expect(moveChild(['a'], ['c'], 'a', 9, false).to).toEqual(['c', 'a']);
  });
});

describe('holds: which particular things a container takes', () => {
  it('takes anything when it says nothing, or "*"', () => {
    expect(matchesHolds(undefined, { componentId: 'marble_blue' })).toBe(true);
    expect(matchesHolds(['*'], { componentId: 'marble_blue' })).toBe(true);
  });

  it('takes one thing by id, or a family by wildcard', () => {
    expect(matchesHolds(['marble_blue'], { componentId: 'marble_blue' })).toBe(true);
    expect(matchesHolds(['marble_blue'], { componentId: 'marble_red' })).toBe(false);
    expect(matchesHolds(['marble_*'], { componentId: 'marble_red' })).toBe(true);
    expect(matchesHolds(['marble_*'], { componentId: 'ball' })).toBe(false);
  });

  it('takes every item made from a list, and only those', () => {
    expect(matchesHolds(['/marbles/*'], { componentId: 'marble', path: '/marbles/3' })).toBe(true);
    expect(matchesHolds(['/marbles/*'], { componentId: 'marble', path: '/stones/0' })).toBe(false);
    expect(matchesHolds(['/marbles/*'], { componentId: 'marble' })).toBe(false); // a fixed child is not a list item
  });
});

