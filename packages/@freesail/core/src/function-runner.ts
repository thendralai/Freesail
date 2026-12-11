// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Running catalog functions on the client
 *
 * A catalog function either belongs to a component (a control's action, a
 * bound `visible`) or stands on its own (`"allowedCallers": "rendererOrAgent"`),
 * and the agent calls it with `invoke_catalog_function`. Either way the
 * client runs it the same way: the catalog's implementation, on the surface's
 * current data, its effects applied here: a data-model write, an action (sent
 * to the agent only when a control ran it: the agent knows what it asked
 * for), or a move (made under the rules of a move by hand, `move.ts`, so the
 * agent can never put something where the user could not).
 *
 * The same for every renderer (Freesail XR, React, Lit). Moved here from
 * `XRHost` (29 Nov 2026), so 2D clients answer `invokeFunction` too.
 */

import { evaluateFunction } from './binding-engine.js';
import { isFreesailSideEffect } from './side-effects.js';
import { isMoveRequest, moveByRequest, type InstanceLookup } from './move.js';
import { INVOKE_FUNCTION_RESPONSE, type ComponentId, type FunctionCall, type InvokeFunctionMessage, type SurfaceId } from './protocol.js';
import type { FunctionLookup } from './registry.js';
import type { SurfaceManager } from './surface.js';

/** How a catalog function went: its value, or a short code saying why it could not run. */
export type FunctionAnswer = { ok: true; value: unknown } | { ok: false; error: string };

export interface FunctionRunnerOptions {
  manager: SurfaceManager;
  /** The catalogs' function implementations (a renderer's registry). */
  functions: FunctionLookup | (() => FunctionLookup | undefined);
  /** What the renderer drew, for moves a function asks for. Without it, a move answers `unknown-surface`. */
  instances?: InstanceLookup;
  /** Send an action to the agent (a function's `actionDispatch`, or a data write's action). */
  sendAction(surfaceId: SurfaceId, name: string, sourceComponentId: ComponentId, context: Record<string, unknown>): void;
}

/** Where an answer to the agent goes: the transport's `sendAction`. */
export interface FunctionAnswerSink {
  sendAction(surfaceId: SurfaceId, name: string, sourceComponentId: ComponentId, context: Record<string, unknown>): unknown;
}

export class FunctionRunner {
  constructor(private readonly options: FunctionRunnerOptions) {}

  private get functions(): FunctionLookup | undefined {
    const f = this.options.functions;
    return typeof f === 'function' ? f() : f;
  }

  /**
   * Run a function on a surface: a control's `functionCall` (`source` is the
   * control) or one the agent invokes (`byAgent`). Its value comes back; its
   * effects are applied.
   */
  run(surfaceId: SurfaceId, call: FunctionCall, options: { source: ComponentId; scopeData?: unknown; byAgent?: boolean }): FunctionAnswer {
    const { manager } = this.options;
    const surface = manager.getSurface(surfaceId);
    const functions = this.functions;
    if (!surface) return { ok: false, error: 'unknown-surface' };
    if (!functions?.getFunction(surface.catalogId, call.call)) return { ok: false, error: 'unknown-function' };
    let result: unknown;
    try {
      result = evaluateFunction(call, surface.dataModel, surface.catalogId, functions, options.scopeData, { throwOnError: true });
    } catch {
      return { ok: false, error: 'failed' };
    }
    if (isMoveRequest(result)) {
      const moved = this.options.instances
        ? moveByRequest(manager, this.options.instances, String(surfaceId), result)
        : 'unknown-surface';
      return typeof moved === 'string' ? { ok: false, error: moved } : { ok: true, value: moved };
    }
    if (!isFreesailSideEffect(result)) return { ok: true, value: result ?? null };
    if (result._effect === 'dataModelUpdate') manager.updateDataModel(surfaceId, result.path, result.value);
    const action = result._effect === 'actionDispatch' ? { name: result.name, context: result.context } : result.action;
    if (action && !options.byAgent) this.options.sendAction(surfaceId, action.name, options.source, action.context ?? {});
    return { ok: true, value: null };
  }

  /** The agent invoked a function (`invokeFunction`): run it and answer, ok with its value or not with why. */
  answer(request: InvokeFunctionMessage['invokeFunction'], sink: FunctionAnswerSink): FunctionAnswer {
    const answer = this.run(request.surfaceId, { call: request.call, args: request.args ?? {} } as FunctionCall, {
      source: '__system' as ComponentId,
      byAgent: true,
    });
    void sink.sendAction(request.surfaceId, INVOKE_FUNCTION_RESPONSE, '__system' as ComponentId, {
      requestId: request.requestId,
      ...answer,
    });
    return answer;
  }
}
