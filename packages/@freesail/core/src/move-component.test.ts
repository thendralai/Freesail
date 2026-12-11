// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * The move itself (core's `moveComponent`, `moveByRequest`) on real surfaces:
 * what each surface holds afterwards, components and data, and that a refused
 * move changes nothing. The lookup walks each surface's tree as a renderer
 * draws it: fixed children keyed by id, template items by their data path.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SurfaceManager } from './surface.js';
import { getDataAtPath } from './data-path.js';
import { matchesHolds, moveByRequest, moveComponent, type InstanceInfo, type InstanceLookup } from './move.js';
import type { A2UIComponent, ComponentId, SurfaceId } from './protocol.js';

const MOVABLE = new Set(['Card']);
const ACCEPTS: Record<string, string[]> = { Slot: ['Card'] };

/** What a renderer would have drawn: every instance on every surface, keyed as a renderer keys them. */
function drawn(manager: SurfaceManager): InstanceLookup {
  const all = new Map<string, Map<string, InstanceInfo>>();
  for (const surface of manager.getAllSurfaces()) {
    const out = new Map<string, InstanceInfo>();
    const visit = (id: string, parentKey: string | null, key: string, path?: string) => {
      const c = surface.components.get(id as ComponentId) as Record<string, unknown> | undefined;
      if (!c) return;
      const type = String(c['component']);
      const props = { ...c };
      const children = c['children'];
      const capacity = typeof c['capacity'] === 'number' ? (c['capacity'] as number) : Infinity;
      let held = 0;
      if (Array.isArray(children)) held = children.length;
      else if (children && typeof children === 'object') {
        const list = getDataAtPath(surface.dataModel, (children as { path: string }).path);
        held = Array.isArray(list) ? list.length : 0;
      }
      out.set(key, {
        componentId: id as ComponentId,
        type,
        parentKey,
        ...(path ? { path } : {}),
        props,
        movable: MOVABLE.has(type),
        room: capacity - held,
        takes: (thing) => (ACCEPTS[type] ?? []).includes(thing.type) &&
          matchesHolds(c['holds'] as string[] | undefined, { componentId: thing.componentId, ...(thing.path ? { path: thing.path } : {}) }),
      });
      if (Array.isArray(children)) for (const child of children) visit(String(child), key, String(child));
      else if (children && typeof children === 'object') {
        const t = children as { componentId: string; path: string };
        const list = getDataAtPath(surface.dataModel, t.path);
        if (Array.isArray(list)) list.forEach((_, i) => visit(t.componentId, key, `${t.componentId}@${t.path}/${i}`, `${t.path}/${i}`));
      }
    };
    visit('root', null, 'root');
    all.set(String(surface.id), out);
  }
  return {
    instance: (surfaceId, key) => all.get(surfaceId)?.get(key),
    keyOf: (surfaceId, ref) => {
      const found = [...(all.get(surfaceId)?.entries() ?? [])].filter(([, i]) =>
        ref.path !== undefined ? i.path === ref.path : i.componentId === ref.componentId && i.path === undefined);
      return found.length === 1 ? found[0]![0] : undefined;
    },
  };
}

let manager: SurfaceManager;
afterEach(() => manager?.dispose());

function surface(id: string, components: Array<Record<string, unknown>>, data: Record<string, unknown> = {}, catalogId = 'cat') {
  manager.createSurface({ surfaceId: id as SurfaceId, catalogId: catalogId as never });
  manager.updateComponents(id as SurfaceId, components as unknown as A2UIComponent[]);
  for (const [path, value] of Object.entries(data)) manager.updateDataModel(id as SurfaceId, `/${path}`, value);
}

const data = (id: string, path: string) => getDataAtPath(manager.getSurface(id as SurfaceId)!.dataModel, path);
const children = (id: string, component: string) =>
  (manager.getSurface(id as SurfaceId)!.components.get(component as ComponentId) as Record<string, unknown> | undefined)?.['children'];
const has = (id: string, component: string) => manager.getSurface(id as SurfaceId)!.components.has(component as ComponentId);

/** A week of two days, each a Slot over its own list of tasks drawn by the same task card. */
function week(id = 'week', scope: 'local' | 'global' = 'local') {
  surface(id, [
    { id: 'root', component: 'Column', children: ['mon', 'tue'] },
    { id: 'mon', component: 'Slot', acceptScope: scope, children: { componentId: 'task', path: '/mon' } },
    { id: 'tue', component: 'Slot', acceptScope: scope, children: { componentId: 'task', path: '/tue' } },
    { id: 'task', component: 'Card', moveScope: scope, title: { path: 'title' } },
  ], { mon: [{ title: 'Milk' }, { title: 'Bread' }], tue: [{ title: 'Post' }] });
}

