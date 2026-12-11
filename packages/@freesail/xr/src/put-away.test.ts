// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import type { SerializedSurface } from '@freesail/core';
import { NOTICE_LINGER, NOTICE_SETTLE, NoticeBoard, surfaceTitle } from './put-away.js';

function surface(id: string, components: Array<Record<string, unknown>> = [], dataModel: Record<string, unknown> = {}): SerializedSurface {
  return { id, catalogId: 'c', components: components as unknown as SerializedSurface['components'], rootId: components[0]?.['id'] as string ?? null, dataModel, sendDataModel: false, createdAt: 0, updatedAt: 0 };
}

describe('surfaceTitle', () => {
  it('reads the first title or text it shows, depth first from its root', () => {
    const s = surface('vote', [
      { id: 'root', component: 'Column', children: ['pic', 'heading', 'body'] },
      { id: 'pic', component: 'Image', url: 'x' },
      { id: 'heading', component: 'Text', text: 'Dinner on Saturday' },
      { id: 'body', component: 'Text', text: 'Pizza, curry or tacos?' },
    ]);
    expect(surfaceTitle(s)).toBe('Dinner on Saturday');
  });

  it('reads a card title bound to the data model', () => {
    const s = surface('day', [{ id: 'root', component: 'Card', title: { path: '/day/name' }, children: [] }], { day: { name: 'Monday' } });
    expect(surfaceTitle(s)).toBe('Monday');
  });

  it('falls back to its id made readable, and keeps titles short', () => {
    expect(surfaceTitle(surface('dinner_vote'))).toBe('Dinner vote');
    const long = surfaceTitle(surface('x', [{ id: 'root', component: 'Text', text: 'a'.repeat(80) }]));
    expect(long.length).toBe(40);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('NoticeBoard', () => {
  const changed = (surfaceId: string) => ({ surfaceId, title: surfaceId, kind: 'changed' as const });

  it('shows one notice a surface once its changes settle, and takes it down after a while', () => {
    const board = new NoticeBoard();
    board.note(changed('list'), 0);
    board.note(changed('list'), 0.5);
    expect(board.tick(1)).toBe(false);
    expect(board.list()).toEqual([]);
    expect(board.tick(0.5 + NOTICE_SETTLE)).toBe(true);
    expect(board.list()).toEqual([changed('list')]);
    // A later change keeps one notice, up for longer.
    board.note(changed('list'), 5);
    board.tick(5 + NOTICE_SETTLE);
    expect(board.list()).toHaveLength(1);
    expect(board.tick(5 + NOTICE_SETTLE + NOTICE_LINGER)).toBe(true);
    expect(board.list()).toEqual([]);
  });

  it('drops a notice, shown or waiting', () => {
    const board = new NoticeBoard();
    board.note(changed('a'), 0);
    board.note(changed('b'), 0);
    board.tick(NOTICE_SETTLE);
    board.note(changed('c'), NOTICE_SETTLE);
    expect(board.drop('a')).toBe(true);
    expect(board.drop('c')).toBe(false);
    board.tick(10);
    expect(board.list().map((n) => n.surfaceId)).toEqual(['b']);
  });
});
