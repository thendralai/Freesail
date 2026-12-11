// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, beforeEach } from 'vitest';
import { ComponentRegistry, type A2UIComponent, type ComponentId } from '@freesail/core';
import { XRSurfaceRenderer, type RenderableSurface } from './render-tree.js';
import { registerXRCatalog, type XRComponent, type XRComponentProps, type XRNode } from './components.js';

// ---------------------------------------------------------------------------
// Fakes: entities are plain records; nodes log their lifecycle.
// ---------------------------------------------------------------------------

interface FakeEntity { id: number; parent: FakeEntity | null; tag?: { key: string; componentId: string; component: string } }
type FakeObject = Record<string, never>;
type SpatialComponent = XRComponent<FakeEntity, FakeObject>;
type SpatialComponentProps = XRComponentProps;
type SpatialNode = XRNode<FakeEntity, FakeObject>;
const registerCatalog = registerXRCatalog;

let log: string[];
/** Sizes the fake nodes report, by component id (none when absent). */
let sizes: Map<string, { width: number; height: number }>;
/** Containers laid out, in order. */
let layouts: string[];
let nextEntity: number;
let entities: FakeEntity[];

function fakeComponent(type: string, container = false): SpatialComponent {
  const factory: SpatialComponent = (initial: SpatialComponentProps) => {
    let props = initial;
    let entity: FakeEntity | undefined;
    const node: SpatialNode & { props: () => SpatialComponentProps; laidOut?: number } = {
      mount(ctx, parent) {
        entity = ctx.createEntity({}, parent);
        log.push(`mount ${ctx.key}`);
      },
      update(next) {
        props = next;
        log.push(`update ${props.component.id}:${String(props.component['text'] ?? '')}`);
      },
      dispose() {
        log.push(`dispose ${props.component.id}`);
      },
      get entity() {
        return container ? entity : undefined;
      },
      layoutChildren(children) {
        node.laidOut = children.length;
        layouts.push(props.component.id);
      },
      get size() {
        return sizes.get(props.component.id);
      },
      props: () => props,
    };
    return node;
  };
  factory.gestures = 'display-only';
  return factory;
}

const CATALOG = 'test-catalog';
let registry: ComponentRegistry<SpatialComponent>;
let actions: Array<{ name: string; source: string; context: Record<string, unknown> }>;
let writes: Array<{ path: string; value: unknown }>;
let root: FakeEntity;

function makeRenderer() {
  return new XRSurfaceRenderer<FakeEntity, FakeObject>({
    surfaceId: 'cards',
    catalogId: CATALOG,
    registry,
    root,
    createEntity: (_obj, parent, tag) => {
      const e: FakeEntity = { id: nextEntity++, parent, tag };
      entities.push(e);
      return e;
    },
    dispatch: (name, source, context) => actions.push({ name, source, context }),
    onDataChange: (path, value) => writes.push({ path, value }),
  });
}

function surface(components: A2UIComponent[], dataModel: Record<string, unknown> = {}): RenderableSurface {
  return {
    rootId: 'root' as ComponentId,
    components: new Map(components.map((c) => [c.id, c])),
    dataModel,
    dataUpdateTimestamps: {},
  };
}

beforeEach(() => {
  log = [];
  sizes = new Map();
  layouts = [];
  nextEntity = 1;
  entities = [];
  actions = [];
  writes = [];
  root = { id: 0, parent: null };
  registry = new ComponentRegistry<SpatialComponent>();
  registerCatalog({
    namespace: CATALOG,
    components: { Group: fakeComponent('Group', true), Note: fakeComponent('Note'), Other: fakeComponent('Other') },
  }, registry);
});

const tree: A2UIComponent[] = [
  { id: 'root', component: 'Group', children: ['n1', 'n2', 'n3'] },
  { id: 'n1', component: 'Note', text: { path: '/tasks/0' } },
  { id: 'n2', component: 'Note', text: { path: '/tasks/1' } },
  { id: 'n3', component: 'Note', text: { path: '/tasks/2' } },
];

