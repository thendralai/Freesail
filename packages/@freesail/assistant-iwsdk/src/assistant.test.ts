// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Box3, DistanceGrabbable, Grabbed, Group, Hovered, OneHandGrabbable, PokeInteractable, Pressed, RayInteractable, World, type Entity } from '@iwsdk/core';
import { Text } from '@pmndrs/uikit';
import { Conversation, SilentPlayer, type SpeechInput, type SpeechInputHandlers } from '@freesail/voice';
import { FreesailPressable, PressSystem, type AssistantProps, type SpatialMountContext } from '@freesail/iwsdk';
import { DEFAULT_SPATIAL_PERMISSIONS, DEFAULT_XR_PREFERENCES, type SpatialPermissions, type SpatialPermissionsControl, type XRPreferences, type XRPreferencesControl } from '@freesail/xr';
import { SpatialPermissionsPanel } from './permissions-panel.js';
import { deskMicAssistant } from './desk-mic.js';
import { ConversationBoard } from './conversation-board.js';
import { CaptionPanel, captionText } from './caption.js';
import { createDeskMic } from './desk-mic-model.js';
import { connectionStatus, displayText, linkIcon, micIcon, micStatus, talkPrompt } from './status.js';

/** A speech input the test drives by hand. */
class FakeInput implements SpeechInput {
  available = true;
  handlers: SpeechInputHandlers | null = null;
  heard = '';
  start(h: SpeechInputHandlers) { this.handlers = h; }
  stop() { this.handlers?.onFinal(this.heard, 'en-GB'); }
  cancel() { this.handlers = null; }
}

let world: World;
let input: FakeInput;
let sent: string[];
let conversation: Conversation;
let entities: Entity[];

const ctx: SpatialMountContext = {
  surfaceId: '__assistant' as never,
  componentId: 'root' as never,
  key: 'root',
  createEntity: (obj, parent) => {
    const e = world.createTransformEntity(obj, { parent });
    entities.push(e);
    return e;
  },
};

function props(): AssistantProps {
  return {
    component: { id: 'root', component: 'Assistant' } as never,
    meta: {} as never,
    dataModel: {},
    onAction: () => {},
    onDataChange: () => {},
    onFunctionCall: () => {},
    conversation,
    permissions: permissionsControl(),
    preferences: preferencesControl(),
  };
}

