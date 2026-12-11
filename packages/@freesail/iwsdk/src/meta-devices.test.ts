// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { metaDeviceProfile } from './meta-devices.js';

const QUEST_BROWSER = 'Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/40.0 Chrome/132.0 VR Safari/537.36';
const DESKTOP_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0 Safari/537.36';
const base = { passthrough: true, eyeGaze: false, depthSensing: false, handTracking: true, controllers: false };

describe('metaDeviceProfile', () => {
  it('tells Meta devices apart by what the session granted, in Meta\'s browser', () => {
    expect(metaDeviceProfile(base, QUEST_BROWSER).id).toBe('quest-3s');
    expect(metaDeviceProfile({ ...base, depthSensing: true }, QUEST_BROWSER).id).toBe('quest-3');
    expect(metaDeviceProfile({ ...base, eyeGaze: true }, QUEST_BROWSER).id).toBe('meta-vr-glasses');
    expect(metaDeviceProfile({ ...base, passthrough: false }, QUEST_BROWSER).id).toBe('generic');
  });

  it('believes the browser when it names the Quest 3S', () => {
    expect(metaDeviceProfile({ ...base, depthSensing: true }, QUEST_BROWSER.replace('Quest 3)', 'Quest 3S)')).id).toBe('quest-3s');
  });

  it('never takes another headset for a Meta one: eye gaze elsewhere is not Meta VR Glasses', () => {
    expect(metaDeviceProfile({ ...base, eyeGaze: true }, DESKTOP_CHROME).id).toBe('generic');
    expect(metaDeviceProfile(base, DESKTOP_CHROME).id).toBe('generic');
  });
});
