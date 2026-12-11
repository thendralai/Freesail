// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The microphone permission, asked for before it is needed
 *
 * The browser owns the microphone permission: a page can see it and ask for
 * it, never switch it off. Apps ask before the conversation needs it (in
 * XR, before entering, where the browser's prompt may not show), so the first
 * time the user talks it simply works.
 *
 * - `microphonePermission()`: 'granted', 'prompt' (not asked yet), 'denied'
 *   (blocked for this site), or 'unavailable' (no microphone API, e.g. not
 *   on HTTPS). Where the browser can't tell (no Permissions API for the
 *   microphone), 'prompt': asking again is harmless once granted.
 * - `requestMicrophone()`: shows the browser's prompt (opens the microphone
 *   for a moment and closes it again) and says what the user chose.
 * - `watchMicrophonePermission(fn)`: calls `fn` when it changes (where the
 *   browser reports changes).
 */

export type MicrophonePermission = 'granted' | 'prompt' | 'denied' | 'unavailable';

interface PermissionsLike {
  query(descriptor: { name: string }): Promise<{ state: string; onchange: (() => void) | null }>;
}
interface MediaDevicesLike {
  getUserMedia(constraints: { audio: boolean }): Promise<{ getTracks(): Array<{ stop(): void }> }>;
}

const nav = () => (typeof navigator !== 'undefined' ? navigator : undefined) as
  | { permissions?: PermissionsLike; mediaDevices?: MediaDevicesLike }
  | undefined;

const known = (state: string): MicrophonePermission => (state === 'granted' || state === 'denied' ? state : 'prompt');

/** Whether this page may use the microphone, as far as the browser says. */
export async function microphonePermission(): Promise<MicrophonePermission> {
  const n = nav();
  if (!n?.mediaDevices?.getUserMedia) return 'unavailable';
  try {
    const status = await n.permissions?.query({ name: 'microphone' });
    return status ? known(status.state) : 'prompt';
  } catch {
    // This browser doesn't report the microphone's permission.
    return 'prompt';
  }
}

/** Ask for the microphone (the browser's own prompt) and say what the user chose. */
export async function requestMicrophone(): Promise<MicrophonePermission> {
  const n = nav();
  if (!n?.mediaDevices?.getUserMedia) return 'unavailable';
  try {
    const stream = await n.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
    return 'granted';
  } catch (err) {
    const name = (err as { name?: string } | null)?.name;
    return name === 'NotFoundError' || name === 'NotReadableError' ? 'unavailable' : 'denied';
  }
}

/** Call `fn` with the permission whenever it changes. Returns a function that stops watching. */
export function watchMicrophonePermission(fn: (permission: MicrophonePermission) => void): () => void {
  let stopped = false;
  let status: { state: string; onchange: (() => void) | null } | undefined;
  void nav()?.permissions?.query({ name: 'microphone' })
    .then((s) => {
      if (stopped) return;
      status = s;
      s.onchange = () => fn(known(s.state));
    })
    .catch(() => { /* not reported by this browser */ });
  return () => {
    stopped = true;
    if (status) status.onchange = null;
  };
}
