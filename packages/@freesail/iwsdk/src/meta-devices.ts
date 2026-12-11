// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Which Meta device this is
 *
 * IWSDK runs in any WebXR browser, so the device is only taken to be a Meta
 * one in Meta's own browser (Quest Browser). There, the WebXR features the
 * session granted tell the devices apart: eye-gaze input means Meta VR
 * Glasses; passthrough with live depth, a Quest 3; passthrough without it, a
 * Quest 3S (unless the browser names the 3S). Anywhere else the profile is
 * `generic`, and an app that knows better passes `device` to FreesailXR.
 */

import { DEVICE_PROFILES, type DeviceProfile, type GrantedFeatures } from '@freesail/xr';

/** Whether the page is running in Meta's browser on a Meta headset. */
export function isMetaBrowser(userAgent: string): boolean {
  return /OculusBrowser|MetaQuest|\bQuest\b/i.test(userAgent);
}

/** The device profile in an IWSDK app: a Meta device in Meta's browser, otherwise `generic`. */
export function metaDeviceProfile(features: GrantedFeatures, userAgent: string): DeviceProfile {
  if (!isMetaBrowser(userAgent)) return DEVICE_PROFILES.generic;
  if (features.eyeGaze) return DEVICE_PROFILES['meta-vr-glasses'];
  if (/Quest 3S/i.test(userAgent)) return DEVICE_PROFILES['quest-3s'];
  if (features.passthrough && features.depthSensing) return DEVICE_PROFILES['quest-3'];
  if (features.passthrough) return DEVICE_PROFILES['quest-3s'];
  return DEVICE_PROFILES.generic;
}
