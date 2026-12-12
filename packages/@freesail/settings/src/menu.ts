// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * The settings menu on the 2D page: a button, closed until opened (so
 * nothing in it is pressed by mistake), and a tree of levels. Only its
 * button, or Escape, closes it: a press outside doesn't, since on a headset
 * a drag to scroll the page starts with one.
 *
 * The tree is plain data (`SettingsItem`), so an app adds its own items
 * anywhere. `settingsTree(...)` builds the usual one:
 * - the app's items at the top (for example, how the visit is kept);
 * - "User preferences ›": Permissions (browser permissions, shown and asked
 *   for here but switched off in the browser; what the agent may sense),
 *   then the XR preferences and the app's own;
 * - "Account settings ›": the app's account items (deleting an account
 *   asks once more, with `confirm`).
 *
 * What is required (`requires`) shows "(required)". A required sense can be
 * switched on here, not off.
 */

import { SPATIAL_SENSES, XR_PREFERENCES, type SpatialPermissionsControl, type XRPreferencesControl } from '@freesail/xr';
import { PREFERENCE_LABELS, SENSE_LABELS } from './labels.js';
import {
  BROWSER_PERMISSIONS,
  requestRequirement,
  requirementState,
  watchRequirement,
  wordingFor,
  type BrowserPermission,
  type Names,
  type Requirement,
  type RequirementState,
  type Wording,
} from './requirements.js';
import { addStyle, el } from './style.js';

/** Something the user presses. What `run` returns (a message) shows under the menu. */
export interface SettingsAction {
  kind: 'action';
  label: string;
  look?: 'plain' | 'primary' | 'negative';
  /** Shown while it runs. */
  working?: string;
  /** Ask once more first: the question, and the confirming button's label (default `label`). */
  confirm?: { text: string; label?: string };
  run(): void | string | Promise<void | string>;
}

/** Something the user switches on or off. */
export interface SettingsSwitch {
  kind: 'switch';
  title: string;
  detail?: string;
  get(): boolean;
  set(on: boolean): void;
  /** Changed elsewhere: the switch follows. Returns a function that stops. */
  subscribe?(fn: (on: boolean) => void): () => void;
  /** It can be switched on, never off (something required). */
  locked?: boolean;
}

/** A permission the browser owns: its state, a button to ask, and where to change it. */
export interface SettingsPermission {
  kind: 'permission';
  name: BrowserPermission;
  required?: boolean;
  /** Its words (`wordingFor`). */
  words?: Partial<ReturnType<typeof wordingFor>>;
}

export type SettingsItem =
  | { kind: 'heading'; text: string }
  | { kind: 'text'; text: string; muted?: boolean }
  | { kind: 'level'; label: string; items: SettingsItem[] }
  | SettingsAction
  | SettingsSwitch
  | SettingsPermission;

export interface PermissionItemsOptions extends Names {
  /** The browser permissions to show. Default: all (the microphone). */
  browser?: readonly BrowserPermission[];
  /** What the agent may sense; left out, no senses are shown. */
  senses?: SpatialPermissionsControl;
  requires?: readonly Requirement[];
  wording?: Wording;
}

/** The Permissions part: browser permissions, then what the agent may sense. */
export function permissionItems(options: PermissionItemsOptions): SettingsItem[] {
  const requires = options.requires ?? [];
  const items: SettingsItem[] = [{ kind: 'heading', text: 'Permissions' }];
  for (const name of options.browser ?? BROWSER_PERMISSIONS) {
    items.push({ kind: 'permission', name, required: requires.includes(name), words: wordingFor(name, options, options.wording) });
  }
  const senses = options.senses;
  if (senses) {
    const who = options.assistantName ?? 'the agent';
    items.push({ kind: 'text', muted: true, text: `What ${who} may sense. Kept in this browser; turning one off also forgets what it gathered.` });
    for (const sense of SPATIAL_SENSES) {
      const label = SENSE_LABELS[sense];
      const required = requires.includes(sense);
      items.push({
        kind: 'switch',
        title: required ? `${label.title} (required)` : label.title,
        detail: label.detail,
        locked: required,
        get: () => senses.get()[sense],
        set: (on) => senses.set({ ...senses.get(), [sense]: on }),
        subscribe: (fn) => senses.subscribe((p) => fn(p[sense])),
      });
    }
  }
  return items;
}

