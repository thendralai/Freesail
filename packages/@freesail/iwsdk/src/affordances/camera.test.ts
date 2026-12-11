// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { CameraFacing, type CameraDeviceInfo } from '@iwsdk/core';
import { chooseRoomCamera } from './camera.js';

const QUEST = 'Mozilla/5.0 (X11; Linux x86_64; Quest 3S) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/41.0 Chrome/154.0 VR Safari/537.36';
const DESKTOP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0 Safari/537.36';
const cam = (deviceId: string, label = '', facing: CameraDeviceInfo['facing'] = CameraFacing.Unknown): CameraDeviceInfo => ({ deviceId, label, facing });

describe('chooseRoomCamera', () => {
  it('on Quest, skips the avatar camera listed first and takes the left passthrough camera', () => {
    expect(chooseRoomCamera([cam('avatar'), cam('left'), cam('right')], QUEST)).toBe('left');
  });

  it('never takes a camera labelled virtual or avatar, and prefers one facing the world', () => {
    expect(chooseRoomCamera([cam('a', 'Meta Avatar Camera'), cam('b', 'Webcam'), cam('c', 'Camera 2, facing back', CameraFacing.Back)], DESKTOP)).toBe('c');
    expect(chooseRoomCamera([cam('a', 'OBS Virtual Camera')], DESKTOP)).toBeNull();
  });

  it('elsewhere takes the first real camera, and none when there is none', () => {
    expect(chooseRoomCamera([cam('webcam', 'Integrated Camera')], DESKTOP)).toBe('webcam');
    expect(chooseRoomCamera([cam('avatar')], QUEST)).toBeNull();
    expect(chooseRoomCamera([], DESKTOP)).toBeNull();
  });
});
