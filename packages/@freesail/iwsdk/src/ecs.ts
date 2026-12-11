// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail IWSDK — ECS components
 *
 * What the Lit renderer does with `data-freesail-*` attributes lives here as
 * entity components, so input systems and the IWSDK MCP inspector can map an
 * entity back to its surface and A2UI component.
 */

import { createComponent, Types } from '@iwsdk/core';

/** Tags an entity with the A2UI component that produced it. */
export const FreesailId = createComponent('FreesailId', {
  surfaceId: { type: Types.String, default: '' },
  componentId: { type: Types.String, default: '' },
  /** Instance key (differs from componentId inside templates). */
  key: { type: Types.String, default: '' },
  component: { type: Types.String, default: '' },
});

/** A surface root, placed by the spatial core. */
export const FreesailSurface = createComponent('FreesailSurface', {
  surfaceId: { type: Types.String, default: '' },
});

/**
 * A container that things can be moved into: which component types it takes
 * (from its definition), and which instance it is, so a drop on it becomes a
 * move in the host. Sized and centred on its entity, in its own plane.
 */
export const FreesailSlot = createComponent('FreesailSlot', {
  surfaceId: { type: Types.String, default: '' },
  /** Its instance key in its surface. */
  key: { type: Types.String, default: '' },
  /** Component types it takes, comma-separated (e.g. 'Card,Piece'). */
  accepts: { type: Types.String, default: '' },
  width: { type: Types.Float32, default: 0.3 },
  height: { type: Types.Float32, default: 0.3 },
});

/** Something the user can pick up and move into a container that takes it. */
export const FreesailToken = createComponent('FreesailToken', {
  /** Its component type ('Card', 'Piece'), matched against a container's `accepts`. */
  type: { type: Types.String, default: '' },
  /** For pieces: its variant (ball, marble, ...). */
  kind: { type: Types.String, default: '' },
  /** For pieces: its size, metres (its largest extent, at its size step). 0: the variant's usual size. */
  size: { type: Types.Float32, default: 0 },
  /** A flat token (a card): its face's size, metres, so carried things stop against it. 0: not flat. */
  width: { type: Types.Float32, default: 0 },
  height: { type: Types.Float32, default: 0 },
});

/**
 * A node of a virtual scene that is part of the room: a table to put things
 * on, a wall (a screen) to hang them on, or the floor. In VR the scene's own
 * furniture is the room the agent anchors to, as detected planes are in
 * mixed reality; set it on the node in the scene document
 * (`"FreesailAnchor": { "kind": "table" }`). Its size comes from its meshes.
 */
export const FreesailAnchor = createComponent('FreesailAnchor', {
  kind: { type: Types.Enum, enum: { Table: 'table', Wall: 'wall', Floor: 'floor' }, default: 'table' },
  /** What it is, in a word ('tea table', 'paper screen'), for the agent's spatial model. */
  label: { type: Types.String, default: '' },
  /**
   * The scene's own word for it, as a headset's semantic label is the
   * device's ('desk', 'chest', 'door'): it is reported by that word, so the
   * agent can name it (`chest-1`, `door-1`); a word that means a table, wall
   * or floor makes it one. Left empty, it is reported by its kind.
   */
  name: { type: Types.String, default: '' },
});
