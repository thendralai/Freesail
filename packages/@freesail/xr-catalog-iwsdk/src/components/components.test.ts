// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Spatial components against a real (headless) IWSDK ECS world and real
 * Horizon Kit / uikit components. No renderer or GPU is needed.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ComponentRegistry, type A2UIComponent, type ComponentId } from '@freesail/core';
import { Group as ThreeGroup, Texture, Mesh, MeshStandardMaterial, MeshBasicMaterial, PerspectiveCamera, PokeInteractable, Pressed, RayInteractable, OneHandGrabbable, TwoHandsGrabbable, DistanceGrabbable, Grabbed, UIKitDocument, Vector3, World, type Entity, type Object3D } from '@iwsdk/core';
import { Button as HorizonButton, ProgressBar as HorizonProgressBar, Slider as HorizonSlider, Toggle as HorizonToggle } from '@pmndrs/uikit-horizon';
import { Text } from '@pmndrs/uikit';
import {
  FreesailId,
  FreesailPressable,
  FreesailSlot,
  FreesailToken,
  PressSystem,
  SpatialSurfaceRenderer,
  TickerSystem,
  TokenSlotSystem,
  settleReleases,
  chooseGrabMode,
  registerCatalog,
  scrollAt,
  scrollInSight,
  swipeOn,
  type SpatialComponent,
  drawsSomething,
} from '@freesail/iwsdk';
import { ROW_MAX_WIDTH, onGesture, type MoveRefusal, type RenderableSurface, type SpatialGesture } from '@freesail/xr';
import type { MoveContext } from '@freesail/core';
import { XRCatalog } from '../index.js';
import { BRIEF_HEIGHT, BRIEF_WIDTH, CARD_CONTENT_SCALE, CARD_TAP_MS, CARD_TAP_REST_MS, CARD_TAP_SLOP, CARD_TURN_REST_MS, settleTurns, CARD_TAP_WAIT_MS, cardPage, tapSlop, cropToSquare, printable, setCardBack, relativeDay, takesPointers, whenLine } from './components.js';

let world: World;
let registry: ComponentRegistry<SpatialComponent>;
let actions: Array<{ name: string; source: string; context: Record<string, unknown> }>;
let dataModel: Record<string, unknown>;
let created: Entity[];
/** Moves the renderer asked the host for, and what the host answers (the host's own tests cover the move itself). */
let moves: Array<{ key: string; to: { surfaceId: string; key: string } }>;
let moveAnswer: (key: string, to: { surfaceId: string; key: string }) => MoveContext | MoveRefusal;

/** Renderers made in a test, disposed after it (their cards and lists leave the thumb swipes' registry). */
const renderers: SpatialSurfaceRenderer[] = [];

function makeRenderer(root: Entity, surfaceId = 'cards') {
  const renderer = new SpatialSurfaceRenderer({
    surfaceId,
    catalogId: XRCatalog.namespace,
    registry,
    root,
    createEntity: (object3D, parent, tag) => {
      const e = world.createTransformEntity(object3D, { parent });
      e.addComponent(FreesailId, { surfaceId, componentId: tag.componentId as string, key: tag.key, component: tag.component });
      created.push(e);
      return e;
    },
    dispatch: (name, source, context) => actions.push({ name, source, context }),
    move: (key, to) => {
      moves.push({ key, to });
      return moveAnswer(key, to);
    },
    canMove: (key, to) => typeof moveAnswer(key, to) !== 'string',
    onDataChange: (path, value) => {
      // Minimal JSON-pointer write for the test data model.
      const parts = path.split('/').filter(Boolean);
      let obj = dataModel as Record<string, any>;
      for (const p of parts.slice(0, -1)) obj = obj[p] ??= {};
      obj[parts.at(-1)!] = value;
    },
  });
  renderers.push(renderer);
  return renderer;
}

function surface(components: A2UIComponent[]): RenderableSurface {
  return { rootId: 'root' as ComponentId, components: new Map(components.map((c) => [c.id, c])), dataModel, dataUpdateTimestamps: {} };
}

function entityFor(key: string): Entity {
  const e = created.find((x) => x.getValue(FreesailId, 'key') === key);
  if (!e) throw new Error(`no entity for ${key}`);
  return e;
}

/** The words under an entity, in order (a card's date line, empty unless it has a date, left out). */
function textsUnder(entity: Entity): Text[] {
  const out: Text[] = [];
  entity.object3D!.traverse((o) => { if (o instanceof Text && o.name !== 'card-when') out.push(o); });
  return out;
}

beforeEach(() => {
  // A let-go acts at once here (on the headset it waits a moment, in case the pinch only flickered).
  settleReleases(0);
  // And a card turns again at once (on the headset it rests a second after turning).
  settleTurns(0);
  world = new World();
  for (const c of [FreesailId, FreesailSlot, FreesailToken, RayInteractable, OneHandGrabbable, TwoHandsGrabbable, DistanceGrabbable, Grabbed]) world.registerComponent(c);
  registry = new ComponentRegistry<SpatialComponent>();
  registerCatalog(XRCatalog, registry);
  actions = [];
  created = [];
  moves = [];
  moveAnswer = (_key, to) => ({ from: { surfaceId: 'cards', parent: 'root' }, to: { surfaceId: to.surfaceId, parent: to.key, index: 0 } });
  dataModel = {};
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const r of renderers.splice(0)) {
    try { r.dispose(); } catch { /* a test may have taken it apart already */ }
  }
});

/** A card's shown things lie within it: each visible one's box inside the card's, in the card's own frame (scales included). */
function shownWithin(renderer: SpatialSurfaceRenderer, keys: string[], cardKey = 'root'): number {
  const node = (k: string) => (renderer as unknown as { getNode(k: string): { size: { width: number; height: number } } }).getNode(k);
  const card = node(cardKey).size;
  const cardObj = entityFor(cardKey).object3D!;
  cardObj.updateMatrixWorld(true);
  let shown = 0;
  for (const k of keys) {
    const o = entityFor(k).object3D!;
    if (!o.visible) continue;
    const at = cardObj.worldToLocal(o.getWorldPosition(new Vector3()));
    const scale = o.getWorldScale(new Vector3()).x / cardObj.getWorldScale(new Vector3()).x;
    const width = node(k).size.width * scale;
    const height = node(k).size.height * scale;
    expect(at.y - height / 2, `${k}'s bottom`).toBeGreaterThanOrEqual(-card.height / 2 - 1e-3);
    expect(at.y + height / 2, `${k}'s top`).toBeLessThanOrEqual(card.height / 2 + 1e-3);
    expect(at.x - width / 2, `${k}'s left`).toBeGreaterThanOrEqual(-card.width / 2 - 1e-3);
    expect(at.x + width / 2, `${k}'s right`).toBeLessThanOrEqual(card.width / 2 + 1e-3);
    shown++;
  }
  return shown;
}

const cardTree: A2UIComponent[] = [
  { id: 'root', component: 'FluidGrid', children: ['card'] },
  {
    id: 'card',
    component: 'Card',
    title: { path: '/task/title' },
    detail: { path: '/task/detail' },
    back: { path: '/task/back' },
    action: { event: { name: 'taskMoved', context: { task: { path: '/task/id' } } } },
  },
];

describe('XRCatalog', () => {
  it('registers with a valid gesture contract on every component', () => {
    expect(registry.hasCatalog(XRCatalog.namespace)).toBe(true);
    expect(XRCatalog.schema.catalogId).toBe(XRCatalog.namespace);
    // One component per job: panel controls (Meta Horizon's names) and room controls are separate.
    expect(Object.keys(XRCatalog.schema.components).sort()).toEqual(['Button', 'Card', 'Column', 'Dial', 'Dialog', 'FluidGrid', 'Image', 'List', 'Piece', 'ProgressBar', 'PushButton', 'Row', 'Slider', 'Slot', 'Socket', 'Switch', 'Text', 'Toggle']);
  });

  it("lets a template bind a Card's tone per card (literal enum or data binding)", () => {
    const tone = XRCatalog.schema.components.Card.allOf[1].properties.tone;
    expect(tone.oneOf[0].enum).toEqual(['default', 'urgent', 'waiting', 'done']);
    expect(JSON.stringify(tone.oneOf[1])).toContain('DataBinding');
  });

  it('has no size or position properties in its schema', () => {
    const json = JSON.stringify(XRCatalog.schema.components);
    for (const forbidden of ['"position"', '"rotation"', '"scale"', '"offset"', '"width"', '"height"']) {
      expect(json).not.toContain(forbidden);
    }
  });
});

/** The Horizon buttons under an entity: their labels and variants. */
function buttonsUnder(entity: Entity): Array<{ label: string; variant: string | undefined; entity: Entity }> {
  const out: Array<{ label: string; variant: string | undefined; entity: Entity }> = [];
  for (const e of created) {
    let inside = false;
    for (let o = e.object3D?.parent; o; o = o.parent) if (o === entity.object3D) inside = true;
    if (!inside) continue;
    e.object3D!.traverse((o) => {
      if (o instanceof HorizonButton) out.push({ label: textsUnder(e)[0]?.properties.peek().text as string, variant: o.properties.peek().variant, entity: e });
    });
  }
  return out;
}

describe('Dialog (ready-made)', () => {
  beforeEach(() => {
    for (const c of [PokeInteractable, Pressed, FreesailPressable]) world.registerComponent(c);
    world.registerSystem(PressSystem);
  });
  const press = (e: Entity) => { e.addComponent(Pressed); world.update(1 / 60, 0); e.removeComponent(Pressed); world.update(1 / 60, 0); };

  it('one component is a question above a green Yes and a red No, each poked near or pinched far', () => {
    makeRenderer(world.createTransformEntity(new ThreeGroup())).render(surface([
      { id: 'root', component: 'Dialog', title: 'Clear all of Saturday\'s cards?', action: { event: { name: 'answered', context: { about: 'clear-saturday' } } } },
    ]));
    const picker = entityFor('root');
    expect(textsUnder(picker)[0]!.properties.peek().text).toBe('Clear all of Saturday\'s cards?');
    const buttons = buttonsUnder(picker);
    expect(buttons.map((b) => [b.label, b.variant])).toEqual([['Yes', 'positive'], ['No', 'negative']]);
    for (const b of buttons) {
      expect(b.entity.hasComponent(RayInteractable)).toBe(true);
      expect(b.entity.hasComponent(PokeInteractable)).toBe(true);
    }
    // Question on top, answers below it.
    const questionY = textsUnder(picker)[0]!.parent!.parent!.parent!.position.y;
    expect(questionY).toBeGreaterThan(buttons[0]!.entity.object3D!.position.y);
  });

  it('picking an answer sends the action once with its value, and writes value when bound', () => {
    dataModel = { answer: '' };
    makeRenderer(world.createTransformEntity(new ThreeGroup())).render(surface([
      {
        id: 'root', component: 'Dialog', title: 'Which day?', body: 'For dinner with Priya', value: { path: '/answer' },
        buttons: [{ label: 'Saturday', value: 'sat' }, { label: 'Sunday', value: 'sun', variant: 'primary' }],
        action: { event: { name: 'answered', context: { about: 'dinner' } } },
      },
    ]));
    const buttons = buttonsUnder(entityFor('root'));
    expect(buttons.map((b) => b.variant)).toEqual(['secondary', 'primary']);
    expect(textsUnder(entityFor('root')).map((t) => t.properties.peek().text)).toContain('For dinner with Priya');
    press(buttons[1]!.entity);
    expect(actions).toEqual([{ name: 'answered', source: 'root', context: { about: 'dinner', value: 'sun' } }]);
    expect(dataModel['answer']).toBe('sun');
  });
});


describe('Card', () => {
  it('renders a Horizon card in a UIKitDocument, as a ray-interactable token', () => {
    dataModel = { task: { id: 't1', title: 'Message the landlord', detail: 'Boiler is blocked on this', day: '' } };
    const root = world.createTransformEntity(new ThreeGroup());
    makeRenderer(root).render(surface(cardTree));

    const card = entityFor('card');
    expect(card.hasComponent(RayInteractable)).toBe(true);
    expect(card.hasComponent(FreesailToken)).toBe(true);
    // Far by default; near/far is switched by distance, never both at once.
    expect(card.hasComponent(DistanceGrabbable)).toBe(true);
    expect(card.hasComponent(OneHandGrabbable)).toBe(false);
    let docs = 0;
    card.object3D!.traverse((o) => { if (o instanceof UIKitDocument) docs++; });
    expect(docs).toBe(2); // front and back
    expect(textsUnder(card)).toHaveLength(3); // title and detail on the front, back text
  });

  it('changing its bound text updates it with setProperties, with no remount', () => {
    dataModel = { task: { id: 't1', title: 'Boiler', detail: '', day: '' } };
    const root = world.createTransformEntity(new ThreeGroup());
    const renderer = makeRenderer(root);
    const s = surface(cardTree);
    renderer.render(s);

    const card = entityFor('card');
    const [title] = textsUnder(card);
    const docBefore = card.object3D!.children[0];
    const spy = vi.spyOn(Text.prototype, 'setProperties');

    dataModel.task = { id: 't1', title: 'Message the landlord', detail: 'Today', day: '' };
    renderer.render(s);

    expect(renderer.stats.mounted).toBe(2); // root + card, once each
    expect(renderer.stats.disposed).toBe(0);
    expect(created).toHaveLength(3); // and the card's scroll area, once
    expect(entityFor('card')).toBe(card);
    expect(card.object3D!.children[0]).toBe(docBefore);
    expect(textsUnder(card)[0]).toBe(title);
    const titleCalls = spy.mock.calls.filter((_, i) => spy.mock.contexts[i] === title);
    expect(titleCalls.at(-1)?.[0]).toMatchObject({ text: 'Message the landlord' });
  });

  it('can be moved by hand between Slots, and is not itself a place to drop things', () => {
    makeRenderer(world.createTransformEntity(new ThreeGroup())).render(surface(cardTree));
    const card = entityFor('card');
    expect(card.getValue(FreesailToken, 'type')).toBe('Card');
    expect(card.hasComponent(FreesailSlot)).toBe(false);
    expect(XRCatalog.schema.components.Card.allOf[1].properties.slot).toBeUndefined();
  });
});

describe('A day: a Card holding a Slot of cards', () => {
  it('holds the cards of its list in a column, widening the day to fit them; an empty slot is still a place to drop on', () => {
    dataModel = { sat: [{ id: 'mum', title: 'Call mum' }, { id: 'bike', title: 'Fix the bike' }], sun: [] };
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()), 'week');
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['day-sat', 'day-sun'] },
      { id: 'day-sat', component: 'Card', title: 'Sat 31', children: ['sat'] },
      { id: 'sat', component: 'Slot', children: { componentId: 'task', path: '/sat' } },
      { id: 'day-sun', component: 'Card', title: 'Sun 1', children: ['sun'] },
      { id: 'sun', component: 'Slot', children: { componentId: 'task', path: '/sun' } },
      { id: 'task', component: 'Card', title: { path: 'title' } },
    ]));
    const sat = entityFor('sat');
    expect(entityFor('task#mum').object3D!.parent).toBe(sat.object3D);
    expect(entityFor('task#mum').object3D!.position.y).toBeGreaterThan(entityFor('task#bike').object3D!.position.y);
    const node = (k: string) => (renderer as unknown as { getNode(k: string): { size: { width: number } } }).getNode(k);
    expect(node('day-sat').size.width).toBeGreaterThan(node('task#mum').size.width);
    expect(sat.getValue(FreesailSlot, 'accepts')).toBe('Card,Piece');
    expect(sat.getValue(FreesailSlot, 'surfaceId')).toBe('week');
    expect(entityFor('sun').getValue(FreesailSlot, 'height')!).toBeGreaterThan(0.1);
    expect(entityFor('day-sat').hasComponent(FreesailSlot)).toBe(false);
  });

  it('a day that is yesterday, today or tomorrow on the headset says so above its title (today underlined); worked out there, never sent', () => {
    const at = new Date(2026, 10, 17, 23, 59);
    expect(relativeDay('2026-11-17', at)).toBe('Today');
    expect(relativeDay('2026-11-16', at)).toBe('Yesterday');
    expect(relativeDay('2026-11-18', at)).toBe('Tomorrow');
    expect(relativeDay('2026-11-19', at)).toBeNull();
    expect(relativeDay('2026-12-01', new Date(2026, 10, 30))).toBe('Tomorrow');
    expect(relativeDay('2026-11', at)).toBeNull();
    expect(relativeDay(undefined)).toBeNull();
    const pad = (n: number) => String(n).padStart(2, '0');
    const key = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const now = new Date();
    const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    dataModel = { a: [], b: [], c: [] };
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()), 'week');
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['day-a', 'day-b', 'day-c'] },
      { id: 'day-a', component: 'Card', title: 'This one', date: key(now), children: ['a'] },
      { id: 'a', component: 'Slot', children: { componentId: 'task', path: '/a' } },
      { id: 'day-b', component: 'Card', title: 'Next', date: key(tomorrow), children: ['b'] },
      { id: 'b', component: 'Slot', children: { componentId: 'task', path: '/b' } },
      { id: 'day-c', component: 'Card', title: 'Long ago', date: '2001-01-01', children: ['c'] },
      { id: 'c', component: 'Slot', children: { componentId: 'task', path: '/c' } },
      { id: 'task', component: 'Card', title: { path: 'title' } },
    ]));
    type Bits = { when: { properties: { peek(): { text?: string; display?: string } } }; todayMark: { properties: { peek(): { display?: string } } }; markToday(dt: number): void };
    const node = (k: string) => (renderer as unknown as { getNode(k: string): Bits }).getNode(k);
    // A frame's check of the day (each card's ticker, on the headset).
    for (const k of ['day-a', 'day-b', 'day-c']) node(k).markToday(6);
    const when = (k: string) => { const p = node(k).when.properties.peek(); return [p.text, p.display]; };
    expect(when('day-a')).toEqual(['Today', 'flex']);
    expect(node('day-a').todayMark.properties.peek().display).toBe('flex');
    expect(when('day-b')).toEqual(['Tomorrow', 'flex']);
    expect(node('day-b').todayMark.properties.peek().display).toBe('none');
    expect(when('day-c')[1]).toBe('none');
  });

  it('a transparent slot (the default) draws nothing: what it holds floats, still a place to drop on', () => {
    makeRenderer(world.createTransformEntity(new ThreeGroup())).render(surface([
      { id: 'root', component: 'Slot', children: ['a', 'b'] },
      { id: 'a', component: 'Piece', variant: 'ball', label: 'Dentist' },
      { id: 'b', component: 'Piece', variant: 'ball', label: 'Money' },
    ]));
    let meshes = 0;
    entityFor('root').object3D!.traverseVisible((o) => { if (o instanceof Mesh && !entityFor('a').object3D!.getObjectById(o.id) && !entityFor('b').object3D!.getObjectById(o.id)) meshes++; });
    expect(meshes).toBe(0);
    expect(entityFor('root').hasComponent(FreesailSlot)).toBe(true);
    expect(entityFor('a').object3D!.position.x).toBeLessThan(entityFor('b').object3D!.position.x);
  });
});

