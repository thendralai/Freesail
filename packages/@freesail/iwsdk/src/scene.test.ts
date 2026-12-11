// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, World, type Entity } from '@iwsdk/core';
import { TargetIdAllocator } from '@freesail/xr';
import { FreesailAnchor } from './ecs.js';
import { readRoom } from './scene.js';
import { depthBehind } from './freesail-xr.js';
import { SphereGeometry } from '@iwsdk/core';

/** A garden in VR: the furniture of the scene, marked, is the room. */
function garden(extra: (box: (w: number, h: number, d: number, x: number, y: number, z: number, kind: 'table' | 'wall' | 'floor', yaw?: number, name?: string) => Entity) => Entity[] = () => []): Entity[] {
  const world = new World();
  world.registerComponent(FreesailAnchor);
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, kind: 'table' | 'wall' | 'floor', yaw = 0, name = '') => {
    const root = new Group();
    const mesh = new Mesh(new BoxGeometry(w, h, d), new MeshBasicMaterial());
    root.add(mesh);
    root.position.set(x, y, z);
    root.rotation.y = yaw;
    const e = world.createTransformEntity(root);
    e.addComponent(FreesailAnchor, { kind, ...(name ? { name } : {}) });
    return e;
  };
  return [
    box(1.2, 0.05, 0.7, 0, 0.7, -0.75, 'table'), // a tea table, its top at 0.725 m
    box(2.4, 1.6, 0.04, 0, 1.0, -2.4, 'wall'), // a paper screen ahead
    box(1.8, 1.6, 0.04, 2.2, 1.0, -1.5, 'wall', Math.PI / 2), // a screen to the right, turned
    box(10, 0.02, 10, 0, -0.01, 0, 'floor'), // the ground, its top at 0
    ...extra(box),
  ];
}

describe('a virtual scene as the room', () => {
  it('reports its marked table, screens and ground as anchor targets, as the headset reports real ones', () => {
    const { surfaces } = readRoom([], [], new TargetIdAllocator(), undefined, garden());
    const kinds = surfaces.map((s) => s.kind).sort();
    expect(kinds).toEqual(['floor', 'table', 'wall', 'wall']);
    const table = surfaces.find((s) => s.kind === 'table')!;
    expect(table.shape).toBe('horizontal');
    expect((table as { y: number }).y).toBeCloseTo(0.725, 2);
    const floor = surfaces.find((s) => s.kind === 'floor')!;
    expect((floor as { y: number }).y).toBeCloseTo(0, 2);
    const walls = surfaces.filter((s) => s.kind === 'wall') as Array<{ center: { x: number; z: number }; normal: { x: number; z: number }; halfWidth: number }>;
    const ahead = walls.find((w) => w.center.z < -2)!;
    expect(Math.abs(ahead.normal.z)).toBeCloseTo(1, 3);
    expect(ahead.halfWidth).toBeCloseTo(1.2, 2);
    const right = walls.find((w) => w.center.x > 2)!;
    expect(Math.abs(right.normal.x)).toBeCloseTo(1, 3); // turned with its node
    expect(right.halfWidth).toBeCloseTo(0.9, 2);
  });
});

describe('a virtual scene\'s own names for things', () => {
  it('reports a named node by its name, as a headset reports a labelled one: a chest, a door, a desk', () => {
    const { surfaces, objects } = readRoom([], [], new TargetIdAllocator(), undefined, garden((box) => [
      box(0.7, 0.4, 0.45, 1.2, 0.35, -1.0, 'table', 0, 'chest'), // a chest, its top at 0.55 m
      box(0.8, 1.8, 0.04, -0.6, 0.95, -2.6, 'wall', 0, 'door'),
      box(0.6, 0.04, 0.5, -1.3, 0.76, -1.2, 'table', 0, 'desk'),
    ]));
    const ids = surfaces.map((s) => s.id).sort();
    expect(ids).toContain('chest-1');
    expect(ids).toContain('door-1');
    // A desk is a table, as WebXR's label is.
    expect(surfaces.filter((s) => s.kind === 'table').length).toBe(2);
    expect(surfaces.find((s) => s.id === 'chest-1')!.shape).toBe('horizontal');
    expect(surfaces.find((s) => s.id === 'door-1')!.shape).toBe('vertical');
    expect(objects.map((o) => o.label)).toContain('chest');
  });
});

describe('how far a surface\'s drawing reaches behind its face', () => {
  it('a ball centred on it reaches half its size behind; flat panels nothing; unseen hit areas are left out', () => {
    const content = new Group();
    content.rotation.x = -Math.PI / 2; // lying flat, as a surface on a table is drawn
    content.position.set(0.3, 0.75, -0.6);
    const panel = new Mesh(new BoxGeometry(0.4, 0.3, 0), new MeshBasicMaterial());
    content.add(panel);
    expect(depthBehind(content)).toBeCloseTo(0, 6);
    const marble = new Mesh(new SphereGeometry(0.015, 8, 6), new MeshBasicMaterial());
    marble.position.set(0.1, 0, 0);
    content.add(marble);
    expect(depthBehind(content)).toBeCloseTo(0.015, 4);
    const hit = new Mesh(new SphereGeometry(0.05, 8, 6), new MeshBasicMaterial({ visible: false }));
    hit.name = 'hit-area';
    content.add(hit);
    expect(depthBehind(content)).toBeCloseTo(0.015, 4);
    marble.visible = false;
    expect(depthBehind(content)).toBeCloseTo(0, 6);
  });
});
