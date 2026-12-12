// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * What an app may require before a session starts: a browser permission
 * (the microphone) or a sense the agent may use (the room, where the user
 * is, what they look at, camera photos). Each has a state, a way to ask for
 * it, and words for the user.
 *
 * - A browser permission is the browser's: a page can see it and ask for it,
 *   never switch it off. 'denied' means blocked for this site, which the user
 *   changes in the browser's site settings.
 * - A sense is the user's switch (`SpatialPermissionsControl`): off is
 *   'prompt', and asking switches it on, from a press of the user's own.
 *   Without a senses control it is 'unavailable'.
 */

import { microphonePermission, requestMicrophone, watchMicrophonePermission } from '@freesail/voice';
import { SPATIAL_SENSES, type SpatialPermissionsControl, type SpatialSense } from '@freesail/xr';
import { SENSE_LABELS } from './labels.js';

/** A permission the browser owns. */
export type BrowserPermission = 'microphone';

/** What an app may require: a browser permission or a sense. */
export type Requirement = BrowserPermission | SpatialSense;

/** 'prompt': not asked yet (or a sense switched off). */
export type RequirementState = 'granted' | 'prompt' | 'denied' | 'unavailable';

export const BROWSER_PERMISSIONS: readonly BrowserPermission[] = ['microphone'];

export const isSense = (r: Requirement): r is SpatialSense => (SPATIAL_SENSES as readonly string[]).includes(r);

/** The words for one requirement. */
export interface RequirementWording {
  /** Its name: "Microphone". */
  title: string;
  /** What it is for, when asking and in the menu. */
  purpose: string;
  /** The title when asking for it. */
  ask: string;
  /** The button that asks. */
  allow: string;
  /** The title when it is refused or missing. */
  refused: string;
  /** Why there is no way in without it. */
  required: string;
  /** How to allow it again once blocked. */
  blocked: string;
  /** What to check when there is none. */
  missing: string;
  /** The menu's status when there is none. */
  none: string;
}

/** The app's own words, by requirement; anything left out keeps the default. */
export type Wording = Partial<Record<Requirement, Partial<RequirementWording>>>;

/** Whose words: the app's name, and who senses. */
export interface Names {
  /** Default 'This app'. */
  appName?: string;
  /** Default 'the agent'. */
  assistantName?: string;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The words for `requirement`: the app's, over the defaults. */
export function wordingFor(requirement: Requirement, names: Names = {}, wording: Wording = {}): RequirementWording {
  const app = names.appName ?? 'This app';
  const assistant = names.assistantName ?? 'the agent';
  const own = wording[requirement] ?? {};
  if (requirement === 'microphone') {
    return {
      title: 'Microphone',
      purpose: `The microphone lets you talk to ${assistant}.`,
      ask: 'Allow the microphone',
      allow: 'Allow microphone',
      refused: 'The microphone is required',
      required: `${capital(app)} can't continue without the microphone.`,
      blocked: 'The microphone is blocked for this site. Allow it in the browser\'s site settings (the icon beside the address), then reload the page.',
      missing: 'No working microphone was found. Check that it is on and not in use by another app, then reload the page.',
      none: 'No microphone',
      ...own,
    };
  }
  const label = SENSE_LABELS[requirement];
  return {
    title: label.title,
    purpose: `${capital(assistant)} uses this: ${label.detail.charAt(0).toLowerCase()}${label.detail.slice(1)}. You can turn it off in Settings, which also forgets what it gathered.`,
    ask: `Allow ${label.title.toLowerCase()}`,
    allow: 'Allow',
    refused: `${label.title} is required`,
    required: `${capital(app)} can't continue without ${label.title.toLowerCase()}.`,
    blocked: `Turn on ${label.title} in Settings.`,
    missing: `${label.title} isn't available here.`,
    none: 'Not available',
    ...own,
  };
}

/** Where the senses are switched: needed for a sense, not for a browser permission. */
export interface RequirementContext {
  senses?: SpatialPermissionsControl;
}

/** The state of `requirement` now. */
export async function requirementState(requirement: Requirement, context: RequirementContext = {}): Promise<RequirementState> {
  if (!isSense(requirement)) return microphonePermission();
  if (!context.senses) return 'unavailable';
  return context.senses.get()[requirement] ? 'granted' : 'prompt';
}

/**
 * Ask for `requirement`: the browser's prompt, or the sense switched on.
 * Call it from the user's press (the browser shows its prompt only then).
 */
export async function requestRequirement(requirement: Requirement, context: RequirementContext = {}): Promise<RequirementState> {
  if (!isSense(requirement)) return requestMicrophone();
  const senses = context.senses;
  if (!senses) return 'unavailable';
  senses.set({ ...senses.get(), [requirement]: true });
  return 'granted';
}

/** Call `fn` when the state of `requirement` changes. Returns a function that stops. */
export function watchRequirement(requirement: Requirement, context: RequirementContext, fn: (state: RequirementState) => void): () => void {
  if (!isSense(requirement)) return watchMicrophonePermission(fn);
  const senses = context.senses;
  if (!senses) return () => {};
  let last = senses.get()[requirement];
  return senses.subscribe((p) => {
    if (p[requirement] === last) return;
    last = p[requirement];
    fn(last ? 'granted' : 'prompt');
  });
}