/** Whether `obj` is `ancestor` or inside it. */
function isUnder(obj: { parent: unknown }, ancestor: unknown): boolean {
  for (let o: { parent: unknown } | null = obj; o; o = o.parent as { parent: unknown } | null) if (o === ancestor) return true;
  return false;
}

describe('Card holding children', () => {
  it('stacks its children under its text on the front, as wide as its inside at most, and they move with it', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'Have some fruit', children: ['pic', 'note'] },
      { id: 'pic', component: 'Image', url: 'https://example.com/fruit.png', variant: 'largeFeature' },
      { id: 'note', component: 'Text', text: 'A bowl of berries after dinner, before the film starts' },
    ]));
    const card = entityFor('root');
    const pic = entityFor('pic').object3D!;
    const note = entityFor('note').object3D!;
    expect(pic.parent).toBe(card.object3D);
    expect(note.parent).toBe(card.object3D);
    // On the front face, the picture above the line of text.
    expect(pic.position.z).toBeGreaterThan(0);
    expect(pic.position.y).toBeGreaterThan(note.position.y);
    const node = (k: string) => (renderer as unknown as { getNode(k: string): { size: { width: number } } }).getNode(k);
    expect(node('pic').size.width).toBeLessThanOrEqual(0.2);
    // The card stays a card you pick up.
    expect(card.hasComponent(FreesailToken)).toBe(true);
  });

  it('is its paper\'s size whatever it holds: what shows (a picture with its credit, a list) lies within it', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const steps = Array.from({ length: 12 }, (_, i) => ({ id: `step${i}`, component: 'Text', text: `Step ${i + 1}: stretch the dough, add the sauce and bake it` }));
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'Pizza Margherita', detail: 'Makes 2 pizzas, about an hour and a half with rising', children: ['pic', 'list'] },
      { id: 'pic', component: 'Column', children: ['pic_image', 'pic_credit'] },
      { id: 'pic_image', component: 'Image', url: 'https://example.com/pizza.jpg', variant: 'mediumFeature' },
      { id: 'pic_credit', component: 'Text', text: '"Margherita pizza on plate" by Shisma, CC BY 4.0, Wikimedia Commons', variant: 'caption' },
      { id: 'list', component: 'List', children: steps.map((s) => s.id) },
      ...steps,
    ] as A2UIComponent[]));
    for (let i = 0; i < 5; i++) { renderer.relayout(); world.update(0.1, i * 0.1); }
    const node = (k: string) => (renderer as unknown as { getNode(k: string): { size: { width: number; height: number } } }).getNode(k);
    expect(node('root').size.width).toBeCloseTo(0.21, 2);
    expect(node('root').size.height).toBeCloseTo(0.297, 2);
    expect(shownWithin(renderer, ['pic_image', 'pic_credit', 'list'])).toBeGreaterThan(0);
  });

  it('a picture is laid out at its own shape once it is in, never 0 high (14 Nov 2026: pictures never showed)', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Column', children: ['wide', 'tall'] },
      { id: 'wide', component: 'Image', url: 'https://example.com/pizza.jpg', variant: 'largeFeature' },
      { id: 'tall', component: 'Image', url: 'https://example.com/tower.jpg', variant: 'largeFeature' },
    ]));
    type Pic = { setPicture(t: Texture | null): void; size: { width: number; height: number } };
    const node = (k: string) => (renderer as unknown as { getNode(k: string): Pic }).getNode(k);
    const face = (k: string) => {
      let found: Mesh | undefined;
      entityFor(k).object3D!.traverse((o) => { if ((o as Mesh).isMesh) found ??= o as Mesh; });
      return found!;
    };
    // Before it loads: a square box, kept, with nothing drawn in it.
    expect(node('wide').size.height).toBe(node('wide').size.width);
    expect(face('wide').visible).toBe(false);
    // In: 4:3 wide, and 3:4 tall, drawn on an opaque face in front of what it lies on.
    node('wide').setPicture(new Texture({ width: 1280, height: 960 } as never));
    node('tall').setPicture(new Texture({ width: 960, height: 1280 } as never));
    const wide = node('wide').size;
    const tall = node('tall').size;
    expect(wide.height / wide.width).toBeCloseTo(0.75, 3);
    expect(tall.width / tall.height).toBeCloseTo(0.75, 3);
    expect(wide.width).toBe(tall.height);
    const shown = face('wide');
    expect(shown.visible).toBe(true);
    expect((shown.material as MeshBasicMaterial).map).not.toBeNull();
    expect((shown.material as MeshBasicMaterial).transparent).toBe(false);
    expect(shown.position.z).toBeGreaterThan(0);
    shown.geometry.computeBoundingBox();
    const box = shown.geometry.boundingBox!;
    expect(box.max.x - box.min.x).toBeCloseTo(wide.width, 4);
    expect(box.max.y - box.min.y).toBeCloseTo(wide.height, 4);
  });

  it('a picture coming in changes what shows, never the card\'s size; what shows lies within it (16 Nov 2026)', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const items = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, component: 'Text', text: `${prefix} ${i + 1}: 500 g strong bread flour, mixed with warm water` }));
    const ing = items('ing', 7);
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'Homemade pizza', detail: 'Makes two pizzas', children: ['body'] },
      { id: 'body', component: 'Column', align: 'start', children: ['pic', 'pic_credit', 'ing_h', ...ing.map((x) => x.id)] },
      { id: 'pic', component: 'Image', url: 'https://example.com/pizza.jpg', variant: 'mediumFeature' },
      { id: 'pic_credit', component: 'Text', variant: 'caption', text: '"Pizza" by someone, CC BY 2.0, Wikimedia Commons' },
      { id: 'ing_h', component: 'Text', variant: 'h4', text: 'Ingredients' },
      ...ing,
    ] as A2UIComponent[]));
    type Sized = { size: { width: number; height: number }; setPicture?(t: Texture | null): void };
    const node = (k: string) => (renderer as unknown as { getNode(k: string): Sized }).getNode(k);
    const settle = () => { for (let i = 0; i < 6; i++) { renderer.relayout(); world.update(0.05, i * 0.05); } };
    const keys = ['pic', 'pic_credit', 'ing_h', ...ing.map((x) => x.id)];
    settle();
    const before = { ...node('root').size };
    shownWithin(renderer, keys);
    node('pic').setPicture!(new Texture({ width: 1280, height: 960 } as never));
    settle();
    expect(node('root').size).toEqual(before);
    shownWithin(renderer, keys);
  });

  it('a recipe too long for its page scrolls under its text: the card stays its size, only whole lines show, a swipe pages on (16 Nov 2026)', () => {
    (world as unknown as { camera: PerspectiveCamera }).camera = new PerspectiveCamera();
    world.registerSystem(TickerSystem);
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const lines = Array.from({ length: 24 }, (_, i) => ({ id: `l${i}`, component: 'Text', text: `${i + 1}. A step of a recipe that takes a line or two to say` }));
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'Pizza', detail: 'Makes 2', children: ['body'] },
      { id: 'body', component: 'Column', align: 'start', children: lines.map((l) => l.id) },
      ...lines,
    ] as A2UIComponent[]));
    type Card = { size: { width: number; height: number }; pageScroll(d: 1 | -1): boolean };
    const node = (k: string) => (renderer as unknown as { getNode(k: string): Card }).getNode(k);
    const settle = () => { for (let i = 0; i < 30; i++) { renderer.relayout(); world.update(0.05, i * 0.05); } };
    settle();
    const keys = lines.map((l) => l.id);
    const shown = () => keys.filter((k) => entityFor(k).object3D!.visible);
    expect(node('root').size.width).toBeCloseTo(0.21, 2);
    expect(node('root').size.height).toBeCloseTo(0.297, 2);
    // One column (never carried on beside), only whole lines, within the card.
    expect(new Set(keys.map((k) => entityFor(k).object3D!.position.x.toFixed(3))).size).toBe(1);
    const first = shown();
    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(keys.length);
    expect(first[0]).toBe('l0');
    shownWithin(renderer, keys);
    // A page on: the first line not shown comes to the top; the card is still its size.
    expect(node('root').pageScroll(1)).toBe(true);
    settle();
    const next = shown();
    expect(next[0]).toBe(keys[keys.indexOf(first.at(-1)!) + 1]);
    shownWithin(renderer, keys);
    expect(node('root').size.height).toBeCloseTo(0.297, 2);
    // And back, as many lines as fit before the first shown, to the very start.
    expect(node('root').pageScroll(-1)).toBe(true);
    settle();
    expect(keys.indexOf(shown()[0]!)).toBeLessThan(keys.indexOf(next[0]!));
    while (node('root').pageScroll(-1)) settle();
    settle();
    expect(shown()).toEqual(first);
  });

  it('draws its faces before what it holds, so a tilted card never covers its own children', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'Packing', children: ['note'] },
      { id: 'note', component: 'Text', text: 'Passport' },
    ]));
    const faces: UIKitDocument[] = [];
    entityFor('root').object3D!.traverse((o) => { if (o instanceof UIKitDocument && !isUnder(o, entityFor('note').object3D!)) faces.push(o); });
    expect(faces).toHaveLength(2);
    for (const face of faces) expect(face.renderOrder).toBeLessThan(0);
    entityFor('note').object3D!.traverse((o) => { if (o instanceof UIKitDocument) expect(o.renderOrder).toBe(0); });
  });
});

describe('semantic sizes', () => {
  const fontOf = (t: Text) => Number((t as unknown as { properties: { peek(): { fontSize?: number } } }).properties.peek().fontSize);

  it('uses the A2UI standard variants for Text and Image, and no sizes', () => {
    const text = XRCatalog.schema.components.Text.allOf[1].properties;
    const image = XRCatalog.schema.components.Image.allOf[1].properties;
    expect(text.variant.enum).toEqual(['h1', 'h2', 'h3', 'h4', 'h5', 'body', 'caption']);
    expect(image.variant.enum).toEqual(['icon', 'avatar', 'smallFeature', 'mediumFeature', 'largeFeature', 'header']);
    expect(text.size).toBeUndefined();
    expect(image.width).toBeUndefined();
  });

  it('sizes text by its role: a heading is larger than body, body larger than a caption', () => {
    const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    cards.render(surface([
      { id: 'root', component: 'Column', children: ['h', 'b', 'c'] },
      { id: 'h', component: 'Text', text: 'Weekend', variant: 'h2' },
      { id: 'b', component: 'Text', text: 'Buy groceries' },
      { id: 'c', component: 'Text', text: 'Saturday morning', variant: 'caption' },
    ]));
    const [h, b, c] = ['h', 'b', 'c'].map((k) => fontOf(textsUnder(entityFor(k))[0]!));
    expect(h).toBeGreaterThan(b!);
    expect(b).toBeGreaterThan(c!);
    // Body text is 18 dmm at the reference distance: 1.6 layout units per dmm.
    expect(b).toBe(Math.round(18 * 1.6));
  });

  it('gives a card a heading-sized title and body-sized detail', () => {
    const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    dataModel = { task: { id: 't1', title: 'Call mum', detail: 'Sunday', day: '' } };
    cards.render(surface(cardTree));
    const [title, detail] = textsUnder(entityFor('card'));
    expect(fontOf(title!)).toBe(Math.round(25 * 1.6)); // h5
    expect(fontOf(detail!)).toBe(Math.round(18 * 1.6)); // body
  });

  it('sizes an image by its role, never smaller than a comfortable target', () => {
    const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    cards.render(surface([
      { id: 'root', component: 'Row', children: ['icon', 'hero'] },
      { id: 'icon', component: 'Image', url: 'https://example.com/i.png', variant: 'icon' },
      { id: 'hero', component: 'Image', url: 'https://example.com/h.png', variant: 'largeFeature', fit: 'cover' },
    ]));
    const sizeOf = (k: string) => (cards as unknown as { getNode(k: string): { size: { width: number } } }).getNode(k).size.width;
    expect(sizeOf('icon')).toBeCloseTo(0.044, 3); // 2.5 degrees at 1 m
    expect(sizeOf('hero')).toBeCloseTo(0.48, 3);
  });
});

describe('Card, its paper', () => {
  type Sized = { size: { width: number; height: number } };

  it('takes the A series, each size the square root of 2 bigger, A4 with words and pictures 28% smaller than usual; portrait by default', () => {
    const a4 = cardPage(undefined, undefined).scale;
    expect(a4).toBeCloseTo(CARD_CONTENT_SCALE, 6);
    expect(cardPage('a3', undefined).scale / a4).toBeCloseTo(Math.SQRT2, 6);
    expect(cardPage('a0', undefined).scale / a4).toBeCloseTo(4, 6);
    expect(cardPage('a6', undefined).scale / a4).toBeCloseTo(0.5, 6);
    expect(cardPage('nonsense', undefined).scale).toBe(a4);
    const portrait = cardPage('a4', undefined);
    const landscape = cardPage('a4', 'landscape');
    expect(portrait.height / portrait.width).toBeCloseTo(Math.SQRT2, 2);
    expect(landscape.width).toBe(portrait.height);
    expect(landscape.height).toBe(portrait.width);
  });

  const render = (components: A2UIComponent[]) => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface(components));
    for (let i = 0; i < 12; i++) { renderer.relayout(); world.update(0.05, i * 0.05); }
    return (k: string) => (renderer as unknown as { getNode(k: string): Sized }).getNode(k).size;
  };

  it('is an off-white sheet of its paper\'s shape: A4 by default, landscape turned, bigger sizes in proportion', () => {
    const size = render([
      { id: 'root', component: 'Row', children: ['a4', 'a4l', 'a2', 'a6'] },
      { id: 'a4', component: 'Card', title: 'Note' },
      { id: 'a4l', component: 'Card', title: 'Note', orientation: 'landscape' },
      { id: 'a2', component: 'Card', title: 'Note', size: 'a2' },
      { id: 'a6', component: 'Card', title: 'Note', size: 'a6' },
    ] as A2UIComponent[]);
    const a4 = size('a4');
    expect(a4.width).toBeCloseTo(0.21, 2);
    expect(a4.height / a4.width).toBeCloseTo(Math.SQRT2, 1);
    const a4l = size('a4l');
    expect(a4l.width / a4l.height).toBeCloseTo(Math.SQRT2, 1);
    expect(size('a2').width).toBeCloseTo(a4.width * 2, 2);
    expect(size('a2').height).toBeCloseTo(a4.height * 2, 2);
    expect(size('a6').width).toBeCloseTo(a4.width / 2, 2);
    let colour: unknown;
    entityFor('a4').object3D!.traverse((o) => { if (o.constructor.name === 'Panel') colour ??= (o as unknown as { properties: { peek(): { backgroundColor?: unknown } } }).properties.peek().backgroundColor; });
    expect(colour).toBe('#f1ede4');
  });

  it('never grows, whatever is on it: a long one is its paper\'s size, and scrolls', () => {
    const lines = Array.from({ length: 40 }, (_, i) => ({ id: `l${i}`, component: 'Text', text: `Line ${i + 1} of a long piece of writing that goes on` }));
    const size = render([
      { id: 'root', component: 'Card', title: 'A long read', size: 'a5', children: lines.map((l) => l.id) },
      ...lines,
    ] as A2UIComponent[]);
    const card = size('root');
    expect(card.width).toBeCloseTo(0.21 / Math.SQRT2, 2);
    expect(card.height).toBeCloseTo(0.297 / Math.SQRT2, 2);
  });

  it('a compact card is a strip a third of A4 whatever its size', () => {
    const size = render([
      { id: 'root', component: 'Row', children: ['day'] },
      { id: 'day', component: 'Card', title: 'Mon', compact: true, size: 'a0' },
    ] as A2UIComponent[]);
    expect(size('day').width).toBeCloseTo(BRIEF_WIDTH, 2);
  });
});

