// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * How each sense and preference is described to the user: one set of words
 * for the menu on the 2D page and the panels in the world
 * (`SpatialPermissionsPanel` in @freesail/assistant-iwsdk reads these).
 * Plain words, plain ASCII.
 */

import type { SpatialSense, XRPreferences } from '@freesail/xr';

/** How each sense the agent may use is described. */
export const SENSE_LABELS: Record<SpatialSense, { title: string; detail: string }> = {
  room: { title: 'Room layout', detail: 'Tables, walls and furniture' },
  position: { title: 'Where you are', detail: 'Seated or standing, which way you face' },
  gaze: { title: 'What you look at', detail: 'Now and over the last two minutes' },
  view: { title: 'Camera photos', detail: 'What your headset cameras see' },
};

/** How each preference is described, and the heading it is listed under. */
export const PREFERENCE_LABELS: Record<keyof XRPreferences, { title: string; detail: string; group: string }> = {
  moveOnRoomScan: { title: 'Follow room scans', detail: 'Move things to a table or wall once found', group: 'Room' },
  steadySolids: { title: 'Keep 3D things one size', detail: 'Bring them nearer to see them bigger', group: 'Room' },
  grabAtFingertips: { title: 'Grab at the fingertips', detail: 'Off: grab round the palm, as standard', group: 'Hands' },
};
