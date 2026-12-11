// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, vi } from 'vitest';
import { createSurfaceManager } from './surface.js';
import { SurfaceShelf } from './surface-shelf.js';
import {
  ThreadSurfaceKeeper,
  THREAD_BIN_KEY,
  THREAD_SAVED_AT_KEY,
  THREAD_SURFACES_KEY,
  forgetThreadSurfaces,
  surfacesRestoredContext,
} from './thread-surfaces.js';
import type { A2UIComponent, SurfaceId } from './protocol.js';

const id = (s: string) => s as SurfaceId;

const memory = (entries: Record<string, string> = {}) => {
  const m = new Map(Object.entries(entries));
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } };
};

function session(storage: ReturnType<typeof memory>, extra: Partial<ConstructorParameters<typeof ThreadSurfaceKeeper>[0]> = {}) {
  const manager = createSurfaceManager();
  const shelf = new SurfaceShelf(manager, { sendAction: () => {}, sendError: () => {} });
  const keeper = new ThreadSurfaceKeeper({ threadId: 'th_1', storage, now: () => 500, ...extra });
  const make = (sid: string, catalogId = 'cat') => {
    manager.createSurface({ surfaceId: id(sid), catalogId });
    manager.updateComponents(id(sid), [{ id: 'root', component: 'Text', text: sid } as unknown as A2UIComponent]);
  };
  return { manager, shelf, keeper, make };
}

describe('ThreadSurfaceKeeper', () => {
  it("keeps the agent's surfaces and the bin, and brings them back in a new session", () => {
    const storage = memory();
    const a = session(storage);
    a.make('__chat'); a.make('week'); a.make('notes'); a.make('old');
    a.shelf.minimize('notes');
    a.shelf.delete('old');
    a.keeper.save(a.manager.snapshot(), a.shelf.binSnapshot());
    expect(JSON.parse(storage.m.get(`${THREAD_SURFACES_KEY}th_1`)!).map((s: { id: string }) => s.id)).toEqual(['week', 'notes']);
    expect(storage.m.get(`${THREAD_SAVED_AT_KEY}th_1`)).toBe('500');

    const b = session(storage);
    const back = b.keeper.bringBack(b.manager, b.shelf);
    expect(back).toEqual({ surfaces: ['week'], hidden: ['notes'], notes: [] });
    expect(b.manager.getSurface(id('week'))).toBeDefined();
    expect(b.manager.isHidden(id('notes'))).toBe(true);
    expect(b.shelf.bin().map((x) => x.surfaceId)).toEqual(['old']);
    expect(surfacesRestoredContext(back)).toEqual({ surfaces: ['week'], hidden: ['notes'] });
  });

  it("leaves the bin alone for a renderer without one", () => {
    const storage = memory({ [`${THREAD_BIN_KEY}th_1`]: '[1]' });
    const a = session(storage);
    a.make('week');
    a.keeper.save(a.manager.snapshot());
    expect(storage.m.get(`${THREAD_BIN_KEY}th_1`)).toBe('[1]');
  });

  it("brings back only catalogs this client draws, through the app's onSurfacesRestore", () => {
    const storage = memory();
    const a = session(storage);
    a.make('week'); a.make('map', 'other');
    a.keeper.save(a.manager.snapshot());
    const b = session(storage, {
      rendersCatalog: (c) => c === 'cat',
      onSurfacesRestore: (surfaces, now) => ({ surfaces, notes: [`Back on ${now.getTime()}.`] }),
    });
    expect(b.keeper.bringBack(b.manager)).toEqual({ surfaces: ['week'], hidden: [], notes: ['Back on 500.'] });
    expect(b.manager.getSurface(id('map'))).toBeUndefined();
  });

  it('tells the app of each save, with the bin and when', () => {
    const saved = vi.fn();
    const a = session(memory(), { onSurfacesSaved: saved });
    a.make('week');
    a.keeper.save(a.manager.snapshot(), []);
    expect(saved).toHaveBeenCalledWith('th_1', [expect.objectContaining({ id: 'week' })], { bin: [], savedAt: 500 });
  });

  it('brings back nothing from corrupt or missing storage, and says nothing', () => {
    const b = session(memory({ [`${THREAD_SURFACES_KEY}th_1`]: '{oops', [`${THREAD_BIN_KEY}th_1`]: 'nope' }));
    const back = b.keeper.bringBack(b.manager, b.shelf);
    expect(surfacesRestoredContext(back)).toBeNull();
    const none = new ThreadSurfaceKeeper({ threadId: 'th_1', storage: null });
    expect(none.bringBack(createSurfaceManager())).toEqual({ surfaces: [], hidden: [], notes: [] });
  });

  it('forgets what this browser kept for a thread', () => {
    const storage = memory({ [`${THREAD_SURFACES_KEY}th_1`]: '[]', [`${THREAD_BIN_KEY}th_1`]: '[]', [`${THREAD_SAVED_AT_KEY}th_1`]: '1', other: 'x' });
    forgetThreadSurfaces('th_1', storage);
    expect([...storage.m.keys()]).toEqual(['other']);
  });
});