describe('Card, pinching what is on it', () => {
  it('a pinch on a picture or words never lifts the card: kept from it when there is nothing to scroll (16 Nov 2026)', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'Pizza', children: ['pic', 'words'] },
      { id: 'pic', component: 'Image', url: 'https://example.com/p.png', variant: 'smallFeature' },
      { id: 'words', component: 'Text', text: 'A short note.' },
    ] as A2UIComponent[]));
    for (let i = 0; i < 6; i++) { renderer.relayout(); world.update(0.05, i * 0.05); }
    for (const key of ['pic', 'words']) {
      const obj = entityFor(key).object3D!;
      let inner: Object3D = obj;
      obj.traverse((o) => { if ((o as Mesh).isMesh || o.constructor.name === 'Text') inner = o; });
      let stopped = 0;
      obj.dispatchEvent({ type: 'pointerdown', object: inner, pointerId: 3, point: obj.getWorldPosition(new Vector3()), stopPropagation: () => { stopped++; } } as never);
      expect(stopped, key).toBe(1);
    }
  });
});

describe('Card, a gallery on it', () => {
  it('a FluidGrid on a card goes about square, at least two across, each picture fitting its cell, within the card (16 Nov 2026)', () => {
    const pics = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, component: 'Image', url: `https://example.com/${i}.png`, variant: 'mediumFeature' }));
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'Holiday', children: ['grid'] },
      { id: 'grid', component: 'FluidGrid', children: pics.map((p) => p.id) },
      ...pics,
    ] as A2UIComponent[]));
    for (let i = 0; i < 8; i++) { renderer.relayout(); world.update(0.05, i * 0.05); }
    const node = (k: string) => (renderer as unknown as { getNode(k: string): { size: { width: number; height: number } } }).getNode(k);
    const keys = pics.map((p) => p.id);
    const xs = new Set(keys.map((k) => entityFor(k).object3D!.position.x.toFixed(3)));
    expect(xs.size).toBe(3);
    // The grid fits the card's inside; every picture shown lies within the card.
    expect(node('grid').size.width).toBeLessThanOrEqual(node('root').size.width / CARD_CONTENT_SCALE);
    expect(shownWithin(renderer, keys)).toBeGreaterThan(0);
    expect(node('p0').size.width).toBeLessThan(0.1);
  });

  it('one picture in a gallery on a card: one column', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'One', children: ['grid'] },
      { id: 'grid', component: 'FluidGrid', children: ['p'] },
      { id: 'p', component: 'Image', url: 'https://example.com/p.png', variant: 'smallFeature' },
    ] as A2UIComponent[]));
    for (let i = 0; i < 4; i++) { renderer.relayout(); world.update(0.05, i * 0.05); }
    const node = (k: string) => (renderer as unknown as { getNode(k: string): { size: { width: number; height: number } } }).getNode(k);
    expect(node('grid').size.width).toBeCloseTo(node('p').size.width, 4);
  });
});

describe('Card, words flowing round pictures', () => {
  type Sized = { size: { width: number; height: number } };
  const props = (t: unknown) => (t as { properties: { peek(): Record<string, unknown> } }).properties.peek();

  it('a small picture followed by words floats beside them, left then right; a bigger one is centred across the column', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'Harbour notes', children: ['col'] },
      { id: 'col', component: 'Column', align: 'start', children: ['h', 'p1', 't1', 'p2', 't2', 'wide', 't3'] },
      { id: 'h', component: 'Text', variant: 'h4', text: 'Boats' },
      { id: 'p1', component: 'Image', url: 'https://example.com/1.png', variant: 'smallFeature' },
      { id: 't1', component: 'Text', text: 'A long paragraph about the boats in the harbour that goes on for a while.' },
      { id: 'p2', component: 'Image', url: 'https://example.com/2.png', variant: 'avatar' },
      { id: 't2', component: 'Text', text: 'Another paragraph, beside the second picture.' },
      { id: 'wide', component: 'Image', url: 'https://example.com/3.png', variant: 'largeFeature' },
      { id: 't3', component: 'Text', text: 'The end.' },
    ] as A2UIComponent[]));
    for (let i = 0; i < 8; i++) { renderer.relayout(); world.update(0.05, i * 0.05); }
    const node = (k: string) => (renderer as unknown as { getNode(k: string): Sized }).getNode(k);
    const at = (k: string) => entityFor(k).object3D!.position;
    const column = node('col').size.width;
    const left = (k: string) => at(k).x - node(k).size.width / 2;
    const right = (k: string) => at(k).x + node(k).size.width / 2;
    // The first floats left: no wider than its share of the column, at the paragraph's left edge and top.
    expect(node('p1').size.width).toBeLessThanOrEqual(column * 0.45 + 1e-6);
    expect(left('p1')).toBeCloseTo(left('t1'), 3);
    expect(at('p1').y + node('p1').size.height / 2).toBeCloseTo(at('t1').y + node('t1').size.height / 2, 3);
    // Its words make room on that side.
    const words1 = textsUnder(entityFor('t1'))[0]!;
    expect(Number(props(words1)['marginLeft'])).toBeGreaterThan(0);
    // The second floats right.
    expect(right('p2')).toBeCloseTo(right('t2'), 3);
    expect(Number(props(textsUnder(entityFor('t2'))[0]!)['marginRight'])).toBeGreaterThan(0);
    // The big one stands alone, centred across the column.
    expect(at('wide').x).toBeCloseTo((left('t1') + right('t1')) / 2, 3);
    // Words with no picture before them are as they were.
    expect(Number(props(textsUnder(entityFor('t3'))[0]!)['marginLeft'] ?? 0)).toBe(0);
    // Nothing overlaps: each block starts below the last.
    const bottom = (k: string) => at(k).y - node(k).size.height / 2;
    const top = (k: string) => at(k).y + node(k).size.height / 2;
    expect(top('p2')).toBeLessThanOrEqual(Math.min(bottom('p1'), bottom('t1')) + 1e-3);
    expect(top('wide')).toBeLessThanOrEqual(Math.min(bottom('p2'), bottom('t2')) + 1e-3);
  });

  it('straight on a card too, and a picture with no words after it is centred', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'A note', children: ['p', 't', 'lone'] },
      { id: 'p', component: 'Image', url: 'https://example.com/1.png', variant: 'smallFeature' },
      { id: 't', component: 'Text', text: 'Words beside the picture.' },
      { id: 'lone', component: 'Image', url: 'https://example.com/2.png', variant: 'icon' },
    ] as A2UIComponent[]));
    for (let i = 0; i < 8; i++) { renderer.relayout(); world.update(0.05, i * 0.05); }
    const node = (k: string) => (renderer as unknown as { getNode(k: string): Sized }).getNode(k);
    const at = (k: string) => entityFor(k).object3D!.position;
    // Drawn at the card's scale (positions and sizes alike).
    const w = (k: string) => node(k).size.width * entityFor(k).object3D!.scale.x;
    expect(at('p').x - w('p') / 2).toBeCloseTo(at('t').x - w('t') / 2, 3);
    expect(at('lone').x).toBeCloseTo(at('t').x, 3);
  });
});

describe('Card, turned over', () => {
  /** What a thumb swipe's ray lands on: the card's page (its scroll backing). */
  const pageOf = (r: unknown, k: string) => (r as { getNode(k: string): { scrollBacking: Object3D } }).getNode(k).scrollBacking;

  it('has a back: its back text, or a plain back (no logo or picture) when it has none', () => {
    const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    cards.render(surface([
      { id: 'root', component: 'Row', children: ['plain', 'noted'] },
      { id: 'plain', component: 'Card', title: 'Call mum' },
      { id: 'noted', component: 'Card', title: 'Fix the bike', back: 'Buy a new inner tube first' },
    ]));
    const texts = (k: string) => textsUnder(entityFor(k)).map((t) => String((t as unknown as { properties: { peek(): { text?: string } } }).properties.peek().text ?? ''));
    expect(texts('noted')).toContain('Buy a new inner tube first');
    const images = (k: string) => {
      let n = 0;
      entityFor(k).object3D!.traverse((o) => { if (o.constructor.name === 'Image' || (o as { src?: unknown }).src !== undefined) n++; });
      return n;
    };
    expect(images('plain')).toBe(0);
    expect(images('noted')).toBe(0);
  });

  it('a tap (picked up and let go at once) never turns it over; a swipe across it does, and sends nothing', () => {
    world.registerSystem(TokenSlotSystem);
    const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '', back: 'Ask about Sunday' } };
    cards.render(surface(cardTree));
    const card = entityFor('card');
    const node = () => (cards as unknown as { getNode(k: string): { showingBack: boolean } }).getNode('card');
    card.addComponent(Grabbed);
    card.removeComponent(Grabbed);
    expect(node().showingBack).toBe(false);
    // Up or down, with nothing to scroll: no turn either.
    expect(scrollAt(pageOf(cards, 'card'), true, 1)).toBe(null);
    expect(node().showingBack).toBe(false);
    expect(scrollAt(pageOf(cards, 'card'), false, 1)).toBe(true);
    expect(node().showingBack).toBe(true);
    expect(actions).toEqual([]);
  });

  it('a swipe on its title, its paper or its back turns it, never one on its minimise button', () => {
    world.registerSystem(TokenSlotSystem);
    const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '', back: 'Ask about Sunday' } };
    cards.render(surface(cardTree));
    type Bits = { showingBack: boolean; flipper: Object3D; backDoc: Object3D; minimise: Object3D };
    const node = () => (cards as unknown as { getNode(k: string): Bits }).getNode('card');
    expect(scrollAt(node().flipper, false, 1)).toBe(true);
    expect(node().showingBack).toBe(true);
    settleTurns(0);
    expect(scrollAt(node().backDoc, false, -1)).toBe(true);
    expect(node().showingBack).toBe(false);
    expect(scrollAt(node().minimise, false, 1)).toBe(null);
    expect(node().showingBack).toBe(false);
  });

  describe('what is drawn, whichever way it faces (every way it lays out, every kind of back)', () => {
    // 28 Nov 2026: the turn tests checked only that a card meant to turn, and the scroll tests only
    // cards facing front, so a picture the scroll showed again on a turned card went unseen. These
    // check what is drawn, after real frames, for every way a card lays out its front.
    const words = (n: number) => Array.from({ length: n }, (_, i) => `Line ${i + 1} of the front.`).join(' ');
    const layouts: Record<string, { card: Record<string, unknown>; parts: A2UIComponent[]; front: string[]; open?: boolean }> = {
      'a page that fits': { card: { size: 'a6', children: ['pic', 'words'] }, parts: [
        { id: 'pic', component: 'Image', variant: 'largeFeature', url: 'https://example.test/heads.jpg' },
        { id: 'words', component: 'Text', text: words(1) },
      ], front: ['pic', 'words'] },
      'a page that scrolls': { card: { size: 'a6', children: ['pic', 'words'] }, parts: [
        { id: 'pic', component: 'Image', variant: 'largeFeature', url: 'https://example.test/heads.jpg' },
        { id: 'words', component: 'Text', text: words(60) },
      ], front: ['pic', 'words'] },
      'a page with its front in a Column': { card: { size: 'a6', children: ['col'] }, parts: [
        { id: 'col', component: 'Column', children: ['pic', 'words', 'more'] },
        { id: 'pic', component: 'Image', variant: 'largeFeature', url: 'https://example.test/heads.jpg' },
        { id: 'words', component: 'Text', text: words(30) },
        { id: 'more', component: 'Text', text: words(2) },
      ], front: ['pic', 'words', 'more'] },
      'a compact card, opened': { card: { compact: true, children: ['pic', 'words'] }, parts: [
        { id: 'pic', component: 'Image', variant: 'smallFeature', url: 'https://example.test/heads.jpg' },
        { id: 'words', component: 'Text', text: words(2) },
      ], front: ['pic', 'words'], open: true },
    };
    const backs: Record<string, Record<string, unknown>> = {
      "the agent's": { back: 'Tails', backImage: 'https://example.test/tails.jpg' },
      "the app's picture (nothing of the agent's)": {},
    };
    type Bits = { showingBack: boolean; doc: Object3D; backDoc: Object3D; setOpen(o: boolean): void };
    type Drawn = { visible: boolean; pointerEvents?: string };
    const setUp = (layout: (typeof layouts)[string], back: Record<string, unknown>) => {
      const camera = new PerspectiveCamera();
      camera.position.set(0, 1.2, 0.5);
      Object.assign(world as unknown as Record<string, unknown>, { camera, player: { head: camera } });
      world.registerSystem(TickerSystem);
      const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
      cards.render(surface([
        { id: 'root', component: 'Row', children: ['coin'] },
        { id: 'coin', component: 'Card', title: 'Heads', ...layout.card, ...back },
        ...layout.parts,
      ]));
      const node = () => (cards as unknown as { getNode(k: string): Bits }).getNode('coin');
      const frames = (n: number) => { for (let i = 0; i < n; i++) world.update(1 / 60, 0); };
      if (layout.open) node().setOpen(true);
      frames(30);
      /** What each thing on its front looks like now: drawn or not, and whether it takes pointers. */
      const drawn = () => Object.fromEntries(layout.front.map((id) => {
        const o = entityFor(id).object3D as Object3D & { pointerEvents?: string };
        let shown = true;
        for (let a: Object3D | null = o; a; a = a.parent) if (!a.visible) shown = false;
        return [id, { visible: shown, pointerEvents: o.pointerEvents } satisfies Drawn];
      }));
      return { node, frames, drawn };
    };

    for (const [layoutName, layout] of Object.entries(layouts)) {
      for (const [backName, back] of Object.entries(backs)) {
        it(`${layoutName}, its back ${backName}: turned over, nothing of the front is drawn or takes pointers; turned back, it is as it was`, () => {
          setCardBack('https://example.test/skipper.jpg');
          try {
            const { node, frames, drawn } = setUp(layout, back);
            const facing = drawn();
            expect(Object.values(facing).some((d) => d.visible)).toBe(true);
            expect(scrollAt(node().doc, false, 1)).toBe(true);
            frames(60);
            expect(node().showingBack).toBe(true);
            for (const [id, d] of Object.entries(drawn())) {
              expect(d.visible, `${id} drawn on the back`).toBe(false);
              expect(d.pointerEvents, `${id} takes pointers on the back`).toBe('none');
            }
            expect(scrollAt(node().backDoc, false, -1)).toBe(true);
            frames(60);
            expect(drawn()).toEqual(facing);
          } finally {
            setCardBack(null);
          }
        });
      }
      it(`${layoutName}, nothing on its back at all: it nudges and stays as it is`, () => {
        const { node, frames, drawn } = setUp(layout, {});
        const facing = drawn();
        scrollAt(node().doc, false, 1);
        frames(60);
        expect(node().showingBack).toBe(false);
        expect(drawn()).toEqual(facing);
      });
    }
  });

  it('turns at most once in CARD_TURN_REST_MS: swipes sooner are ignored', () => {
    settleTurns(CARD_TURN_REST_MS);
    const now = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now);
    try {
      world.registerSystem(TokenSlotSystem);
      const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
      dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '', back: 'Ask about Sunday' } };
      cards.render(surface(cardTree));
      const card = pageOf(cards, 'card');
      const node = () => (cards as unknown as { getNode(k: string): { showingBack: boolean } }).getNode('card');
      const swipe = (at: number) => {
        clock.mockReturnValue(now + at);
        scrollAt(card, false, 1);
      };
      swipe(0);
      expect(node().showingBack).toBe(true);
      swipe(CARD_TURN_REST_MS - 50);
      expect(node().showingBack).toBe(true);
      swipe(CARD_TURN_REST_MS + 50);
      expect(node().showingBack).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it('only a card with somewhere to go (in a Slot, or with moveScope) is picked up; one on its own is part of its surface', () => {
    const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '' } };
    cards.render(surface(cardTree));
    const liftable = (r: SpatialSurfaceRenderer, k: string) => (r as unknown as { getNode(k: string): { liftable: boolean } }).getNode(k).liftable;
    expect(liftable(cards, 'card')).toBe(false);
    const inTray = makeRenderer(world.createTransformEntity(new ThreeGroup()), 'tray');
    inTray.render(surface([{ id: 'root', component: 'Slot', variant: 'tray', children: ['loose'] }, { id: 'loose', component: 'Card', title: 'Call mum' }] as A2UIComponent[]));
    expect(liftable(inTray, 'loose')).toBe(true);
    const scoped = makeRenderer(world.createTransformEntity(new ThreeGroup()), 'scoped');
    scoped.render(surface([{ id: 'root', component: 'Column', children: ['free'] }, { id: 'free', component: 'Card', title: 'Call mum', moveScope: 'local' }] as A2UIComponent[]));
    expect(liftable(scoped, 'free')).toBe(true);
  });

  it('a quick poke on its title, or a quick pinch by ray on it, never turns it over', () => {
    world.registerSystem(TokenSlotSystem);
    const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '', back: 'Ask about Sunday' } };
    cards.render(surface(cardTree));
    const card = entityFor('card').object3D! as unknown as { dispatchEvent(e: Record<string, unknown>): void };
    const node = () => (cards as unknown as { getNode(k: string): { showingBack: boolean } }).getNode('card');
    const send = (type: string, pointerType: string, pointerId = 1) => card.dispatchEvent({ type, pointerType, pointerId, stopPropagation() {} });
    send('pointerdown', 'touch');
    send('pointerup', 'touch');
    expect(node().showingBack).toBe(false);
    send('pointerdown', 'ray', 2);
    send('pointerup', 'ray', 2);
    expect(node().showingBack).toBe(false);
    expect(actions).toEqual([]);
  });

  it('with nothing on its back (and no picture of the app\'s for it) it never turns over: a swipe across it gives a little nudge instead', () => {
    world.registerSystem(TokenSlotSystem);
    const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '' } };
    cards.render(surface(cardTree));
    const card = entityFor('card');
    type Bits = { showingBack: boolean; nudging: number | null; flipper: { rotation: { z: number } }; tick(dt: number): void };
    const node = () => (cards as unknown as { getNode(k: string): Bits }).getNode('card');
    scrollAt(pageOf(cards, 'card'), false, 1);
    expect(node().showingBack).toBe(false);
    expect(node().nudging).toBe(0);
    node().tick(0.1);
    expect(Math.abs(node().flipper.rotation.z)).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++) node().tick(0.1);
    expect(node().nudging).toBeNull();
    expect(node().flipper.rotation.z).toBe(0);
    // Given a back, it turns over; the back emptied, it is turned to the front.
    dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '', back: 'Ask about Sunday' } };
    cards.render(surface(cardTree));
    node().tick(0.1);
    settleTurns(0);
    scrollAt(pageOf(cards, 'card'), false, 1);
    expect(node().showingBack).toBe(true);
    dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '' } };
    cards.render(surface(cardTree));
    expect(node().showingBack).toBe(false);
  });

  it('a quick, still tap on its words, near or far, by pinch or poke, never turns it over', () => {
    vi.useFakeTimers();
    try {
      world.registerSystem(TokenSlotSystem);
      const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
      dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '', back: 'Ask about Sunday' } };
      cards.render(surface(cardTree));
      type Ev = { pointerId: number; point: Vector3; distance?: number; pointerType?: string };
      type Bits = { showingBack: boolean; tapStart(e: Ev): void; tapMove(e: Ev): void; tapEnd(e: Ev): void };
      const node = () => (cards as unknown as { getNode(k: string): Bits }).getNode('card');
      const near = { pointerId: 1, point: new Vector3(0, 1, -0.5), distance: 0.05, pointerType: 'ray' };
      node().tapStart(near);
      vi.advanceTimersByTime(100);
      node().tapEnd(near);
      vi.advanceTimersByTime(CARD_TAP_WAIT_MS + 10);
      expect(node().showingBack).toBe(false);
      const far = { pointerId: 2, point: new Vector3(0, 1, -2.8), distance: 2.8, pointerType: 'ray' };
      node().tapStart(far);
      node().tapEnd(far);
      vi.advanceTimersByTime(CARD_TAP_WAIT_MS + 10);
      expect(node().showingBack).toBe(false);
      vi.advanceTimersByTime(CARD_TAP_REST_MS + 10);
      const poke = { pointerId: 3, point: new Vector3(0, 1, -0.5), distance: 0, pointerType: 'touch' };
      node().tapStart(poke);
      node().tapEnd(poke);
      expect(node().showingBack).toBe(false);
      expect(tapSlop(2.8)).toBeGreaterThan(0.1);
      expect(tapSlop(0.05)).toBe(CARD_TAP_SLOP);
    } finally {
      vi.useRealTimers();
    }
  });

  it('with nothing of the agent\'s on its back, it shows the app\'s picture there and turns over; the agent\'s words take its place', () => {
    world.registerSystem(TokenSlotSystem);
    setCardBack('https://example.test/skipper.jpg');
    try {
      const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
      dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '' } };
      cards.render(surface(cardTree));
      const card = entityFor('card');
      type Bits = { showingBack: boolean; nudging: number | null; backPictureUrl: string };
      const node = () => (cards as unknown as { getNode(k: string): Bits }).getNode('card');
      expect(node().backPictureUrl).toBe('https://example.test/skipper.jpg');
      scrollAt(pageOf(cards, 'card'), false, 1);
      expect(node().showingBack).toBe(true);
      expect(node().nudging).toBeNull();
      // Words of the agent's on the back: no app picture.
      dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '', back: 'Ask about Sunday' } };
      cards.render(surface(cardTree));
      expect(node().backPictureUrl).toBe('');
    } finally {
      setCardBack(null);
    }
  });

  it('a pinch that flickers (let go and taken again at once) is no tap: it turns over only when clearly let go', () => {
    vi.useFakeTimers();
    settleReleases(250);
    try {
      const camera = new PerspectiveCamera();
      camera.position.set(0, 1.2, 0.5);
      Object.assign(world as unknown as Record<string, unknown>, { camera, player: { head: camera } });
      world.registerSystem(TokenSlotSystem);
      const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
      dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '', back: 'Ask about Sunday' } };
      cards.render(surface(cardTree));
      const card = entityFor('card');
      const node = () => (cards as unknown as { getNode(k: string): { showingBack: boolean } }).getNode('card');
      // Held, flickering: let go and taken again within the moment, several times.
      card.addComponent(Grabbed);
      for (let i = 0; i < 4; i++) {
        card.removeComponent(Grabbed);
        vi.advanceTimersByTime(60);
        card.addComponent(Grabbed);
      }
      vi.advanceTimersByTime(1000);
      expect(node().showingBack).toBe(false);
      // Let go for good: now it acts, once.
      card.removeComponent(Grabbed);
      vi.advanceTimersByTime(300);
      expect(node().showingBack).toBe(false); // held over a second: a carry, not a tap
    } finally {
      settleReleases(0);
      vi.useRealTimers();
    }
  });

  it('a day (a card holding a Slot) is not picked up unless it may be moved; the cards in it are', () => {
    const camera = new PerspectiveCamera();
    camera.position.set(0, 1.2, 0.5);
    Object.assign(world as unknown as Record<string, unknown>, { camera, player: { head: camera } });
    (world as unknown as { input: unknown }).input = { xr: { gamepads: {}, multiPointers: {} } };
    world.registerSystem(TokenSlotSystem);
    dataModel = { sat: [{ id: 'mum', title: 'Call mum' }] };
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()), 'week');
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['day-sat'] },
      { id: 'day-sat', component: 'Card', title: 'Sat 31', children: ['sat'] },
      { id: 'sat', component: 'Slot', children: { componentId: 'task', path: '/sat' } },
      { id: 'task', component: 'Card', title: { path: 'title' } },
    ]));
    for (let i = 0; i < 3; i++) world.update(0.05, i * 0.05);
    const grabbable = (k: string) => [OneHandGrabbable, DistanceGrabbable].some((c) => entityFor(k).hasComponent(c));
    expect(grabbable('day-sat')).toBe(false);
    expect(grabbable('task#mum')).toBe(true);
  });

  it('while held, the other hand\'s pinch does not turn it; a swipe on it does', () => {
    const pad = (selecting: boolean, start: boolean) => ({ getSelecting: () => selecting, getSelectStart: () => start, getButtonPressed: () => false });
    const pads = { left: pad(true, false), right: pad(false, false) };
    (world as unknown as { input: unknown }).input = { xr: { gamepads: pads, multiPointers: {} } };
    const camera = new PerspectiveCamera();
    camera.position.set(0, 1.2, 0.5);
    Object.assign(world as unknown as Record<string, unknown>, { camera, player: { head: camera } });
    world.registerSystem(TokenSlotSystem);
    const cards = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    dataModel = { task: { id: 't1', title: 'Call mum', detail: '', day: '', back: 'Ask about Sunday' } };
    cards.render(surface(cardTree));
    const card = entityFor('card');
    const node = () => (cards as unknown as { getNode(k: string): { showingBack: boolean } }).getNode('card');
    card.addComponent(Grabbed);
    world.update(1 / 60, 0);
    pads.right = pad(true, true);
    world.update(1 / 60, 0);
    expect(node().showingBack).toBe(false);
    expect(swipeOn(card.object3D!, false, 1)).toBe(true);
    expect(node().showingBack).toBe(true);
    card.removeComponent(Grabbed);
    expect(node().showingBack).toBe(true);
    expect(actions).toEqual([]);
  });
});

