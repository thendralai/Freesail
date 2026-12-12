// @vitest-environment happy-dom
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import type { SpatialPermissions, SpatialPermissionsControl, XRPreferences, XRPreferencesControl } from '@freesail/xr';
import { createGate } from './gate.js';
import { settingsTree, showSettings, type SettingsItem } from './menu.js';
import { wordingFor } from './requirements.js';

/** A control kept in memory, as the host's are. */
function control<T extends object>(initial: T) {
  let value = initial;
  const fns = new Set<(v: T) => void>();
  return {
    get: () => value,
    set: (v: T) => { value = v; for (const fn of fns) fn(v); },
    subscribe: (fn: (v: T) => void) => { fns.add(fn); return () => { fns.delete(fn); }; },
  };
}
const senses = (on: Partial<SpatialPermissions> = {}): SpatialPermissionsControl =>
  control<SpatialPermissions>({ room: false, position: false, gaze: false, view: false, ...on });
const prefs = (): XRPreferencesControl => control<XRPreferences>({ moveOnRoomScan: true, steadySolids: false, grabAtFingertips: false });

/** The microphone's permission as the browser reports it; `asked` says what the prompt gives. */
function mic(state: string, asked: 'granted' | 'denied' = 'granted') {
  const status = { state, onchange: null as null | (() => void) };
  const nav = {
    permissions: { query: async () => status },
    mediaDevices: {
      getUserMedia: async () => {
        if (asked === 'denied') throw Object.assign(new Error('no'), { name: 'NotAllowedError' });
        status.state = 'granted';
        return { getTracks: () => [] };
      },
    },
  };
  vi.stubGlobal('navigator', nav);
  return status;
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const buttons = () => [...document.querySelectorAll('button')];
const press = async (text: string) => {
  const b = buttons().find((x) => x.textContent === text);
  if (!b) throw new Error(`no button "${text}" in ${buttons().map((x) => x.textContent).join(', ')}`);
  b.click();
  await flush();
  await flush();
};
const dialogText = () => document.querySelector('.fs-gate-dialog')?.textContent ?? '';

beforeEach(() => { document.body.replaceChildren(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('the gate', () => {
  it('starts at once when everything required is allowed', async () => {
    mic('granted');
    const start = vi.fn();
    await createGate({ requires: ['microphone', 'room'], senses: senses({ room: true }) }).enter(start);
    expect(start).toHaveBeenCalledOnce();
    expect(document.querySelector('.fs-gate')).toBeNull();
  });

  it('asks for what is not asked yet, then starts from a new press', async () => {
    mic('prompt');
    const s = senses();
    const start = vi.fn();
    const gate = createGate({ requires: ['microphone', 'room'], senses: s, appName: 'Harbour', ready: { button: 'Enter' } });
    await gate.enter(start);
    expect(dialogText()).toContain('The microphone lets you talk to the agent.');
    await press('Allow microphone');
    // The room is next: a sense is switched on by the user's own press.
    expect(dialogText()).toContain('Allow room layout');
    await press('Allow');
    expect(s.get().room).toBe(true);
    expect(start).not.toHaveBeenCalled();
    await press('Enter');
    expect(start).toHaveBeenCalledOnce();
    expect(document.querySelector('.fs-gate')).toBeNull();
  });

  it('never starts without it: refused at the prompt, blocked, or no microphone', async () => {
    const start = vi.fn();
    const gate = createGate({ requires: ['microphone'], appName: 'Harbour' });
    mic('prompt', 'denied');
    await gate.enter(start);
    await press('Allow microphone');
    expect(dialogText()).toContain('The microphone is required');
    expect(dialogText()).toContain("Harbour can't continue without the microphone.");
    expect(dialogText()).toContain('site settings');
    mic('denied');
    await gate.enter(start);
    expect(dialogText()).toContain('site settings');
    vi.stubGlobal('navigator', {});
    await gate.enter(start);
    expect(dialogText()).toContain('No working microphone');
    expect(document.querySelectorAll('.fs-gate')).toHaveLength(1);
    expect(start).not.toHaveBeenCalled();
  });

  it('says what was lost during a session, and watches for it', async () => {
    const status = mic('granted');
    const s = senses({ room: true });
    const gate = createGate({ requires: ['microphone', 'room'], senses: s });
    const lost = vi.fn();
    const stop = gate.watch(lost);
    await flush();
    status.state = 'denied';
    status.onchange?.();
    s.set({ ...s.get(), room: false });
    expect(lost.mock.calls.map((c) => c[0])).toEqual([
      { requirement: 'microphone', state: 'denied' },
      { requirement: 'room', state: 'prompt' },
    ]);
    stop();
    s.set({ ...s.get(), room: true });
    s.set({ ...s.get(), room: false });
    expect(lost).toHaveBeenCalledTimes(2);
    gate.lost('room', 'prompt');
    expect(dialogText()).toContain('Room layout is required');
    expect(dialogText()).toContain('Turn on Room layout in Settings.');
  });

  it("uses the app's words over the defaults", () => {
    const w = wordingFor('microphone', { appName: 'Gazeware' }, { microphone: { refused: 'Voice is required' } });
    expect(w.refused).toBe('Voice is required');
    expect(w.required).toBe("Gazeware can't continue without the microphone.");
  });
});

describe('the menu', () => {
  const open = () => (document.querySelector('.fs-settings-toggle') as HTMLButtonElement).click();
  const shown = () => [...document.querySelectorAll('.fs-settings-level')].find((l) => !(l as HTMLElement).hidden) as HTMLElement;
  const switches = () => [...shown().querySelectorAll('input')] as HTMLInputElement[];

  it('is closed until opened, and only its button or Escape closes it', () => {
    mic('granted');
    const container = document.createElement('div');
    document.body.append(container);
    showSettings({ container, items: [{ kind: 'text', text: 'Hello' }] });
    const menu = document.querySelector('.fs-settings-menu') as HTMLElement;
    expect(menu.hidden).toBe(true);
    open();
    expect(menu.hidden).toBe(false);
    document.body.click();
    expect(menu.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(menu.hidden).toBe(true);
  });

  it('lists permissions and preferences, follows changes, and keeps a required sense on', async () => {
    mic('prompt');
    const s = senses();
    const p = prefs();
    showSettings({ container: document.body, items: settingsTree({ senses: s, preferences: p, requires: ['microphone', 'room'] }) });
    open();
    await press('User preferences ›');
    const text = shown().textContent ?? '';
    expect(text).toContain('Microphone (required)');
    expect(text).toContain('Not allowed yet');
    expect(text).toContain('Room layout (required)');
    expect(text).toContain('What the agent may sense.');
    expect([...shown().querySelectorAll('.fs-settings-heading')].map((h) => h.textContent)).toEqual(['Permissions', 'Room', 'Hands']);
    // Four senses, three preferences.
    expect(switches()).toHaveLength(7);
    const [room, position] = switches();
    room.checked = true;
    room.dispatchEvent(new Event('change'));
    expect(s.get().room).toBe(true);
    expect(room.disabled).toBe(true);
    s.set({ ...s.get(), position: true });
    expect(position.checked).toBe(true);
    await press('Allow microphone');
    expect(shown().textContent).toContain('Allowed');
  });

  it('runs actions, asking once more first where it should', async () => {
    mic('granted');
    const run = vi.fn(async () => 'Deleted.');
    const account: SettingsItem[] = [{ kind: 'action', label: 'Delete account', confirm: { text: 'Delete it? It cannot be undone.' }, run }];
    showSettings({ container: document.body, items: settingsTree({ top: [{ kind: 'heading', text: 'Account' }], account }) });
    open();
    await press('Account settings ›');
    await press('Delete account');
    expect(run).not.toHaveBeenCalled();
    expect(shown().textContent).toContain('Delete it?');
    await press('Cancel');
    await press('Delete account');
    const confirm = [...shown().querySelectorAll('button')].filter((b) => b.textContent === 'Delete account').at(-1)!;
    confirm.click();
    await flush();
    expect(run).toHaveBeenCalledOnce();
    expect(document.querySelector('.fs-settings-note')?.textContent).toBe('Deleted.');
    // Back at the top, the question is put away.
    await press('‹ Back');
    await press('Account settings ›');
    expect((shown().querySelector('.fs-settings-confirm') as HTMLElement).hidden).toBe(true);
  });

  it('leaves out the account level without account items', () => {
    mic('granted');
    showSettings({ container: document.body, items: settingsTree({}) });
    expect(buttons().map((b) => b.textContent)).not.toContain('Account settings ›');
  });
});
