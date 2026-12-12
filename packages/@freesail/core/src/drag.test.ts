// @vitest-environment happy-dom
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * The drag controller on a page drawn as a renderer draws it: each instance a
 * wrapper (display: contents) with its marks, around the element with a box.
 * What is asserted is what the user ends with: the surface's data, the
 * outlines, the line, the ghost, what a screen reader hears, and what the
 * agent is sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SurfaceManager } from './surface.js';
import { getDataAtPath } from './data-path.js';
import { matchesHolds } from './move.js';
import { DRAG_ATTRS, DragController, LONG_PRESS } from './drag.js';
import { InstanceIndex, instanceKey, type DrawnInstance } from './instance-index.js';
import type { A2UIComponent, ComponentId, MoveContext, SurfaceId } from './protocol.js';

let manager: SurfaceManager;
let index: InstanceIndex;
let controller: DragController;
let sent: Array<{ key: string; move: MoveContext }>;
/** Each drawn box's place on the page, for elementFromPoint and the rects. */
let boxes: Array<{ el: HTMLElement; rect: { left: number; top: number; width: number; height: number } }>;

const data = (path: string) => getDataAtPath(manager.getSurface('week' as SurfaceId)!.dataModel, path);

/** Draws the week as a renderer would, and records what it drew. */
function draw() {
  // Only its own element is drawn again, as a renderer's is.
  document.getElementById('surface')?.remove();
  boxes = [];
  index.begin('week');
  const surface = manager.getSurface('week' as SurfaceId)!;
  const root = document.createElement('div');
  root.id = 'surface';
  document.body.appendChild(root);
  let top = 0;
  for (const [s, slotId] of ['mon', 'tue', 'full'].entries()) {
    const def = surface.components.get(slotId as ComponentId) as Record<string, unknown>;
    const list = (getDataAtPath(surface.dataModel, `/${slotId}`) as Array<{ title: string }>) ?? [];
    const capacity = typeof def['capacity'] === 'number' ? (def['capacity'] as number) : Infinity;
    const slot = wrapper(slotId, '', { container: true });
    const slotBox = box(slot, { left: 0, top, width: 300, height: 40 + list.length * 40 }, '');
    index.record('week', slotId, instance(slotId, 'Slot', 'root', { label: def['label'] }, capacity - list.length));
    root.appendChild(slot);
    list.forEach((item, i) => {
      const path = `/${slotId}/${i}`;
      const key = instanceKey('task', path);
      const card = wrapper(key, slotId, { movable: true });
      const cardBox = box(card, { left: 10, top: top + 30 + i * 40, width: 280, height: 36 }, item.title);
      const button = document.createElement('button');
      button.textContent = 'Done';
      cardBox.appendChild(button);
      slotBox.appendChild(card);
      index.record('week', key, { ...instance('task', 'Card', slotId, { title: item.title }, Infinity, path), movable: true, moved: (move) => sent.push({ key, move }) });
    });
    top += 60 + list.length * 40 + s;
  }
  index.record('week', 'root', instance('root', 'Column', null, {}, 0));
}

function instance(id: string, type: string, parentKey: string | null, props: Record<string, unknown>, room: number, path?: string): DrawnInstance {
  return {
    componentId: id as ComponentId, type, parentKey, props, room, movable: false, ...(path ? { path } : {}),
    takes: (thing) => type === 'Slot' && thing.type === 'Card' && matchesHolds(props['holds'] as string[] | undefined, thing),
  };
}

function wrapper(key: string, parent: string, marks: { movable?: boolean; container?: boolean }): HTMLElement {
  const el = document.createElement('div');
  el.style.display = 'contents';
  el.setAttribute(DRAG_ATTRS.surface, 'week');
  el.setAttribute(DRAG_ATTRS.key, key);
  el.setAttribute(DRAG_ATTRS.parent, parent);
  if (marks.movable) el.setAttribute(DRAG_ATTRS.movable, '');
  if (marks.container) el.setAttribute(DRAG_ATTRS.container, '');
  return el;
}

function box(parent: HTMLElement, rect: { left: number; top: number; width: number; height: number }, text: string): HTMLElement {
  const el = document.createElement('div');
  el.textContent = text;
  el.getBoundingClientRect = () => ({ ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => ({}) }) as DOMRect;
  parent.appendChild(el);
  boxes.push({ el, rect });
  return el;
}

/** The innermost box at a point, as the browser finds it. */
function at(x: number, y: number): Element | null {
  const hits = boxes.filter(({ rect }) => x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height);
  return hits.length ? hits[hits.length - 1]!.el : null;
}

function pointer(type: string, target: EventTarget, x: number, y: number, pointerType = 'mouse') {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(e, 'pointerType', { value: pointerType });
  target.dispatchEvent(e);
}

function key(target: EventTarget, k: string) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
}