describe('List', () => {
  type ListInternals = {
    size: { width: number; height: number };
    dragStart(e: unknown): void;
    dragMove(e: unknown): void;
    dragEnd(e: unknown): void;
    layout(dt: number): void;
  };
  const pointer = (y: number) => ({ object: {}, pointerId: 1, point: new Vector3(0, y, 0), stopPropagation: () => {} });

  function longList() {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const ids = ['s1', 's2', 's3', 's4', 's5', 's6'];
    renderer.render(surface([
      { id: 'root', component: 'List', children: ids },
      ...ids.map((id) => ({ id, component: 'Image', url: `https://example.com/${id}.png`, variant: 'smallFeature' })),
    ]));
    const list = (renderer as unknown as { getNode(k: string): ListInternals }).getNode('root');
    const shown = () => ids.map((id) => entityFor(id).object3D!.visible);
    return { list, ids, shown };
  }

  it('a thumb swipe pages the list the user looks at: forward on, back back; left and right only a horizontal one', () => {
    const { list, ids, shown } = longList();
    const settle = () => { for (let i = 0; i < 30; i++) list.layout(0.05); };
    settle();
    const before = shown();
    const eye = { x: 0, y: 0, z: 1 };
    const ahead = { x: 0, y: 0, z: -1 };
    // Left or right: no horizontal list in sight.
    expect(scrollInSight(false, 1, eye, ahead)).toBeNull();
    // Looking well away from it: nothing.
    expect(scrollInSight(true, 1, eye, { x: 1, y: 0, z: 0 })).toBeNull();
    expect(scrollInSight(true, 1, eye, ahead)).toBe(true);
    settle();
    const after = shown();
    expect(after).not.toEqual(before);
    // The first item not wholly shown before is now the first shown.
    expect(after.indexOf(true)).toBe(before.lastIndexOf(true) + 1);
    expect(scrollInSight(true, -1, eye, ahead)).toBe(true);
    settle();
    expect(shown()).toEqual(before);
    // Already at the start: in sight, but nothing moves.
    expect(scrollInSight(true, -1, eye, ahead)).toBe(false);
    void ids;
  });

  it('a thumb swipe pages the list the hand\'s ray is on (16 Nov 2026: with the ray resting on it, swipes were ignored)', () => {
    const { list, ids, shown } = longList();
    const settle = () => { for (let i = 0; i < 30; i++) list.layout(0.05); };
    settle();
    const before = shown();
    // The ray on one of its items' pictures: that list pages.
    let face: Object3D = entityFor(ids[0]!).object3D!;
    face.traverse((o) => { if ((o as Mesh).isMesh) face = o; });
    expect(scrollAt(face, false, 1)).toBeNull(); // left or right: not a horizontal list
    expect(scrollAt(face, true, 1)).toBe(true);
    settle();
    expect(shown()).not.toEqual(before);
    // On something in no list: none.
    expect(scrollAt(new ThreeGroup(), true, 1)).toBeNull();
  });

  it('a thumb swipe with the ray on a button in a scrolling list or card does nothing: that pinch is the user\'s', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const lines = Array.from({ length: 24 }, (_, i) => ({ id: `l${i}`, component: 'Text', text: `${i + 1}. A step of a recipe that takes a line or two` }));
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'Pizza', children: ['body', 'go'] },
      { id: 'body', component: 'Column', align: 'start', children: lines.map((l) => l.id) },
      { id: 'go', component: 'Button', label: 'Start timer' },
      ...lines,
    ] as A2UIComponent[]));
    for (let i = 0; i < 10; i++) { renderer.relayout(); world.update(0.05, i * 0.05); }
    let pressable: Object3D | undefined;
    entityFor('go').object3D!.traverse((o) => { if ((o as unknown as { _listeners?: Record<string, unknown[]> })._listeners?.['click']?.length) pressable ??= o; });
    expect(scrollAt(pressable ?? entityFor('go').object3D!, true, 1)).toBeNull();
    // On the card's words: it pages.
    let words: Object3D = entityFor('l0').object3D!;
    words.traverse((o) => { if (o.constructor.name === 'Text') words = o; });
    expect(scrollAt(words, true, 1)).toBe(true);
  });

  it('is as long as the headset allows, showing only whole items, and hidden ones take no pointer events', () => {
    const { list, ids, shown } = longList();
    expect(list.size.height).toBeLessThanOrEqual(0.32 + 1e-9);
    // Whatever shows lies within the list (centred on it), from its top down.
    const half = list.size.height / 2;
    const ys = ids.map((id) => entityFor(id).object3D!.position.y);
    ids.forEach((id, i) => {
      if (!entityFor(id).object3D!.visible) return;
      expect(ys[i]!).toBeLessThan(half);
      expect(ys[i]!).toBeGreaterThan(-half);
    });
    expect(ys[0]!).toBeGreaterThan(ys[1]!);
    const visible = shown();
    expect(visible[0]).toBe(true);
    expect(visible[ids.length - 1]).toBe(false);
    const hidden = entityFor(ids[ids.length - 1]!).object3D as unknown as { pointerEvents?: string; intersectChildren?: boolean };
    expect(hidden.pointerEvents).toBe('none');
    expect(hidden.intersectChildren).toBe(false);
  });

  it('scrolls with a drag, keeps the drag from reaching what it sits on, and settles on a whole item', () => {
    const { list, ids, shown } = longList();
    let stopped = 0;
    const at = (y: number) => ({ ...pointer(y), stopPropagation: () => { stopped++; } });
    list.dragStart(at(0));
    list.dragMove(at(5)); // drag up (far): the last items come into view
    list.dragEnd(at(5));
    expect(stopped).toBe(3);
    for (let i = 0; i < 60; i++) list.layout(1 / 60);
    const visible = shown();
    expect(visible[0]).toBe(false);
    expect(visible[ids.length - 1]).toBe(true);
    const last = entityFor(ids[ids.length - 1]!).object3D!.position.y;
    expect(last).toBeLessThan(0);
    expect(last).toBeGreaterThan(-list.size.height / 2);
    // Shown again, the first item takes pointer events as before.
    list.dragStart(pointer(5));
    list.dragMove(pointer(-5));
    list.dragEnd(pointer(-5));
    for (let i = 0; i < 60; i++) list.layout(1 / 60);
    expect(shown()[0]).toBe(true);
    expect((entityFor(ids[0]!).object3D as unknown as { pointerEvents?: string }).pointerEvents).not.toBe('none');
  });

  it('scrolls when its words are pinched, not only between them, and keeps the pinch from the card (14 Nov 2026)', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const ids = Array.from({ length: 14 }, (_, i) => `t${i}`);
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'Spaghetti', children: ['list'] },
      { id: 'list', component: 'List', children: [...ids, 'go'] },
      ...ids.map((id) => ({ id, component: 'Text', text: `Line ${id}: thinly sliced garlic in warm oil` })),
      { id: 'go', component: 'Button', label: 'Start' },
    ] as A2UIComponent[]));
    for (let i = 0; i < 5; i++) world.update(0.1, i * 0.1);
    const list = entityFor('list').object3D!;
    const line = entityFor('t1').object3D!;
    let words: Object3D = line;
    line.traverse((o) => { if (o.constructor.name === 'Text') words = o; });
    // A pinch on a line's words, carried up to the list as the pointer library does.
    let stopped = 0;
    const event = (type: string, object: Object3D, y: number) => ({ type, object, pointerId: 7, point: list.localToWorld(new Vector3(0, y, 0)), stopPropagation: () => { stopped++; } });
    list.dispatchEvent(event('pointerdown', words, 0) as never);
    list.dispatchEvent(event('pointermove', words, 0.1) as never);
    list.dispatchEvent(event('pointerup', words, 0.1) as never);
    expect(stopped).toBe(3);
    expect(takesPointers(words, list)).toBe(false);
    // A button in the list keeps its own press.
    let button: Object3D | undefined;
    entityFor('go').object3D!.traverse((o) => { if ((o as unknown as { _listeners?: Record<string, unknown[]> })._listeners?.['click']?.length) button ??= o; });
    if (button) expect(takesPointers(button, list)).toBe(true);
    const pressed = new ThreeGroup();
    pressed.addEventListener('pointerdown' as never, () => {});
    list.add(pressed);
    expect(takesPointers(pressed, list)).toBe(true);
  });

  it('is just a column when everything fits: nothing to drag, no hints', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'List', children: ['a'] },
      { id: 'a', component: 'Text', text: 'Buy milk' },
    ]));
    expect(entityFor('a').object3D!.visible).toBe(true);
  });
});

