// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, beforeEach } from 'vitest';
import type { SurfaceManager } from '@freesail/core';
import { clearGestures, emitGesture, gestureEvents, onGesture, type SpatialGesture } from './gesture-events.js';
import { gestureActions } from './gesture-actions.js';

describe('gestures', () => {
  beforeEach(() => clearGestures());

  it('keeps a short log, newest last', () => {
    for (let i = 0; i < 50; i++) emitGesture({ kind: 'press', target: { surfaceId: 'cards', componentId: 'card', key: `card#${i}`, component: 'Note' } });
    const events = gestureEvents();
    expect(events).toHaveLength(40);
    expect(events.at(-1)!.target!.key).toBe('card#49');
  });

  it('a listener that throws never breaks the gesture', () => {
    const stop = onGesture(() => { throw new Error('boom'); });
    expect(() => emitGesture({ kind: 'tap' })).not.toThrow();
    stop();
  });
});

describe('gestureActions (the onGesture hook)', () => {
  const card = { surfaceId: 'cards', componentId: 'card', key: 'card#t3', component: 'Note' };
  const ctx = { component: { type: 'Note', props: { title: 'Call mum' }, item: { id: 't3' } }, surfaceManager: {} as SurfaceManager };
  const putBack: SpatialGesture = { kind: 'drop', target: card, heldMs: 2600, dropped: { into: null, moved: true }, at: 0 };

  it('turns a gesture the app cares about into a regular action from the target component', () => {
    const actions = gestureActions(
      (g, c) => (g.kind === 'drop' && !g.dropped?.into ? { name: 'cardConsidered', context: { taskId: (c.component?.item as { id: string }).id } } : null),
      putBack,
      ctx,
    );
    expect(actions).toEqual([{ surfaceId: 'cards', componentId: 'card', name: 'cardConsidered', context: { taskId: 't3' } }]);
  });

  it('sends nothing for gestures without a mapping', () => {
    expect(gestureActions(() => undefined, putBack, ctx)).toEqual([]);
    expect(gestureActions(() => [], putBack, ctx)).toEqual([]);
  });

  it('allows several actions, another source, and ignores malformed ones', () => {
    const actions = gestureActions(() => [{ name: 'a' }, { name: '' }, { name: 'b', surfaceId: 'week', componentId: 'root' }], putBack, ctx);
    expect(actions.map((a) => `${a.surfaceId}/${a.componentId}:${a.name}`)).toEqual(['cards/card:a', 'week/root:b']);
  });

  it('a hook that throws sends nothing and breaks nothing', () => {
    expect(gestureActions(() => { throw new Error('bad hook'); }, putBack, ctx)).toEqual([]);
  });
});
