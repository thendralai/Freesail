// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createSurfaceManager, type SurfaceManager } from './surface.js';
import { SurfaceShelf } from './surface-shelf.js';
import type { A2UIComponent, DownstreamMessage, SurfaceId } from './protocol.js';

const id = (s: string) => s as SurfaceId;

function setup(binLimit?: number) {
  const manager = createSurfaceManager();
  const actions: Array<{ surfaceId: string; name: string; context: Record<string, unknown> }> = [];
  const errors: Array<{ surfaceId: string; code: string }> = [];
  const registered: Array<{ surfaceId: string; catalogId: string }> = [];
  let clock = 1000;
  const shelf = new SurfaceShelf(manager, {
    sendAction: (surfaceId, name, context) => actions.push({ surfaceId, name, context }),
    sendError: (surfaceId, code) => errors.push({ surfaceId, code }),
    register: (surfaceId, catalogId) => registered.push({ surfaceId, catalogId }),
    now: () => clock,
    ...(binLimit !== undefined ? { binLimit } : {}),
  });
  const make = (surfaceId: string, text = surfaceId) => {
    manager.createSurface({ surfaceId: id(surfaceId), catalogId: 'cat' });
    manager.updateComponents(id(surfaceId), [{ id: 'root', component: 'Text', text } as unknown as A2UIComponent]);
  };
  return { manager, shelf, actions, errors, registered, make, tick: (ms: number) => { clock += ms; } };
}

describe('SurfaceShelf: minimize and restore', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => { vi.useFakeTimers(); t = setup(); });
  afterEach(() => { t.shelf.dispose(); t.manager.dispose(); vi.useRealTimers(); });

  it('minimizes a surface, lists it, and tells the agent; restore shows it again', () => {
    t.make('weather', 'Weather in London');
    expect(t.shelf.minimize('weather')).toBe(true);
    expect(t.manager.isHidden(id('weather'))).toBe(true);
    expect(t.shelf.minimized().map((m) => m.title)).toEqual(['Weather in London']);
    expect(t.actions.at(-1)).toMatchObject({ name: 'surface_hidden', context: { surfaceId: 'weather', by: 'user' } });

    expect(t.shelf.restore('weather')).toBe(true);
    expect(t.manager.isHidden(id('weather'))).toBe(false);
    expect(t.shelf.minimized()).toEqual([]);
    expect(t.actions.at(-1)).toMatchObject({ name: 'surface_shown' });
  });

  it("never touches the app's own surfaces", () => {
    t.make('__chat');
    expect(t.shelf.minimize('__chat')).toBe(false);
    expect(t.shelf.delete('__chat')).toBe(false);
    expect(t.manager.getSurface(id('__chat'))).toBeDefined();
  });

  it('marks a minimized surface the agent changed, until it is restored', () => {
    t.make('list');
    t.shelf.minimize('list');
    t.manager.updateDataModel(id('list'), '/items', [1, 2]);
    expect(t.shelf.minimized()[0]?.changed).toBe(true);
    t.shelf.restore('list');
    t.shelf.minimize('list');
    expect(t.shelf.minimized()[0]?.changed).toBeUndefined();
  });

  it("minimizes and restores at the agent's word without echoing it back", () => {
    t.make('notes');
    const before = t.actions.length;
    expect(t.shelf.intercept({ version: 'v0.9', updateSurface: { surfaceId: id('notes'), hidden: true } } as DownstreamMessage)).toBe(true);
    expect(t.manager.isHidden(id('notes'))).toBe(true);
    expect(t.actions.length).toBe(before);
    t.shelf.intercept({ version: 'v0.9', updateSurface: { surfaceId: id('notes'), hidden: false } } as DownstreamMessage);
    expect(t.manager.isHidden(id('notes'))).toBe(false);
    expect(t.actions.length).toBe(before);
  });

  it('answers updateSurface for a missing surface with SURFACE_NOT_FOUND', () => {
    expect(t.shelf.intercept({ version: 'v0.9', updateSurface: { surfaceId: id('nope'), hidden: true } } as DownstreamMessage)).toBe(true);
    expect(t.errors).toEqual([{ surfaceId: 'nope', code: 'SURFACE_NOT_FOUND' }]);
  });

  it('lists the most recently minimized first', () => {
    t.make('a'); t.make('b');
    t.shelf.minimize('a');
    t.tick(10);
    vi.advanceTimersByTime(10);
    t.shelf.minimize('b');
    expect(t.shelf.minimized().map((m) => m.surfaceId)).toEqual(['b', 'a']);
  });
});