describe('Column, Row and FluidGrid', () => {
  it('a Row lays children out side by side, centred, without overlap', () => {
    const root = world.createTransformEntity(new ThreeGroup());
    makeRenderer(root).render(surface([
      { id: 'root', component: 'Row', children: ['a', 'b', 'c'] },
      { id: 'a', component: 'Card', title: 'A' },
      { id: 'b', component: 'Card', title: 'B' },
      { id: 'c', component: 'Card', title: 'C' },
    ]));
    const xs = ['a', 'b', 'c'].map((k) => entityFor(k).object3D!.position.x);
    expect(xs[1]).toBeCloseTo(0);
    expect(xs[0]).toBeCloseTo(-xs[2]!);
    expect(xs[2]! - xs[1]!).toBeGreaterThan(0.2);
    for (const k of ['a', 'b', 'c']) expect(entityFor(k).object3D!.position.y).toBeCloseTo(0);
  });

  it('a Row too wide to take in without turning the head carries on in the next line', () => {
    makeRenderer(world.createTransformEntity(new ThreeGroup())).render(surface([
      { id: 'root', component: 'Row', children: ['a', 'b', 'c', 'd', 'e', 'f'] },
      ...['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({ id, component: 'Slider', label: id.toUpperCase(), value: 5, min: 0, max: 10 })),
    ]));
    const ps = ['a', 'b', 'c', 'd', 'e', 'f'].map((k) => entityFor(k).object3D!.position);
    expect(new Set(ps.map((p) => p.y.toFixed(3))).size).toBeGreaterThan(1);
    const xs = ps.map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(ROW_MAX_WIDTH);
  });

  it('a Column stacks children top to bottom, and aligns them to an edge when asked', () => {
    makeRenderer(world.createTransformEntity(new ThreeGroup())).render(surface([
      { id: 'root', component: 'Column', align: 'start', children: ['wide', 'narrow'] },
      { id: 'wide', component: 'Image', url: 'https://example.com/w.png', variant: 'largeFeature' },
      { id: 'narrow', component: 'Card', title: 'Call mum' },
    ]));
    const wide = entityFor('wide').object3D!.position;
    const narrow = entityFor('narrow').object3D!.position;
    expect(wide.y).toBeGreaterThan(narrow.y);
    expect(narrow.x).toBeLessThan(wide.x); // its left edge lines up with the wider one's
  });

  it('only lay things out: nothing is dropped into them (things move between Slots)', () => {
    makeRenderer(world.createTransformEntity(new ThreeGroup())).render(surface([
      { id: 'root', component: 'FluidGrid', children: ['a', 'b'] },
      { id: 'a', component: 'Card', title: 'A' },
      { id: 'b', component: 'Card', title: 'B' },
    ]));
    expect(entityFor('root').hasComponent(FreesailSlot)).toBe(false);
  });

  it('a FluidGrid lays cards out in a near-square gallery', () => {
    dataModel = { tasks: [1, 2, 3, 4].map((i) => ({ id: `t${i}`, title: `Task ${i}` })) };
    const root = world.createTransformEntity(new ThreeGroup());
    makeRenderer(root).render(surface([
      { id: 'root', component: 'FluidGrid', children: { componentId: 'card', path: '/tasks' } },
      { id: 'card', component: 'Card', title: { path: 'title' } },
    ]));
    const ps = ['card#t1', 'card#t2', 'card#t3', 'card#t4'].map((k) => entityFor(k).object3D!.position);
    expect(new Set(ps.map((p) => p.x.toFixed(3))).size).toBe(2);
    expect(new Set(ps.map((p) => p.y.toFixed(3))).size).toBe(2);
  });
});

describe('Moving by hand (TokenSlotSystem)', () => {
  /** A table surface with one card, and a wall surface with two days (cards that hold cards). */
  function scenario() {
    dataModel = { task: { id: 't1', title: 'Message the landlord', detail: '' } };
    // The user's eye: seated at the origin, looking at the wall.
    const camera = new PerspectiveCamera();
    camera.position.set(0, 1.2, 0);
    camera.updateMatrixWorld();
    Object.assign(world as unknown as Record<string, unknown>, { camera, player: { head: camera } });
    world.registerSystem(TokenSlotSystem);
    makeRenderer(world.createTransformEntity(new ThreeGroup()), 'cards').render(surface(cardTree));
    // The wall: 2 m in front, upright, facing the user.
    const wall = world.createTransformEntity(new ThreeGroup());
    wall.object3D!.position.set(0, 1.2, -2);
    makeRenderer(wall, 'week').render(surface([
      { id: 'root', component: 'Row', children: ['day_thu', 'day_fri'] },
      { id: 'day_thu', component: 'Card', title: 'Thu', children: ['thu'] },
      { id: 'thu', component: 'Slot', acceptScope: 'global', children: [] },
      { id: 'day_fri', component: 'Card', title: 'Fri', children: ['fri'] },
      { id: 'fri', component: 'Slot', acceptScope: 'global', children: [] },
    ]));
    return { card: entityFor('card'), thu: entityFor('thu'), fri: entityFor('fri') };
  }

  /** Grab, carry to a world point, let go. */
  function dragTo(token: Entity, at: Vector3) {
    token.addComponent(Grabbed);
    const obj = token.object3D!;
    obj.parent!.updateWorldMatrix(true, false);
    obj.position.copy(obj.parent!.worldToLocal(at.clone()));
    obj.updateWorldMatrix(true, false);
    token.removeComponent(Grabbed);
  }
  const worldOf = (e: Entity) => { e.object3D!.updateWorldMatrix(true, false); return e.object3D!.getWorldPosition(new Vector3()); };

  it('let go on a day, a card asks to move into it, and the agent gets its own action with the move (never a pose)', () => {
    const { card, thu } = scenario();
    dragTo(card, worldOf(thu).add(new Vector3(0, 0, 0.05)));
    expect(moves).toEqual([{ key: 'card', to: { surfaceId: 'week', key: 'thu' } }]);
    expect(actions).toEqual([{ name: 'taskMoved', source: 'card', context: { task: 't1', move: {
      from: { surfaceId: 'cards', parent: 'root' }, to: { surfaceId: 'week', parent: 'thu', index: 0 },
    } } }]);
    for (const pose of ['position', 'rotation', 'quaternion', '"x"', '"z"']) expect(JSON.stringify(actions)).not.toContain(pose);
  });

  it('a move is a gesture too: which card, and which container it went into', () => {
    const { card, thu } = scenario();
    const seen: SpatialGesture[] = [];
    const off = onGesture((g) => { if (g.kind === 'drop') seen.push(g); });
    dragTo(card, worldOf(thu).add(new Vector3(0, 0, 0.05)));
    off();
    expect(seen[0]).toMatchObject({ target: { componentId: 'card' }, dropped: { into: { surfaceId: 'week', componentId: 'thu' }, moved: true } });
  });

  it('where the host would refuse it (its scope, no room), it asks for no move, sends nothing and goes back', () => {
    const { card, thu } = scenario();
    moveAnswer = () => 'scope';
    dragTo(card, worldOf(thu).add(new Vector3(0, 0, 0.05)));
    expect(moves).toEqual([]);
    expect(actions).toEqual([]);
  });

  it('let go over nothing, or over its own container, it asks for no move and goes back', () => {
    const { card } = scenario();
    dragTo(card, new Vector3(3, 0, 3));
    dragTo(card, worldOf(entityFor('root')));
    expect(moves).toEqual([]);
    expect(actions).toEqual([]);
  });

  it('carried into a day, a card stops against its face instead of passing behind it, and is drawn over it', () => {
    const { card, thu } = scenario();
    const before = card.object3D!.renderOrder;
    card.addComponent(Grabbed);
    world.update(1 / 60, 0);
    expect(card.object3D!.renderOrder).toBeGreaterThan(before);
    // The hand goes on through the day, 10 cm behind it.
    const obj = card.object3D!;
    obj.position.copy(obj.parent!.worldToLocal(worldOf(thu).add(new Vector3(0, 0, -0.1))));
    world.update(1 / 60, 0);
    expect(worldOf(card).z).toBeGreaterThan(worldOf(thu).z);
    // Against it, held off only as far as its turned edge reaches.
    expect(worldOf(card).z - worldOf(thu).z).toBeLessThan(0.06);
    card.removeComponent(Grabbed);
    expect(card.object3D!.renderOrder).toBe(before);
    // Resting against it, it was let go at the day's opening: it goes in.
    expect(moves).toEqual([{ key: 'card', to: { surfaceId: 'week', key: 'thu' } }]);
  });

  it('let go as the hand sinks into a day, a card carried against its face still goes in (where the user saw it)', () => {
    const { card, thu } = scenario();
    card.addComponent(Grabbed);
    world.update(1 / 60, 0);
    const obj = card.object3D!;
    obj.position.copy(obj.parent!.worldToLocal(worldOf(thu).add(new Vector3(0, 0, 0.02))));
    world.update(1 / 60, 0);
    // In the frame it is let go, the hand has pushed on, 3 cm behind the day's face.
    obj.position.copy(obj.parent!.worldToLocal(worldOf(thu).add(new Vector3(0, 0, -0.03))));
    obj.updateWorldMatrix(true, false);
    card.removeComponent(Grabbed);
    expect(moves).toEqual([{ key: 'card', to: { surfaceId: 'week', key: 'thu' } }]);
  });

  it('a container is entered only through its front: let go behind a day, a card does not go in', () => {
    const { card, thu } = scenario();
    dragTo(card, worldOf(thu).add(new Vector3(0, 0, -0.03)));
    expect(moves).toEqual([]);
  });

  it('far: a card carried in front of a day, as the user sees it, goes onto that day', () => {
    const { card, fri } = scenario();
    // A metre out along the eye ray towards Friday: not touching it, but over it as seen.
    const eye = new Vector3(0, 1.2, 0);
    dragTo(card, eye.clone().add(worldOf(fri).sub(eye).normalize()));
    expect(moves[0]?.to).toEqual({ surfaceId: 'week', key: 'fri' });
  });
});

describe('Pieces, slots and sockets (fitting things into each other)', () => {
  it('can be held with both hands within reach, never scaled, while a card keeps the one-hand grab its other hand turns over', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['ball', 'note'] },
      { id: 'ball', component: 'Piece', variant: 'ball', color: 'amber', label: 'Ball' },
      { id: 'note', component: 'Card', title: 'Call mum' },
    ]));
    const ball = entityFor('ball');
    const card = entityFor('note');
    chooseGrabMode(ball, 0.3);
    chooseGrabMode(card, 0.3);
    expect(ball.hasComponent(TwoHandsGrabbable)).toBe(true);
    expect(ball.getValue(TwoHandsGrabbable, 'scale')).toBe(false);
    expect(ball.hasComponent(DistanceGrabbable)).toBe(false);
    expect(card.hasComponent(OneHandGrabbable)).toBe(true);
    expect(card.hasComponent(TwoHandsGrabbable)).toBe(false);
    // Out of reach again: grabbed from afar, with one handle only.
    chooseGrabMode(ball, 3);
    expect(ball.hasComponent(TwoHandsGrabbable)).toBe(false);
    expect(ball.hasComponent(DistanceGrabbable)).toBe(true);
  });

  const renderers = new Map<string, ReturnType<typeof makeRenderer>>();
  /** A few pieces floating in front of the user, and two sockets and a card on the wall. */
  function scenario() {
    dataModel = { stones: [{ id: 'boiler', label: 'Boiler' }, { id: 'tax', label: 'Tax' }] };
    const camera = new PerspectiveCamera();
    camera.position.set(0, 1.2, 0);
    camera.updateMatrixWorld();
    (world as unknown as { camera: PerspectiveCamera }).camera = camera;
    world.registerSystem(TokenSlotSystem);
    const air = world.createTransformEntity(new ThreeGroup());
    air.object3D!.position.set(0, 1.1, -0.5);
    renderers.set('air', makeRenderer(air));
    renderers.get('air')!.render(surface([
      { id: 'root', component: 'Column', children: ['stones', 'cube'] },
      { id: 'stones', component: 'Row', children: { componentId: 'stone', path: '/stones' } },
      { id: 'stone', component: 'Piece', variant: 'ball', color: 'amber', label: { path: 'label' },
        action: { event: { name: 'worryRested', context: { worry: { path: 'id' } } } } },
      { id: 'cube', component: 'Piece', variant: 'block', color: 'blue' },
    ]));
    const wall = world.createTransformEntity(new ThreeGroup());
    wall.object3D!.position.set(0, 1.2, -2);
    renderers.set('wall', makeRenderer(wall));
    renderers.get('wall')!.render(surface([
      { id: 'root', component: 'Row', children: ['hole', 'rest', 'tray'] },
      { id: 'hole', component: 'Socket', variant: 'ball', color: 'grey' },
      { id: 'rest', component: 'Slot', label: 'Rest', variant: 'bucket', color: 'grey', capacity: 6 },
      { id: 'tray', component: 'Slot', label: 'Someday', color: 'white', holds: ['card_*'] },
    ]));
    // The host's answer, as the real one gives it: does the place take the thing?
    moveAnswer = (key, to) => {
      const thing = renderers.get(key.startsWith('stone') || key === 'cube' ? 'air' : 'wall')!.instance(key);
      const place = renderers.get('wall')!.instance(to.key);
      if (!thing || !place || !place.takes({ type: thing.type, props: thing.props, componentId: thing.componentId, ...(thing.path ? { path: thing.path } : {}), scope: 'local', surfaceId: 'cards', catalogId: '' })) return 'not-accepted';
      return { from: { surfaceId: 'cards', parent: 'stones' }, to: { surfaceId: 'cards', parent: to.key, index: 0 } };
    };
    const pieces = created.filter((e) => e.getValue(FreesailToken, 'type') === 'Piece');
    return { boiler: pieces[0]!, cube: pieces[2]!, hole: entityFor('hole'), tray: entityFor('tray') };
  }

  function dragTo(token: Entity, at: Vector3) {
    token.addComponent(Grabbed);
    const obj = token.object3D!;
    obj.parent!.updateWorldMatrix(true, false);
    obj.position.copy(obj.parent!.worldToLocal(at.clone().add(new Vector3(0, 0, 0.03))));
    obj.updateWorldMatrix(true, false);
    token.removeComponent(Grabbed);
  }
  const at = (e: Entity) => { e.object3D!.updateWorldMatrix(true, false); return e.object3D!.getWorldPosition(new Vector3()); };

  it('a piece is a solid 3D shape that knows its variant; a socket takes only that variant', () => {
    const { boiler, hole } = scenario();
    let meshes = 0;
    boiler.object3D!.traverse((o) => { if (o instanceof Mesh) meshes++; });
    expect(meshes).toBeGreaterThan(0);
    expect(boiler.getValue(FreesailToken, 'kind')).toBe('ball');
    expect(hole.getValue(FreesailSlot, 'accepts')).toBe('Piece');
  });

  it('the right piece asks to move into its socket, and the agent gets its action with the move', () => {
    const { boiler, hole } = scenario();
    dragTo(boiler, at(hole));
    expect(moves).toEqual([{ key: 'stone#boiler', to: { surfaceId: 'cards', key: 'hole' } }]);
    expect(actions[0]).toMatchObject({ name: 'worryRested', source: 'stone', context: { worry: 'boiler', move: { to: { parent: 'hole' } } } });
  });

  it('a piece of the wrong variant, or one a tray\'s holds leaves out, does not go in', () => {
    const { cube, hole, boiler, tray } = scenario();
    dragTo(cube, at(hole));
    dragTo(boiler, at(tray));
    expect(moves).toEqual([]);
    expect(actions).toEqual([]);
  });

  it('held above a table, a piece goes where the user sees it (its hole), not straight down (a row nearer them)', () => {
    const camera = new PerspectiveCamera();
    camera.position.set(0, 1.2, 0);
    camera.updateMatrixWorld();
    (world as unknown as { camera: PerspectiveCamera }).camera = camera;
    world.registerSystem(TokenSlotSystem);
    const air = world.createTransformEntity(new ThreeGroup());
    air.object3D!.position.set(0.4, 1.1, -0.3);
    makeRenderer(air).render(surface([{ id: 'root', component: 'Row', children: ['coin'] }, { id: 'coin', component: 'Piece', variant: 'coin' }]));
    // The playground lying flat on a table: up the surface is away from the user.
    const table = world.createTransformEntity(new ThreeGroup());
    table.object3D!.position.set(0, 0.75, -0.6);
    table.object3D!.rotation.x = -Math.PI / 2;
    makeRenderer(table).render(surface([
      { id: 'root', component: 'Column', children: ['sockets', 'controls'] },
      { id: 'sockets', component: 'Row', children: ['coin_hole'] },
      { id: 'coin_hole', component: 'Socket', variant: 'coin', children: [] },
      { id: 'controls', component: 'Row', children: ['note'] },
      { id: 'note', component: 'Text', text: 'Ring the bell, pull the lever' },
    ]));
    const hole = at(entityFor('coin_hole'));
    const eye = new Vector3(0, 1.2, 0);
    // Two thirds of the way from the eye to the hole: about 15 cm above the table, lined up by eye.
    dragTo(entityFor('coin'), eye.clone().lerp(hole, 0.67).sub(new Vector3(0, 0, 0.03)));
    expect(moves[0]?.to).toEqual({ surfaceId: 'cards', key: 'coin_hole' });
  });

  it('let go at the second of two sockets in a row, a piece goes into that one, not the first', () => {
    const camera = new PerspectiveCamera();
    camera.position.set(0, 1.2, 0);
    camera.updateMatrixWorld();
    (world as unknown as { camera: PerspectiveCamera }).camera = camera;
    world.registerSystem(TokenSlotSystem);
    const air = world.createTransformEntity(new ThreeGroup());
    air.object3D!.position.set(0.5, 1.1, -0.4);
    makeRenderer(air).render(surface([{ id: 'root', component: 'Row', children: ['coin'] }, { id: 'coin', component: 'Piece', variant: 'coin' }]));
    const board = world.createTransformEntity(new ThreeGroup());
    board.object3D!.position.set(0, 1.1, -0.6);
    makeRenderer(board).render(surface([
      { id: 'root', component: 'Row', children: ['first', 'second'] },
      { id: 'first', component: 'Socket', variant: 'coin', children: [] },
      { id: 'second', component: 'Socket', variant: 'coin', children: [] },
    ]));
    // In the gap between them, nearer the second: within both drop margins (they overlap there).
    const apart = at(entityFor('second')).x - at(entityFor('first')).x;
    expect(apart).toBeLessThan(0.12);
    dragTo(entityFor('coin'), at(entityFor('second')).add(new Vector3(-0.045, 0, 0.02)));
    expect(moves[0]?.to).toEqual({ surfaceId: 'cards', key: 'second' });
  });

  it('gives every piece (all smaller than 5 degrees) an invisible hit area that size', () => {
    makeRenderer(world.createTransformEntity(new ThreeGroup())).render(surface([
      { id: 'root', component: 'Row', children: ['marble', 'ball'] },
      { id: 'marble', component: 'Piece', variant: 'marble' },
      { id: 'ball', component: 'Piece', variant: 'ball' },
    ]));
    const hitOf = (id: string) => entityFor(id).object3D!.getObjectByName('hit-area') as Mesh | undefined;
    const marbleHit = hitOf('marble');
    expect(marbleHit).toBeDefined();
    marbleHit!.geometry.computeBoundingSphere();
    expect(marbleHit!.geometry.boundingSphere!.radius * 2).toBeCloseTo(0.087, 3);
    expect((marbleHit!.material as MeshBasicMaterial).visible).toBe(false);
    hitOf('ball')!.geometry.computeBoundingSphere();
    expect(hitOf('ball')!.geometry.boundingSphere!.radius * 2).toBeCloseTo(0.087, 3);
  });

  it('tells the host what it takes: a bottle only marbles and capsules, a socket its variant, holds narrows both', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['blue', 'tray', 'peg_hole'] },
      { id: 'blue', component: 'Slot', variant: 'bottle', color: 'blue', holds: ['marble_blue'] },
      { id: 'tray', component: 'Slot' },
      { id: 'peg_hole', component: 'Socket', variant: 'peg' },
    ]));
    const takes = (key: string, type: string, componentId: string, variant?: string) =>
      renderer.instance(key)!.takes({ type, props: variant ? { variant } : {}, componentId, scope: 'local', surfaceId: 'cards', catalogId: '' });
    expect(takes('blue', 'Piece', 'marble_blue', 'marble')).toBe(true);
    expect(takes('blue', 'Piece', 'marble_red', 'marble')).toBe(false);
    expect(takes('blue', 'Piece', 'marble_blue', 'ball')).toBe(false); // a ball won't pass the neck
    expect(takes('tray', 'Card', 'mum')).toBe(true);
    expect(takes('tray', 'Piece', 'cube', 'block')).toBe(true);
    expect(takes('peg_hole', 'Piece', 'peg', 'peg')).toBe(true);
    expect(takes('peg_hole', 'Piece', 'cube', 'block')).toBe(false);
    expect(takes('root', 'Card', 'mum')).toBe(false); // a layout only lays things out
  });

  it('counts a socket\'s and a slot\'s label in its size, so what is beside or under it stays clear of the label', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Column', children: ['samples', 'tubes'] },
      { id: 'samples', component: 'Slot', label: 'Samples', children: [] },
      { id: 'tubes', component: 'Row', children: ['t1', 't2', 'bare'] },
      { id: 't1', component: 'Socket', variant: 'capsule', color: 'grey', label: 'Analyser 1' },
      { id: 't2', component: 'Socket', variant: 'capsule', color: 'grey', label: 'Analyser 2' },
      { id: 'bare', component: 'Socket', variant: 'capsule', color: 'grey' },
    ]));
    const node = (k: string) => (renderer as unknown as { getNode(k: string): { size: { width: number; height: number } } }).getNode(k);
    const labelled = node('t1').size;
    const bare = node('bare').size;
    // Its name plate is as wide as its words: no wider than the socket here.
    expect(labelled.width).toBeGreaterThanOrEqual(bare.width);
    expect(labelled.height).toBeGreaterThan(bare.height);
    // Side by side, the two labels don't meet.
    const x = (k: string) => entityFor(k).object3D!.position.x;
    expect(x('t2') - x('t1')).toBeGreaterThanOrEqual(labelled.width - 1e-9);
    // The slot's label is above the row of sockets, not over it.
    const samples = node('samples').size;
    const y = (k: string) => entityFor(k).object3D!.position.y;
    expect(y('samples') - samples.height / 2).toBeGreaterThanOrEqual(y('tubes') + node('tubes').size.height / 2 - 1e-9);
    expect(samples.height).toBeGreaterThan(0.16);
  });

  it('a socket holds one piece, put away (no label); a bucket holds several, and knows how much room is left', () => {
    dataModel = { rest: [{ id: 'boiler', label: 'Boiler' }] };
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['bucket', 'hole'] },
      { id: 'bucket', component: 'Slot', variant: 'bucket', color: 'grey', label: 'Rest', capacity: 2, children: { componentId: 'stone', path: '/rest' } },
      { id: 'hole', component: 'Socket', variant: 'ball', color: 'grey', children: [] },
      { id: 'stone', component: 'Piece', variant: 'ball', label: { path: 'label' } },
    ]));
    expect(entityFor('stone#boiler').object3D!.parent).toBe(entityFor('bucket').object3D);
    const node = (k: string) => (renderer as unknown as { getNode(k: string): { room(): number; size: { height: number } } }).getNode(k);
    expect(node('bucket').room()).toBe(1);
    expect(node('hole').room()).toBe(1);
    expect(node('stone#boiler').size.height).toBeLessThan(0.08); // just the piece: its label is put away
  });
});

