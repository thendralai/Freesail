// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * One gate before a session starts, for what the app says it requires
 * (`requires: ['microphone']`, or `['microphone', 'room']`). Everything else
 * stays optional, and switchable in the menu.
 *
 * `gate.enter(start)` checks each requirement in order:
 * - all allowed: `start()` at once;
 * - not asked yet: a short dialog says what it is for, and its button asks
 *   (the browser's prompt, or the sense switched on); once all are allowed,
 *   a last button starts, from a new press (a browser starts XR only from
 *   one, and its prompt may outlast the first);
 * - refused or unavailable: what is missing and how to allow it, and the
 *   session isn't started.
 *
 * Lost during a session (the microphone blocked, a required sense switched
 * off elsewhere): the app ends the session and calls `gate.lost(...)`, which
 * shows the same message; `gate.watch(fn)` tells it when. A service that is
 * only reconnecting (a voice relay) isn't a missing permission: that is for
 * the app to leave alone.
 */

import type { SpatialPermissionsControl } from '@freesail/xr';
import {
  requestRequirement,
  requirementState,
  watchRequirement,
  wordingFor,
  type Names,
  type Requirement,
  type RequirementState,
  type Wording,
} from './requirements.js';
import { addStyle, el } from './style.js';

export interface GateOptions extends Names {
  /** What the app can't work without, checked in this order. */
  requires: readonly Requirement[];
  /** Where the senses are switched: needed when a sense is required. */
  senses?: SpatialPermissionsControl;
  /** The app's own words, by requirement. */
  wording?: Wording;
  /** The last step, once everything is allowed after asking. */
  ready?: { title?: string; text?: string; button?: string };
  /** Where the dialog goes. Default `document.body`. */
  parent?: HTMLElement;
}

/** A requirement that isn't allowed, and why. */
export interface Missing {
  requirement: Requirement;
  state: Exclude<RequirementState, 'granted'>;
}

export interface Gate {
  /** Start, asking first for what isn't allowed yet; never without everything required. */
  enter(start: () => void): Promise<void>;
  /** What is required and not allowed now, in order. */
  missing(): Promise<Missing[]>;
  /** A requirement was lost during the session (the app has ended it): say what and how to allow it. */
  lost(requirement: Requirement, state: 'denied' | 'unavailable' | 'prompt'): void;
  /** Call `fn` when a requirement is lost. Returns a function that stops. */
  watch(fn: (missing: Missing) => void): () => void;
  /** Put the dialog away, if it is open. */
  close(): void;
}

export function createGate(options: GateOptions): Gate {
  const context = { senses: options.senses };
  const words = (r: Requirement) => wordingFor(r, options, options.wording);
  let open: { backdrop: HTMLElement; onKey: (e: KeyboardEvent) => void } | null = null;

  const missing = async (): Promise<Missing[]> => {
    const out: Missing[] = [];
    for (const requirement of options.requires) {
      const state = await requirementState(requirement, context);
      if (state !== 'granted') out.push({ requirement, state });
    }
    return out;
  };

  const close = () => {
    if (!open) return;
    open.backdrop.remove();
    document.removeEventListener('keydown', open.onKey);
    open = null;
  };

  const button = (label: string, look: 'primary' | 'plain', onClick: () => void) => {
    const b = el('button', 'fs-gate-button', label);
    b.type = 'button';
    b.setAttribute('data-look', look);
    b.addEventListener('click', onClick);
    return b;
  };

  /** Show the dialog for the first thing missing (or the last step); `start` when there is a way in. */
  const show = (first: Missing | null, start?: () => void) => {
    close();
    addStyle();
    const backdrop = el('div', 'fs-gate');
    const dialog = el('div', 'fs-gate-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    const title = el('h2', '');
    title.id = 'fs-gate-title';
    dialog.setAttribute('aria-labelledby', title.id);
    backdrop.append(dialog);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    open = { backdrop, onKey };

    const p = (text: string) => el('p', '', text);
    let focus: HTMLButtonElement;
    if (!first) {
      const ready = options.ready ?? {};
      title.textContent = ready.title ?? 'Ready';
      focus = button(ready.button ?? 'Start', 'primary', () => {
        close();
        start?.();
      });
      dialog.append(title);
      if (ready.text) dialog.append(p(ready.text));
      dialog.append(focus);
    } else if (first.state === 'prompt' && start) {
      const w = words(first.requirement);
      title.textContent = w.ask;
      focus = button(w.allow, 'primary', async () => {
        focus.disabled = true;
        const state = await requestRequirement(first.requirement, context);
        if (state !== 'granted') {
          show({ requirement: first.requirement, state }, start);
          return;
        }
        const next = (await missing())[0] ?? null;
        show(next, start);
      });
      dialog.append(title, p(w.purpose), focus, button('Not now', 'plain', close));
    } else {
      const w = words(first.requirement);
      title.textContent = w.refused;
      focus = button('OK', 'plain', close);
      dialog.append(title, p(w.required));
      if (first.state === 'denied' || first.state === 'prompt') dialog.append(p(w.blocked));
      else dialog.append(p(w.missing));
      dialog.append(focus);
    }
    (options.parent ?? document.body).append(backdrop);
    focus.focus();
  };

  return {
    missing,
    close,
    async enter(start) {
      const first = (await missing())[0];
      if (!first) {
        close();
        start();
        return;
      }
      show(first, start);
    },
    lost(requirement, state) {
      show({ requirement, state });
    },
    watch(fn) {
      const stops = options.requires.map((requirement) =>
        watchRequirement(requirement, context, (state) => {
          if (state !== 'granted') fn({ requirement, state });
        }),
      );
      return () => { for (const stop of stops) stop(); };
    },
  };
}