const cardBox = (title: string) => boxes.find((b) => b.el.parentElement?.hasAttribute(DRAG_ATTRS.movable) && b.el.textContent?.startsWith(title))!.el;
const slotBox = (slot: string) => document.querySelector(`[${DRAG_ATTRS.key}="${slot}"]`)!.firstElementChild as HTMLElement;
const live = () => document.querySelector('.fs-drag-live')?.textContent ?? '';

beforeEach(() => {
  vi.useFakeTimers();
  manager = new SurfaceManager();
  manager.createSurface({ surfaceId: 'week' as SurfaceId, catalogId: 'cat' as never });
  manager.updateComponents('week' as SurfaceId, [
    { id: 'root', component: 'Column', children: ['mon', 'tue', 'full'] },
    { id: 'mon', component: 'Slot', label: 'Monday', children: { componentId: 'task', path: '/mon' } },
    { id: 'tue', component: 'Slot', label: 'Tuesday', children: { componentId: 'task', path: '/tue' } },
    { id: 'full', component: 'Slot', label: 'Full', capacity: 1, children: { componentId: 'task', path: '/full' } },
    { id: 'task', component: 'Card', title: { path: 'title' } },
  ] as unknown as A2UIComponent[]);
  manager.updateDataModel('week' as SurfaceId, '/mon', [{ title: 'Milk' }, { title: 'Bread' }]);
  manager.updateDataModel('week' as SurfaceId, '/tue', []);
  manager.updateDataModel('week' as SurfaceId, '/full', [{ title: 'Post' }]);
  index = new InstanceIndex();
  sent = [];
  draw();
  document.elementFromPoint = at;
  // A renderer draws again when the surface changes.
  manager.on('dataModelUpdated' as never, (() => draw()) as never);
  controller = new DragController({ manager, instances: index });
  controller.attach();
});

afterEach(() => {
  controller.dispose();
  manager.dispose();
  vi.useRealTimers();
});

describe('DragController: mouse', () => {
  it('becomes a drag only past 4 px, outlines what would take it, and moves it where it is let go', () => {
    const milk = cardBox('Milk');
    pointer('pointerdown', milk, 20, 40);
    pointer('pointermove', document, 23, 40);
    expect(controller.carrying).toBe(false);
    pointer('pointermove', document, 30, 50);
    expect(controller.carrying).toBe(true);
    // Monday and Tuesday take it; the full one doesn't.
    expect(slotBox('mon').classList.contains('fs-drop-ok')).toBe(true);
    expect(slotBox('tue').classList.contains('fs-drop-ok')).toBe(true);
    expect(slotBox('full').classList.contains('fs-drop-ok')).toBe(false);
    const ghost = document.querySelector('.fs-drag-ghost') as HTMLElement;
    // Fixed where the pointer is, whatever the thing's own inline style says.
    expect(ghost.style.position).toBe('fixed');
    expect(ghost.style.pointerEvents).toBe('none');
    expect(milk.classList.contains('fs-drag-source')).toBe(true);
    // Nothing is selected as the mouse passes over the page.
    expect(document.documentElement.classList.contains('fs-dragging')).toBe(true);

    const tue = boxes.find((b) => b.el === slotBox('tue'))!.rect;
    pointer('pointermove', document, 50, tue.top + 10);
    expect(slotBox('tue').classList.contains('fs-drop-over')).toBe(true);
    expect((document.querySelector('.fs-drop-line') as HTMLElement).style.display).toBe('block');
    pointer('pointerup', document, 50, tue.top + 10);

    expect(data('/mon')).toEqual([{ title: 'Bread' }]);
    expect(data('/tue')).toEqual([{ title: 'Milk' }]);
    expect(sent).toEqual([{ key: 'task@/mon/0', move: { from: { surfaceId: 'week', parent: 'mon' }, to: { surfaceId: 'week', parent: 'tue', index: 0 } } }]);
    expect(document.querySelector('.fs-drag-ghost')).toBeNull();
    expect(document.querySelector('.fs-drop-ok')).toBeNull();
    expect(document.documentElement.classList.contains('fs-dragging')).toBe(false);
    expect(live()).toBe('Moved to Tuesday, 1 of 1. Dropped.');
  });

  it('reorders within its own container, at the place under the pointer', () => {
    pointer('pointerdown', cardBox('Milk'), 20, 40);
    pointer('pointermove', document, 20, 60);
    // Below Bread's middle (top 70, height 36): after it.
    pointer('pointermove', document, 20, 95);
    pointer('pointerup', document, 20, 95);
    expect(data('/mon')).toEqual([{ title: 'Bread' }, { title: 'Milk' }]);
  });

  it('puts it back, sending nothing, when let go where nothing takes it', () => {
    pointer('pointerdown', cardBox('Milk'), 20, 40);
    pointer('pointermove', document, 30, 50);
    pointer('pointermove', document, 900, 900);
    pointer('pointerup', document, 900, 900);
    expect(data('/mon')).toEqual([{ title: 'Milk' }, { title: 'Bread' }]);
    expect(sent).toEqual([]);
    expect(live()).toBe('Put back.');
    // It glides back, then goes.
    expect(document.querySelector('.fs-drag-ghost')).not.toBeNull();
    vi.advanceTimersByTime(200);
    expect(document.querySelector('.fs-drag-ghost')).toBeNull();
  });

  it('leaves a button on the thing to its own press', () => {
    const button = cardBox('Milk').querySelector('button')!;
    pointer('pointerdown', button, 20, 40);
    pointer('pointermove', document, 40, 80);
    expect(controller.carrying).toBe(false);
  });

  it('swallows the click that ends a drag, not the next one', () => {
    const clicks: string[] = [];
    document.body.addEventListener('click', () => clicks.push('click'));
    pointer('pointerdown', cardBox('Milk'), 20, 40);
    pointer('pointermove', document, 30, 50);
    pointer('pointerup', document, 900, 900);
    cardBox('Milk').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(clicks).toEqual([]);
    vi.advanceTimersByTime(1);
    cardBox('Milk').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(clicks).toEqual(['click']);
  });

  it('lands where it is let go when the agent changes the target mid-drag (the page is drawn again)', () => {
    pointer('pointerdown', cardBox('Milk'), 20, 40);
    pointer('pointermove', document, 30, 50);
    expect(controller.carrying).toBe(true);
    // The agent adds a task to Tuesday while Milk is carried.
    manager.updateDataModel('week' as SurfaceId, '/tue', [{ title: 'Eggs' }]);
    const tue = boxes.find((b) => b.el === slotBox('tue'))!.rect;
    pointer('pointermove', document, 50, tue.top + tue.height - 2);
    pointer('pointerup', document, 50, tue.top + tue.height - 2);
    expect(data('/mon')).toEqual([{ title: 'Bread' }]);
    expect(data('/tue')).toEqual([{ title: 'Eggs' }, { title: 'Milk' }]);
    expect(sent.map((s) => s.move.to)).toEqual([{ surfaceId: 'week', parent: 'tue', index: 1 }]);
  });

  it('ends quietly when what is carried vanishes (the agent removed it)', () => {
    pointer('pointerdown', cardBox('Milk'), 20, 40);
    pointer('pointermove', document, 30, 50);
    document.querySelector(`[${DRAG_ATTRS.key}="task@/mon/0"]`)!.remove();
    pointer('pointermove', document, 40, 60);
    expect(controller.carrying).toBe(false);
    expect(document.querySelector('.fs-drop-ok')).toBeNull();
    expect(live()).toBe('Picked up Milk.');
  });
});