describe('PushButton (a physical push button)', () => {
  beforeEach(() => {
    for (const c of [PokeInteractable, Pressed, FreesailPressable]) world.registerComponent(c);
    world.registerSystem(PressSystem);
  });

  const render = (label: string) => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const tree = (text: string): A2UIComponent[] => [
      { id: 'root', component: 'PushButton', label: text, variant: 'positive', action: { event: { name: 'setSail', context: { evening: 'done' } } } },
    ];
    renderer.render(surface(tree(label)));
    const legend = () => (renderer as unknown as { getNode(k: string): { legendKey: string } }).getNode('root').legendKey;
    return { button: entityFor('root'), legend, relabel: (text: string) => renderer.render(surface(tree(text))) };
  };

  it('is a 3D button (a base and a cap), poked near or pinched far, its label printed on its cap', () => {
    const { button, legend, relabel } = render('Set sail');
    let meshes = 0;
    button.object3D!.traverse((o) => { if (o instanceof Mesh) meshes++; });
    expect(meshes).toBeGreaterThanOrEqual(2);
    expect(button.hasComponent(PokeInteractable)).toBe(true);
    expect(button.hasComponent(RayInteractable)).toBe(true);
    // On the cap, not as a caption below.
    expect(legend()).toMatch(/^Set sail\|/);
    expect(textsUnder(button).map((t) => t.properties.peek().text)).not.toContain('Set sail');
    relabel('Start the timer');
    expect(legend()).toMatch(/^Start the timer\|/);
  });

  it('goes down while pressed and sends its action once, as it comes back up', () => {
    const { button } = render('Set sail');
    button.addComponent(Pressed);
    world.update(1 / 60, 0);
    expect(actions).toEqual([]);
    for (let i = 0; i < 10; i++) world.update(1 / 60, 0);
    button.removeComponent(Pressed);
    world.update(1 / 60, 0);
    expect(actions).toEqual([{ name: 'setSail', source: 'root', context: { evening: 'done' } }]);
  });

  it('runs a function on the headset when its action is one: hiding and showing another component', () => {
    dataModel = {};
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const tree = (call: 'hide' | 'show'): A2UIComponent[] => [
      { id: 'root', component: 'Column', children: ['note', 'toggle'] },
      { id: 'note', component: 'Text', text: 'Return date' },
      { id: 'toggle', component: 'PushButton', label: call, action: { functionCall: { call, args: { componentId: 'note' } } } },
    ];
    const press = () => {
      const button = entityFor('toggle');
      button.addComponent(Pressed);
      for (let i = 0; i < 10; i++) world.update(1 / 60, 0);
      button.removeComponent(Pressed);
      world.update(1 / 60, 0);
    };
    const noteShown = () => created.some((e) => e.getValue(FreesailId, 'key') === 'note' && e.object3D?.parent);
    renderer.render(surface(tree('hide')));
    expect(noteShown()).toBe(true);
    press();
    renderer.render(surface(tree('show')));
    expect(noteShown()).toBe(false);
    // The agent hears that it changed (the standard catalog's show/hide do the same), not a press.
    expect(actions).toEqual([{ name: 'component_visibility_changed', source: 'toggle', context: { componentId: 'note', visible: false } }]);
    press();
    renderer.render(surface(tree('show')));
    expect(noteShown()).toBe(true);
  });
});

describe('Dial (a knob for an amount)', () => {
  beforeEach(() => {
    for (const c of [PokeInteractable, Pressed, FreesailPressable]) world.registerComponent(c);
    world.registerSystem(PressSystem);
    (world as unknown as { camera: PerspectiveCamera }).camera = new PerspectiveCamera();
    world.registerSystem(TickerSystem);
  });

  const render = (hours: number) => {
    dataModel = { tomorrow: { hours } };
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const tree: A2UIComponent[] = [
      { id: 'root', component: 'Dial', label: 'Hours free', value: { path: '/tomorrow/hours' }, min: 0, max: 8, step: 0.5, action: { event: { name: 'hoursSet', context: { day: 'tue' } } } },
    ];
    renderer.render(surface(tree));
    const dial = entityFor('root');
    const named = (name: string) => dial.object3D!.getObjectByName(name)!;
    const frames = (n: number) => { for (let i = 0; i < n; i++) world.update(1 / 60, 0); };
    /** Where the pointer is: radians clockwise from up. */
    const pointing = () => -named('dial:knob').rotation.z;
    /** A point on the face, `angle` radians clockwise from up, `r` metres out. */
    const handAt = (angle: number, r = 0.03) => {
      const face = named('dial:face');
      face.updateWorldMatrix(true, false);
      return face.localToWorld(new Vector3(r * Math.sin(angle), r * Math.cos(angle), 0.01));
    };
    const pointer = (type: string, point: Vector3) =>
      dial.object3D!.dispatchEvent({ type, point, pointerId: 1, object: dial.object3D } as never);
    const texts = () => textsUnder(dial).map((t) => t.properties.peek().text);
    return { renderer, tree, dial, frames, pointing, handAt, pointer, texts };
  };

  it('is a 3D knob, grabbed near and pinched far, captioned by the agent and showing its value', () => {
    const { dial, frames, pointing, texts } = render(4);
    let meshes = 0;
    dial.object3D!.traverse((o) => { if (o instanceof Mesh) meshes++; });
    expect(meshes).toBeGreaterThanOrEqual(3 + 17); // plate, knob, pointer and a tick per half hour
    expect(dial.hasComponent(PokeInteractable)).toBe(true);
    expect(dial.hasComponent(RayInteractable)).toBe(true);
    expect(texts()).toEqual(expect.arrayContaining(['Hours free', '4.0']));
    frames(5);
    expect(pointing()).toBeCloseTo(0, 2); // halfway: straight up
  });

  it('turns with the hand around it, writing the value as it clicks, and sends the action once on release', () => {
    const { dial, frames, pointing, handAt, pointer, texts } = render(4);
    dial.addComponent(Pressed);
    frames(1);
    pointer('pointerdown', handAt(0.2));
    pointer('pointermove', handAt(0.2 + (3 * 1.5 * Math.PI) / 16)); // three half-hour clicks round
    frames(60);
    expect(dataModel).toEqual({ tomorrow: { hours: 5.5 } });
    expect(texts()).toContain('5.5');
    expect(actions).toEqual([]); // nothing until it is let go
    expect(pointing()).toBeGreaterThan(0.5);
    dial.removeComponent(Pressed);
    pointer('pointerup', handAt(0.2 + (3 * 1.5 * Math.PI) / 16));
    frames(1);
    expect(actions).toEqual([{ name: 'hoursSet', source: 'root', context: { day: 'tue', value: 5.5 } }]);
  });

  it('keeps the value it had as the finger left: a turn in the moment of letting go is undone', () => {
    const { dial, frames, handAt, pointer, texts } = render(4);
    dial.addComponent(Pressed);
    frames(1);
    pointer('pointerdown', handAt(0.2));
    pointer('pointermove', handAt(0.2 + (2 * 1.5 * Math.PI) / 16)); // two clicks, held there
    frames(30);
    pointer('pointermove', handAt(0.2 + (4 * 1.5 * Math.PI) / 16)); // the finger sliding off as it lifts
    dial.removeComponent(Pressed);
    frames(1);
    expect(dataModel).toEqual({ tomorrow: { hours: 5 } });
    expect(texts()).toContain('5.0');
    expect(actions).toEqual([{ name: 'hoursSet', source: 'root', context: { day: 'tue', value: 5 } }]);
  });

  it('sends nothing for a poke that does not turn it, or a turn brought back to where it was', () => {
    const { dial, frames, handAt, pointer } = render(4);
    dial.addComponent(Pressed);
    frames(1);
    dial.removeComponent(Pressed);
    frames(1);
    dial.addComponent(Pressed);
    frames(1);
    pointer('pointerdown', handAt(0));
    pointer('pointermove', handAt(0.8));
    pointer('pointermove', handAt(0));
    dial.removeComponent(Pressed);
    frames(1);
    expect(actions).toEqual([]);
    expect(dataModel).toEqual({ tomorrow: { hours: 4 } });
  });

  it('turns visibly when the agent sets value, and is not reported back', () => {
    const { renderer, tree, frames, pointing } = render(0);
    frames(60);
    expect(pointing()).toBeLessThan(-2);
    dataModel = { tomorrow: { hours: 8 } };
    renderer.render(surface(tree));
    frames(2);
    expect(pointing()).toBeGreaterThan(-2);
    expect(pointing()).toBeLessThan(2);
    frames(60);
    expect(pointing()).toBeGreaterThan(2);
    expect(actions).toEqual([]);
  });
});

describe('panel controls (Button, Toggle, Slider) and room controls (PushButton, Switch, Dial) are separate components', () => {
  beforeEach(() => {
    for (const c of [PokeInteractable, Pressed, FreesailPressable]) world.registerComponent(c);
    world.registerSystem(PressSystem);
    (world as unknown as { camera: PerspectiveCamera }).camera = new PerspectiveCamera();
    world.registerSystem(TickerSystem);
  });

  const frames = (n: number) => { for (let i = 0; i < n; i++) world.update(1 / 60, 0); };
  const has = (e: Entity, type: abstract new (...args: never[]) => unknown) => {
    let found = false;
    e.object3D!.traverse((o) => { if (o instanceof type) found = true; });
    return found;
  };
  const onCard = () => {
    dataModel = { task: { done: false, effort: 2 } };
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['task', 'bell', 'go'] },
      { id: 'task', component: 'Card', title: 'Fix the bike', children: ['col'] },
      { id: 'col', component: 'Column', children: ['done', 'effort', 'start', 'knob'] },
      { id: 'done', component: 'Toggle', label: 'Done', value: { path: '/task/done' }, action: { event: { name: 'doneSet' } } },
      { id: 'effort', component: 'Slider', label: 'Hours', value: { path: '/task/effort' }, min: 0, max: 4, step: 0.5, action: { event: { name: 'effortSet' } } },
      { id: 'start', component: 'Button', label: 'Start', action: { event: { name: 'started' } } },
      { id: 'knob', component: 'Dial', label: 'Volume', min: 0, max: 10 },
      { id: 'bell', component: 'PushButton', label: 'Ring', action: { event: { name: 'rung' } } },
      { id: 'go', component: 'Button', label: 'Go', action: { event: { name: 'went' } } },
    ]));
    return renderer;
  };

  it('draws each as it is named, wherever it sits: the headset never swaps a form', () => {
    onCard();
    expect(has(entityFor('done'), HorizonToggle)).toBe(true);
    expect(entityFor('done').object3D!.getObjectByName('toggle:handle')).toBeUndefined();
    expect(has(entityFor('effort'), HorizonSlider)).toBe(true);
    expect(entityFor('effort').object3D!.getObjectByName('dial:knob')).toBeUndefined();
    expect(has(entityFor('start'), HorizonButton)).toBe(true);
    // A Dial on a card is still a knob; a Button in the room is still Horizon's button.
    expect(entityFor('knob').object3D!.getObjectByName('dial:knob')).toBeDefined();
    expect(has(entityFor('knob'), HorizonSlider)).toBe(false);
    expect(has(entityFor('go'), HorizonButton)).toBe(true);
    expect(has(entityFor('bell'), HorizonButton)).toBe(false);
  });

  it('makes a control panel: a Card holding a grid of push buttons, each pressed without picking up the Card', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Card', title: 'Lights', children: ['grid'] },
      { id: 'grid', component: 'FluidGrid', children: ['b1', 'b2', 'b3', 'b4'] },
      ...['b1', 'b2', 'b3', 'b4'].map((id) => ({ id, component: 'PushButton', label: id, action: { event: { name: 'pressed', context: { id } } } })),
    ]));
    // Laid out in the card, each in its own place.
    const at = (e: Entity) => { e.object3D!.updateWorldMatrix(true, false); return e.object3D!.getWorldPosition(new Vector3()); };
    const places = ['b1', 'b2', 'b3', 'b4'].map((id) => at(entityFor(id)));
    for (let i = 0; i < places.length; i++) {
      for (let j = i + 1; j < places.length; j++) expect(places[i]!.distanceTo(places[j]!)).toBeGreaterThan(0.05);
    }
    // A pinch on a button stops there: it never bubbles up to the Card, whose grab would start.
    let stopped = false;
    entityFor('b3').object3D!.dispatchEvent({ type: 'pointerdown', pointerId: 1, object: entityFor('b3').object3D, point: places[2], stopPropagation: () => { stopped = true; } } as never);
    expect(stopped).toBe(true);
    const b3 = entityFor('b3');
    b3.addComponent(Pressed);
    frames(10);
    b3.removeComponent(Pressed);
    frames(1);
    expect(actions).toEqual([{ name: 'pressed', source: 'b3', context: { id: 'b3' } }]);
  });

  it('flips the switch on a tap, writing value and sending the action once', () => {
    onCard();
    const done = entityFor('done');
    done.addComponent(Pressed);
    frames(1);
    done.removeComponent(Pressed);
    frames(1);
    expect(dataModel).toMatchObject({ task: { done: true } });
    expect(actions).toEqual([{ name: 'doneSet', source: 'done', context: { value: true } }]);
  });

  it('moves the slider with Horizon\'s own drag, and keeps the value it had as the hand let go', () => {
    onCard();
    const effort = entityFor('effort');
    // Horizon's slider: it reports where the hand is on its track, and keeps its pointer events to itself.
    let slider: { properties: { peek(): { onValueChange?: (v: number) => void } }; dispatchEvent(e: unknown): void } | undefined;
    effort.object3D!.traverse((o) => {
      const props = (o as unknown as { properties?: { peek?: () => Record<string, unknown> } }).properties?.peek?.();
      if (!slider && props && typeof props['onValueChange'] === 'function') slider = o as never;
    });
    expect(slider).toBeDefined();
    const handAt = (v: number) => slider!.properties.peek().onValueChange!(v);
    frames(1);
    handAt(3.1); // snapped to a step
    frames(30);
    handAt(4); // sliding off as the hand lets go
    slider!.dispatchEvent({ type: 'pointerup', pointerId: 1 });
    frames(1);
    expect(dataModel).toMatchObject({ task: { effort: 3 } });
    expect(actions).toEqual([{ name: 'effortSet', source: 'effort', context: { value: 3 } }]);
  });
});

