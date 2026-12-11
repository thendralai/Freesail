// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The catalog's 3D models
 *
 * Some parts are drawn with 3D models instead of built shapes: a `Slot` tray
 * as a real wooden tray, a `Piece` marble as a glass marble. The models are
 * part of the catalog, like its code: glTF (`.glb`, KTX2 textures welcome),
 * in the package's `models/` folder, loaded on the headset with IWSDK's
 * AssetManager. The agent never names one and the gateway never sees one:
 * the agent sends `{ "component": "Slot", "variant": "tray" }` as before.
 *
 * A part shows its built shape until its model has loaded, and keeps it if
 * the model is missing or fails. The model is fitted to the part's size
 * (`fitModel` in @freesail/xr), whatever size it was made at.
 *
 * Model files are glTF's usual way up: +Y up, facing +Z. A tray or a bucket is
 * turned so its up rises out of the surface it lies on; a piece stands as
 * made.
 */

import { AssetManager, Box3, Color, Group as ThreeGroup, Mesh, type Object3D } from '@iwsdk/core';
import { fitModel, type ModelFit, type ModelRest, type PieceVariant, type SlotVariant, type Vec3 } from '@freesail/xr';

/** A part a model can draw: a kind of Slot, or a kind of Piece. */
export type ModelPart = `slot.${SlotVariant}` | `piece.${PieceVariant}`;

export interface ModelSpec {
  /** Where the file is served from. */
  url: string;
  /** How it fills its part. Default: trays stretch, the rest keep their proportions. */
  fit?: ModelFit;
  /** Where it sits. Default: trays and vessels on their base, pieces centred. */
  rest?: ModelRest;
  /** How far up its inside floor is, as a fraction of its depth (trays, buckets). Default 0.15 for a tray, else 0. */
  floor?: number;
  /** Tinted with the component's colour (a piece's colour means something). Default: pieces yes, slots no. */
  tint?: boolean;
}

/**
 * The catalog's own models. To draw a part with one, put its file in the
 * package's `models/` folder and add a line here, e.g.
 * `'slot.tray': { url: new URL('../models/slot-tray.glb', import.meta.url).href }`
 * (a literal `new URL`, so bundlers ship the file).
 */
const CATALOG_MODELS: Partial<Record<ModelPart, ModelSpec>> = {};

let models: Partial<Record<ModelPart, ModelSpec>> = { ...CATALOG_MODELS };

/**
 * Try models before they are part of the catalog: from the app that makes
 * them, say. For development; a shipped catalog has its models built in.
 * Parts already drawn keep their look; new ones use these.
 */
export function useCatalogModels(extra: Partial<Record<ModelPart, ModelSpec>>): void {
  models = { ...CATALOG_MODELS, ...extra };
}

/** Whether a part is drawn with a model. */
export function hasModel(part: ModelPart): boolean {
  return models[part] !== undefined;
}

/** Loads a model file into a fresh scene graph of its own. */
export type ModelLoader = (url: string) => Promise<Object3D>;

const assetLoader: ModelLoader = async (url) => {
  await AssetManager.loadGLTF(url, url);
  const gltf = AssetManager.getGLTF(url);
  if (!gltf) throw new Error(`model not loaded: ${url}`);
  return gltf.scene;
};

let loader: ModelLoader = assetLoader;

/** Load models some other way (tests); `null` goes back to IWSDK's AssetManager. */
export function setModelLoader(next: ModelLoader | null): void {
  loader = next ?? assetLoader;
}

const isSlot = (part: ModelPart) => part.startsWith('slot.');

/**
 * A model's own lights and cameras are left out: a light in three.js lights the whole
 * scene, not just its model, and costs every lit surface each frame (ten marbles with a
 * light each would be ten lights). Parts are lit by the app; a glow is an emissive material.
 */
export function dropLightsAndCameras(scene: Object3D): void {
  const extra: Object3D[] = [];
  scene.traverse((o) => {
    if ((o as { isLight?: boolean }).isLight || (o as { isCamera?: boolean }).isCamera) extra.push(o);
  });
  for (const o of extra) o.removeFromParent();
}

const box = new Box3();

/**
 * A part's model: an object to add where the built shape is. Call `fitTo`
 * whenever the part's size changes; `onReady` fires once the model shows, so
 * the part can hide its built shape.
 */
export class ModelLook {
  readonly object = new ThreeGroup();
  private readonly spec: ModelSpec | undefined;
  private model: Object3D | null = null;
  private own: { min: Vec3; max: Vec3 } | null = null;
  private size: Vec3 | null = null;
  private color: string | null = null;
  private disposed = false;

  constructor(readonly part: ModelPart, onReady: () => void) {
    this.spec = models[part];
    if (!this.spec) return;
    loader(this.spec.url).then((scene) => {
      if (this.disposed) return;
      dropLightsAndCameras(scene);
      // Trays and buckets: the model's up rises out of the surface (+Z).
      const turned = new ThreeGroup();
      if (isSlot(part)) turned.rotation.x = Math.PI / 2;
      turned.add(scene);
      turned.updateMatrixWorld(true);
      box.setFromObject(turned);
      if (box.isEmpty()) return;
      this.own = { min: { x: box.min.x, y: box.min.y, z: box.min.z }, max: { x: box.max.x, y: box.max.y, z: box.max.z } };
      this.model = turned;
      this.object.add(turned);
      this.applyTint();
      this.fit();
      onReady();
    }, () => { /* missing or broken: the built shape stays */ });
  }

  /** Shown: loaded and in place. */
  get ready(): boolean {
    return this.model !== null;
  }

  /** The part's size, metres in its own frame (x across, y up the surface, z out of it). */
  fitTo(size: Vec3): void {
    const s = this.size;
    if (s && Math.abs(s.x - size.x) < 1e-4 && Math.abs(s.y - size.y) < 1e-4 && Math.abs(s.z - size.z) < 1e-4) return;
    this.size = { ...size };
    this.fit();
  }

  /** The component's colour, for models that are tinted with it. */
  tint(color: string): void {
    if (this.color === color) return;
    this.color = color;
    this.applyTint();
  }

  private fit(): void {
    if (!this.model || !this.own || !this.size || !this.spec) return;
    const slot = isSlot(this.part);
    const fit = this.spec.fit ?? (this.part === 'slot.tray' ? 'stretch' : 'contain');
    const rest = this.spec.rest ?? (slot ? 'base' : 'centre');
    const floor = this.spec.floor ?? (this.part === 'slot.tray' ? 0.15 : 0);
    const p = fitModel(this.own, this.size, fit, rest, floor);
    this.object.scale.set(p.scale.x, p.scale.y, p.scale.z);
    this.object.position.set(p.offset.x, p.offset.y, p.offset.z);
  }

  private applyTint(): void {
    if (!this.model || !this.color || !(this.spec?.tint ?? !isSlot(this.part))) return;
    const color = new Color(this.color);
    this.model.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      // Materials are shared between copies of a model: tint a copy of its own.
      const materials = Array.isArray(o.material) ? o.material : [o.material];
      const tinted = materials.map((m) => {
        const own = m.userData['freesailTinted'] ? m : m.clone();
        own.userData['freesailTinted'] = true;
        if ('color' in own && own.color instanceof Color) own.color.copy(color);
        return own;
      });
      o.material = Array.isArray(o.material) ? tinted : tinted[0]!;
    });
  }

  dispose(): void {
    this.disposed = true;
    this.model?.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m.userData['freesailTinted']) m.dispose();
    });
    this.object.removeFromParent();
  }
}
