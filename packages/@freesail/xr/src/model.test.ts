// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SPATIAL_PERMISSIONS,
  NO_SPATIAL_PERMISSIONS,
  buildSpatialModel,
  gazeTarget,
  parseSpatialPermissions,
  trackGaze,
  whereabouts,
  type HorizontalSceneSurface,
  type SceneObject,
  type SpatialModelInput,
  type VerticalSceneSurface,
  type ViewerState,
} from './index.js';

// The user sits at the origin, eyes at 1.2 m, facing -z.
const viewer: ViewerState = { head: { x: 0, y: 1.2, z: 0 }, forward: { x: 0, y: 0, z: -1 } };
const floor: HorizontalSceneSurface = {
  id: 'floor-1', kind: 'floor', shape: 'horizontal', y: 0,
  footprint: [{ x: -2, z: 1 }, { x: 2, z: 1 }, { x: 2, z: -3 }, { x: -2, z: -3 }],
};
const table: HorizontalSceneSurface = {
  id: 'table-1', kind: 'table', shape: 'horizontal', y: 0.72,
  footprint: [{ x: -0.6, z: -0.6 }, { x: 0.6, z: -0.6 }, { x: 0.6, z: -1.4 }, { x: -0.6, z: -1.4 }],
};
const wall: VerticalSceneSurface = {
  id: 'wall-1', kind: 'wall', shape: 'vertical',
  center: { x: 0, y: 1.3, z: -3 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 2, bottomY: 0, topY: 2.6,
};
const couch: SceneObject = { label: 'couch', center: { x: 1.6, y: 0.4, z: 0 }, size: { width: 2, height: 0.8, depth: 0.9 } };

function input(over: Partial<SpatialModelInput> = {}): SpatialModelInput {
  return {
    now: 100_000,
    permissions: { room: true, position: true, gaze: true, view: false },
    profile: 'quest-3s',
    input: ['hands'],
    fovH: 96,
    viewer,
    scene: [floor, table, wall],
    objects: [couch],
    surfaces: [{ surfaceId: 'cards', position: { x: 0, y: 0.72, z: -1 }, targetId: 'table-1', mode: 'surface', userPlaced: false, radius: 0.3 }],
    gaze: { mode: 'head', target: 'cards', spans: [{ target: 'cards', from: 95_000, to: 99_500 }, { target: 'couch', from: 80_000, to: 80_300 }] },
    ...over,
  };
}

describe('permissions', () => {
  it('defaults to the room and position, nothing that watches the user', () => {
    expect(DEFAULT_SPATIAL_PERMISSIONS).toEqual({ room: true, position: true, gaze: false, view: false });
  });

  it('reads stored choices, ignoring anything malformed', () => {
    expect(parseSpatialPermissions({ gaze: true, view: 'yes', other: true })).toEqual({ ...DEFAULT_SPATIAL_PERMISSIONS, gaze: true });
    expect(parseSpatialPermissions(null, NO_SPATIAL_PERMISSIONS)).toEqual(NO_SPATIAL_PERMISSIONS);
  });
});

describe('whereabouts', () => {
  it('describes a point as the user would: distance, bearing (right positive) and a word', () => {
    expect(whereabouts({ x: 0, y: 0.72, z: -2 }, viewer, 0)).toEqual({ distance: 2, bearing: 0, direction: 'ahead', height: 0.72 });
    expect(whereabouts({ x: 1, y: 0, z: 0 }, viewer, 0)).toMatchObject({ bearing: 90, direction: 'right' });
    expect(whereabouts({ x: -1, y: 0, z: -1 }, viewer, 0)).toMatchObject({ bearing: -45, direction: 'ahead-left' });
    expect(whereabouts({ x: 0, y: 0, z: 2 }, viewer, 0).direction).toBe('behind');
  });
});

describe('buildSpatialModel', () => {
  it('describes the room, the user, their gaze, and the agent\'s surfaces', () => {
    const m = buildSpatialModel(input());
    expect(m.room!.floor).toEqual({ width: 4, depth: 4, area: 16 });
    expect(m.room!.surfaces.map((s) => s.id)).toEqual(['table-1', 'wall-1']); // nearest first, no floor
    expect(m.room!.surfaces[0]).toMatchObject({ kind: 'table', direction: 'ahead', height: 0.72, size: { width: 1.2, depth: 0.8 } });
    expect(m.room!.objects[0]).toMatchObject({ label: 'couch', direction: 'right' });
    expect(m.user).toEqual({ posture: 'seated', eyeHeight: 1.2, facing: 'table-1', nearestWall: { id: 'wall-1', distance: 3 } });
    expect(m.gaze!.target).toBe('cards');
    expect(m.gaze!.recent).toEqual([{ target: 'cards', seconds: 4.5, secondsAgo: 1 }]); // the couch was only a glance
    expect(m.surfaces[0]).toMatchObject({ surfaceId: 'cards', on: 'table-1', placedBy: 'headset', inView: true });
  });

  it('leaves out what the user does not allow, and says so', () => {
    const m = buildSpatialModel(input({ permissions: DEFAULT_SPATIAL_PERMISSIONS }));
    expect(m.gaze).toBeUndefined();
    expect(m.view).toEqual({ attached: false, unavailable: 'not allowed' });
    expect(m.withheld.sort()).toEqual(['gaze', 'view']);
    // The agent's own surfaces are always there.
    expect(m.surfaces).toHaveLength(1);
  });

  it('lists the points the user picked out, and says when a photo of one is attached', () => {
    const m = buildSpatialModel(input({
      permissions: { room: true, position: true, gaze: false, view: true },
      points: [{ id: 'point-1', position: { x: 0.2, y: 0.75, z: -1 }, on: 'table-1', createdAt: 90_000, photo: true }],
      view: { attached: true, focus: 'point-1', secondsAgo: 10 },
    }));
    expect(m.points).toEqual([{ id: 'point-1', on: 'table-1', secondsAgo: 10, photo: true, distance: 1, bearing: 11, direction: 'ahead', height: 0.75 }]);
    expect(m.view).toEqual({ attached: true, focus: 'point-1', secondsAgo: 10 });
  });

  it('never says a photo exists when the camera is not allowed', () => {
    const m = buildSpatialModel(input({ points: [{ id: 'point-1', position: { x: 0, y: 1, z: -1 }, createdAt: 99_000, photo: true }] }));
    expect(m.points![0]!.photo).toBe(false);
  });

  it('gives only what was asked for', () => {
    const m = buildSpatialModel(input({ include: ['position'] }));
    expect(m.room).toBeUndefined();
    expect(m.gaze).toBeUndefined();
    expect(m.user).toBeDefined();
    expect(m.withheld).toEqual([]);
  });

  it('says nothing about hand gestures (not exposed to agents)', () => {
    const json = JSON.stringify(buildSpatialModel(input()));
    expect(json).not.toContain('"hands":{'); // (the device's input mode may still be "hands")
    expect(json).not.toContain('gesture');
  });

  it('never contains raw coordinates', () => {
    const json = JSON.stringify(buildSpatialModel(input()));
    for (const key of ['"x"', '"y"', '"z"', '"position":{', 'quaternion', 'forward']) expect(json).not.toContain(key);
  });
});

describe('gazeTarget', () => {
  it('finds what the user looks at: the agent\'s surface before the room behind it', () => {
    const down = { head: viewer.head, forward: { x: 0, y: -0.48, z: -1 } };
    expect(gazeTarget(down, [floor, table, wall], [couch], input().surfaces)).toBe('cards');
    expect(gazeTarget(viewer, [floor, table, wall], [couch], [])).toBe('wall-1');
    expect(gazeTarget({ head: viewer.head, forward: { x: 1, y: -0.4, z: 0 } }, [floor, wall], [couch], [])).toBe('couch');
  });
});

describe('trackGaze', () => {
  it('keeps what the user dwelt on and drops passing glances', () => {
    const spans: Array<{ target: string; from: number; to: number }> = [];
    for (let t = 0; t <= 2000; t += 200) trackGaze(spans, 'cards', t);
    trackGaze(spans, 'couch', 2200); // a glance
    for (let t = 2400; t <= 4000; t += 200) trackGaze(spans, 'wall-1', t);
    expect(spans.map((s) => s.target)).toEqual(['cards', 'wall-1']);
    expect(spans[0]).toEqual({ target: 'cards', from: 0, to: 2000 });
  });
});
