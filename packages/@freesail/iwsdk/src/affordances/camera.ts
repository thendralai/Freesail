// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The headset camera through IWSDK's camera feature
 *
 * A PhotoCamera for @freesail/xr's host: the stream runs (through IWSDK's
 * CameraSource) only while the user allows photos, and each capture is a
 * frame encoded by @freesail/xr's `encodePhoto` (shrunk, the pointed spot
 * ringed). Only a camera that sees the room is used: never a virtual one
 * (Quest Browser lists the user's avatar camera first).
 */

import { CameraFacing, CameraSource, CameraState, CameraSystem, CameraUtils, type CameraDeviceInfo, type Entity, type World } from '@iwsdk/core';
import { DEFAULT_CAMERA_FOV, encodePhoto, type CapturedPhoto, type PhotoCamera, type PhotoCameraState, type PhotoMark } from '@freesail/xr';
import { isMetaBrowser } from '../meta-devices.js';

/** Cameras that show something other than the room. */
const VIRTUAL_CAMERA = /avatar|virtual|persona/i;

/**
 * The camera that sees the room, or null if there is none:
 * - never one labelled as a virtual or avatar camera;
 * - one labelled as facing the world (back, environment, rear) if there is one;
 * - in Meta's browser, never the first listed: on Quest that is the avatar
 *   camera, and the passthrough cameras (left eye, then right) follow it;
 * - otherwise the first real one.
 */
export function chooseRoomCamera(devices: readonly CameraDeviceInfo[], userAgent: string): string | null {
  const meta = isMetaBrowser(userAgent);
  const real = devices.filter((d, i) => !VIRTUAL_CAMERA.test(d.label) && !(meta && i === 0));
  return (real.find((d) => d.facing === CameraFacing.Back) ?? real[0])?.deviceId ?? null;
}

export class ViewCamera implements PhotoCamera {
  private entity: Entity | null = null;
  private choosing = false;
  private failed = false;

  constructor(private readonly world: World, readonly fovDeg = DEFAULT_CAMERA_FOV) {}

  get state(): PhotoCameraState {
    if (this.failed) return 'unavailable';
    if (this.choosing) return 'starting';
    if (!this.entity) return 'off';
    const s = this.entity.getValue(CameraSource, 'state');
    if (s === CameraState.Active) return 'on';
    if (s === CameraState.Error) return 'unavailable';
    return 'starting';
  }

  enable(): void {
    if (this.entity || this.choosing || typeof document === 'undefined') return;
    this.choosing = true;
    this.failed = false;
    // Which camera: IWSDK would take the first listed, which on Quest is the avatar camera.
    CameraUtils.getDevices()
      .then((devices) => {
        if (!this.choosing) return; // turned off meanwhile
        this.choosing = false;
        const deviceId = chooseRoomCamera(devices, globalThis.navigator?.userAgent ?? '');
        if (!deviceId) {
          console.warn('[Freesail] no camera that sees the room:', devices.map((d) => d.label));
          this.failed = true;
          return;
        }
        // Apps need not turn on IWSDK's camera feature themselves.
        if (!this.world.hasComponent(CameraSource)) this.world.registerComponent(CameraSource);
        if (!this.world.hasSystem(CameraSystem)) this.world.registerSystem(CameraSystem);
        const entity = this.world.createEntity();
        entity.addComponent(CameraSource, { deviceId, width: 1280, height: 960, frameRate: 15 });
        this.entity = entity;
      })
      .catch((err: unknown) => {
        console.warn('[Freesail] camera unavailable:', err);
        this.choosing = false;
        this.failed = true;
      });
  }

  disable(): void {
    this.choosing = false;
    this.entity?.destroy();
    this.entity = null;
  }

  capture(markFor?: (aspect: number) => PhotoMark | null): CapturedPhoto | null {
    if (!this.entity || this.state !== 'on') return null;
    const frame = CameraUtils.captureFrame(this.entity);
    return frame ? encodePhoto(frame, markFor) : null;
  }
}
