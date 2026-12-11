// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Freesail XR — device profiles and comfort limits
 *
 * Comfort limits and sizing are per-device, not constants. The renderer
 * knows which device it runs on and supplies its profile (XRPlatform's
 * `profile`): one of the presets here, or its own made with `deviceProfile`.
 * Unknown devices get `generic`. The agent never needs the name: it gets the
 * profile id plus traits it can plan for (passthrough, a narrow view).
 */

import type { DeviceProfileId, DeviceTrait, InputMode } from './types.js';

export interface ComfortLimits {
  /** Distance from the head, metres. */
  minDistance: number;
  maxDistance: number;
  /** Nothing new spawns closer than this, metres. */
  spawnMinDistance: number;
  /** Primary content stays within this horizontal angle of gaze, degrees. */
  maxYawDeg: number;
  /**
   * Nothing new is placed further than this to either side of where the user
   * faces, degrees: beside and behind the user is never a place for content.
   */
  maxPlaceYawDeg: number;
  /** Vertical band for primary content, degrees above / below gaze. */
  maxPitchUpDeg: number;
  maxPitchDownDeg: number;
  /** Surfaces and interactive entities in view. */
  maxSurfaces: number;
  maxInteractive: number;
  /** No surface moves faster than this unless grabbed, m/s. */
  maxSpeed: number;
}

export interface DeviceProfile {
  id: DeviceProfileId;
  /** Field of view, degrees. */
  fovH: number;
  fovV: number;
  /** Comfortable reach when seated, metres. Near gestures apply inside it. */
  reach: number;
  /**
   * Multiplier on all semantic sizes (see comfort.ts): lower pixels-per-degree
   * displays need everything a little bigger. Starting values: tune on the device.
   */
  sizeScale: number;
  comfort: ComfortLimits;
}

const SEATED_COMFORT: ComfortLimits = {
  minDistance: 0.5,
  maxDistance: 3.0,
  spawnMinDistance: 0.6,
  maxYawDeg: 30,
  maxPlaceYawDeg: 60,
  maxPitchUpDeg: 15,
  maxPitchDownDeg: 40,
  maxSurfaces: 4,
  maxInteractive: 12,
  maxSpeed: 0.5,
};

/**
 * Presets for the devices Freesail has been tuned on, and `generic`. They
 * are data: any renderer may use them, and a renderer for another device
 * makes its own with `deviceProfile`.
 */
export const DEVICE_PROFILES = {
  // Quest 3S: about 20 pixels per degree (Fresnel lenses); Quest 3: about 25.
  'quest-3s': { id: 'quest-3s', fovH: 96, fovV: 90, reach: 0.6, sizeScale: 1.15, comfort: SEATED_COMFORT },
  'quest-3': { id: 'quest-3', fovH: 110, fovV: 96, reach: 0.6, sizeScale: 1.0, comfort: SEATED_COMFORT },
  'meta-vr-glasses': { id: 'meta-vr-glasses', fovH: 70, fovV: 66, reach: 0.6, sizeScale: 1.0, comfort: { ...SEATED_COMFORT, maxYawDeg: 25 } },
  generic: { id: 'generic', fovH: 90, fovV: 90, reach: 0.6, sizeScale: 1.15, comfort: SEATED_COMFORT },
} satisfies Record<string, DeviceProfile>;

/** Features the WebXR session granted, as seen by the renderer. */
export interface GrantedFeatures {
  /** The session is immersive-ar (passthrough). */
  passthrough: boolean;
  /** Eye-gaze input is available (gaze + pinch). */
  eyeGaze: boolean;
  /** Live depth sensing was granted. */
  depthSensing: boolean;
  handTracking: boolean;
  controllers: boolean;
}

/** The parts of a WebXR session (XRSession) that say what was granted. */
export interface XRSessionLike {
  environmentBlendMode?: string;
  enabledFeatures?: readonly string[];
  inputSources?: Iterable<{ targetRayMode?: string; hand?: unknown; gamepad?: unknown }>;
}

/** What a WebXR session granted: passthrough, eye gaze, depth, hands, controllers. */
export function grantedFeatures(session: XRSessionLike): GrantedFeatures {
  const enabled = session.enabledFeatures ?? [];
  const sources = Array.from(session.inputSources ?? []);
  return {
    passthrough: session.environmentBlendMode !== undefined && session.environmentBlendMode !== 'opaque',
    eyeGaze: sources.some((s) => s.targetRayMode === 'gaze' || s.targetRayMode === 'transient-pointer'),
    depthSensing: enabled.includes('depth-sensing'),
    handTracking: sources.some((s) => s.hand != null) || enabled.includes('hand-tracking'),
    controllers: sources.some((s) => s.gamepad != null && s.hand == null),
  };
}

/**
 * A profile for a device without a preset: its id and field of view, and
 * anything else that differs from `generic` (size scale, reach, comfort).
 */
export function deviceProfile(spec: Pick<DeviceProfile, 'id' | 'fovH' | 'fovV'> & Partial<Omit<DeviceProfile, 'comfort'>> & { comfort?: Partial<ComfortLimits> }): DeviceProfile {
  const base = DEVICE_PROFILES.generic;
  return { ...base, ...spec, comfort: { ...base.comfort, ...spec.comfort } };
}

/** A horizontal field of view below this is a narrow view, degrees. */
export const NARROW_VIEW_DEG = 80;

/** What the agent can plan for on this device, whatever its name. */
export function deviceTraits(profile: DeviceProfile, features: GrantedFeatures): DeviceTrait[] {
  const traits: DeviceTrait[] = [];
  if (features.passthrough) traits.push('passthrough');
  if (profile.fovH < NARROW_VIEW_DEG) traits.push('narrow-view');
  return traits;
}

/** Input modes to report in the environment block. */
export function inputModesFor(features: GrantedFeatures): InputMode[] {
  const modes: InputMode[] = [];
  if (features.handTracking) modes.push('hands');
  if (features.controllers) modes.push('controllers');
  if (features.eyeGaze) modes.push('gaze');
  return modes;
}
