// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { afterEach, describe, it, expect } from 'vitest';
import { BoxGeometry, Box3, Group, Mesh, MeshStandardMaterial, PerspectiveCamera, PointLight, Vector3 } from '@iwsdk/core';
import { ModelLook, dropLightsAndCameras, hasModel, setModelLoader, useCatalogModels } from './models.js';

/** A model made at 2 × 0.5 × 1 units (glTF: Y up), off-centre, like a tray from a generator. */
function trayModel(): Group {
  const g = new Group();
  const mesh = new Mesh(new BoxGeometry(2, 0.5, 1), new MeshStandardMaterial({ color: '#8b5a2b' }));
  mesh.position.set(3, 0.25, 0);
  g.add(mesh);
  return g;
}

const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  useCatalogModels({});
  setModelLoader(null);
});

describe('catalog models', () => {
  it('draws nothing of its own for a part without a model', () => {
    expect(hasModel('slot.tray')).toBe(false);
    const look = new ModelLook('slot.tray', () => { throw new Error('no model to show'); });
    expect(look.ready).toBe(false);
    expect(look.object.children).toHaveLength(0);
  });

  it('fits a tray model across its slot, lying in it, its up out of the surface', async () => {
    useCatalogModels({ 'slot.tray': { url: 'test://tray.glb' } });
    setModelLoader(async () => trayModel());
    let shown = false;
    const look = new ModelLook('slot.tray', () => { shown = true; });
    look.fitTo({ x: 0.6, y: 0.4, z: 0 });
    await settle();
    expect(shown).toBe(true);
    look.object.updateMatrixWorld(true);
    const b = new Box3().setFromObject(look.object);
    const size = b.getSize(new Vector3());
    expect(size.x).toBeCloseTo(0.6);
    expect(size.y).toBeCloseTo(0.4);
    // The model's height (0.5 of 2 wide) rises out of the surface, in proportion.
    expect(size.z).toBeCloseTo(0.5 * 0.3);
    expect(b.getCenter(new Vector3()).x).toBeCloseTo(0);
    // Its inside floor (15% up) on the slot's plane.
    expect(b.min.z).toBeCloseTo(-0.15 * size.z);
  });

  it('tints a piece model with the piece colour, without changing other copies', async () => {
    const shared = new MeshStandardMaterial({ color: '#ffffff' });
    useCatalogModels({ 'piece.marble': { url: 'test://marble.glb' } });
    setModelLoader(async () => { const g = new Group(); g.add(new Mesh(new BoxGeometry(1, 1, 1), shared)); return g; });
    const look = new ModelLook('piece.marble', () => {});
    look.fitTo({ x: 0.03, y: 0.03, z: 0.03 });
    look.tint('#3d7bd9');
    await settle();
    let color = '';
    look.object.traverse((o) => { if (o instanceof Mesh) color = (o.material as MeshStandardMaterial).color.getHexString(); });
    expect(color).toBe('3d7bd9');
    expect(shared.color.getHexString()).toBe('ffffff');
  });

  it('keeps the built shape when the model fails to load', async () => {
    useCatalogModels({ 'piece.ball': { url: 'test://missing.glb' } });
    setModelLoader(async () => { throw new Error('404'); });
    let shown = false;
    const look = new ModelLook('piece.ball', () => { shown = true; });
    await settle();
    expect(shown).toBe(false);
    expect(look.ready).toBe(false);
  });

  it('leaves out a model\'s own lights and cameras', () => {
    const scene = new Group();
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    mesh.add(new PointLight());
    scene.add(mesh, new PerspectiveCamera());
    dropLightsAndCameras(scene);
    const kinds: string[] = [];
    scene.traverse((o) => kinds.push(o.type));
    expect(kinds).toEqual(['Group', 'Mesh']);
  });
});
