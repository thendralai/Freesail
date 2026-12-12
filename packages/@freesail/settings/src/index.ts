// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @freesail/settings: one settings menu and one gate for every Freesail app
 * in the browser, framework-free.
 *
 * - `showSettings({ container, items: settingsTree({...}) })`: the menu
 *   (permissions, preferences, the account, the app's own items).
 * - `createGate({ requires: ['microphone'] })`: what the app can't work
 *   without, checked before a session starts and when it is lost.
 * - `SENSE_LABELS`, `PREFERENCE_LABELS`: the words for senses and
 *   preferences, shared with the panels in the world.
 */

export { SENSE_LABELS, PREFERENCE_LABELS } from './labels.js';
export {
  BROWSER_PERMISSIONS,
  isSense,
  wordingFor,
  requirementState,
  requestRequirement,
  watchRequirement,
  type BrowserPermission,
  type Requirement,
  type RequirementState,
  type RequirementWording,
  type RequirementContext,
  type Wording,
  type Names,
} from './requirements.js';
export { createGate, type Gate, type GateOptions, type Missing } from './gate.js';
export {
  showSettings,
  settingsTree,
  permissionItems,
  preferenceItems,
  type SettingsItem,
  type SettingsAction,
  type SettingsSwitch,
  type SettingsPermission,
  type SettingsTreeOptions,
  type PermissionItemsOptions,
  type ShowSettingsOptions,
  type SettingsMenu,
} from './menu.js';
