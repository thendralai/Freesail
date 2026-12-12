// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview What each Freesail event means to the model
 *
 * The protocol's own actions (a surface the user put away, deleted, brought
 * back from the recycle bin or moved by hand; the user stepping into the room
 * or out of it; surfaces restored from last time; a timer the agent set) and
 * client errors, turned
 * into what the agent does with them: start a turn, keep a note for the next
 * one, or nothing. Every agent built on the runtime needs the same, and the
 * protocol owns these names, so the runtime keeps up with them (moved here
 * from the example agent, 29 Nov 2026, word for word).
 *
 * Arrivals are reported without words (`entered`, `returned`): a welcome is
 * always the app's. Any action's meaning can be changed by name (`overrides`).
 */

import { EnvironmentTracker, describePointing, describeSelection, type ActionEnvironment } from './environment.js';
import type { ActionEvent, SessionNotification } from './types.js';

/** What the model is told about a surface the user hid. */
export const HIDDEN_NOTE = 'It is kept as it is, out of sight, and stays hidden: you can read and update it as usual, and the user is told when you change it (a notice with a Show button on a headset, a mark in the Minimized list in a 2D app). Bring it back with update_surface (hidden: false) when the user needs it. When you change it, say it is put away.';

/** What an event means for the agent. */
export type AgentEvent =
  /** Start a turn with this text, or join the one running. */
  | { kind: 'turn'; text: string }
  /** Keep this for the next turn; it needs no reply. */
  | { kind: 'note'; text: string }
  /** The user typed: `text` for the model (with what they pointed at), `display` for the chat. */
  | { kind: 'chat'; text: string; display: string }
  /** The user spoke (a transcript from the client): see `SessionEvents.voice`. */
  | { kind: 'voice'; transcript: string; environment?: ActionEnvironment }
  /** The user came into the room, once a session. `prefix`: the environment, when it changed ('' or a line ending in a newline). */
  | { kind: 'entered'; prefix: string }
  /** The user stepped out of the room to the page; `note` is for the next turn. */
  | { kind: 'left'; note: string }
  /** The user came back into the room after `seconds` away, in the same session. */
  | { kind: 'returned'; seconds: number; prefix: string }
  /**
   * The client brought back the surfaces from last time in this thread:
   * `notes` for the next turn; the ids, for skills that keep things on them.
   */
  | { kind: 'restored'; surfaces: string[]; hidden: string[]; notes: string[] }
  /** Worth a line in the log, nothing more. */
  | { kind: 'log'; text: string }
  | { kind: 'ignore' };

/** Gives an action its own meaning, in place of the runtime's. */
export type ActionOverride = (action: ActionEvent, context: { prefix: string; selection: string }) => AgentEvent;

export interface SessionEventsOptions {
  /** By action name. */
  overrides?: Record<string, ActionOverride>;
  /** Clock, for how long the user was out of the room (tests). */
  now?: () => number;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []);

/**
 * One session's events, as the model should hear them. Holds what must be
 * remembered between them: the environment last described, whether the user
 * has been welcomed this session, and when they stepped out.
 */
export class SessionEvents {
  /** The environment (device, anchor targets), told only when it changes. */
  readonly environment = new EnvironmentTracker();
  private welcomed = false;
  private leftAt: number | null = null;
  private readonly now: () => number;

