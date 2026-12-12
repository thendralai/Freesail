// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * What each Freesail event means to the model. The texts are the example
 * agent's, word for word, as they were before they moved here (29 Nov 2026):
 * a change of wording is its own change, with its own test.
 */
import { describe, it, expect } from 'vitest';
import { HIDDEN_NOTE, NoteBuffer, SessionEvents } from './events.js';
import type { ActionEnvironment } from './environment.js';
import type { ActionEvent, SessionNotification } from './types.js';

const env: ActionEnvironment = {
  device: { profile: 'quest-3s', input: ['hands'], voice: true },
  anchorTargets: [{ id: 'user' }, { id: 'table-1', kind: 'table' }],
};
const ENV_LINE = '[Environment] The user is in a headset: quest-3s (hands, voice). Anchor targets you can attach surfaces to: user, table-1 (table).';

const action = (name: string, context: Record<string, unknown> = {}, extra: Partial<ActionEvent> = {}): SessionNotification => ({
  type: 'action',
  event: { name, surfaceId: 'week', sourceComponentId: 'btn', context, ...extra },
});

describe('SessionEvents: what the user says and types', () => {
  it('turns a chat message into a turn of its own, with what they pointed at for the model only', () => {
    const events = new SessionEvents();
    const pointed = { ...env, pointed: [{ id: 'p1', on: 'table-1', secondsAgo: 3 }] };
    expect(events.describe(action('usr_msg', { text: 'put it here' }, { surfaceId: '__chat', environment: pointed }))).toEqual({
      kind: 'chat',
      display: 'put it here',
      text: 'put it here Recently the user pointed at p1 (a spot on table-1, 3 s before). If their words refer to it ("this", "that", "here"), it is what they mean.',
    });
  });

  it('passes a transcript on, and words it with the environment once', () => {
    const events = new SessionEvents();
    expect(events.describe(action('voiceCommand', { transcript: 'hello' }, { environment: env }))).toEqual({ kind: 'voice', transcript: 'hello', environment: env });
    expect(events.voice('hello', env)).toBe(`${ENV_LINE}\n[Voice] The user said: "hello"`);
    expect(events.voice('again', env)).toBe('[Voice] The user said: "again"');
  });
});

describe('SessionEvents: timers', () => {
  it('starts a turn when a timer the agent set comes, with its note', () => {
    const events = new SessionEvents();
    expect(events.describe(action('__timer', { timerId: 't1', note: 'Say the tea is ready.', when: 'Friday 13 Nov, 12:20' }))).toEqual({
      kind: 'turn',
      text: '[Timer] A timer you set came (Friday 13 Nov, 12:20; id t1). Your note: "Say the tea is ready." Act on it now.',
    });
  });
});

describe('SessionEvents: the room', () => {
  it('reports the user coming in once a session, with the environment', () => {
    const events = new SessionEvents();
    expect(events.describe(action('__spatial_entered', {}, { environment: env }))).toEqual({ kind: 'entered', prefix: `${ENV_LINE}\n` });
    expect(events.describe(action('__spatial_entered', {}, { environment: env }))).toEqual({ kind: 'ignore' });
  });

  it('notes a step out, and reports how long it lasted on the way back', () => {
    let now = 1_000;
    const events = new SessionEvents({ now: () => now });
    expect(events.describe(action('__spatial_left'))).toEqual({
      kind: 'left',
      note: '[Session] The user stepped out of the room to the 2D page for a while; the session stayed open, and anything you said meanwhile was not heard.',
    });
    now += 95_000;
    expect(events.describe(action('__spatial_returned'))).toEqual({ kind: 'returned', seconds: 95, prefix: '' });
    // Back without having left (a second notice): nothing.
    expect(events.describe(action('__spatial_returned'))).toEqual({ kind: 'ignore' });
  });

  it('notes what the user did by hand, in the room', () => {
    const events = new SessionEvents();
    expect(events.describe(action('__spatial_primary_changed', { surfaceId: 'a', previous: 'b' })))
      .toEqual({ kind: 'note', text: '[Spatial] "a" is now the primary surface on its anchor; "b" is no longer primary there.' });
    expect(events.describe(action('__spatial_surface_moved', { surfaceId: 'a', kind: 'wall', target: 'wall-1' })))
      .toEqual({ kind: 'note', text: '[Spatial] The user moved the "a" surface by hand onto the wall (wall-1). Leave it there: do not move or recreate it.' });
    expect(events.describe(action('__spatial_surface_moved', { surfaceId: 'a', kind: 'free' })))
      .toEqual({ kind: 'note', text: '[Spatial] The user moved the "a" surface by hand onto a spot of their choosing. Leave it there: do not move or recreate it.' });
    expect(events.describe(action('__spatial_surface_added', { surfaceId: 'welcome', title: 'Welcome' })))
      .toEqual({ kind: 'note', text: '[Spatial] The headset put the "welcome" surface (Welcome) on the table for you: it is yours now, like a surface you made. Read it with get_component_tree before you change it; do not create it again.' });
    expect(events.describe(action('__spatial_surface_turned', { surfaceId: 'a', tilt: 'slanted' })))
      .toEqual({ kind: 'note', text: '[Spatial] The user turned the "a" surface to lean back (slanted) by hand. Leave it so: do not set its orientation unless they ask.' });
    expect(events.describe(action('__spatial_surface_turned', { surfaceId: 'a', orientation: 'horizontal' })))
      .toEqual({ kind: 'note', text: '[Spatial] The user turned the "a" surface to lie flat by hand. Leave it so: do not set its orientation unless they ask.' });
  });

  it('holds a new environment back from an event that needs no reply, for the next real turn', () => {
    const events = new SessionEvents();
    expect(events.describe(action('__spatial_targets_changed', {}, { environment: env }))).toEqual({ kind: 'log', text: 'Spatial event: __spatial_targets_changed' });
    const next = events.describe(action('pressed', {}, { environment: env }));
    expect(next.kind === 'turn' && next.text.startsWith(`${ENV_LINE}\n[UI Action]`)).toBe(true);
  });
});