describe('XRSurfaceRenderer', () => {
  it('lays out again the containers above anything that changed size since (text measured late), innermost first', () => {
    const r = makeRenderer();
    const nested: A2UIComponent[] = [
      { id: 'root', component: 'Group', children: ['day', 'n3'] },
      { id: 'day', component: 'Group', children: ['n1', 'n2'] },
      { id: 'n1', component: 'Note', text: 'Call mum' },
      { id: 'n2', component: 'Note', text: 'Buy milk' },
      { id: 'n3', component: 'Note', text: 'Rest' },
    ];
    for (const id of ['n1', 'n2', 'n3']) sizes.set(id, { width: 0.2, height: 0.1 });
    r.render(surface(nested));
    layouts = [];
    expect(r.relayout()).toBe(false);

    // n1's text grew a frame after it was set.
    sizes.set('n1', { width: 0.2, height: 0.16 });
    expect(r.relayout()).toBe(true);
    expect(layouts).toEqual(['day', 'root']);

    // Nothing changed since: nothing is laid out (and a rounding-sized change is no change).
    layouts = [];
    sizes.set('n1', { width: 0.2, height: 0.16 + 1e-6 });
    expect(r.relayout()).toBe(false);
    expect(layouts).toEqual([]);
  });

  it('says whether a surface holds a solid thing (one whose definition is solid)', () => {
    const Knob = fakeComponent('Knob');
    Knob.solid = true;
    registerCatalog({ namespace: 'solids', components: { Group: fakeComponent('Group', true), Note: fakeComponent('Note'), Knob } }, registry);
    const r = new XRSurfaceRenderer<FakeEntity, FakeObject>({
      surfaceId: 'playground', catalogId: 'solids', registry, root,
      createEntity: (_obj, parent, tag) => ({ id: nextEntity++, parent, tag }),
      dispatch: () => {}, onDataChange: () => {},
    });
    r.render(surface(tree));
    expect(r.holdsSolids()).toBe(false);
    r.render(surface([{ id: 'root', component: 'Group', children: ['n1', 'k'] }, { id: 'n1', component: 'Note', text: 'Volume' }, { id: 'k', component: 'Knob' }]));
    expect(r.holdsSolids()).toBe(true);
  });

  it('mounts each component once, children under container entities, tagged with ids', () => {
    const r = makeRenderer();
    r.render(surface(tree, { tasks: ['boiler', 'report', 'baking'] }));
    expect(log).toEqual(['mount root', 'mount n1', 'mount n2', 'mount n3']);
    const rootEntity = entities.find((e) => e.tag?.componentId === 'root')!;
    expect(rootEntity.parent).toBe(root);
    for (const id of ['n1', 'n2', 'n3']) {
      const e = entities.find((x) => x.tag?.componentId === id)!;
      expect(e.parent).toBe(rootEntity);
      expect(e.tag).toEqual({ key: id, componentId: id, component: 'Note' });
    }
    expect((r.getNode('root') as unknown as { laidOut: number }).laidOut).toBe(3);
  });

  it('a data-model change calls update() on existing nodes instead of rebuilding', () => {
    const r = makeRenderer();
    const s = surface(tree, { tasks: ['boiler', 'report', 'baking'] });
    r.render(s);
    const before = ['root', 'n1', 'n2', 'n3'].map((k) => r.getNode(k));
    log = [];

    s.dataModel = { tasks: ['call landlord', 'report', 'baking'] };
    r.render(s);

    expect(log.filter((l) => l.startsWith('mount') || l.startsWith('dispose'))).toEqual([]);
    expect(log).toContain('update n1:call landlord');
    expect(['root', 'n1', 'n2', 'n3'].map((k) => r.getNode(k))).toEqual(before);
    expect(entities).toHaveLength(4);
    expect(r.stats).toEqual({ mounted: 4, updated: 4, disposed: 0 });
  });

  it('disposes removed components and mounts added ones', () => {
    const r = makeRenderer();
    r.render(surface(tree, { tasks: ['a', 'b', 'c'] }));
    log = [];
    r.render(surface([
      { id: 'root', component: 'Group', children: ['n1', 'n4'] },
      tree[1]!,
      { id: 'n4', component: 'Note', text: 'new' },
    ], { tasks: ['a'] }));
    const changes = log.filter((l) => !l.startsWith('update'));
    expect(changes[0]).toBe('mount n4');
    expect(changes.slice(1).sort()).toEqual(['dispose n2', 'dispose n3']);
  });

  it('remounts when a component changes type', () => {
    const r = makeRenderer();
    r.render(surface(tree, { tasks: [] }));
    log = [];
    r.render(surface([tree[0]!, { id: 'n1', component: 'Other' }, tree[2]!, tree[3]!], { tasks: [] }));
    expect(log.filter((l) => !l.startsWith('update'))).toEqual(['dispose n1', 'mount n1']);
  });

  it('renders template children keyed by item id and keeps them across reorders', () => {
    const r = makeRenderer();
    const comps: A2UIComponent[] = [
      { id: 'root', component: 'Group', children: { componentId: 'card', path: '/tasks' } },
      { id: 'card', component: 'Note', text: { path: 'title' } },
    ];
    const s = surface(comps, { tasks: [{ id: 'boiler', title: 'Boiler' }, { id: 'mot', title: 'MOT' }] });
    r.render(s);
    expect(r.keys().sort()).toEqual(['card#boiler', 'card#mot', 'root']);
    log = [];
    s.dataModel = { tasks: [{ id: 'mot', title: 'MOT' }, { id: 'boiler', title: 'Boiler!' }, { id: 'gift', title: 'Gift' }] };
    r.render(s);
    expect(log.filter((l) => !l.startsWith('update'))).toEqual(['mount card#gift']);
    expect(log).toContain('update card:Boiler!');
    const tags = entities.filter((e) => e.tag?.componentId === 'card').map((e) => e.tag!.key);
    expect(tags).toEqual(['card#boiler', 'card#mot', 'card#gift']);
  });

  it('skips invisible components and disposes them when they become invisible', () => {
    const r = makeRenderer();
    const comps: A2UIComponent[] = [tree[0]!, tree[1]!, { ...tree[2]!, visible: { path: '/show' } }, tree[3]!];
    const s = surface(comps, { tasks: [], show: true });
    r.render(s);
    expect(r.keys()).toContain('n2');
    s.dataModel = { tasks: [], show: false };
    log = [];
    r.render(s);
    expect(log).toContain('dispose n2');
    expect(r.keys()).not.toContain('n2');
  });

  it('dispatches actions with resolved context and the source component id', () => {
    const r = makeRenderer();
    r.render(surface(tree, { tasks: ['boiler'], week: 'w45' }));
    const node = r.getNode('n1') as unknown as { props: () => SpatialComponentProps };
    node.props().onAction('cardDropped', { week: { path: '/week' }, slot: 'thu' });
    expect(actions).toEqual([{ name: 'cardDropped', source: 'n1', context: { week: 'w45', slot: 'thu' } }]);
  });

  it('renders nothing until the root arrives, and tolerates missing children', () => {
    const r = makeRenderer();
    r.render(surface([tree[1]!]));
    expect(log).toEqual([]);
    r.render(surface([tree[0]!, tree[1]!], { tasks: ['a'] }));
    expect(log).toEqual(['mount root', 'mount n1']);
  });

  it('disposes everything on dispose(), deepest first', () => {
    const r = makeRenderer();
    r.render(surface(tree, { tasks: [] }));
    log = [];
    r.dispose();
    expect(log.at(-1)).toBe('dispose root');
    expect(log).toHaveLength(4);
  });
});

