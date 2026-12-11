// @vitest-environment happy-dom
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Moving a Card between Slots in Lit, end to end: the real catalog's Slot and
 * Card drawn by <freesail-surface>, the drag controller and core's move.
 * Asserted is what the page shows afterwards and what the agent is sent.
 */
import { LitElement } from 'lit';
import { ContextProvider } from '@lit/context';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createSurfaceManager,
  DragController,
  FunctionRunner,
  InstanceIndex,
  type A2UIComponent,
  type FreesailContextValue,
  type SurfaceId,
  type SurfaceManager,
} from '@freesail/core';
import { freesailContext, registerCatalog, registry } from '@freesail/lit';
import { StandardCatalog } from './index.js';

const CATALOG = StandardCatalog.namespace;
let manager: SurfaceManager;
let instances: InstanceIndex;
let drag: DragController;
let host: HTMLElement;
let sent: Array<{ name: string; context: Record<string, unknown> }>;
let contextValue: FreesailContextValue;

/** Provides the context a <freesail-provider> would, without a gateway. */
class TestHost extends LitElement {
  constructor() {
    super();
    new ContextProvider(this, { context: freesailContext, initialValue: contextValue });
  }
  override createRenderRoot() {
    return this;
  }
}
if (!customElements.get('test-freesail-host')) customElements.define('test-freesail-host', TestHost);

/** Lit draws on its own schedule: let it. */
async function settle() {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 0));
    const surface = document.querySelector('freesail-surface') as (HTMLElement & { updateComplete?: Promise<unknown> }) | null;
    await surface?.updateComplete;
  }
}

function layOut() {
  const place = (el: Element, top: number, height: number) => {
    (el as HTMLElement).getBoundingClientRect = () => ({ left: 0, top, width: 300, height, right: 300, bottom: top + height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  };
  const boxOf = (key: string) => document.querySelector(`[data-fs-key="${key}"]`)?.firstElementChild ?? null;
  place(boxOf('mon')!, 0, 200);
  place(boxOf('tue')!, 300, 100);
  document.querySelectorAll('[data-fs-parent="mon"]').forEach((el, i) => place(el.firstElementChild!, 30 + i * 50, 40));
  document.elementFromPoint = (_x: number, y: number) => (y >= 300 && y <= 400 ? boxOf('tue') : y <= 200 ? boxOf('mon') : null);
}

function pointer(type: string, target: EventTarget, x: number, y: number) {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperty(e, 'pointerType', { value: 'mouse' });
  target.dispatchEvent(e);
}

const slotText = (slot: string) => [...document.querySelectorAll(`[data-fs-parent="${slot}"]`)].map((el) => el.textContent?.trim());

beforeEach(async () => {
  if (!registry.hasCatalog(CATALOG)) registerCatalog(CATALOG, StandardCatalog.components, StandardCatalog.functions, StandardCatalog.schema);
  manager = createSurfaceManager();
  manager.createSurface({ surfaceId: 'week' as SurfaceId, catalogId: CATALOG as never });
  manager.updateComponents('week' as SurfaceId, [
    { id: 'root', component: 'Column', children: ['mon', 'tue', 'notes'] },
    { id: 'mon', component: 'Slot', label: 'Monday', children: { componentId: 'task', path: '/mon' } },
    { id: 'tue', component: 'Slot', label: 'Tuesday', children: { componentId: 'task', path: '/tue' } },
    { id: 'task', component: 'Card', child: 'task_title', action: { event: { name: 'task_moved', context: { title: { path: 'title' } } } } },
    { id: 'task_title', component: 'Text', text: { path: 'title' } },
    { id: 'notes', component: 'Card', child: 'notes_text' },
    { id: 'notes_text', component: 'Text', text: 'Notes' },
  ] as unknown as A2UIComponent[]);
  manager.updateDataModel('week' as SurfaceId, '/mon', [{ title: 'Milk' }, { title: 'Bread' }]);
  manager.updateDataModel('week' as SurfaceId, '/tue', []);
  instances = new InstanceIndex();
  sent = [];
  contextValue = {
    surfaceManager: manager,
    transport: null,
    sendAction: async (_s, name, _source, context) => { sent.push({ name, context }); },
    getSurface: (id) => manager.getSurface(id),
    isConnected: true,
    functions: new FunctionRunner({ manager, functions: registry, instances, sendAction: () => {} }),
    instances,
  };
  host = document.createElement('test-freesail-host');
  host.innerHTML = '<freesail-surface surface-id="week"></freesail-surface>';
  document.body.appendChild(host);
  await settle();
  drag = new DragController({ manager, instances });
  drag.attach();
});

afterEach(() => {
  drag.dispose();
  host.remove();
  manager.dispose();
});

describe('Lit: moving a Card between Slots', () => {
  it('marks what can move and what takes it, and only those', () => {
    expect(document.querySelector('[data-fs-key="mon"]')!.hasAttribute('data-fs-container')).toBe(true);
    expect(document.querySelector('[data-fs-key="task@/mon/0"]')!.hasAttribute('data-fs-movable')).toBe(true);
    expect(document.querySelector('[data-fs-key="notes"]')!.hasAttribute('data-fs-movable')).toBe(false);
    expect(document.querySelector('.fs-slot-label')!.textContent).toBe('Monday');
  });

  it('draws the card in its new Slot and sends its action with the move', async () => {
    layOut();
    const milk = document.querySelector('[data-fs-key="task@/mon/0"]')!.firstElementChild!;
    pointer('pointerdown', milk, 20, 40);
    pointer('pointermove', document, 30, 60);
    pointer('pointermove', document, 30, 350);
    pointer('pointerup', document, 30, 350);
    await settle();
    expect(slotText('mon')).toEqual(['Bread']);
    expect(slotText('tue')).toEqual(['Milk']);
    expect(sent).toEqual([{ name: 'task_moved', context: { title: 'Milk', move: { from: { surfaceId: 'week', parent: 'mon' }, to: { surfaceId: 'week', parent: 'tue', index: 0 } } } }]);
  });
});
