// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Shared Freesail Context Value Shape
 *
 * The renderer-context value (surface manager, transport, action dispatch)
 * has an identical shape across every framework binding — only how it's
 * threaded through the component tree differs (React Context, Lit @lit/context,
 * ...). Hoisted here so renderer packages don't each maintain a structurally
 * identical copy.
 */

import type { SurfaceManager, Surface } from './surface.js';
import type { A2UITransport } from './transport.js';
import type { SurfaceId, ComponentId } from './protocol.js';
import type { SurfaceShelf } from './surface-shelf.js';
import type { FunctionRunner } from './function-runner.js';
import type { InstanceIndex } from './instance-index.js';

export interface FreesailContextValue {
  /** Surface manager instance */
  surfaceManager: SurfaceManager;
  /** Transport instance (may be null if not connected) */
  transport: A2UITransport | null;
  /** Send an action (v0.9 format) */
  sendAction: (
    surfaceId: SurfaceId,
    name: string,
    sourceComponentId: ComponentId,
    context: Record<string, unknown>
  ) => Promise<void>;
  /** Get a surface by ID */
  getSurface: (surfaceId: SurfaceId) => Surface | undefined;
  /** Connection state */
  isConnected: boolean;
  /** Minimize, delete to the recycle bin and bring back the agent's surfaces. */
  shelf?: SurfaceShelf;
  /** The agent's surfaces are drawn in windows with minimize and delete buttons. */
  windowed?: boolean;
  /** The thread is open in another tab of this browser: this one has stopped (`ThreadTab`). */
  threadElsewhere?: boolean;
  /** Take the thread back from the other tab ("Use here"). */
  useThreadHere?: () => void;
  /** Catalog functions, run as every renderer runs them: a control's function call and the agent's go through it. */
  functions?: FunctionRunner;
  /** What the surfaces drew, for moving things by hand and by the agent (the renderer records it as it draws). */
  instances?: InstanceIndex;
}
