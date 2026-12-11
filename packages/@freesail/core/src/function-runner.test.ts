// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Core's FunctionRunner: what a catalog function returns, the effects it has
 * on the surface and the agent, and the answer to the agent's
 * `invokeFunction`, as every renderer runs it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SurfaceManager } from './surface.js';
import { getDataAtPath } from './data-path.js';
import { FunctionRunner } from './function-runner.js';
import { dispatchAction } from './side-effects.js';
import { INVOKE_FUNCTION_RESPONSE, type A2UIComponent, type ComponentId, type FunctionCall, type SurfaceId } from './protocol.js';
import type { FunctionImplementation, FunctionLookup } from './registry.js';
import type { InstanceInfo, InstanceLookup } from './move.js';

const CATALOG = 'cat';
const IMPLS: Record<string, { fn: FunctionImplementation; params: string[] }> = {
  double: { fn: (n: number) => n * 2, params: ['n'] },
  setTitle: { fn: (title: string) => ({ _effect: 'dataModelUpdate', path: '/title', value: title, action: { name: 'title_set', context: { title } } }), params: ['title'] },
  ping: { fn: () => dispatchAction('pinged', { at: 1 }), params: [] },
  broken: { fn: () => { throw new Error('no'); }, params: [] },
  nothing: { fn: () => undefined, params: [] },
  moveComponent: { fn: (item: string, to: string) => ({ _effect: 'moveComponent', item, to }), params: ['item', 'to'] },
};
const functions: FunctionLookup = {
  getFunction: (catalogId, name) => (catalogId === CATALOG ? IMPLS[name]?.fn ?? null : null),
  getParamNames: (catalogId, name) => (catalogId === CATALOG ? IMPLS[name]?.params : undefined),
};

let manager: SurfaceManager;
afterEach(() => manager?.dispose());

function setup(instances?: InstanceLookup) {
  manager = new SurfaceManager();
  manager.createSurface({ surfaceId: 's' as SurfaceId, catalogId: CATALOG as never });
  manager.updateComponents('s' as SurfaceId, [
    { id: 'root', component: 'Column', children: ['a', 'b'] },
    { id: 'a', component: 'Slot', children: { componentId: 'card', path: '/a' } },
    { id: 'b', component: 'Slot', children: { componentId: 'card', path: '/b' } },
    { id: 'card', component: 'Card' },
  ] as unknown as A2UIComponent[]);
  manager.updateDataModel('s' as SurfaceId, '/a', [{ title: 'One' }]);
  manager.updateDataModel('s' as SurfaceId, '/b', []);
  const sent: Array<{ surfaceId: string; name: string; source: string; context: Record<string, unknown> }> = [];
  const runner = new FunctionRunner({
    manager,
    functions,
    ...(instances ? { instances } : {}),
    sendAction: (surfaceId, name, source, context) => { sent.push({ surfaceId, name, source, context }); },
  });
  return { runner, sent };
}

const call = (name: string, args: Record<string, unknown> = {}) => ({ call: name, args }) as unknown as FunctionCall;
const source = 'button' as ComponentId;