describe('DragController: touch', () => {
  it('scrolls when the finger moves before the hold, and picks up after 350 ms', () => {
    pointer('pointerdown', cardBox('Milk'), 20, 40, 'touch');
    pointer('pointermove', document, 20, 55, 'touch');
    vi.advanceTimersByTime(LONG_PRESS);
    expect(controller.carrying).toBe(false);

    pointer('pointerdown', cardBox('Milk'), 20, 40, 'touch');
    pointer('pointermove', document, 22, 42, 'touch');
    vi.advanceTimersByTime(LONG_PRESS);
    expect(controller.carrying).toBe(true);
    const touchmove = new Event('touchmove', { cancelable: true });
    document.dispatchEvent(touchmove);
    expect(touchmove.defaultPrevented).toBe(true);
  });
});

describe('DragController: keyboard', () => {
  it('picks up the focused thing with Space, steps through the places that take it, and drops with Enter', () => {
    const milk = cardBox('Milk');
    expect(milk.tabIndex).toBe(0);
    milk.focus();
    key(milk, ' ');
    expect(controller.carrying).toBe(true);
    expect(live()).toBe('Picked up Milk. Monday, 1 of 2. Use the arrow keys to move it, Space to drop it, Escape to put it back.');
    key(milk, 'ArrowDown');
    expect(live()).toBe('Monday, 2 of 2.');
    key(milk, 'ArrowDown');
    expect(live()).toBe('Tuesday, 1 of 1.');
    // The full one is not a stop.
    key(milk, 'ArrowDown');
    expect(live()).toBe('Tuesday, 1 of 1.');
    key(milk, 'Enter');
    expect(data('/tue')).toEqual([{ title: 'Milk' }]);
    expect(sent).toHaveLength(1);
    // Focus follows it to its new place, once drawn.
    vi.advanceTimersByTime(1);
    expect(document.activeElement).toBe(cardBox('Milk'));
  });

  it('puts it back with Escape', () => {
    const milk = cardBox('Milk');
    milk.focus();
    key(milk, 'Enter');
    key(milk, 'ArrowDown');
    key(milk, 'Escape');
    expect(controller.carrying).toBe(false);
    expect(data('/mon')).toEqual([{ title: 'Milk' }, { title: 'Bread' }]);
    expect(live()).toBe('Put back.');
  });

  it('leaves a button on the thing its own keys', () => {
    const button = cardBox('Milk').querySelector('button')!;
    key(button, ' ');
    expect(controller.carrying).toBe(false);
  });
});
