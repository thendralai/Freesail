// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { microphonePermission, requestMicrophone, watchMicrophonePermission } from './microphone.js';

afterEach(() => { vi.unstubAllGlobals(); });

/** A browser whose microphone permission is `state`, and whose prompt answers with `answer`. */
function browser(state: string | Error, answer: 'allow' | string = 'allow') {
  const stopped: number[] = [];
  const status = { state: state instanceof Error ? '' : state, onchange: null as (() => void) | null };
  vi.stubGlobal('navigator', {
    permissions: { query: async () => { if (state instanceof Error) throw state; return status; } },
    mediaDevices: {
      getUserMedia: async () => {
        if (answer !== 'allow') throw Object.assign(new Error(answer), { name: answer });
        return { getTracks: () => [{ stop: () => stopped.push(1) }] };
      },
    },
  });
  return { status, stopped };
}

describe('the microphone permission', () => {
  it('says what the browser says, and "prompt" where it can\'t tell', async () => {
    browser('granted');
    expect(await microphonePermission()).toBe('granted');
    browser('denied');
    expect(await microphonePermission()).toBe('denied');
    browser(new TypeError('microphone is not a permission name'));
    expect(await microphonePermission()).toBe('prompt');
    vi.stubGlobal('navigator', {});
    expect(await microphonePermission()).toBe('unavailable');
  });

  it('asks with the browser\'s prompt, and closes the microphone again', async () => {
    const { stopped } = browser('prompt');
    expect(await requestMicrophone()).toBe('granted');
    expect(stopped).toEqual([1]);
    browser('prompt', 'NotAllowedError');
    expect(await requestMicrophone()).toBe('denied');
    browser('prompt', 'NotFoundError');
    expect(await requestMicrophone()).toBe('unavailable');
  });

  it('reports changes', async () => {
    const { status } = browser('prompt');
    const seen: string[] = [];
    const stop = watchMicrophonePermission((p) => seen.push(p));
    await new Promise((r) => setTimeout(r, 0));
    status.state = 'granted';
    status.onchange?.();
    stop();
    expect(seen).toEqual(['granted']);
    expect(status.onchange).toBeNull();
  });
});
