// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Moves where they meet other features (testing-guidance.md): a surface
 * minimized or in the recycle bin, a move then the bin, surfaces kept and
 * brought back in a new session, and the rules across every combination of
 * scope, kind, surface and catalog.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SurfaceManager } from './surface.js';
import { SurfaceShelf } from './surface-shelf.js';
import { getDataAtPath } from './data-path.js';
import { checkMove, matchesHolds, moveComponent, type MoveScope } from './move.js';
import { InstanceIndex, instanceKey, type DrawnInstance } from './instance-index.js';
import type { A2UIComponent, ComponentId, SurfaceId } from './protocol.js';

let manager: SurfaceManager;
let index: InstanceIndex;
let shelf: SurfaceShelf;

const id = (s: string) => s as SurfaceId;
const data = (surface: string, path: string) => getDataAtPath(manager.getSurface(id(surface))!.dataModel, path);

/** A surface with one Slot (`slot`) of task cards over `/<slot>`, both global. */
function makeSurface(surfaceId: string, slot: string, tasks: string[], catalogId = 'cat') {
  manager.createSurface({ surfaceId: id(surfaceId), catalogId: catalogId as never });
  manager.updateComponents(id(surfaceId), [
    { id: 'root', component: 'Column', children: [slot] },
    { id: slot, component: 'Slot', acceptScope: 'global', children: { componentId: 'task', path: `/${slot}` } },
    { id: 'task', component: 'Card', moveScope: 'global', title: { path: 'title' } },
  ] as unknown as A2UIComponent[]);
  manager.updateDataModel(id(surfaceId), `/${slot}`, tasks.map((title) => ({ title })));
  draw(surfaceId, slot);
}

/** Record what a renderer would have drawn for the surface. */
function draw(surfaceId: string, slot: string) {
  index.begin(surfaceId);
  const tasks = (data(surfaceId, `/${slot}`) as Array<{ title: string }>) ?? [];
  const inst = (componentId: string, type: string, parentKey: string | null, props: Record<string, unknown>, extra: Partial<DrawnInstance> = {}): DrawnInstance => ({
    componentId: componentId as ComponentId, type, parentKey, props, room: Infinity, movable: false,
    takes: (thing) => type === 'Slot' && thing.type === 'Card' && matchesHolds(undefined, thing), ...extra,
  });
  index.record(surfaceId, 'root', inst('root', 'Column', null, {}));
  index.record(surfaceId, slot, inst(slot, 'Slot', 'root', {}));
  tasks.forEach((t, i) => index.record(surfaceId, instanceKey('task', `/${slot}/${i}`), inst('task', 'Card', slot, { title: t.title }, { movable: true, path: `/${slot}/${i}` })));
}

const move = (fromSurface: string, fromKey: string, toSurface: string, toKey: string) =>
  moveComponent(manager, index, { surfaceId: fromSurface, key: fromKey }, { surfaceId: toSurface, key: toKey }, 99);

beforeEach(() => {
  manager = new SurfaceManager();
  index = new InstanceIndex();
  shelf = new SurfaceShelf(manager, { sendAction: () => {}, sendError: () => {} });
  makeSurface('week', 'mon', ['Milk', 'Bread']);
  makeSurface('later', 'later', ['Dentist']);
});

describe('a move and a minimized surface', () => {
  it('is refused into a minimized surface, and goes through once it is shown again', () => {
    shelf.minimize('later');
    expect(move('week', 'task@/mon/0', 'later', 'later')).toBe('hidden');
    expect(data('week', '/mon')).toHaveLength(2);
    shelf.restore('later');
    expect(move('week', 'task@/mon/0', 'later', 'later')).toMatchObject({ to: { surfaceId: 'later', parent: 'later' } });
    expect(data('later', '/later')).toEqual([{ title: 'Dentist' }, { title: 'Milk' }]);
  });

  it('is refused out of a minimized surface', () => {
    shelf.minimize('week');
    expect(move('week', 'task@/mon/0', 'later', 'later')).toBe('hidden');
    expect(data('later', '/later')).toHaveLength(1);
  });
});

describe('a move and the recycle bin', () => {
  it('is refused into or out of a surface in the bin (it is gone from the page)', () => {
    shelf.delete('later');
    index.forget('later');
    expect(move('week', 'task@/mon/0', 'later', 'later')).toBe('not-accepted');
    expect(data('week', '/mon')).toHaveLength(2);
  });

  it('brings a surface back from the bin as it was when deleted: what had moved out of it stays moved', () => {
    expect(move('week', 'task@/mon/1', 'later', 'later')).not.toBeTypeOf('string');
    shelf.delete('week');
    index.forget('week');
    shelf.restoreFromBin('week');
    expect(data('week', '/mon')).toEqual([{ title: 'Milk' }]);
    expect(data('later', '/later')).toEqual([{ title: 'Dentist' }, { title: 'Bread' }]);
  });
});

describe('a move, kept and brought back in a new session', () => {
  it('comes back where it was moved to, drawn by the target\'s own template', () => {
    move('week', 'task@/mon/0', 'later', 'later');
    const kept = manager.snapshot();
    const next = new SurfaceManager();
    next.restore(kept);
    expect(getDataAtPath(next.getSurface(id('week'))!.dataModel, '/mon')).toEqual([{ title: 'Bread' }]);
    expect(getDataAtPath(next.getSurface(id('later'))!.dataModel, '/later')).toEqual([{ title: 'Dentist' }, { title: 'Milk' }]);
    expect(next.getSurface(id('later'))!.components.has('task' as ComponentId)).toBe(true);
  });
});

describe('the rules across every combination', () => {
  const scopes: MoveScope[] = ['local', 'global'];
  for (const thingScope of scopes) for (const targetScope of scopes) for (const fromList of [true, false]) for (const toList of [true, false])
    for (const sameSurface of [true, false]) for (const sameCatalog of [true, false]) {
      if (sameSurface && !sameCatalog) continue; // one surface has one catalog
      const allowed = fromList === toList && (sameSurface || (thingScope === 'global' && targetScope === 'global' && sameCatalog));
      it(`${thingScope} ${fromList ? 'list item' : 'fixed child'} into a ${targetScope} ${toList ? 'list' : 'fixed'} container, ${sameSurface ? 'same surface' : `other surface, ${sameCatalog ? 'same' : 'other'} catalog`}: ${allowed ? 'moves' : 'refused'}`, () => {
        const refusal = checkMove(
          { type: 'Card', props: {}, scope: thingScope, surfaceId: 'a', catalogId: 'cat', componentId: 'x', fromList, ...(fromList ? { path: '/l/0' } : {}) },
          { takes: () => true, scope: targetScope, surfaceId: sameSurface ? 'a' : 'b', catalogId: sameCatalog ? 'cat' : 'other', list: toList, room: Infinity, hasComponent: () => false },
        );
        if (allowed) expect(refusal).toBeNull();
        else expect(refusal).not.toBeNull();
      });
    }
});