describe('SurfaceShelf: the recycle bin', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => { vi.useFakeTimers(); t = setup(); });
  afterEach(() => { t.shelf.dispose(); t.manager.dispose(); vi.useRealTimers(); });

  it('deletes into the bin, as it was', () => {
    t.make('recipe', 'Pancakes');
    t.manager.updateDataModel(id('recipe'), '/servings', 4);
    expect(t.shelf.delete('recipe')).toBe(true);
    expect(t.manager.getSurface(id('recipe'))).toBeUndefined();
    expect(t.shelf.inBin('recipe')).toBe(true);
    expect(t.shelf.bin()).toEqual([{ surfaceId: 'recipe', title: 'Pancakes', at: 1000 }]);
  });

  it("refuses the agent's changes to a deleted surface, until it makes a new one", () => {
    t.make('recipe');
    t.shelf.delete('recipe');
    const update = { version: 'v0.9', updateDataModel: { surfaceId: id('recipe'), path: '/x', value: 1 } } as DownstreamMessage;
    expect(t.shelf.intercept(update)).toBe(true);
    expect(t.errors).toEqual([{ surfaceId: 'recipe', code: 'SURFACE_DELETED' }]);
    // Its own delete of it is quietly done.
    expect(t.shelf.intercept({ version: 'v0.9', deleteSurface: { surfaceId: id('recipe') } } as DownstreamMessage)).toBe(true);
    expect(t.errors.length).toBe(1);
    // A new one with the id goes through, and so do changes to it after.
    expect(t.shelf.intercept({ version: 'v0.9', createSurface: { surfaceId: id('recipe'), catalogId: 'cat' } } as DownstreamMessage)).toBe(false);
    expect(t.shelf.intercept(update)).toBe(false);
  });

  it('never deletes a minimized surface: it is restored first, then deleted from its window', () => {
    t.make('recipe', 'Pancakes');
    t.shelf.minimize('recipe');
    expect(t.shelf.delete('recipe')).toBe(false);
    expect(t.manager.getSurface(id('recipe'))).toBeDefined();
    expect(t.shelf.bin()).toEqual([]);
    expect(t.actions.some((a) => a.name === 'surface_deleted')).toBe(false);
    t.shelf.restore('recipe');
    expect(t.shelf.delete('recipe')).toBe(true);
    expect(t.shelf.bin().map((e) => e.surfaceId)).toEqual(['recipe']);
  });

  it('restores from the bin as it was, registers it again and tells the agent', () => {
    t.make('recipe', 'Pancakes');
    t.manager.updateDataModel(id('recipe'), '/servings', 4);
    t.shelf.delete('recipe');
    expect(t.shelf.restoreFromBin('recipe')).toBe(true);
    const back = t.manager.getSurface(id('recipe'));
    expect(back?.dataModel).toEqual({ servings: 4 });
    expect(back?.hiddenAt).toBeUndefined();
    expect(t.registered).toEqual([{ surfaceId: 'recipe', catalogId: 'cat' }]);
    expect(t.actions.at(-1)).toMatchObject({ name: 'surface_restored', context: { surfaceId: 'recipe', from: 'bin' } });
    expect(t.shelf.bin()).toEqual([]);
  });

  it('keeps a copy: changes to the live data model never reach the bin', () => {
    t.make('recipe');
    const data = { servings: 4 };
    t.manager.updateDataModel(id('recipe'), '/', data);
    t.shelf.delete('recipe');
    data.servings = 99;
    t.shelf.restoreFromBin('recipe');
    expect(t.manager.getSurface(id('recipe'))?.dataModel).toEqual({ servings: 4 });
  });

  it('will not restore over a surface the agent made again with the same id', () => {
    t.make('recipe');
    t.shelf.delete('recipe');
    t.shelf.intercept({ version: 'v0.9', createSurface: { surfaceId: id('recipe'), catalogId: 'cat' } } as DownstreamMessage);
    t.make('recipe');
    expect(t.shelf.bin()[0]?.blocked).toBe(true);
    expect(t.shelf.restoreFromBin('recipe')).toBe(false);
  });

  it('clears the bin, and discards one', () => {
    t.make('a'); t.make('b'); t.make('c');
    t.shelf.delete('a'); t.shelf.delete('b'); t.shelf.delete('c');
    expect(t.shelf.discard('b')).toBe(true);
    expect(t.shelf.bin().map((b) => b.surfaceId)).toEqual(['c', 'a']);
    t.shelf.clearBin();
    expect(t.shelf.bin()).toEqual([]);
    expect(t.shelf.restoreFromBin('a')).toBe(false);
  });

  it('keeps at most its limit, dropping the oldest', () => {
    const small = setup(2);
    small.make('a'); small.make('b'); small.make('c');
    small.shelf.delete('a'); small.shelf.delete('b'); small.shelf.delete('c');
    expect(small.shelf.bin().map((b) => b.surfaceId)).toEqual(['c', 'b']);
    small.shelf.dispose(); small.manager.dispose();
  });

  it('saves and loads the bin; loaded surfaces count as deleted', () => {
    t.make('recipe', 'Pancakes');
    t.shelf.delete('recipe');
    const kept = JSON.parse(JSON.stringify(t.shelf.binSnapshot()));

    const other = setup();
    other.shelf.loadBin([...kept, { nonsense: true }]);
    expect(other.shelf.bin()).toEqual([{ surfaceId: 'recipe', title: 'Pancakes', at: 1000 }]);
    expect(other.shelf.intercept({ version: 'v0.9', updateComponents: { surfaceId: id('recipe'), components: [] } } as DownstreamMessage)).toBe(true);
    expect(other.errors[0]?.code).toBe('SURFACE_DELETED');
    expect(other.shelf.restoreFromBin('recipe')).toBe(true);
    other.shelf.dispose(); other.manager.dispose();
  });

  it('tells listeners when the lists change', () => {
    const seen = vi.fn();
    const stop = t.shelf.onChange(seen);
    t.make('a');
    t.shelf.minimize('a');
    t.shelf.restore('a');
    t.shelf.delete('a');
    t.shelf.restoreFromBin('a');
    expect(seen.mock.calls.length).toBeGreaterThanOrEqual(4);
    stop();
    const count = seen.mock.calls.length;
    t.shelf.minimize('a');
    expect(seen.mock.calls.length).toBe(count);
  });
});

describe('deletedWhen', () => {
  it('says when, in words that fit the time since', async () => {
    const { deletedWhen } = await import('./surface-window-styles.js');
    const now = new Date(2026, 10, 26, 15, 0, 0).getTime();
    expect(deletedWhen(now - 20_000, now)).toBe('just now');
    expect(deletedWhen(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(deletedWhen(now - 3 * 3600_000, now)).toMatch(/12/);
    expect(deletedWhen(now - 3 * 86400_000, now)).toMatch(/23/);
  });
});
