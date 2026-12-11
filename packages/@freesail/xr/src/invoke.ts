// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Catalog functions that act on the UI
 *
 * A catalog function either belongs to a component (a control's action, a
 * bound `visible`) or stands on its own (`"allowedCallers": "rendererOrAgent"`),
 * and the agent calls it with `invoke_catalog_function`. Either way the host
 * runs it the same way (`XRHost.runFunction`): the catalog's implementation,
 * on the surface's current data, its effects applied by the host's rules.
 *
 * `moveComponent` is the first that stands on its own: its implementation
 * only names the move (a `MoveRequest`); the host makes it under the same
 * rules as a move by hand (core's move.ts), so the agent can never put
 * something where the user could not.
 */

export { isMoveRequest, moveRequest, type MoveRequest } from '@freesail/core';

/** How a catalog function went: core's, shared by every renderer. */
export type { FunctionAnswer } from '@freesail/core';