describe('moveComponent: a list item', () => {
  it('moves to another list on the same surface, at its index', () => {
    manager = new SurfaceManager();
    week();
    const result = moveComponent(manager, drawn(manager), { surfaceId: 'week', key: 'task@/mon/0' }, { surfaceId: 'week', key: 'tue' }, 0);
    expect(result).toEqual({ from: { surfaceId: 'week', parent: 'mon' }, to: { surfaceId: 'week', parent: 'tue', index: 0 } });
    expect(data('week', '/mon')).toEqual([{ title: 'Bread' }]);
    expect(data('week', '/tue')).toEqual([{ title: 'Milk' }, { title: 'Post' }]);
  });

  it('reorders within its own list, needing no room', () => {
    manager = new SurfaceManager();
    week();
    const result = moveComponent(manager, drawn(manager), { surfaceId: 'week', key: 'task@/mon/0' }, { surfaceId: 'week', key: 'mon' }, 1);
    expect(result).toMatchObject({ to: { parent: 'mon', index: 1 } });
    expect(data('week', '/mon')).toEqual([{ title: 'Bread' }, { title: 'Milk' }]);
  });

  it('moves to another surface when both sides are global', () => {
    manager = new SurfaceManager();
    week('week', 'global');
    surface('later', [
      { id: 'root', component: 'Slot', acceptScope: 'global', children: { componentId: 'later_task', path: '/later' } },
      { id: 'later_task', component: 'Card', moveScope: 'global', title: { path: 'title' } },
    ], { later: [] });
    const result = moveComponent(manager, drawn(manager), { surfaceId: 'week', key: 'task@/tue/0' }, { surfaceId: 'later', key: 'root' }, 99);
    expect(result).toEqual({ from: { surfaceId: 'week', parent: 'tue' }, to: { surfaceId: 'later', parent: 'root', index: 0 } });
    expect(data('week', '/tue')).toEqual([]);
    expect(data('later', '/later')).toEqual([{ title: 'Post' }]);
  });

  it('is refused across surfaces unless both sides are global, and changes nothing', () => {
    manager = new SurfaceManager();
    week('week', 'local');
    surface('later', [
      { id: 'root', component: 'Slot', acceptScope: 'global', children: { componentId: 'later_task', path: '/later' } },
      { id: 'later_task', component: 'Card', title: { path: 'title' } },
    ], { later: [] });
    expect(moveComponent(manager, drawn(manager), { surfaceId: 'week', key: 'task@/tue/0' }, { surfaceId: 'later', key: 'root' }, 0)).toBe('scope');
    expect(data('week', '/tue')).toEqual([{ title: 'Post' }]);
    expect(data('later', '/later')).toEqual([]);
  });

  it('is refused by a full container and by a holds that does not match', () => {
    manager = new SurfaceManager();
    surface('s', [
      { id: 'root', component: 'Column', children: ['a', 'b', 'c'] },
      { id: 'a', component: 'Slot', children: { componentId: 'card', path: '/a' } },
      { id: 'b', component: 'Slot', capacity: 1, children: { componentId: 'card', path: '/b' } },
      { id: 'c', component: 'Slot', holds: ['/b/*'], children: { componentId: 'card', path: '/c' } },
      { id: 'card', component: 'Card', title: { path: 'title' } },
    ], { a: [{ title: 'One' }], b: [{ title: 'Two' }], c: [] });
    const lookup = drawn(manager);
    expect(moveComponent(manager, lookup, { surfaceId: 's', key: 'card@/a/0' }, { surfaceId: 's', key: 'b' }, 0)).toBe('full');
    expect(moveComponent(manager, lookup, { surfaceId: 's', key: 'card@/a/0' }, { surfaceId: 's', key: 'c' }, 0)).toBe('not-accepted');
    expect(data('s', '/a')).toEqual([{ title: 'One' }]);
    expect(data('s', '/b')).toEqual([{ title: 'Two' }]);
    expect(data('s', '/c')).toEqual([]);
  });

  it('is refused into fixed children (lists to lists)', () => {
    manager = new SurfaceManager();
    surface('s', [
      { id: 'root', component: 'Column', children: ['a', 'fixed'] },
      { id: 'a', component: 'Slot', children: { componentId: 'card', path: '/a' } },
      { id: 'fixed', component: 'Slot', children: [] },
      { id: 'card', component: 'Card', title: { path: 'title' } },
    ], { a: [{ title: 'One' }] });
    expect(moveComponent(manager, drawn(manager), { surfaceId: 's', key: 'card@/a/0' }, { surfaceId: 's', key: 'fixed' }, 0)).toBe('kind');
    expect(data('s', '/a')).toEqual([{ title: 'One' }]);
  });

  it('checks only, changing nothing, in a dry run', () => {
    manager = new SurfaceManager();
    week();
    const result = moveComponent(manager, drawn(manager), { surfaceId: 'week', key: 'task@/mon/0' }, { surfaceId: 'week', key: 'tue' }, 0, true);
    expect(typeof result).toBe('object');
    expect(data('week', '/mon')).toEqual([{ title: 'Milk' }, { title: 'Bread' }]);
    expect(data('week', '/tue')).toEqual([{ title: 'Post' }]);
  });
});