/** A preferences control backed by a plain variable. */
function preferencesControl(initial: XRPreferences = DEFAULT_XR_PREFERENCES): XRPreferencesControl {
  let current = initial;
  const listeners = new Set<(p: XRPreferences) => void>();
  return {
    get: () => current,
    set: (p) => { current = p; for (const fn of listeners) fn(p); },
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

/** A permissions control backed by a plain variable, like FreesailXR's. */
function permissionsControl(initial: SpatialPermissions = DEFAULT_SPATIAL_PERMISSIONS): SpatialPermissionsControl {
  let current = initial;
  const listeners = new Set<(p: SpatialPermissions) => void>();
  return {
    get: () => current,
    set: (p) => { current = p; for (const fn of listeners) fn(p); },
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

/** All text currently set on uikit Texts under `root`. */
function texts(root: Group): string[] {
  const out: string[] = [];
  root.traverse((o) => { if (o instanceof Text) out.push(String((o as unknown as { properties: { peek(): { text?: string } } }).properties.peek().text ?? '')); });
  return out;
}

beforeEach(() => {
  world = new World();
  for (const c of [FreesailPressable, RayInteractable, PokeInteractable, Pressed, OneHandGrabbable, DistanceGrabbable, Grabbed, Hovered]) world.registerComponent(c);
  world.registerSystem(PressSystem);
  input = new FakeInput();
  sent = [];
  entities = [];
  conversation = new Conversation({ input, output: null, player: new SilentPlayer(), language: 'en-GB', send: (t) => sent.push(t) });
});

afterEach(() => {
  conversation.dispose();
  vi.restoreAllMocks();
});

describe('deskMicAssistant', () => {
  it('declares a near and a far gesture', () => {
    expect(deskMicAssistant().gestures).toEqual({ near: ['poke'], far: ['pinch'] });
  });

  it('press to talk, press again to send (toggle by default)', () => {
    const node = deskMicAssistant()(props());
    node.mount(ctx, world.createTransformEntity(new Group()));
    const mic = entities[0]!;
    expect(mic.hasComponent(RayInteractable)).toBe(true);
    expect(mic.hasComponent(PokeInteractable)).toBe(true);
    mic.addComponent(Pressed);
    mic.removeComponent(Pressed);
    expect(conversation.mic).toBe('starting');
    input.handlers!.onListening?.();
    input.heard = 'the boiler and the landlord';
    mic.addComponent(Pressed);
    mic.removeComponent(Pressed);
    expect(sent).toEqual(['the boiler and the landlord']);
    node.dispose();
  });

  it('builds a mic and a button that stand on the surface (nothing below y = 0)', () => {
    const desk = createDeskMic();
    const box = new Box3().setFromObject(desk.object);
    expect(box.min.y).toBeGreaterThanOrEqual(-1e-6);
    expect(box.max.y).toBeLessThanOrEqual(desk.height + 0.01);
    expect(box.max.x - box.min.x).toBeLessThanOrEqual(desk.width + 0.01);
    desk.setState('on');
    desk.dispose();
  });
});

describe('ConversationBoard', () => {
  const user = (content: string) => ({ role: 'user', content });
  const assistant = (content: string) => ({ role: 'assistant', content });

  it('while the user speaks, their words take the whole board (the latest of a long one); then the talk comes back, following the newest', () => {
    const board = new ConversationBoard({ name: 'Skipper', messages: 4 });
    type Peek = { properties: { peek(): { display?: string; text?: string } } };
    const parts = board as unknown as { heard: Peek; list: Peek; followNewest: boolean };
    const said = (heard: string, messages: Array<{ role: string; content: string }>) =>
      ({ ...conversation, mic: heard ? 'listening' : 'idle', heard, messages, connection: conversation.connection, muted: false, status: 'listening' }) as unknown as Conversation;
    board.update(said('the boiler and', [user('one'), assistant('two')]));
    expect(parts.heard.properties.peek().display).toBe('flex');
    expect(parts.list.properties.peek().display).toBe('none');
    // A long one shows its latest words.
    const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
    board.update(said(long, [user('one'), assistant('two')]));
    const text = parts.heard.properties.peek().text ?? '';
    expect(text.startsWith('…')).toBe(true);
    expect(text.endsWith('word79')).toBe(true);
    // Said: it is part of the talk, which shows again at its newest.
    parts.followNewest = false;
    board.update(said('', [user('one'), assistant('two'), user('the boiler and the landlord')]));
    expect(parts.heard.properties.peek().display).toBe('none');
    expect(parts.list.properties.peek().display).toBe('flex');
    expect(parts.followNewest).toBe(true);
  });

  it('shows the conversation, labelled, newest last', () => {
    const board = new ConversationBoard({ name: 'Skipper', messages: 4 });
    conversation.setMessages([user('one'), assistant('two'), user('three'), assistant('**Four** things.'), user('Thanks')], false);
    board.update(conversation);
    const shown = texts(board.object);
    expect(shown).toContain('Four things.');
    expect(shown).toContain('Thanks');
    expect(shown).not.toContain('one'); // only the newest four
    expect(shown).toContain('Skipper');
    expect(shown).toContain('You');
    board.dispose();
  });

  it('spells out mic states the user must act on, and the talk mode while listening', () => {
    const board = new ConversationBoard({ prompt: 'Pinch and hold the birdhouse to talk' });
    board.update(conversation);
    expect(texts(board.object)).toContain('Pinch and hold the birdhouse to talk');
    conversation.hold();
    input.handlers!.onListening?.();
    board.update(conversation);
    expect(texts(board.object)).toContain('Listening... let go to send');
    input.handlers!.onError('not-allowed');
    board.update(conversation);
    expect(texts(board.object)).toContain('Mic blocked - allow the microphone');
    board.dispose();
  });

  it('has a scroll knob of its own (grabbable, near or far), separate from the board', () => {
    const board = new ConversationBoard();
    const entity = board.mount(ctx, world.createTransformEntity(new Group()));
    expect(entity.hasComponent(RayInteractable)).toBe(true);
    const knob = entities.find((e) => e !== entity && e.object3D?.name === 'freesail:board-knob')!;
    expect(knob).toBeDefined();
    expect(knob.hasComponent(DistanceGrabbable) || knob.hasComponent(OneHandGrabbable)).toBe(true);
    board.tick();
    board.dispose();
  });

  it('a Mute button of its own below the board mutes the microphone, and unmutes it', () => {
    const board = new ConversationBoard({ muteButton: true });
    const entity = board.mount(ctx, world.createTransformEntity(new Group()));
    board.update(conversation);
    const mute = entities.find((e) => e !== entity && texts(e.object3D as Group).includes('Mute'))!;
    expect(mute).toBeDefined();
    expect(mute.hasComponent(RayInteractable) && mute.hasComponent(PokeInteractable)).toBe(true);
    board.object.position.y = 1.2;
    board.tick();
    expect(mute.object3D!.position.y).toBeLessThan(1.2 - board.height);
    mute.addComponent(Pressed);
    mute.removeComponent(Pressed);
    expect(conversation.muted).toBe(true);
    board.update(conversation);
    expect(texts(mute.object3D as Group)).toContain('Unmute');
    mute.addComponent(Pressed);
    mute.removeComponent(Pressed);
    expect(conversation.muted).toBe(false);
    board.dispose();
  });
});

describe('CaptionPanel', () => {
  it('shows "Thinking..." while the agent works, then its reply', () => {
    const caption = new CaptionPanel();
    conversation.sendText('plan the weekend');
    caption.update(conversation);
    expect(texts(caption.object)).toContain('Thinking...');
    conversation.setMessages([{ role: 'user', content: 'plan the weekend' }], false);
    conversation.setMessages([{ role: 'user', content: 'plan the weekend' }, { role: 'assistant', content: 'Two days on the wall.' }], false);
    caption.update(conversation);
    expect(texts(caption.object)).toContain('Two days on the wall.');
    caption.dispose();
  });

  it('trims long replies at a sentence and strips markdown', () => {
    expect(captionText('**Done.**  Three   cards.')).toBe('Done. Three cards.');
    const long = 'Saturday morning you are driving Sam. '.repeat(20);
    const out = captionText(long);
    expect(out.length).toBeLessThanOrEqual(280);
    expect(out.endsWith('.')).toBe(true);
  });
});

describe('status wording and icons', () => {
  it('describes every mic state in plain words', () => {
    expect(micStatus('ready', 'connected')).toEqual({ text: 'Mic ready - press to talk', color: micStatus('sent', 'connected').color });
    expect(micStatus('ready', 'connected').color).not.toBe(micStatus('unavailable', 'connected').color);
    expect(micStatus('listening', 'connected').text).toBe('Mic on - listening');
    expect(micStatus('sent', 'disconnected').text).toBe('Mic off - will send when connected');
    expect(micStatus('blocked', 'connected').text).toContain('allow the microphone');
    expect(micStatus('unavailable', undefined).text).toBe('Mic not available here');
  });

  it('describes the gateway connection with a colour per state', () => {
    const c = connectionStatus('connected');
    const r = connectionStatus('reconnecting');
    const d = connectionStatus('disconnected');
    expect([c.text, r.text, d.text]).toEqual(['Gateway connected', 'Reconnecting to gateway...', 'Gateway offline']);
    expect(new Set([c.color, r.color, d.color]).size).toBe(3);
  });

  it('uses only plain ASCII (runtime fonts may lack typographic glyphs)', () => {
    const states = ['ready', 'starting', 'listening', 'sent', 'missed', 'blocked', 'unavailable', 'unreachable'] as const;
    const all = [...states.map((m) => micStatus(m, 'connected').text), ...(['connected', 'connecting', 'reconnecting', 'disconnected'] as const).map((c) => connectionStatus(c).text)];
    for (const t of all) expect(/^[\x20-\x7e]+$/.test(t), t).toBe(true);
    expect(displayText('Sorry — I didn’t catch that… “again”')).toBe('Sorry - I didn\'t catch that... "again"');
  });

  it('crosses the mic out only when it cannot be used, and colours it while live', () => {
    expect(micIcon('ready').off).toBe(false);
    expect(micIcon('listening')).toEqual({ off: false, color: micIcon('blocked').color });
    for (const s of ['blocked', 'unavailable', 'unreachable'] as const) expect(micIcon(s).off).toBe(true);
    expect(micIcon('ready').color).not.toBe(micIcon('listening').color);
  });

  it('shows the connection as connected, connecting or offline', () => {
    expect(linkIcon('connected').off).toBe(false);
    expect(linkIcon('reconnecting').color).not.toBe(linkIcon('connected').color);
    expect(linkIcon('disconnected').off).toBe(true);
    expect(linkIcon(undefined).off).toBe(true);
  });
});

describe('SpatialPermissionsPanel', () => {
  it('shows one row per sense and switches a sense when its row is pressed', () => {
    const control = permissionsControl();
    const panel = new SpatialPermissionsPanel({ name: 'Skipper' });
    panel.mount(ctx, world.createTransformEntity(new Group()), control);
    expect(texts(panel.object)).toContain('Skipper can sense');
    expect(texts(panel.object)).toContain('Camera photos');
    // Rows are pressable entities: the holder first, then one per sense (room, position, gaze, view).
    const gazeRow = entities[3]!;
    expect(gazeRow.hasComponent(RayInteractable)).toBe(true);
    gazeRow.addComponent(Pressed);
    gazeRow.removeComponent(Pressed);
    expect(control.get().gaze).toBe(true);
    gazeRow.addComponent(Pressed);
    gazeRow.removeComponent(Pressed);
    expect(control.get().gaze).toBe(false);
    panel.dispose();
  });

  it('lists the preferences under Settings when asked, and switches one when its row is pressed', () => {
    const control = permissionsControl();
    const prefs = preferencesControl();
    const panel = new SpatialPermissionsPanel({ name: 'Skipper', preferences: true });
    panel.mount(ctx, world.createTransformEntity(new Group()), control, prefs);
    expect(texts(panel.object)).toContain('Settings');
    expect(texts(panel.object)).toContain('Follow room scans');
    // The holder, four senses, then the preference.
    const scanRow = entities[5]!;
    scanRow.addComponent(Pressed);
    scanRow.removeComponent(Pressed);
    expect(prefs.get().moveOnRoomScan).toBe(false);
    expect(control.get()).toEqual(DEFAULT_SPATIAL_PERMISSIONS);
    expect(new SpatialPermissionsPanel().height).toBeLessThan(panel.height);
    panel.dispose();
  });

  it('cannot be pressed while hidden', () => {
    const control = permissionsControl();
    const panel = new SpatialPermissionsPanel();
    panel.mount(ctx, world.createTransformEntity(new Group()), control);
    panel.setShown(false);
    const viewRow = entities[4]!;
    expect(viewRow.hasComponent(RayInteractable)).toBe(false);
    panel.dispose();
  });
});

describe('talkPrompt', () => {
  const at = (over: Partial<Parameters<typeof talkPrompt>[0]>) => ({ mic: 'ready' as const, connection: 'connected' as const, inConversation: false, status: 'idle' as const, ...over });

  it('says what the talk control does now, in each mode', () => {
    expect(talkPrompt(at({}), 'hold')).toBe('Pinch and hold to talk');
    expect(talkPrompt(at({}), 'conversation')).toBe('Pinch to talk');
    expect(talkPrompt(at({}), 'conversation', 'Pinch the birdhouse to talk')).toBe('Pinch the birdhouse to talk');
    expect(talkPrompt(at({ mic: 'listening' }), 'hold')).toBe('Listening... let go to send');
  });

  it('during a conversation: listening, thinking, or how to interrupt', () => {
    expect(talkPrompt(at({ inConversation: true, mic: 'listening', status: 'listening' }), 'conversation')).toBe('Listening... just talk (pinch to finish)');
    expect(talkPrompt(at({ inConversation: true, mic: 'sent', status: 'thinking' }), 'conversation')).toBe('Thinking...');
    expect(talkPrompt(at({ inConversation: true, mic: 'sent', status: 'speaking' }), 'conversation')).toBe('Pinch to interrupt');
    expect(talkPrompt(at({ mic: 'unreachable' }), 'conversation')).toBe('Voice not connected - retrying');
  });

  it('with the microphone open: just talk, muted, or why it can\'t hear', () => {
    const open = (over: Partial<Parameters<typeof talkPrompt>[0]>) => at({ micOpen: true, inConversation: true, mic: 'listening', ...over });
    expect(talkPrompt(open({}), 'conversation')).toBe('Just talk');
    expect(talkPrompt(open({ status: 'listening' }), 'conversation')).toBe('Listening...');
    expect(talkPrompt(open({ mic: 'sent', status: 'thinking' }), 'conversation')).toBe('Thinking...');
    expect(talkPrompt(open({ status: 'speaking' }), 'conversation')).toBe('Pinch to interrupt');
    expect(talkPrompt(open({ muted: true, inConversation: false, mic: 'ready' }), 'conversation')).toBe('Muted');
    expect(talkPrompt(open({ mic: 'unreachable', inConversation: false }), 'conversation')).toBe('Voice not connected - retrying');
    // A sound with no words is not worth a word.
    expect(talkPrompt(open({ mic: 'missed' }), 'conversation')).toBe('Just talk');
  });
});
