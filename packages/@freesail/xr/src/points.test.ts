// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import {
  DEVICE_PROFILES,
  MAX_POINTS,
  POINT_TTL_MS,
  PointTargets,
  buildEnvironment,
  parseAnchor,
  rayHit,
  solvePlacement,
  type HorizontalSceneSurface,
  type SceneObject,
  type ViewerState,
} from './index.js';

const viewer: ViewerState = { head: { x: 0, y: 1.2, z: 0 }, forward: { x: 0, y: 0, z: -1 } };

describe('PointTargets', () => {
  it('names points point-1, point-2... and forgets them after a while', () => {
    const points = new PointTargets();
    const a = points.add({ x: 0, y: 0.8, z: -1 }, 0, { on: 'table-1' });
    const b = points.add({ x: 1, y: 0.4, z: -1 }, 1000, { label: 'couch' });
    expect([a.id, b.id]).toEqual(['point-1', 'point-2']);
    expect(points.get('point-1', 2000)?.on).toBe('table-1');
    expect(points.get('point-1', POINT_TTL_MS + 1)).toBeUndefined();
    expect(points.list(POINT_TTL_MS + 1).map((p) => p.id)).toEqual(['point-2']);
  });

  it('keeps only the newest few', () => {
    const points = new PointTargets();
    for (let i = 0; i < MAX_POINTS + 2; i++) points.add({ x: i, y: 1, z: -1 }, i);
    expect(points.list(100)).toHaveLength(MAX_POINTS);
    expect(points.list(100)[0]!.id).toBe('point-3');
  });

  it('keeps a point something is anchored to, however many come after it and however old it gets', () => {
    const points = new PointTargets((id) => id === 'point-1');
    for (let i = 0; i < MAX_POINTS + 3; i++) points.add({ x: i, y: 1, z: -1 }, i);
    expect(points.list(100).map((p) => p.id)).toContain('point-1');
    expect(points.list(100)).toHaveLength(MAX_POINTS);
    expect(points.get('point-1', POINT_TTL_MS * 2)).toBeDefined();
  });
});

describe('placing beside a point', () => {
  it('puts a surface anchored to a point beside it, upright, facing the user, fixed in the room', () => {
    const points = new PointTargets();
    const toy = points.add({ x: 0, y: 0.75, z: -1 }, 0, { on: 'table-1' });
    const r = solvePlacement({ anchor: parseAnchor(toy.id), viewer, surfaces: [], profile: DEVICE_PROFILES['quest-3s'], width: 0.3, points: points.list(0) });
    expect(r.fallback).toBe(false);
    expect(r.mode).toBe('world');
    expect(r.targetId).toBe('point-1');
    expect(r.pose.presentation).toBe('upright');
    expect(r.pose.position.x).toBeGreaterThan(0.15); // to the user's right of it, not covering it
    expect(r.pose.position.y).toBeGreaterThan(0.75);
  });

  it('falls back when the point has expired', () => {
    const r = solvePlacement({ anchor: parseAnchor('point-9'), viewer, surfaces: [], profile: DEVICE_PROFILES['quest-3s'], points: [] });
    expect(r.fallback).toBe(true);
  });

  it('lists points as anchor targets in the environment block', () => {
    const env = buildEnvironment({ profile: 'quest-3s', input: ['hands'], voice: true, anchorTargets: [{ id: 'user' }, { id: 'point-1', kind: 'point' }], selected: null });
    expect(env.anchorTargets).toContainEqual({ id: 'point-1', kind: 'point' });
  });
});

describe('rayHit', () => {
  const table: HorizontalSceneSurface = {
    id: 'table-1', kind: 'table', shape: 'horizontal', y: 0.72,
    footprint: [{ x: -0.6, z: -0.6 }, { x: 0.6, z: -0.6 }, { x: 0.6, z: -1.4 }, { x: -0.6, z: -1.4 }],
  };
  const shelves: SceneObject = { label: 'storage', center: { x: -1.5, y: 1, z: -1 }, size: { width: 0.8, height: 2, depth: 0.4 } };

  it('says where a pointing ray lands and on what', () => {
    const hit = rayHit(viewer.head, { x: 0, y: -0.48, z: -1 }, [table], [shelves])!;
    expect(hit.name).toBe('table-1');
    expect(hit.kind).toBe('room');
    expect(hit.point.y).toBeCloseTo(0.72);
    const onShelves = rayHit(viewer.head, { x: -1.5, y: -0.2, z: -1 }, [table], [shelves])!;
    expect(onShelves).toMatchObject({ kind: 'object', label: 'storage' });
    expect(rayHit(viewer.head, { x: 0, y: 1, z: 0 }, [table], [shelves])).toBeUndefined();
  });
});