  constructor(private readonly options: SessionEventsOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /** What the user said: the turn's text, with the environment when it changed and what they selected or pointed at. */
  voice(transcript: string, environment?: ActionEnvironment): string {
    const note = this.environment.describeIfChanged(environment);
    return `${note ? `${note}\n` : ''}[Voice] The user said: "${transcript}"${describeSelection(environment)}${describePointing(environment)}`;
  }

  describe(notification: SessionNotification): AgentEvent {
    if (notification.type === 'error') {
      const { event } = notification;
      return {
        kind: 'turn',
        text:
          `[System Error] The client reported an error on surface "${event.surfaceId}": ` +
          `${event.code} — ${event.message}` +
          (event.path ? ` (path: ${event.path})` : ''),
      };
    }

    const { event: action } = notification;

    // The user typed in the chat: always a turn of its own.
    if (action.name === 'usr_msg' && action.surfaceId === '__chat') {
      const text = (action.context as { text?: string })?.text;
      // What the user pointed at before typing goes to the model, not into the chat shown.
      return text ? { kind: 'chat', text: `${text}${describePointing(action.environment)}`, display: text } : { kind: 'ignore' };
    }

    // Voice transcribed on the headset arrives as an action.
    if (action.name === 'voiceCommand') {
      const transcript = (action.context as { transcript?: string })?.transcript;
      return transcript ? { kind: 'voice', transcript, ...(action.environment ? { environment: action.environment } : {}) } : { kind: 'ignore' };
    }

    // Spatial clients: environment (device, anchor targets) only when it changed.
    const environmentNote = this.environment.describeIfChanged(action.environment);
    const prefix = environmentNote ? `${environmentNote}\n` : '';
    const selection = describeSelection(action.environment) + describePointing(action.environment);

    const override = this.options.overrides?.[action.name];
    if (override) return override(action, { prefix, selection });

    // The user came into the room: once a session.
    if (action.name === '__spatial_entered') {
      if (this.welcomed) return { kind: 'ignore' };
      this.welcomed = true;
      return { kind: 'entered', prefix };
    }

    // The user stepped out of the room to the page (the session stays open), and came back.
    if (action.name === '__spatial_left') {
      this.leftAt = this.now();
      return { kind: 'left', note: '[Session] The user stepped out of the room to the 2D page for a while; the session stayed open, and anything you said meanwhile was not heard.' };
    }
    if (action.name === '__spatial_returned') {
      if (this.leftAt === null) return { kind: 'ignore' };
      const seconds = (this.now() - this.leftAt) / 1000;
      this.leftAt = null;
      return { kind: 'returned', seconds, prefix };
    }

    // The client brought back the surfaces from last time in this thread.
    // (`__spatial_surfaces_restored` was the headset's name for it until 26 Nov 2026.)
    if (action.name === '__surfaces_restored' || action.name === '__spatial_surfaces_restored') {
      const surfaces = strings((action.context as { surfaces?: unknown }).surfaces);
      const hidden = strings((action.context as { hidden?: unknown }).hidden);
      const changes = strings((action.context as { notes?: unknown }).notes);
      const notes: string[] = [];
      if (surfaces.length > 0) {
        notes.push(
          `[Session] What you built in this conversation last time came back, with its data: ${surfaces.map((id) => `"${id}"`).join(', ')}. ` +
          `They are showing now. Update them as they are; do not create them again.${changes.length > 0 ? ` On the way back: ${changes.join(' ')}` : ''}`,
        );
      }
      if (hidden.length > 0) {
        notes.push(`[Session] Still put away by the user (hidden, minimized): ${hidden.map((id) => `"${id}"`).join(', ')}. ${HIDDEN_NOTE}`);
      }
      return { kind: 'restored', surfaces, hidden, notes };
    }

    // Informational spatial events (targets changed, placement fell back) need no reply. The new
    // environment is held back and shown with the next real turn instead of starting one now.
    if (action.name.startsWith('__spatial_')) {
      if (environmentNote) this.environment.reset();
      const c = action.context as Record<string, string | undefined>;
      // The primary surface on an anchor changed: the newer one took over from the older.
      if (action.name === '__spatial_primary_changed') {
        return { kind: 'note', text: `[Spatial] "${c['surfaceId']}" is now the primary surface on its anchor; "${c['previous']}" is no longer primary there.` };
      }
      // The user moved a surface by hand: so the model leaves it there.
      if (action.name === '__spatial_surface_moved') {
        const where = c['kind'] && c['kind'] !== 'free' ? `the ${c['kind']} (${c['target']})` : 'a spot of their choosing';
        return { kind: 'note', text: `[Spatial] The user moved the "${c['surfaceId']}" surface by hand onto ${where}. Leave it there: do not move or recreate it.` };
      }
      // The app put a surface there for the agent (the welcome cards on a first visit): it is the agent's now.
      if (action.name === '__spatial_surface_added') {
        return { kind: 'note', text: `[Spatial] The headset put the "${c['surfaceId']}" surface (${c['title'] ?? 'untitled'}) on the table for you: it is yours now, like a surface you made. Read it with get_component_tree before you change it; do not create it again.` };
      }
      // The user laid a surface down or stood it up by hand.
      if (action.name === '__spatial_surface_turned') {
        const how = c['tilt'] === 'slanted' ? 'to lean back (slanted)' : c['orientation'] === 'horizontal' ? 'to lie flat' : 'to stand upright';
        return { kind: 'note', text: `[Spatial] The user turned the "${c['surfaceId']}" surface ${how} by hand. Leave it so: do not set its orientation unless they ask.` };
      }
      return { kind: 'log', text: `Spatial event: ${action.name}` };
    }

    // The user brought a surface back from the recycle bin (a 2D app).
    if (action.name === 'surface_restored') {
      const id = (action.context as { surfaceId?: string }).surfaceId;
      return { kind: 'note', text: `[UI] The user brought the "${id}" surface back from the recycle bin. It is showing again, as it was when they deleted it: update it as usual.` };
    }

    // The user hid a surface (put it away) or showed it again.
    if (action.name === 'surface_hidden' || action.name === 'surface_shown') {
      const id = (action.context as { surfaceId?: string }).surfaceId;
      return {
        kind: 'note',
        text: action.name === 'surface_hidden'
          ? `[UI] The user put the "${id}" surface away (hidden). ${HIDDEN_NOTE}`
          : `[UI] The user brought the "${id}" surface back out. It is showing again, as it is now.`,
      };
    }

    // A timer the agent set came (the gateway's set_timer): a turn, to act on its note now.
    if (action.name === '__timer') {
      const c = action.context as { note?: string; when?: string; timerId?: string };
      return { kind: 'turn', text: `${prefix}[Timer] A timer you set came (${c.when ?? 'now'}; id ${c.timerId ?? 'unknown'}). Your note: "${c.note ?? ''}" Act on it now.` };
    }

    if (action.name === '__capabilities_set') {
      return { kind: 'log', text: `Capabilities: ${JSON.stringify(action.context['capabilities'])}` };
    }

    // Every other action: a turn.
    const contextStr =
      action.context && Object.keys(action.context).length > 0
        ? `\nAction data: ${JSON.stringify(action.context, null, 2)}`
        : '';
    const dataModelStr =
      action.clientDataModel && Object.keys(action.clientDataModel).length > 0
        ? `\nClient data model: ${JSON.stringify(action.clientDataModel, null, 2)}`
        : '';

    // The user deleted a surface: the model hears of it at once, as for information only
    // (20 Nov 2026: told it as a plain action, it spoke its decision to say nothing).
    const deletedByUser = action.name === 'surface_deleted' && (action.context as { reason?: string }).reason === 'client';
    if (deletedByUser) {
      const inBin = (action.context as { bin?: unknown }).bin === true;
      return {
        kind: 'turn',
        text: prefix +
          `[UI Action] The user deleted the "${(action.context as { surfaceId?: string }).surfaceId}" surface` +
          `${inBin ? ' (it is in their recycle bin, where they can restore it)' : ''}. ` +
          `For your information only: no action is needed. Don't make it again unless they ask.${contextStr}`,
      };
    }
    return {
      kind: 'turn',
      text: prefix +
        `[UI Action] The user triggered "${action.name}" on component ` +
        `"${action.sourceComponentId}" in surface "${action.surfaceId}".${selection}${contextStr}${dataModelStr}`,
    };
  }
}

/** Notes kept for the next turn, given out once. */
export class NoteBuffer {
  private notes: string[] = [];

  add(...notes: string[]): void {
    this.notes.push(...notes.filter((n) => n.length > 0));
  }

  /** The notes as lines for the next prompt ('' for none), and forgets them. */
  take(): string {
    const notes = this.notes.splice(0);
    return notes.length > 0 ? `${notes.join('\n')}\n` : '';
  }
}
