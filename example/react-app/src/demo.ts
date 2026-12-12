// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A drag-and-drop demo: tasks moved between days, and between windows
 *
 * Two surfaces of the standard catalog, made here rather than by the agent:
 * "This week", three days each holding a Slot of task cards, and "Later",
 * a Slot of its own in a second window. The cards and both Slots allow moves
 * from anywhere (`global`), so a task moves between days and between the
 * windows, by mouse, touch (a long press) or keyboard (Space, the arrows,
 * Space). Each move tells the agent, through the card's own action, with
 * `move` in its context; the agent can move a task itself with the catalog's
 * `moveComponent`.
 */

import type { A2UIComponent, CatalogId, SurfaceId, SurfaceManager } from '@freesail/core';

export const DEMO_WEEK = 'demo_week' as SurfaceId;
export const DEMO_LATER = 'demo_later' as SurfaceId;

/** A task card, the template every Slot here draws its list with. */
const task = (): A2UIComponent[] => [
  {
    id: 'task',
    component: 'Card',
    moveScope: 'global',
    child: 'task_title',
    action: { event: { name: 'task_moved', context: { title: { path: 'title' } } } },
  },
  { id: 'task_title', component: 'Text', text: { path: 'title' } },
] as unknown as A2UIComponent[];

/** A day: its name over a Slot of the tasks in `/<key>`. */
const day = (key: string, name: string): A2UIComponent[] => [
  { id: `${key}_card`, component: 'Card', child: `${key}_column` },
  { id: `${key}_column`, component: 'Column', gap: 'sm', children: [`${key}_name`, key] },
  { id: `${key}_name`, component: 'Text', variant: 'h5', text: name },
  { id: key, component: 'Slot', acceptScope: 'global', children: { componentId: 'task', path: `/${key}` } },
] as unknown as A2UIComponent[];

/** Show the demo's two windows (made afresh if one is missing). */
export function showMoveDemo(manager: SurfaceManager, catalogId: string): void {
  if (!manager.getSurface(DEMO_WEEK)) {
    manager.createSurface({ surfaceId: DEMO_WEEK, catalogId: catalogId as CatalogId });
    manager.updateComponents(DEMO_WEEK, [
      { id: 'root', component: 'Column', gap: 'md', children: ['title', 'days'] },
      { id: 'title', component: 'Text', variant: 'h3', text: 'This week' },
      { id: 'days', component: 'Row', gap: 'md', children: ['mon_card', 'tue_card', 'wed_card'] },
      ...day('mon', 'Monday'),
      ...day('tue', 'Tuesday'),
      ...day('wed', 'Wednesday'),
      ...task(),
    ] as unknown as A2UIComponent[]);
    manager.updateDataModel(DEMO_WEEK, '/', {
      mon: [{ title: 'Water the plants' }, { title: 'Call Sam' }],
      tue: [{ title: 'Buy bread' }],
      wed: [],
    });
  }
  if (!manager.getSurface(DEMO_LATER)) {
    manager.createSurface({ surfaceId: DEMO_LATER, catalogId: catalogId as CatalogId });
    manager.updateComponents(DEMO_LATER, [
      { id: 'root', component: 'Column', gap: 'md', children: ['title', 'later'] },
      { id: 'title', component: 'Text', variant: 'h3', text: 'Later' },
      { id: 'later', component: 'Slot', acceptScope: 'global', label: 'Drop tasks here for another week', children: { componentId: 'task', path: '/later' } },
      ...task(),
    ] as unknown as A2UIComponent[]);
    manager.updateDataModel(DEMO_LATER, '/', { later: [{ title: 'Book the dentist' }] });
  }
}
