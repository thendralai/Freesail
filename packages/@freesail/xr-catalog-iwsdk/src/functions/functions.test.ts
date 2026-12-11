// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import schema from './functions.json' with { type: 'json' };
import { gt, lte, moveComponent, pluralize, sum, xrCatalogFunctions } from './functions.js';

describe('XR catalog functions', () => {
  it('implements every function the catalog offers, and no other', () => {
    expect(Object.keys(xrCatalogFunctions).sort()).toEqual(Object.keys(schema.functions).sort());
  });

  it('offers the standard catalog\'s functions that suit a headset, with the same schemas', async () => {
    const standard = (await import('../../../standard-catalog/src/functions/functions.json', { with: { type: 'json' } })).default.functions as Record<string, unknown>;
    const own = ['moveComponent'];
    for (const [name, def] of Object.entries(schema.functions)) if (!own.includes(name)) expect(def, name).toEqual(standard[name]);
    expect(Object.keys(schema.functions)).not.toContain('openUrl');
    expect(Object.keys(schema.functions)).not.toContain('regex');
  });

  it('checks a day\'s load on the headset: its tasks\' effort against the hours free', () => {
    const tuesday = [{ title: 'Boiler', effort: 1.5 }, { title: 'Report', effort: 3 }, { title: 'Present', effort: 0.5 }];
    expect(sum(tuesday, 'effort')).toBe(5);
    expect(gt(sum(tuesday, 'effort'), 4)).toBe(true);
    expect(lte(sum(tuesday, 'effort'), 6)).toBe(true);
    expect(pluralize(tuesday.length, { one: 'task', other: 'tasks' })).toBe('tasks');
  });

  it('compares dates, so a task placed after its deadline can be marked', () => {
    expect(gt('2026-11-06', '2026-11-05')).toBe(true);
    expect(lte('2026-11-05', '2026-11-05')).toBe(true);
  });

  it('offers moveComponent as the one function the agent may call: it names a move for the host to make', () => {
    const agentCalls = Object.entries(schema.functions).filter(([, d]) => (d as { allowedCallers?: string }).allowedCallers === 'rendererOrAgent').map(([n]) => n);
    expect(agentCalls).toEqual(['moveComponent']);
    expect(moveComponent(undefined, '/tasks/0', 'tue', 'week', 2)).toEqual({ _effect: 'moveComponent', item: '/tasks/0', to: 'tue', toSurfaceId: 'week', index: 2 });
    expect(moveComponent('bike', undefined, 'tue')).toEqual({ _effect: 'moveComponent', component: 'bike', to: 'tue' });
    // Both, or neither, of component and item: no move.
    expect(moveComponent('bike', '/tasks/0', 'tue')).toBeUndefined();
    expect(moveComponent(undefined, undefined, 'tue')).toBeUndefined();
  });
});
