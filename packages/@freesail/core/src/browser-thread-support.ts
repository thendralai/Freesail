// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Threads continued in this browser
 *
 * The ThreadSupport the renderers use by default: a thread's surfaces and
 * recycle bin kept in this browser's localStorage (ThreadSurfaceKeeper), and
 * one live tab per thread over a BroadcastChannel (ThreadTab).
 */

import type { ThreadSupport } from './thread-support.js';
import { ThreadSurfaceKeeper } from './thread-surfaces.js';
import { ThreadTab } from './thread-tab.js';

export function browserThreadSupport(): ThreadSupport {
  return {
    keeper: (options) => new ThreadSurfaceKeeper(options),
    tab: (threadId, options) => new ThreadTab(threadId, options),
  };
}