describe('moveComponent: a fixed child', () => {
  function tray(id: string, scope: 'local' | 'global', extra: Array<Record<string, unknown>> = []) {
    surface(id, [
      { id: 'root', component: 'Column', children: ['left', 'right', ...extra.map((c) => String(c['id']))] },
      { id: 'left', component: 'Slot', acceptScope: scope, children: ['note'] },
      { id: 'right', component: 'Slot', acceptScope: scope, children: [] },
      { id: 'note', component: 'Card', moveScope: scope, title: { path: '/note/title' }, children: ['note_text'] },
      { id: 'note_text', component: 'Text', text: { path: '/shared/caption' } },
      ...extra,
    ], { note: { title: 'Call Sam' }, shared: { caption: 'Today' } });
  }

  it('moves between containers on the same surface', () => {
    manager = new SurfaceManager();
    tray('s', 'local');
    const result = moveComponent(manager, drawn(manager), { surfaceId: 's', key: 'note' }, { surfaceId: 's', key: 'right' }, 0);
    expect(result).toEqual({ from: { surfaceId: 's', parent: 'left' }, to: { surfaceId: 's', parent: 'right', index: 0 } });
    expect(children('s', 'left')).toEqual([]);
    expect(children('s', 'right')).toEqual(['note']);
    expect(data('s', '/note/title')).toBe('Call Sam');
  });

  it('takes its subtree and the data only it uses to another surface; shared data is copied', () => {
    manager = new SurfaceManager();
    // Something staying behind also reads /shared/caption, so it is copied, not moved.
    tray('a', 'global', [{ id: 'footer', component: 'Text', text: { path: '/shared/caption' } }]);
    surface('b', [
      { id: 'root', component: 'Slot', acceptScope: 'global', children: [] },
    ]);
    const result = moveComponent(manager, drawn(manager), { surfaceId: 'a', key: 'note' }, { surfaceId: 'b', key: 'root' }, 0);
    expect(result).toEqual({ from: { surfaceId: 'a', parent: 'left' }, to: { surfaceId: 'b', parent: 'root', index: 0 } });
    expect(children('b', 'root')).toEqual(['note']);
    expect(has('b', 'note') && has('b', 'note_text')).toBe(true);
    expect(has('a', 'note') || has('a', 'note_text')).toBe(false);
    expect(children('a', 'left')).toEqual([]);
    expect(data('b', '/note/title')).toBe('Call Sam');
    expect(data('a', '/note/title')).toBeNull();
    expect(data('b', '/shared/caption')).toBe('Today');
    expect(data('a', '/shared/caption')).toBe('Today');
  });

  it('is refused into a surface that already has a component with its id, and across catalogs', () => {
    manager = new SurfaceManager();
    tray('a', 'global');
    surface('b', [
      { id: 'root', component: 'Column', children: ['slot', 'note'] },
      { id: 'slot', component: 'Slot', acceptScope: 'global', children: [] },
      { id: 'note', component: 'Text', text: 'Mine' },
    ]);
    surface('c', [{ id: 'root', component: 'Slot', acceptScope: 'global', children: [] }], {}, 'other');
    const lookup = drawn(manager);
    expect(moveComponent(manager, lookup, { surfaceId: 'a', key: 'note' }, { surfaceId: 'b', key: 'slot' }, 0)).toBe('id-clash');
    expect(moveComponent(manager, lookup, { surfaceId: 'a', key: 'note' }, { surfaceId: 'c', key: 'root' }, 0)).toBe('catalog');
    expect(children('a', 'left')).toEqual(['note']);
    expect(children('b', 'slot')).toEqual([]);
  });

  it('is refused for something that does not move', () => {
    manager = new SurfaceManager();
    tray('s', 'local');
    expect(moveComponent(manager, drawn(manager), { surfaceId: 's', key: 'note_text' }, { surfaceId: 's', key: 'right' }, 0)).toBe('not-accepted');
    expect(children('s', 'note')).toEqual(['note_text']);
  });
});

describe('moveByRequest', () => {
  it('finds what a function names among what is drawn, and moves it as a hand would', () => {
    manager = new SurfaceManager();
    week();
    const lookup = drawn(manager);
    expect(moveByRequest(manager, lookup, 'week', { _effect: 'moveComponent', item: '/mon/1', to: 'tue' }))
      .toEqual({ from: { surfaceId: 'week', parent: 'mon' }, to: { surfaceId: 'week', parent: 'tue', index: 1 } });
    expect(data('week', '/tue')).toEqual([{ title: 'Post' }, { title: 'Bread' }]);
  });

  it('says what it could not find', () => {
    manager = new SurfaceManager();
    week();
    const lookup = drawn(manager);
    expect(moveByRequest(manager, lookup, 'week', { _effect: 'moveComponent', item: '/mon/9', to: 'tue' })).toBe('unknown-component');
    expect(moveByRequest(manager, lookup, 'week', { _effect: 'moveComponent', item: '/mon/0', to: 'nowhere' })).toBe('unknown-slot');
    expect(moveByRequest(manager, lookup, 'gone', { _effect: 'moveComponent', item: '/mon/0', to: 'tue' })).toBe('unknown-surface');
  });
});