describe('Switch (a lever)', () => {
  beforeEach(() => {
    for (const c of [PokeInteractable, Pressed, FreesailPressable]) world.registerComponent(c);
    world.registerSystem(PressSystem);
    (world as unknown as { camera: PerspectiveCamera }).camera = new PerspectiveCamera();
    world.registerSystem(TickerSystem);
  });

  const render = (on: boolean) => {
    dataModel = { nudge: { on } };
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const tree: A2UIComponent[] = [
      { id: 'root', component: 'Switch', label: 'Morning nudge', value: { path: '/nudge/on' }, action: { event: { name: 'nudgeSet', context: { at: '07:30' } } } },
    ];
    renderer.render(surface(tree));
    const lever = entityFor('root');
    const named = (name: string) => lever.object3D!.getObjectByName(name)!;
    const frames = (n: number) => { for (let i = 0; i < n; i++) world.update(1 / 60, 0); };
    /** Where the handle's tip leans: positive up (off), negative down (on). */
    const lean = () => -named('toggle:handle').rotation.x;
    /** A point on the hand, `angle` radians around the hinge. */
    const handAt = (angle: number, r = 0.07) => {
      const hinge = named('toggle:hinge');
      hinge.updateWorldMatrix(true, false);
      return hinge.localToWorld(new Vector3(0, r * Math.sin(angle), r * Math.cos(angle)));
    };
    const pointer = (type: string, point: Vector3, pointerType?: string) =>
      lever.object3D!.dispatchEvent({ type, point, pointerId: 1, object: lever.object3D, ...(pointerType ? { pointerType } : {}) } as never);
    return { renderer, tree, lever, frames, lean, handAt, pointer };
  };

  it('is a 3D lever, poked or grabbed near and pinched far, captioned by the agent, resting up when off', () => {
    const { lever, frames, lean } = render(false);
    let meshes = 0;
    lever.object3D!.traverse((o) => { if (o instanceof Mesh) meshes++; });
    expect(meshes).toBeGreaterThanOrEqual(3);
    expect(lever.hasComponent(PokeInteractable)).toBe(true);
    expect(lever.hasComponent(RayInteractable)).toBe(true);
    expect(textsUnder(lever).map((t) => t.properties.peek().text)).toContain('Morning nudge');
    frames(5);
    expect(lean()).toBeGreaterThan(0.5);
  });

  it('flips on a tap, writing value and sending the action once with value added', () => {
    const { lever, frames, lean } = render(false);
    lever.addComponent(Pressed);
    frames(1);
    lever.removeComponent(Pressed);
    frames(1);
    expect(dataModel).toEqual({ nudge: { on: true } });
    expect(actions).toEqual([{ name: 'nudgeSet', source: 'root', context: { at: '07:30', value: true } }]);
    frames(60);
    expect(lean()).toBeLessThan(-0.5);
  });

  it('follows the hand when pulled, clicks over past halfway, and falls back short of it', () => {
    const { lever, frames, lean, handAt, pointer } = render(false);
    lever.addComponent(Pressed);
    frames(1);
    pointer('pointerdown', handAt(0.6));
    pointer('pointermove', handAt(0.3));
    frames(1);
    expect(lean()).toBeCloseTo(0.61 - 0.3, 1); // turned with the hand
    pointer('pointermove', handAt(0.5));
    lever.removeComponent(Pressed);
    pointer('pointerup', handAt(0.5));
    frames(1);
    expect(actions).toEqual([]); // short of halfway: it falls back, nothing sent
    frames(60);
    expect(lean()).toBeGreaterThan(0.5);

    lever.addComponent(Pressed);
    frames(1);
    pointer('pointerdown', handAt(0.6));
    pointer('pointermove', handAt(-0.4));
    frames(30);
    lever.removeComponent(Pressed);
    pointer('pointerup', handAt(-0.4));
    frames(1);
    expect(actions.map((a) => a.context['value'])).toEqual([true]);
  });

  it('within reach, a hand brushing it or passing by does not flip it; a pinch tap from afar does', () => {
    const { lever, frames, handAt, pointer } = render(false);
    // A fingertip touches the knob in passing and moves on.
    pointer('pointerdown', handAt(0.6), 'touch');
    lever.addComponent(Pressed);
    frames(1);
    pointer('pointermove', handAt(0.58), 'touch');
    frames(3);
    lever.removeComponent(Pressed);
    pointer('pointerup', handAt(0.58), 'touch');
    frames(1);
    expect(actions).toEqual([]);
    expect(dataModel).toEqual({ nudge: { on: false } });
    // A pinch from afar that hardly moves it is a tap: it flips.
    pointer('pointerdown', handAt(0.6), 'ray');
    lever.addComponent(Pressed);
    frames(3);
    lever.removeComponent(Pressed);
    pointer('pointerup', handAt(0.6), 'ray');
    frames(1);
    expect(actions.map((a) => a.context['value'])).toEqual([true]);
  });

  it('what the hand does as it lets go doesn\'t count: swept past halfway at the last moment, it falls back', () => {
    const { lever, frames, handAt, pointer } = render(false);
    lever.addComponent(Pressed);
    frames(1);
    pointer('pointerdown', handAt(0.6), 'grab');
    pointer('pointermove', handAt(0.3), 'grab');
    frames(30);
    // The hand drops away as it opens.
    pointer('pointermove', handAt(-0.4), 'grab');
    frames(2);
    lever.removeComponent(Pressed);
    pointer('pointerup', handAt(-0.4), 'grab');
    frames(1);
    expect(actions).toEqual([]);
  });

  it('moves visibly when the agent sets value', () => {
    const { renderer, tree, frames, lean } = render(false);
    frames(5);
    dataModel = { nudge: { on: true } };
    renderer.render(surface(tree));
    frames(2);
    const midway = lean();
    expect(midway).toBeLessThan(0.6);
    expect(midway).toBeGreaterThan(-0.6);
    frames(60);
    expect(lean()).toBeLessThan(-0.5);
    expect(actions).toEqual([]); // the agent's own change is not reported back
  });
});

describe('ProgressBar (a number against its limit)', () => {
  const barOf = (e: Entity) => {
    let bar: HorizonProgressBar | undefined;
    e.object3D!.traverse((o) => { if (o instanceof HorizonProgressBar) bar = o; });
    return bar!;
  };
  const render = (value: number, max: number) => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([{ id: 'root', component: 'ProgressBar', label: 'Saturday, hours', value, max }]));
    return renderer;
  };

  it("is Meta Horizon's progress bar, filled by value against max, with its caption and '3 of 6'", () => {
    render(3, 6);
    const bar = barOf(entityFor('root'));
    expect(bar).toBeDefined();
    expect(bar.properties.peek().value).toBe(50);
    const texts = textsUnder(entityFor('root')).map((t) => t.properties.peek().text);
    expect(texts).toContain('Saturday, hours');
    expect(texts).toContain('3 of 6');
    expect(entityFor('root').hasComponent(RayInteractable)).toBe(false);
  });

  it('is full and turns the warning colour over its limit, and back when it is not', () => {
    const renderer = render(7.5, 6);
    const bar = barOf(entityFor('root'));
    expect(bar.properties.peek().value).toBe(100);
    expect(bar.fill.properties.peek().backgroundColor).toBe('#d9480f');
    renderer.render(surface([{ id: 'root', component: 'ProgressBar', label: 'Saturday, hours', value: 4, max: 6 }]));
    expect(bar.fill.properties.peek().backgroundColor).not.toBe('#d9480f');
    expect(textsUnder(entityFor('root')).map((t) => t.properties.peek().text)).toContain('4 of 6');
  });
});

describe('a surface with nothing drawn', () => {
  // Horizon Kit draws panels and text on the first frame in a browser, which tests have
  // not; a Piece is plain three.js, drawn as soon as it is mounted.
  it('an empty transparent Slot draws nothing (its grab bar is hidden); with a piece in it, it does', () => {
    dataModel = { things: [] };
    const root = world.createTransformEntity(new ThreeGroup());
    const renderer = makeRenderer(root);
    const tree: A2UIComponent[] = [
      { id: 'root', component: 'Slot', children: { componentId: 'thing', path: '/things' } },
      { id: 'thing', component: 'Piece', variant: 'ball' },
    ];
    renderer.render(surface(tree));
    expect(drawsSomething(root.object3D!)).toBe(false);
    dataModel = { things: [{ id: 'a' }] };
    renderer.render(surface(tree));
    expect(drawsSomething(root.object3D!)).toBe(true);
  });
});

describe('sizes, and containers drawn as they are', () => {
  /** The size of a mesh's geometry (its bounding box), metres. */
  const extent = (mesh: Mesh) => {
    mesh.geometry.computeBoundingBox();
    const b = mesh.geometry.boundingBox!;
    return Math.max(b.max.x - b.min.x, b.max.y - b.min.y);
  };
  /** The visible meshes drawn directly in an entity's object (not its children's). */
  const ownMeshes = (key: string) => entityFor(key).object3D!.children.filter((c): c is Mesh => (c as Mesh).isMesh && c.name !== 'hit-area');

  it('a piece is drawn at its size step, and its token says how big it is', () => {
    makeRenderer(world.createTransformEntity(new ThreeGroup())).render(surface([
      { id: 'root', component: 'Row', children: ['small', 'big'] },
      { id: 'small', component: 'Piece', variant: 'ball', size: 'xs' },
      { id: 'big', component: 'Piece', variant: 'ball', size: 'xl' },
    ]));
    const body = (key: string) => entityFor(key).object3D!.children[0]!.children.find((c) => (c as Mesh).isMesh && c.name !== 'hit-area') as Mesh;
    expect(extent(body('small'))).toBeCloseTo(0.07 * 0.6, 3);
    expect(extent(body('big'))).toBeCloseTo(0.07 * 1.6, 3);
    expect(entityFor('big').getValue(FreesailToken, 'size')).toBeCloseTo(0.112, 3);
  });

  it('a bottle takes marbles of its size, not bigger ones; a bucket of the same size takes any piece', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['bottle', 'bucket'] },
      { id: 'bottle', component: 'Slot', variant: 'bottle', color: 'blue' },
      { id: 'bucket', component: 'Slot', variant: 'bucket', color: 'red', size: 's' },
    ]));
    const takes = (key: string, variant: string, size?: string) =>
      renderer.instance(key)!.takes({ type: 'Piece', props: { variant, ...(size ? { size } : {}) }, componentId: 'p', scope: 'local', surfaceId: 'cards', catalogId: '' });
    expect(takes('bottle', 'marble')).toBe(true);
    expect(takes('bottle', 'marble', 'l')).toBe(false);
    expect(takes('bucket', 'ball', 's')).toBe(true);
    expect(takes('bucket', 'ball', 'l')).toBe(true);
    expect(takes('bucket', 'ball', 'xl')).toBe(false);
  });

  it("a Slot saved as a 'pot' (the bucket's old name) is a bucket", () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['old'] },
      { id: 'old', component: 'Slot', variant: 'pot', color: 'red' },
    ]));
    // A tray would take a card; a bucket takes only pieces.
    const takes = (type: string) => renderer.instance('old')!.takes({ type, props: { variant: 'ball' }, componentId: 'p', scope: 'local', surfaceId: 'cards', catalogId: '' });
    expect(takes('Piece')).toBe(true);
    expect(takes('Card')).toBe(false);
  });

  it('bottles changed into buckets are drawn as buckets (13 Nov: they stayed bottles), and a transparent slot given a colour is drawn', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const draw = (variant: string, color: string) => renderer.render(surface([
      { id: 'root', component: 'Row', children: ['jar'] },
      { id: 'jar', component: 'Slot', variant, color },
    ]));
    draw('bottle', 'transparent');
    expect(ownMeshes('jar')).toHaveLength(0);
    draw('bottle', 'blue');
    const bottle = ownMeshes('jar');
    expect(bottle).toHaveLength(1);
    const bottleWidth = extent(bottle[0]!);
    draw('bucket', 'blue');
    const bucket = ownMeshes('jar');
    expect(bucket).toHaveLength(1);
    expect(extent(bucket[0]!)).toBeGreaterThan(bottleWidth * 1.5);
    // And what it can be dropped on with follows: a tray takes cards too.
    draw('tray', 'blue');
    expect(entityFor('jar').getValue(FreesailSlot, 'accepts')).toBe('Card,Piece');
  });

  it('a socket is drawn again when its variant, colour or size changes, and takes its variant no bigger than it', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const draw = (variant: string, size: string, color = 'grey') => renderer.render(surface([
      { id: 'root', component: 'Row', children: ['hole'] },
      { id: 'hole', component: 'Socket', variant, color, size },
    ]));
    const width = () => entityFor('hole').getValue(FreesailSlot, 'width') ?? 0;
    draw('marble', 'm');
    const before = width();
    draw('marble', 'xl');
    expect(width()).toBeCloseTo(before * 1.6, 3);
    const takes = (variant: string, size: string) =>
      renderer.instance('hole')!.takes({ type: 'Piece', props: { variant, size }, componentId: 'p', scope: 'local', surfaceId: 'cards', catalogId: '' });
    expect(takes('marble', 'l')).toBe(true);
    draw('ball', 'm');
    expect(takes('marble', 's')).toBe(false);
    expect(takes('ball', 'l')).toBe(false);
    expect(takes('ball', 's')).toBe(true);
  });
});

describe('pictures on pieces', () => {
  it('shows the middle square of a picture, never squashed', () => {
    const wide = cropToSquare(new Texture({ width: 1280, height: 960 } as never));
    expect(wide.repeat.x).toBeCloseTo(0.75, 5);
    expect(wide.offset.x).toBeCloseTo(0.125, 5);
    expect(wide.repeat.y).toBe(1);
    const tall = cropToSquare(new Texture({ width: 960, height: 1280 } as never));
    expect(tall.repeat.y).toBeCloseTo(0.75, 5);
    expect(tall.offset.y).toBeCloseTo(0.125, 5);
  });

  it('a block wears it on every face, a coin on both faces (its rim in its colour); a ball ignores it', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['fox', 'medal', 'ball'] },
      { id: 'fox', component: 'Piece', variant: 'block', size: 'l', image: 'https://example.com/fox.jpg', label: '"Red fox" by Jane Doe, CC BY 4.0, Wikimedia Commons' },
      { id: 'medal', component: 'Piece', variant: 'coin', image: 'https://example.com/medal.jpg' },
      { id: 'ball', component: 'Piece', variant: 'ball', image: 'https://example.com/ball.jpg' },
    ]));
    type PieceLike = { showPicture(t: Texture): void; mesh: Mesh; material: unknown };
    const piece = (k: string) => (renderer as unknown as { getNode(k: string): PieceLike }).getNode(k);
    // Until the picture is in (and in tests, where nothing loads), it is drawn in its colour.
    expect(piece('fox').mesh.material).toBe(piece('fox').material);
    piece('fox').showPicture(new Texture({ width: 640, height: 480 } as never));
    const blockMaterial = piece('fox').mesh.material as MeshStandardMaterial;
    expect(blockMaterial.map).toBeInstanceOf(Texture);
    expect(blockMaterial.map!.repeat.x).toBeCloseTo(0.75, 5);
    piece('medal').showPicture(new Texture({ width: 500, height: 500 } as never));
    const coin = piece('medal').mesh.material as MeshStandardMaterial[];
    expect(coin).toHaveLength(3);
    expect(coin[0]).toBe(piece('medal').material);
    expect(coin[1]!.map).toBeInstanceOf(Texture);
    piece('ball').showPicture(new Texture({ width: 500, height: 500 } as never));
    expect(piece('ball').mesh.material).toBe(piece('ball').material);
  });

  it('the picture goes when the agent takes it away', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const draw = (image?: string) => renderer.render(surface([
      { id: 'root', component: 'Row', children: ['fox'] },
      { id: 'fox', component: 'Piece', variant: 'block', ...(image ? { image } : {}) },
    ]));
    draw('https://example.com/fox.jpg');
    type PieceLike = { showPicture(t: Texture): void; mesh: Mesh; material: unknown };
    const piece = () => (renderer as unknown as { getNode(k: string): PieceLike }).getNode('fox');
    piece().showPicture(new Texture({ width: 500, height: 500 } as never));
    expect(piece().mesh.material).not.toBe(piece().material);
    draw();
    expect(piece().mesh.material).toBe(piece().material);
  });

  it('a panel button shows a small picture before its label, and drops it when it goes', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const draw = (image?: string) => renderer.render(surface([
      { id: 'root', component: 'Row', children: ['go'] },
      { id: 'go', component: 'Button', label: 'Fox', ...(image ? { image } : {}), action: { event: { name: 'chose' } } },
    ] as A2UIComponent[]));
    const button = () => (renderer as unknown as { getNode(k: string): { hasPicture: boolean } }).getNode('go');
    draw('https://example.com/fox.jpg');
    expect(button().hasPicture).toBe(true);
    draw();
    expect(button().hasPicture).toBe(false);
  });

  it('a push button wears its picture on the top of its cap, its rim in its colour', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['bell'] },
      { id: 'bell', component: 'PushButton', label: 'Ring', image: 'https://example.com/bell.jpg', action: { event: { name: 'rang' } } },
    ] as A2UIComponent[]));
    type Push = { showPicture(t: Texture): void; cap: Mesh; capMaterial: unknown };
    const bell = (renderer as unknown as { getNode(k: string): Push }).getNode('bell');
    expect(bell.cap.material).toBe(bell.capMaterial);
    bell.showPicture(new Texture({ width: 400, height: 300 } as never));
    const materials = bell.cap.material as MeshStandardMaterial[];
    expect(materials).toHaveLength(3);
    expect(materials[0]).toBe(bell.capMaterial);
    expect(materials[1]!.map).toBeInstanceOf(Texture);
    expect(materials[2]).toBe(bell.capMaterial);
  });
});

