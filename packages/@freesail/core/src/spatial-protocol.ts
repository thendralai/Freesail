// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The spatial part of the protocol (wire format only)
 *
 * The `spatial` block on createSurface and the `environment` block on actions
 * from headset clients, as they travel between agent, gateway and client.
 * The engine that acts on them (placement, comfort, the spatial model) is
 * the separate @freesail/xr package, used only by spatial renderers and
 * the gateway; 2D apps never need it.
 *
 * The agent decides *what*: it names an anchor, may say the surface is the
 * primary one there, and may ask for it upright or lying down. The headset
 * decides *where and how*. Nothing here carries a position, rotation, scale
 * or pose.
 */

/** Kinds of real-world object a surface can be attached to. */
export const ANCHOR_KINDS = ['table', 'wall', 'floor'] as const;
export type AnchorKind = (typeof ANCHOR_KINDS)[number];

/** Anchor keywords that are not a real-world object kind. */
export const ANCHOR_KEYWORDS = ['user', 'hand'] as const;
export type AnchorKeyword = (typeof ANCHOR_KEYWORDS)[number];

/**
 * How a surface is turned, when the agent needs to say: `vertical` stands it
 * up, `horizontal` lays it down. Left out, the headset decides: a surface
 * follows what it is attached to (lying on a table, upright on a wall or a
 * door, along a slope).
 */
export const SURFACE_ORIENTATIONS = ['vertical', 'horizontal'] as const;
export type SurfaceOrientation = (typeof SURFACE_ORIENTATIONS)[number];

/** Default anchor when the agent omits one. */
export const DEFAULT_ANCHOR: AnchorKeyword = 'user';

/**
 * What a surface is attached to, as written by the agent:
 * - `"user"` / `"hand"`
 * - a kind of real object: `"table"`, `"wall"`, `"floor"`
 * - a specific anchor target id from the environment, e.g. `"table-1"`, `"door-1"`
 * - `{ "beside": "<surfaceId>" }`
 */
export type AnchorSpec = AnchorKeyword | AnchorKind | string | { beside: string };

/**
 * The optional `spatial` block on createSurface. The agent sets these fields
 * only; it never supplies coordinates.
 */
export interface SpatialBlock {
  anchor?: AnchorSpec;
  /**
   * The main surface on its anchor: it gets the best spot there and the
   * others make room. One per anchor; a newer one takes over from an older.
   */
  primary?: boolean;
  /** Upright or lying down, when the agent needs to say; else the headset decides. */
  orientation?: SurfaceOrientation;
  /**
   * Not written any more (it was `primary`, `tool` or `reference`): only read
   * from surfaces kept before `primary`, where `"primary"` means `primary: true`.
   */
  role?: string;
}

/** An anchor spec normalised into a discriminated union. */
export type AnchorRequest =
  | { type: 'user' }
  | { type: 'hand' }
  | { type: 'kind'; kind: AnchorKind }
  | { type: 'target'; id: string }
  | { type: 'beside'; surfaceId: string };

/** A named thing in the room the agent may attach surfaces to. Names only. */
export interface AnchorTarget {
  id: string;
  /**
   * What it is: a table, wall or floor; 'point' for a spot the user picked
   * out in the room (point-1, ...); or the device's own word for anything
   * else it read (a door, a couch, a window), so kinds are open.
   */
  kind?: AnchorKind | AnchorKeyword | 'point' | (string & {});
  /**
   * `false` when nothing new can go there now: it is beside or behind the
   * user (or out of reach), and a surface anchored to it would be set down in
   * front of them instead. Absent when it can be used.
   */
  available?: false;
}

/** Input methods the device currently offers. */
export const INPUT_MODES = ['hands', 'controllers', 'gaze'] as const;
export type InputMode = (typeof INPUT_MODES)[number];

/**
 * A device profile id, e.g. `quest-3s` or `galaxy-xr`: lowercase letters,
 * digits and hyphens. Ids are open (a renderer for a new headset brings its
 * own); `generic` when the renderer does not know the device.
 */
export type DeviceProfileId = string;
/** What a device profile id must look like. */
export const DEVICE_PROFILE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * What the agent can plan for on any device, without knowing its name:
 * - `passthrough`: the user sees their room (mixed reality), so the agent can refer to real things;
 * - `narrow-view`: a small field of view (under about 80 degrees), so keep surfaces few and compact.
 */
export const DEVICE_TRAITS = ['passthrough', 'narrow-view'] as const;
export type DeviceTrait = (typeof DEVICE_TRAITS)[number];

export interface EnvironmentDevice {
  profile: DeviceProfileId;
  input: InputMode[];
  voice: boolean;
  /** Present when the device has any. */
  traits?: DeviceTrait[];
}

/**
 * The compact `environment` block that rides on every upstream action from a
 * spatial client. The gateway passes it through untouched and stores none of
 * it. It holds names only: no poses, distances or room geometry.
 */
/**
 * A spot the user picked out by pinching at the room. Names only: the point's
 * anchor target id, the table or wall it is on, or the label of the object
 * it is on (a couch, a toy), and how long ago.
 */
export interface PointedAt {
  id: string;
  on?: string;
  label?: string;
  secondsAgo: number;
}

export interface Environment {
  device: EnvironmentDevice;
  anchorTargets: AnchorTarget[];
  /** Id of the currently selected surface or component, if any. */
  selected?: string;
  /**
   * Spots the user picked out since their last turn (within the last minute),
   * oldest first, so "this" and "that" in what they say can be resolved. A
   * point is not a request: the agent looks at its photo only if the user's
   * words need it.
   */
  pointed?: PointedAt[];
}