describe('FunctionRunner.run', () => {
  it('returns a function\'s value', () => {
    const { runner } = setup();
    expect(runner.run('s' as SurfaceId, call('double', { n: 21 }), { source })).toEqual({ ok: true, value: 42 });
  });

  it('says it failed when the implementation throws, its own or a nested call in its arguments', () => {
    const { runner } = setup();
    expect(runner.run('s' as SurfaceId, call('broken'), { source })).toEqual({ ok: false, error: 'failed' });
    expect(runner.run('s' as SurfaceId, call('double', { n: { call: 'broken', args: {} } }), { source })).toEqual({ ok: false, error: 'failed' });
  });

  it('gives null, not failed, for a function that returns nothing', () => {
    const { runner } = setup();
    expect(runner.run('s' as SurfaceId, call('nothing'), { source })).toEqual({ ok: true, value: null });
  });

  it('says why it could not run: no surface, or no such function', () => {
    const { runner } = setup();
    expect(runner.run('gone' as SurfaceId, call('double', { n: 1 }), { source })).toEqual({ ok: false, error: 'unknown-surface' });
    expect(runner.run('s' as SurfaceId, call('absent'), { source })).toEqual({ ok: false, error: 'unknown-function' });
  });

  it('writes a data-model effect, and sends its action when a control ran it', () => {
    const { runner, sent } = setup();
    expect(runner.run('s' as SurfaceId, call('setTitle', { title: 'Week' }), { source })).toEqual({ ok: true, value: null });
    expect(getDataAtPath(manager.getSurface('s' as SurfaceId)!.dataModel, '/title')).toBe('Week');
    expect(sent).toEqual([{ surfaceId: 's', name: 'title_set', source: 'button', context: { title: 'Week' } }]);
  });

  it('applies the effect but sends no action when the agent ran it: it knows what it asked for', () => {
    const { runner, sent } = setup();
    runner.run('s' as SurfaceId, call('setTitle', { title: 'Week' }), { source, byAgent: true });
    runner.run('s' as SurfaceId, call('ping'), { source, byAgent: true });
    expect(getDataAtPath(manager.getSurface('s' as SurfaceId)!.dataModel, '/title')).toBe('Week');
    expect(sent).toEqual([]);
  });

  it('makes a move a function asks for under the rules of a move by hand, on what was drawn', () => {
    const info = (componentId: string, type: string, parentKey: string | null, path?: string): InstanceInfo => ({
      componentId: componentId as ComponentId, type, parentKey, ...(path ? { path } : {}), props: {},
      movable: type === 'Card', room: Infinity, takes: (t) => type === 'Slot' && t.type === 'Card',
    });
    const drawn: Record<string, InstanceInfo> = {
      root: info('root', 'Column', null), a: info('a', 'Slot', 'root'), b: info('b', 'Slot', 'root'),
      'card@/a/0': info('card', 'Card', 'a', '/a/0'),
    };
    const instances: InstanceLookup = {
      instance: (_s, key) => drawn[key],
      keyOf: (_s, ref) => Object.keys(drawn).find((k) => (ref.path ? drawn[k]!.path === ref.path : drawn[k]!.componentId === ref.componentId && !drawn[k]!.path)),
    };
    const { runner } = setup(instances);
    expect(runner.run('s' as SurfaceId, call('moveComponent', { item: '/a/0', to: 'b' }), { source, byAgent: true }))
      .toEqual({ ok: true, value: { from: { surfaceId: 's', parent: 'a' }, to: { surfaceId: 's', parent: 'b', index: 0 } } });
    expect(getDataAtPath(manager.getSurface('s' as SurfaceId)!.dataModel, '/b')).toEqual([{ title: 'One' }]);
  });

  it('refuses a move when the renderer did not say what it drew', () => {
    const { runner } = setup();
    expect(runner.run('s' as SurfaceId, call('moveComponent', { item: '/a/0', to: 'b' }), { source, byAgent: true }))
      .toEqual({ ok: false, error: 'unknown-surface' });
    expect(getDataAtPath(manager.getSurface('s' as SurfaceId)!.dataModel, '/a')).toEqual([{ title: 'One' }]);
  });
});

describe('FunctionRunner.answer', () => {
  it('answers the agent with its request id, ok with the value or not with why', () => {
    const { runner } = setup();
    const answers: Array<{ surfaceId: string; name: string; context: Record<string, unknown> }> = [];
    const sink = { sendAction: (surfaceId: SurfaceId, name: string, _source: ComponentId, context: Record<string, unknown>) => { answers.push({ surfaceId, name, context }); } };
    runner.answer({ requestId: 'r1', surfaceId: 's' as SurfaceId, call: 'double', args: { n: 4 } }, sink);
    runner.answer({ requestId: 'r2', surfaceId: 's' as SurfaceId, call: 'absent' }, sink);
    expect(answers).toEqual([
      { surfaceId: 's', name: INVOKE_FUNCTION_RESPONSE, context: { requestId: 'r1', ok: true, value: 8 } },
      { surfaceId: 's', name: INVOKE_FUNCTION_RESPONSE, context: { requestId: 'r2', ok: false, error: 'unknown-function' } },
    ]);
  });
});