/** The XR preferences, under their headings (Room, Hands). */
export function preferenceItems(preferences: XRPreferencesControl): SettingsItem[] {
  const items: SettingsItem[] = [];
  let group = '';
  for (const key of XR_PREFERENCES) {
    const label = PREFERENCE_LABELS[key];
    if (label.group !== group) {
      group = label.group;
      items.push({ kind: 'heading', text: group });
    }
    items.push({
      kind: 'switch',
      title: label.title,
      detail: label.detail,
      get: () => preferences.get()[key],
      set: (on) => preferences.set({ ...preferences.get(), [key]: on }),
      subscribe: (fn) => preferences.subscribe((p) => fn(p[key])),
    });
  }
  return items;
}

export interface SettingsTreeOptions extends PermissionItemsOptions {
  /** The app's items at the top level, before the levels. */
  top?: SettingsItem[];
  /** XR preferences, after the permissions. */
  preferences?: XRPreferencesControl;
  /** The app's own preferences, after the XR ones. */
  appPreferences?: SettingsItem[];
  /** The app's items at the top level, after "User preferences". */
  items?: SettingsItem[];
  /** The account's items ("Account settings ›"); left out, no account level. */
  account?: SettingsItem[];
}

/** The usual tree: the app's items, "User preferences ›", the app's other items, "Account settings ›". */
export function settingsTree(options: SettingsTreeOptions): SettingsItem[] {
  const prefs = [
    ...permissionItems(options),
    ...(options.preferences ? preferenceItems(options.preferences) : []),
    ...(options.appPreferences ?? []),
  ];
  return [
    ...(options.top ?? []),
    { kind: 'level', label: 'User preferences', items: prefs },
    ...(options.items ?? []),
    ...(options.account?.length ? [{ kind: 'level', label: 'Account settings', items: options.account } as SettingsItem] : []),
  ];
}

export interface ShowSettingsOptions {
  /** Where the button and the menu go. */
  container: HTMLElement;
  items: SettingsItem[];
  /** The button's label, and the menu's name. Default 'Settings'. */
  label?: string;
  /** Senses for a required sense's state; browser permissions need nothing. */
  senses?: SpatialPermissionsControl;
}

export interface SettingsMenu {
  open(): void;
  close(): void;
  /** Show a message under the menu. */
  say(text: string): void;
  /** Take the menu off the page and stop following changes. */
  destroy(): void;
}

const STATUS: Record<RequirementState, string> = {
  granted: 'Allowed',
  prompt: 'Not allowed yet',
  denied: 'Blocked',
  unavailable: 'Not available',
};

