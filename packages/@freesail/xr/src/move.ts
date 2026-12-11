// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Moving things between containers: the rules and the move
 * itself are in `@freesail/core` (moved there 28 Nov 2026, so React and Lit
 * share them), re-exported here for the XR packages.
 */

export {
  boundPaths,
  checkMove,
  isMoveScope,
  listItem,
  matchesHolds,
  moveChild,
  planMove,
  subtree,
  type HeldThing,
  type MoveRefusal,
  type MoveScope,
  type MoveTarget,
  type MovingThing,
} from '@freesail/core';
