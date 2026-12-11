// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * The standard catalog's Slot, Card's moveScope and action, and the
 * moveComponent function (29 Nov 2026), as the gateway checks what the agent
 * sends: the catalog the React and Lit clients register, read as built.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { agentMayCall, parseCatalog, validateComponent, validateFunctionCall } from './converter.js';

const catalog = parseCatalog(JSON.parse(readFileSync(new URL('../../standard-catalog/src/standard-catalog.json', import.meta.url), 'utf8')));

describe('the standard catalog\'s Slot', () => {
  it('takes fixed children or a template over a data list, with its settings', () => {
    expect(validateComponent(catalog, 'Slot', { id: 'done', component: 'Slot', children: ['task_1', 'task_2'] }).valid).toBe(true);
    expect(validateComponent(catalog, 'Slot', {
      id: 'mon', component: 'Slot', children: { componentId: 'task', path: '/days/mon' },
      direction: 'horizontal', holds: ['/days/*', 'task_*'], capacity: 5, label: 'Monday', color: 'blue', acceptScope: 'global',
    }).valid).toBe(true);
  });

  it('refuses what is the headset\'s alone (a variant, a size) and needs its children', () => {
    expect(validateComponent(catalog, 'Slot', { id: 's', component: 'Slot', children: [], variant: 'bucket' }).valid).toBe(false);
    expect(validateComponent(catalog, 'Slot', { id: 's', component: 'Slot', children: [], size: 'm' }).valid).toBe(false);
    expect(validateComponent(catalog, 'Slot', { id: 's', component: 'Slot' }).valid).toBe(false);
    expect(validateComponent(catalog, 'Slot', { id: 's', component: 'Slot', children: [], acceptScope: 'everywhere' }).valid).toBe(false);
  });
});

describe('a Card that moves', () => {
  it('takes a moveScope and an action sent when it moves', () => {
    expect(validateComponent(catalog, 'Card', {
      id: 'task', component: 'Card', child: 'task_text', moveScope: 'global',
      action: { event: { name: 'task_moved', context: { id: { path: 'id' } } } },
    }).valid).toBe(true);
    expect(validateComponent(catalog, 'Card', { id: 'task', component: 'Card', child: 'task_text', moveScope: 'anywhere' }).valid).toBe(false);
  });
});

describe('moveComponent', () => {
  it('is the agent\'s to call, with a list item or a component and the Slot it goes into', () => {
    expect(agentMayCall(catalog, 'moveComponent')).toBe(true);
    expect(validateFunctionCall(catalog, 'moveComponent', { item: '/days/mon/0', to: 'tue', index: 0 }).valid).toBe(true);
    expect(validateFunctionCall(catalog, 'moveComponent', { component: 'note', to: 'later', toSurfaceId: 'board_2' }).valid).toBe(true);
    expect(validateFunctionCall(catalog, 'moveComponent', { item: '/days/mon/0' }).valid).toBe(false);
    expect(validateFunctionCall(catalog, 'moveComponent', { item: '/days/mon/0', to: 'tue', index: -1 }).valid).toBe(false);
  });
});