/** Show the settings menu in `options.container`. */
export function showSettings(options: ShowSettingsOptions): SettingsMenu {
  addStyle();
  const label = options.label ?? 'Settings';
  const stops: Array<() => void> = [];
  const levels: HTMLElement[] = [];
  /** What each level resets when it is shown again (a question asked put away). */
  const resets: Array<() => void> = [];

  const root = el('div', 'fs-settings');
  const toggle = el('button', 'fs-settings-toggle', label);
  toggle.type = 'button';
  toggle.setAttribute('aria-haspopup', 'menu');
  toggle.setAttribute('aria-expanded', 'false');
  const menu = el('div', 'fs-settings-menu');
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', label);
  menu.hidden = true;
  const note = el('div', 'fs-settings-note');
  note.setAttribute('role', 'status');

  const say = (text: string) => { note.textContent = text; };

  const show = (level: HTMLElement) => {
    for (const l of levels) l.hidden = l !== level;
    for (const reset of resets) reset();
    say('');
  };

  const button = (text: string, look: SettingsAction['look'], onClick: () => unknown) => {
    const b = el('button', 'fs-settings-item', text);
    b.type = 'button';
    b.setAttribute('data-look', look ?? 'plain');
    b.setAttribute('role', 'menuitem');
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        await onClick();
      } finally {
        b.disabled = false;
      }
    });
    return b;
  };

  const runAction = async (action: SettingsAction) => {
    if (action.working) say(action.working);
    try {
      const said = await action.run();
      if (typeof said === 'string') say(said);
      else if (action.working) say('');
    } catch {
      say('Something went wrong. Try again.');
    }
  };

  const actionItem = (action: SettingsAction): HTMLElement => {
    if (!action.confirm) return button(action.label, action.look, () => runAction(action));
    const wrap = el('div', '');
    const ask = el('div', 'fs-settings-confirm');
    ask.hidden = true;
    const first = button(action.label, action.look, () => {
      first.hidden = true;
      ask.hidden = false;
    });
    ask.append(
      el('div', '', action.confirm.text),
      button(action.confirm.label ?? action.label, 'negative', () => runAction(action)),
      button('Cancel', 'plain', () => {
        ask.hidden = true;
        first.hidden = false;
        say('');
      }),
    );
    resets.push(() => {
      ask.hidden = true;
      first.hidden = false;
    });
    wrap.append(first, ask);
    return wrap;
  };

  const switchItem = (s: SettingsSwitch): HTMLElement => {
    const row = el('label', 'fs-settings-row');
    const words = el('span', '');
    words.append(el('div', 'fs-settings-title', s.title));
    if (s.detail) words.append(el('div', 'fs-settings-muted', s.detail));
    const input = el('input', '');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    const render = (on: boolean) => {
      input.checked = on;
      input.disabled = !!s.locked && on;
    };
    render(s.get());
    input.addEventListener('change', () => {
      if (s.locked && !input.checked) {
        render(true);
        return;
      }
      s.set(input.checked);
    });
    if (s.subscribe) stops.push(s.subscribe(render));
    row.append(words, input);
    return row;
  };

  const permissionItem = (p: SettingsPermission): HTMLElement => {
    const w = { ...wordingFor(p.name), ...p.words };
    const row = el('div', 'fs-settings-permission');
    const head = el('div', 'fs-settings-permission-head');
    const status = el('div', 'fs-settings-status');
    head.append(el('div', '', p.required ? `${w.title} (required)` : w.title), status);
    const detail = el('div', 'fs-settings-muted');
    const render = (state: RequirementState) => {
      status.textContent = state === 'unavailable' ? w.none : STATUS[state];
      detail.textContent = state === 'denied' ? w.blocked : state === 'unavailable' ? w.missing : w.purpose;
      ask.hidden = state !== 'prompt';
    };
    const ask = button(w.allow, 'primary', async () => render(await requestRequirement(p.name)));
    row.append(head, detail, ask);
    render('prompt');
    void requirementState(p.name).then(render);
    stops.push(watchRequirement(p.name, {}, render));
    return row;
  };

  const build = (items: SettingsItem[], parent: HTMLElement | null): HTMLElement => {
    const level = el('div', 'fs-settings-level');
    levels.push(level);
    if (parent) level.append(button('‹ Back', 'plain', () => show(parent)));
    for (const item of items) {
      switch (item.kind) {
        case 'heading': level.append(el('div', 'fs-settings-heading', item.text)); break;
        case 'text': level.append(el('div', item.muted ? 'fs-settings-muted' : 'fs-settings-text', item.text)); break;
        case 'action': level.append(actionItem(item)); break;
        case 'switch': level.append(switchItem(item)); break;
        case 'permission': level.append(permissionItem(item)); break;
        case 'level': {
          const sub = build(item.items, level);
          level.append(button(`${item.label} ›`, 'plain', () => show(sub)));
          break;
        }
      }
    }
    return level;
  };

  const top = build(options.items, null);
  menu.append(...levels, note);

  const setOpen = (on: boolean) => {
    menu.hidden = !on;
    toggle.setAttribute('aria-expanded', String(on));
    if (on) {
      show(top);
      menu.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    }
  };
  toggle.addEventListener('click', () => setOpen(menu.hidden !== false));
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
  document.addEventListener('keydown', onKey);

  root.append(toggle, menu);
  options.container.append(root);
  show(top);

  return {
    open: () => setOpen(true),
    close: () => setOpen(false),
    say,
    destroy: () => {
      for (const stop of stops) stop();
      document.removeEventListener('keydown', onKey);
      root.remove();
    },
  };
}