describe('registerXRCatalog gesture contract', () => {
  it('rejects an XR catalog with a component lacking near and far gestures', () => {
    const Dial: SpatialComponent = fakeComponent('Dial');
    Dial.gestures = { near: ['grab'], far: [] };
    expect(() => registerCatalog({ namespace: 'spatial', components: { Dial }, requireGestures: true }, registry)).toThrow(/far gesture/);
    expect(registry.hasCatalog('spatial')).toBe(false);
  });

  it('accepts an XR catalog whose components all declare contracts', () => {
    const Note: SpatialComponent = fakeComponent('Note');
    Note.gestures = { near: ['grab'], far: ['distance-grab'] };
    registerCatalog({ namespace: 'spatial', components: { Note, Slot: fakeComponent('Slot') }, requireGestures: true }, registry);
    expect(registry.hasCatalog('spatial')).toBe(true);
  });
});

describe('fitting a surface to the view by its lists', () => {
  it('shortens its lists, shared by their usual lengths and never below their longest item, so the surface fits', () => {
    const limits = new Map<string, Array<number | null>>();
    const scroller: SpatialComponent = (initial) => {
      const id = initial.component.id;
      limits.set(id, []);
      return {
        mount(ctx, parent) { ctx.createEntity({}, parent); },
        update() {},
        dispose() {},
        get size() { return sizes.get(id); },
        lengthRange: { usual: 0.32, least: id === 'steps' ? 0.1 : 0.05 },
        limitLength(longest) { limits.get(id)!.push(longest); },
      };
    };
    scroller.gestures = 'display-only';
    registerCatalog({ namespace: CATALOG, components: { Group: fakeComponent('Group', true), List: scroller } }, registry);
    const renderer = makeRenderer();
    renderer.render(surface([
      { id: 'root', component: 'Group', children: ['ingredients', 'steps'] },
      { id: 'ingredients', component: 'List' },
      { id: 'steps', component: 'List' },
    ]));
    // A picture, headings and the card round them: 0.36 m; each list now 0.32 m.
    sizes.set('root', { width: 0.2, height: 1.0 });
    sizes.set('ingredients', { width: 0.2, height: 0.32 });
    sizes.set('steps', { width: 0.2, height: 0.32 });
    // Room for 0.5 m: 0.14 m for the lists, 0.07 each.
    expect(renderer.fitHeight(0.5)).toBe(true);
    expect(limits.get('ingredients')!.at(-1)).toBeCloseTo(0.07, 5);
    expect(limits.get('steps')!.at(-1)).toBeCloseTo(0.1, 5); // never below its longest item
    // The same again: nothing changes.
    expect(renderer.fitHeight(0.5)).toBe(false);
    // A small turn of the head (a centimetre more or less room) leaves the lists as they are, so
    // their last item doesn't show and hide (14 Nov 2026); a real change refits them.
    expect(renderer.fitHeight(0.51)).toBe(false);
    expect(renderer.fitHeight(0.49)).toBe(false);
    expect(limits.get('ingredients')!.at(-1)).toBeCloseTo(0.07, 5);
    expect(renderer.fitHeight(0.6)).toBe(true);
    expect(limits.get('ingredients')!.at(-1)).toBeGreaterThan(0.1);
    renderer.fitHeight(0.5);
    // Room enough (a surface further off): their usual length.
    expect(renderer.fitHeight(2)).toBe(true);
    expect(limits.get('ingredients')!.at(-1)).toBeNull();
    // Too little room even for one item each: each keeps its longest item.
    renderer.fitHeight(0.3);
    expect(limits.get('ingredients')!.at(-1)).toBeCloseTo(0.05, 5);
  });

  it('fits only the outermost: a column inside a column that flows is moved with it, not fitted again', () => {
    const limits = new Map<string, Array<number | null>>();
    const flowing: SpatialComponent = (initial) => {
      const id = initial.component.id;
      limits.set(id, []);
      return {
        mount(ctx, parent) { ctx.createEntity({}, parent); },
        update() {},
        dispose() {},
        get size() { return sizes.get(id); },
        lengthRange: { usual: 0.6, least: 0.1 },
        limitLength(longest) { limits.get(id)!.push(longest); },
      };
    };
    flowing.gestures = 'display-only';
    registerCatalog({ namespace: CATALOG, components: { Group: fakeComponent('Group', true), Column: flowing } }, registry);
    const renderer = makeRenderer();
    renderer.render(surface([
      { id: 'root', component: 'Group', children: ['body'] },
      { id: 'body', component: 'Column', children: ['pic'] },
      { id: 'pic', component: 'Column' },
    ]));
    sizes.set('root', { width: 0.2, height: 0.7 });
    sizes.set('body', { width: 0.2, height: 0.6 });
    sizes.set('pic', { width: 0.2, height: 0.2 });
    renderer.fitHeight(0.4);
    expect(limits.get('body')!.at(-1)).toBeCloseTo(0.3, 5);
    expect(limits.get('pic')).toEqual([]);
  });
});