describe('text the panels can draw', () => {
  it('writes out fractions the font has no glyphs for', () => {
    expect(printable('about 1½ hours')).toBe('about 1 1/2 hours');
    expect(printable('¾ cup')).toBe('3/4 cup');
    // No glyph for a middle dot either (it showed as a box): a comma.
    expect(printable('Makes 2 pizzas · about 1 hour 30 minutes')).toBe('Makes 2 pizzas, about 1 hour 30 minutes');
    expect(printable('2⅓ and ⅛')).toBe('2 1/3 and 1/8');
    expect(printable('No fractions here')).toBe('No fractions here');
  });
});

describe('panel controls on their own', () => {
  const backedOf = (k: string) => {
    let panel = false;
    entityFor(k).object3D!.traverse((o) => { if (o.constructor.name === 'Panel') panel = true; });
    return panel;
  };

  it('have a light backing of their own; on a card, the card is their backing', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Column', children: ['t', 'sl', 'pb', 'b', 'card'] },
      { id: 't', component: 'Toggle', label: 'Lamp', value: true },
      { id: 'sl', component: 'Slider', label: 'Volume', min: 0, max: 10, value: 3 },
      { id: 'pb', component: 'ProgressBar', label: 'Done', value: 2, max: 5 },
      { id: 'b', component: 'Button', label: 'Dim', variant: 'secondary' },
      { id: 'card', component: 'Card', title: 'Settings', children: ['t2', 'b2'] },
      { id: 't2', component: 'Toggle', label: 'Fan', value: false },
      { id: 'b2', component: 'Button', label: 'Reset', variant: 'tertiary' },
    ] as A2UIComponent[]));
    for (const k of ['t', 'sl', 'pb', 'b']) expect(backedOf(k), k).toBe(true);
    for (const k of ['t2', 'b2']) expect(backedOf(k), k).toBe(false);
  });
});

describe('what counts as solid', () => {
  it('a tray of cards is not solid (a week surface is sized for its distance); a bucket is', () => {
    const trays = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    trays.render(surface([
      { id: 'root', component: 'Card', title: 'Mon', children: ['slot'] },
      { id: 'slot', component: 'Slot', children: [] },
    ] as A2UIComponent[]));
    expect(trays.holdsSolids()).toBe(false);
    const buckets = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    buckets.render(surface([
      { id: 'root', component: 'Slot', variant: 'bucket', children: [] },
    ] as A2UIComponent[]));
    expect(buckets.holdsSolids()).toBe(true);
  });
});

describe('labels on 3D components are optional', () => {
  it('a push button, a switch and a dial print their label on themselves: the cap, the plate, the face; no caption, no extra room', () => {
    world.registerSystem(PressSystem);
    world.registerSystem(TickerSystem);
    const camera = new PerspectiveCamera();
    Object.assign(world as unknown as Record<string, unknown>, { camera, player: { head: camera } });
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['b', 'bl', 's', 'sl', 'd', 'dl'] },
      { id: 'b', component: 'PushButton', action: { event: { name: 'pressed' } } },
      { id: 'bl', component: 'PushButton', label: 'Start', action: { event: { name: 'pressed' } } },
      { id: 's', component: 'Switch' },
      { id: 'sl', component: 'Switch', label: 'Lamp' },
      { id: 'd', component: 'Dial', min: 0, max: 10 },
      { id: 'dl', component: 'Dial', label: 'Volume', min: 0, max: 10 },
    ] as A2UIComponent[]));
    type Bits = { size: { width: number; height: number }; caption?: { entity?: Entity }; printed?: string; legendKey?: string };
    const node = (k: string) => (renderer as unknown as { getNode(k: string): Bits }).getNode(k);
    for (const [bare, labelled] of [['b', 'bl'], ['s', 'sl'], ['d', 'dl']] as const) {
      expect(node(labelled).size, labelled).toEqual(node(bare).size);
      expect(node(labelled).caption?.entity?.object3D?.visible, labelled).toBe(false);
    }
    expect(node('bl').legendKey).toMatch(/^Start\|/);
    expect(node('sl').printed).toBe('Lamp');
    expect(node('dl').printed).toBe('Volume');
    expect(node('s').printed).toBe('');
  });

  it('a piece carries its label on a name plate under it while it floats; plain pieces have none', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['red', 'named'] },
      { id: 'red', component: 'Piece', variant: 'ball', color: 'red' },
      { id: 'named', component: 'Piece', variant: 'ball', color: 'amber', label: 'Dentist' },
    ] as A2UIComponent[]));
    type Bits = { size: { width: number; height: number }; plaque?: { width: number } };
    const node = (k: string) => (renderer as unknown as { getNode(k: string): Bits }).getNode(k);
    expect(node('red').plaque).toBeUndefined();
    expect(node('named').plaque).toBeDefined();
    expect(node('named').size.height).toBeGreaterThan(node('red').size.height);
  });

  it('a socket and a slot carry their label on a name plate under them', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['hole', 'named', 'bucket', 'namedpot'] },
      { id: 'hole', component: 'Socket', variant: 'peg', color: 'grey' },
      { id: 'named', component: 'Socket', variant: 'peg', color: 'grey', label: 'Peg' },
      { id: 'bucket', component: 'Slot', variant: 'bucket', color: 'grey', children: [] },
      { id: 'namedpot', component: 'Slot', variant: 'bucket', color: 'grey', label: 'Rest', children: [] },
    ] as A2UIComponent[]));
    type Bits = { size: { width: number; height: number }; plaque?: unknown; socket?: { labelRoom: unknown } };
    const node = (k: string) => (renderer as unknown as { getNode(k: string): Bits }).getNode(k);
    expect(node('named').size.height).toBeGreaterThan(node('hole').size.height);
    expect(node('named').socket?.labelRoom).not.toBeNull();
    expect(node('hole').socket?.labelRoom).toBeNull();
    expect(node('namedpot').plaque).toBeDefined();
    expect(node('bucket').plaque).toBeUndefined();
    expect(node('namedpot').size.height).toBeGreaterThan(node('bucket').size.height);
  });

  it('a push button with a picture on its cap keeps its label below, as a caption', () => {
    world.registerSystem(PressSystem);
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['pic', 'plain'] },
      { id: 'pic', component: 'PushButton', label: 'Fox', image: 'https://upload.wikimedia.org/fox.jpg', action: { event: { name: 'pressed' } } },
      { id: 'plain', component: 'PushButton', label: 'Fox', action: { event: { name: 'pressed' } } },
    ] as A2UIComponent[]));
    type Bits = { size: { width: number; height: number }; caption?: { entity?: Entity } };
    const node = (k: string) => (renderer as unknown as { getNode(k: string): Bits }).getNode(k);
    expect(node('pic').caption?.entity?.object3D?.visible).toBe(true);
    expect(node('pic').size.height).toBeGreaterThan(node('plain').size.height);
  });

  it('the catalog asks for none of them', () => {
    const catalog = JSON.parse(readFileSync(new URL('./components.json', import.meta.url), 'utf8')) as { components: Record<string, { allOf?: Array<{ required?: string[] }>; required?: string[] }> };
    for (const name of ['Piece', 'Slot', 'Socket', 'PushButton', 'Switch', 'Dial']) {
      const c = catalog.components[name]!;
      const required = [...(c.required ?? []), ...(c.allOf ?? []).flatMap((p) => p.required ?? [])];
      expect(required, name).not.toContain('label');
    }
  });
});

describe('a card as a journal entry', () => {
  const now = new Date(2026, 10, 15);

  it('says when: a day (with a time), or a month for a plan without a day; the year only when not this one', () => {
    expect(whenLine('2026-11-14', undefined, now)).toBe('Sat 14 Nov');
    expect(whenLine('2026-11-14', '18:30', now)).toBe('Sat 14 Nov, 18:30');
    expect(whenLine('2026-12', undefined, now)).toBe('Plans for December');
    expect(whenLine('2027-01', undefined, now)).toBe('Plans for January 2027');
    expect(whenLine('2025-10-03', undefined, now)).toMatch(/3 Oct 2025/);
    expect(whenLine(undefined, undefined, now)).toBe('');
    expect(whenLine('soon', 'later', now)).toBe('');
  });

  it('shows its date above the title, its mood and (when important) a star in the corner; quieter when of low importance', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['big', 'small', 'plain'] },
      { id: 'big', component: 'Card', title: 'Ran 5 km', date: '2026-11-14', time: '07:30', mood: 'great', importance: 'high', back: 'New best time.' },
      { id: 'small', component: 'Card', title: 'Tidied the shed', date: '2026-11-13', importance: 'low' },
      { id: 'plain', component: 'Card', title: 'Call mum' },
    ] as A2UIComponent[]));
    type CardBits = { when: Text; faceMark: Mesh; starMark: Mesh; panel: { properties: { peek(): { opacity?: number } } } };
    const node = (k: string) => (renderer as unknown as { getNode(k: string): CardBits }).getNode(k);
    const props = (t: Text) => (t as unknown as { properties: { peek(): { text?: string; display?: string } } }).properties.peek();
    expect(props(node('big').when).text).toMatch(/14 Nov, 07:30/);
    expect(props(node('big').when).display).toBe('flex');
    expect(node('big').faceMark.userData['shown']).toBe(true);
    expect(node('big').starMark.userData['shown']).toBe(true);
    expect(node('small').starMark.userData['shown']).toBe(false);
    expect(node('small').panel.properties.peek().opacity).toBeLessThan(1);
    expect(props(node('plain').when).display).toBe('none');
    expect(node('plain').faceMark.userData['shown']).toBe(false);
  });

  it('compact, a strip of two lines, A4 wide: a week of days carries on in the next line, each day holding its entries by their titles (17 Nov 2026)', () => {
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    renderer.render(surface([
      { id: 'root', component: 'Row', children: days },
      ...days.map((d) => ({ id: d, component: 'Card', compact: true, title: d, children: [`${d}-slot`] })),
      ...days.map((d) => ({ id: `${d}-slot`, component: 'Slot', children: d === 'mon' ? ['dentist'] : [] })),
      { id: 'dentist', component: 'Card', compact: true, title: 'Dentist', detail: 'Bring the form', mood: 'low' },
      { id: 'loose', component: 'Slot', children: [] },
    ] as A2UIComponent[]));
    renderer.tick?.();
    const node = (k: string) => (renderer as unknown as { getNode(k: string): { size: { width: number; height: number } } }).getNode(k);
    // A4 wide, two lines of its title tall (about 44 mm), its title at the usual compact size.
    expect(node('dentist').size.width).toBeCloseTo(0.21, 2);
    expect(node('dentist').size.height).toBeCloseTo(BRIEF_HEIGHT, 3);
    expect(BRIEF_HEIGHT).toBeLessThan(0.05);
    expect(node('tue').size.width).toBeCloseTo(BRIEF_WIDTH, 2);
    // No line wider than a row may take (44°): the week carries on in the next.
    const ys = new Set(days.map((d) => entityFor(d).object3D!.position.y.toFixed(3)));
    expect(ys.size).toBeGreaterThan(1);
    for (const y of ys) {
      const line = days.filter((d) => entityFor(d).object3D!.position.y.toFixed(3) === y);
      const xs = line.map((d) => entityFor(d).object3D!.position.x);
      expect(Math.max(...xs) - Math.min(...xs) + node(line[0]!).size.width).toBeLessThanOrEqual(ROW_MAX_WIDTH + 1e-3);
    }
  });

  it('a compact card\'s title takes two lines at most, cut short with an ellipsis; opened, it shows whole (17 Nov 2026)', () => {
    (world as unknown as { camera: PerspectiveCamera }).camera = new PerspectiveCamera();
    world.registerSystem(TickerSystem);
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    const long = 'Dinner at the new Italian place by the river with Ana, Sam, their cousins and the neighbours from across the road';
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['entry', 'short'] },
      { id: 'entry', component: 'Card', compact: true, title: long },
      { id: 'short', component: 'Card', compact: true, title: 'Dentist' },
    ] as A2UIComponent[]));
    type Bits = { size: { width: number; height: number }; setOpen(o: boolean): void; title: Text };
    const card = (k: string) => (renderer as unknown as { getNode(k: string): Bits }).getNode(k);
    const text = (t: Text) => (t as unknown as { properties: { peek(): { text?: string } } }).properties.peek().text ?? '';
    // Text isn't laid out here (no browser): measured as about 40 characters a line, at the compact title's line height.
    for (const k of ['entry', 'short']) {
      const t = card(k).title;
      Object.defineProperty(t, 'size', { value: { peek: () => [300, Math.ceil(text(t).length / 40) * Math.round(14 * 1.6) * 1.15] } });
    }
    for (let i = 0; i < 60; i++) { renderer.relayout(); world.update(0.05, i * 0.05); }
    expect(text(card('entry').title).endsWith('…')).toBe(true);
    expect(text(card('entry').title).length).toBeLessThanOrEqual(80);
    expect(text(card('entry').title).length).toBeLessThan(long.length);
    expect(text(card('short').title)).toBe('Dentist');
    // Both strips are the same size.
    expect(card('entry').size.height).toBeCloseTo(card('short').size.height, 4);
    card('entry').setOpen(true);
    for (let i = 0; i < 4; i++) { renderer.relayout(); world.update(0.05, i * 0.05); }
    expect(text(card('entry').title)).toBe(long);
  });

  it('a compact entry opens forward on a pinch, in full, and its minimise button puts it back where it was', () => {
    world.registerSystem(TokenSlotSystem);
    const renderer = makeRenderer(world.createTransformEntity(new ThreeGroup()));
    renderer.render(surface([
      { id: 'root', component: 'Row', children: ['entry'] },
      { id: 'entry', component: 'Card', compact: true, title: 'Pizza night', date: '2026-11-05', time: '19:00', detail: 'At Ana\'s', back: 'Too much cheese.' },
    ] as A2UIComponent[]));
    type Bits = { size: { width: number; height: number }; isOpen: boolean; setOpen(o: boolean): void; showingBack: boolean; when: Text; detail: Text };
    const card = (renderer as unknown as { getNode(k: string): Bits }).getNode('entry');
    const shown = (t: Text) => (t as unknown as { properties: { peek(): { display?: string } } }).properties.peek().display;
    const before = { ...card.size };
    const tapToken = (_: unknown) => {
      const e = entityFor('entry');
      e.addComponent(Grabbed);
      e.removeComponent(Grabbed);
    };
    expect(shown(card.when)).toBe('none');
    expect(shown(card.detail)).toBe('none');
    // A tap opens it; it keeps its place's size, so nothing around it moves.
    tapToken(card);
    expect(card.isOpen).toBe(true);
    for (let i = 0; i < 30; i++) renderer.tick?.();
    expect(card.size).toEqual(before);
    expect(shown(card.when)).toBe('flex');
    expect(shown(card.detail)).toBe('flex');
    // Open, a tap does nothing more; a swipe across it turns it over; minimised, it is small again, its front up.
    tapToken(card);
    expect(card.showingBack).toBe(false);
    scrollAt((renderer as unknown as { getNode(k: string): { scrollBacking: Object3D } }).getNode('entry').scrollBacking, false, 1);
    expect(card.showingBack).toBe(true);
    card.setOpen(false);
    expect(card.isOpen).toBe(false);
    expect(card.showingBack).toBe(false);
    expect(shown(card.detail)).toBe('none');
  });
});