describe('SessionEvents: surfaces', () => {
  it('notes the surfaces brought back from last time, by either name', () => {
    const events = new SessionEvents();
    const expected = {
      kind: 'restored',
      surfaces: ['week'],
      hidden: ['notes'],
      notes: [
        '[Session] What you built in this conversation last time came back, with its data: "week". They are showing now. Update them as they are; do not create them again. On the way back: A day moved.',
        `[Session] Still put away by the user (hidden, minimized): "notes". ${HIDDEN_NOTE}`,
      ],
    };
    expect(events.describe(action('__surfaces_restored', { surfaces: ['week'], hidden: ['notes'], notes: ['A day moved.'] }))).toEqual(expected);
    expect(events.describe(action('__spatial_surfaces_restored', { surfaces: ['week'], hidden: ['notes'], notes: ['A day moved.'] }))).toEqual(expected);
  });

  it('notes a surface put away, shown again or brought back from the bin', () => {
    const events = new SessionEvents();
    expect(events.describe(action('surface_hidden', { surfaceId: 'week' }))).toEqual({ kind: 'note', text: `[UI] The user put the "week" surface away (hidden). ${HIDDEN_NOTE}` });
    expect(events.describe(action('surface_shown', { surfaceId: 'week' }))).toEqual({ kind: 'note', text: '[UI] The user brought the "week" surface back out. It is showing again, as it is now.' });
    expect(events.describe(action('surface_restored', { surfaceId: 'week' })))
      .toEqual({ kind: 'note', text: '[UI] The user brought the "week" surface back from the recycle bin. It is showing again, as it was when they deleted it: update it as usual.' });
  });

  it('tells of a surface the user deleted at once, for information only', () => {
    const events = new SessionEvents();
    expect(events.describe(action('surface_deleted', { surfaceId: 'week', reason: 'client', bin: true }))).toEqual({
      kind: 'turn',
      text: '[UI Action] The user deleted the "week" surface (it is in their recycle bin, where they can restore it). For your information only: no action is needed. Don\'t make it again unless they ask.\nAction data: {\n  "surfaceId": "week",\n  "reason": "client",\n  "bin": true\n}',
    });
  });
});

describe('SessionEvents: other actions and errors', () => {
  it('makes any other action a turn, with its data and the selection', () => {
    const events = new SessionEvents();
    expect(events.describe(action('task_moved', { id: 7 }, { clientDataModel: { days: [] }, environment: { ...env, selected: 'task_7' } }))).toEqual({
      kind: 'turn',
      text: `${ENV_LINE}\n[UI Action] The user triggered "task_moved" on component "btn" in surface "week". The user's current selection is "task_7".\nAction data: {\n  "id": 7\n}\nClient data model: {\n  "days": []\n}`,
    });
  });

  it('makes a client error a turn', () => {
    const events = new SessionEvents();
    expect(events.describe({ type: 'error', event: { code: 'VALIDATION_FAILED', message: 'bad', surfaceId: 'week', path: '/x' } })).toEqual({
      kind: 'turn',
      text: '[System Error] The client reported an error on surface "week": VALIDATION_FAILED — bad (path: /x)',
    });
  });

  it('only logs the declared capabilities', () => {
    const events = new SessionEvents();
    expect(events.describe(action('__capabilities_set', { capabilities: { catalogs: ['c'] } }))).toEqual({ kind: 'log', text: 'Capabilities: {"catalogs":["c"]}' });
  });

  it('lets an app give any action its own meaning', () => {
    const events = new SessionEvents({ overrides: { surface_hidden: (a) => ({ kind: 'note', text: `hidden ${String(a.context['surfaceId'])}` }) } });
    expect(events.describe(action('surface_hidden', { surfaceId: 'week' }))).toEqual({ kind: 'note', text: 'hidden week' });
  });
});

describe('NoteBuffer', () => {
  it('gives its notes out once, as lines', () => {
    const notes = new NoteBuffer();
    notes.add('one', '', 'two');
    expect(notes.take()).toBe('one\ntwo\n');
    expect(notes.take()).toBe('');
  });
});
