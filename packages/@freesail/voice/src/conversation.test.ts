// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Conversation, MIN_HOLD_MS } from './conversation.js';
import { WebSpeechInput, type SpeechInput, type SpeechInputHandlers, type SpeechStartOptions } from './input.js';
import { WebSpeechOutput, spokenText, type SpeechOutput } from './output.js';
import type { AudioPlayer, VoiceChannel, VoiceChannelEvents } from './channel.js';

/** A scriptable stand-in for the browser's SpeechRecognition. */
class FakeRecognition {
  static last: FakeRecognition | null = null;
  lang = '';
  continuous = false;
  interimResults = false;
  onaudiostart: (() => void) | null = null;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  constructor() { FakeRecognition.last = this; }
  start() { this.started = true; }
  stop() { this.onend?.(); }
  abort() { this.onerror?.({ error: 'aborted' }); this.onend?.(); }
  /** Emit results: [text, isFinal][] from index `from`. */
  emit(results: Array<[string, boolean]>, from = 0) {
    const list = results.map(([t, isFinal]) => ({ isFinal, 0: { transcript: t } }));
    this.onresult?.({ resultIndex: from, results: list });
  }
}

/** Records what would be spoken. */
class FakeOutput implements SpeechOutput {
  spoken: string[] = [];
  cancels = 0;
  readonly available = true;
  speak(text: string) { this.spoken.push(text); }
  cancel() { this.cancels++; }
}

/** A player that never touches Web Audio. */
class SilentPlayer implements AudioPlayer {
  unlock() {}
  enqueue(_pcm: ArrayBuffer, _rate: number) {}
  stop() {}
  level() { return 0; }
  get playing() { return false; }
}

let sent: Array<{ text: string; via: string; language: string }>;
let output: FakeOutput;
let clock: number;

function conversation(input: SpeechInput | null = new WebSpeechInput('en-GB')) {
  return new Conversation({
    input,
    output,
    player: new SilentPlayer(),
    language: 'en-GB',
    send: (text, details) => sent.push({ text, ...details }),
  });
}

/** Hold for long enough to count as speech, then let go. */
function holdAndRelease(c: Conversation, during?: () => void) {
  c.hold();
  during?.();
  clock += MIN_HOLD_MS + 500;
  c.release();
}

beforeEach(() => {
  vi.stubGlobal('SpeechRecognition', FakeRecognition);
  sent = [];
  output = new FakeOutput();
  clock = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Conversation: talking', () => {
  it('hold to talk: partials stay local, one final transcript is sent as voice', () => {
    const c = conversation();
    holdAndRelease(c, () => {
      const rec = FakeRecognition.last!;
      expect(rec.started).toBe(true);
      rec.emit([['put the timer', false]]);
      expect(c.heard).toBe('put the timer');
      rec.emit([['put the timer on the table', true]]);
      expect(sent).toEqual([]); // nothing while speaking
    });
    expect(sent).toEqual([{ text: 'put the timer on the table', via: 'voice', language: 'en-GB' }]);
  });

  it('joins several final segments', () => {
    const c = conversation();
    holdAndRelease(c, () => {
      const rec = FakeRecognition.last!;
      rec.emit([['the boiler and the landlord ', true]]);
      rec.emit([['the boiler and the landlord ', true], ['and mum on Sunday', true]], 1);
    });
    expect(sent[0]!.text).toBe('the boiler and the landlord and mum on Sunday');
  });

  it('says "listening" only once the microphone is actually capturing', () => {
    const c = conversation();
    expect(c.mic).toBe('ready');
    c.hold();
    expect(c.mic).toBe('starting');
    expect(c.status).toBe('listening');
    FakeRecognition.last!.onaudiostart?.();
    expect(c.mic).toBe('listening');
    FakeRecognition.last!.emit([['hello', true]]);
    clock += 1000;
    c.release();
    expect(c.mic).toBe('sent');
    expect(c.status).toBe('thinking');
  });

  it('sends nothing when nothing was heard', () => {
    const c = conversation();
    holdAndRelease(c);
    expect(sent).toEqual([]);
    expect(c.mic).toBe('missed');
  });

  it('a stray tap is abandoned quietly: nothing sent, no "did not catch that"', () => {
    const c = conversation();
    c.hold();
    clock += 100;
    c.release();
    expect(sent).toEqual([]);
    expect(c.mic).toBe('ready');
  });

  it('shows the mic as blocked when permission is denied, and sends nothing', () => {
    const c = conversation();
    holdAndRelease(c, () => FakeRecognition.last!.onerror?.({ error: 'not-allowed' }));
    expect(c.mic).toBe('blocked');
    expect(sent).toEqual([]);
  });

  it('with a relay that is not connected, says the voice is not connected rather than the mic unavailable', () => {
    const listeners: Array<{ onStateChange?: () => void }> = [];
    const relay = {
      available: false,
      listen: (l: { onStateChange?: () => void }) => { listeners.push(l); return () => {}; },
      start: vi.fn(), stop: vi.fn(), cancel: vi.fn(),
    };
    const c = new Conversation({ relay: relay as never, input: null, output, player: new SilentPlayer(), language: 'en-GB', send: () => {} });
    expect(c.mic).toBe('unreachable');
    holdAndRelease(c);
    expect(c.mic).toBe('unreachable');
    expect(relay.start).not.toHaveBeenCalled();
    // The agent comes back: ready to talk.
    relay.available = true;
    listeners[0]!.onStateChange?.();
    expect(c.mic).toBe('ready');
  });

  it('reports unavailability instead of failing when there is no speech API', () => {
    vi.stubGlobal('SpeechRecognition', undefined);
    const c = conversation();
    expect(c.canListen).toBe(false);
    holdAndRelease(c);
    expect(c.mic).toBe('unavailable');
    expect(sent).toEqual([]);
  });

  it('toggle: stays on after the press, sends on the next', () => {
    const c = conversation();
    c.toggle();
    const rec = FakeRecognition.last!;
    rec.onaudiostart?.();
    rec.emit([['the boiler and the landlord', true]]);
    expect(c.mic).toBe('listening');
    expect(sent).toEqual([]);
    c.toggle();
    expect(sent.map((s) => s.text)).toEqual(['the boiler and the landlord']);
  });

  it('switches itself off and sends after a long turn', () => {
    vi.useFakeTimers();
    try {
      const c = conversation();
      c.toggle();
      FakeRecognition.last!.emit([['a very long brain dump', true]]);
      vi.advanceTimersByTime(120_000);
      expect(sent.map((s) => s.text)).toEqual(['a very long brain dump']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not resend a transcript the input already delivered to the agent (the relay)', () => {
    const c = conversation({
      available: true,
      start: (h) => { h.onListening?.(); h.onFinal('move the report to Friday', 'en-GB', true); },
      stop: () => {},
      cancel: () => {},
    });
    holdAndRelease(c);
    expect(sent).toEqual([]);
    expect(c.mic).toBe('sent');
    expect(c.heard).toBe('move the report to Friday');
  });

  it('cancels capture when the page is hidden (headset off, system menu)', () => {
    const listeners: Record<string, () => void> = {};
    const doc = { visibilityState: 'visible', addEventListener: (t: string, fn: () => void) => { listeners[t] = fn; }, removeEventListener: vi.fn() };
    vi.stubGlobal('document', doc);
    const c = conversation();
    c.hold();
    FakeRecognition.last!.emit([['half a sentence', true]]);
    doc.visibilityState = 'hidden';
    listeners['visibilitychange']!();
    clock += 1000;
    c.release();
    expect(sent).toEqual([]);
    expect(c.mic).toBe('ready');
  });

  it('talking interrupts the agent', () => {
    const c = conversation();
    c.hold();
    expect(output.cancels).toBeGreaterThan(0);
  });

  it('notifies subscribers of changes', () => {
    const c = conversation();
    let changes = 0;
    const stop = c.subscribe(() => changes++);
    c.hold();
    expect(changes).toBeGreaterThan(0);
    stop();
    const before = changes;
    c.cancel();
    expect(changes).toBe(before);
  });
});

describe('Conversation: typing', () => {
  it('sends typed text as a chat message and waits for the reply', () => {
    const c = conversation();
    c.sendText('  plan the weekend ');
    expect(sent).toEqual([{ text: 'plan the weekend', via: 'text', language: 'en-GB' }]);
    expect(c.status).toBe('thinking');
    c.sendText('   ');
    expect(sent).toHaveLength(1);
  });
});

describe('Conversation: replies', () => {
  const user = (content: string) => ({ role: 'user', content });
  const assistant = (content: string) => ({ role: 'assistant', content });

  it('reads each new reply aloud once, after the agent finishes thinking', () => {
    const c = conversation();
    c.setMessages([], false);
    c.setMessages([user('three tasks')], true);
    expect(c.status).toBe('thinking');
    expect(output.spoken).toEqual([]);
    c.setMessages([user('three tasks'), assistant('**Three things** are on your table now.')], false);
    c.setMessages([user('three tasks'), assistant('**Three things** are on your table now.')], false);
    expect(output.spoken).toEqual(['**Three things** are on your table now.']);
    expect(c.status).toBe('idle');
  });

  it('speaks a repeated reply again when it is a new message', () => {
    const c = conversation();
    c.setMessages([], false);
    c.setMessages([assistant('Got it.')], false);
    c.setMessages([assistant('Got it.'), user('and the MOT'), assistant('Got it.')], false);
    expect(output.spoken).toEqual(['Got it.', 'Got it.']);
  });

  it('does not replay history restored after a reload', () => {
    const c = conversation();
    c.setMessages([user('hi'), assistant('Three things are on your table now.')], false);
    expect(output.spoken).toEqual([]);
    expect(c.messages).toHaveLength(2);
  });

  it('ignores malformed messages', () => {
    const c = conversation();
    c.setMessages([null, 3, { role: 'user' }, { role: 'assistant', content: 'ok' }], false);
    expect(c.messages).toEqual([{ role: 'assistant', content: 'ok' }]);
  });
});

describe('WebSpeechOutput', () => {
  it('strips markdown and caps long replies at a sentence', () => {
    expect(spokenText('**Done.**  Three   cards.')).toBe('Done. Three cards.');
    const long = 'Saturday morning you are driving Sam. '.repeat(30);
    const out = spokenText(long);
    expect(out.length).toBeLessThanOrEqual(600);
    expect(out.endsWith('.')).toBe(true);
  });

  it('uses the browser voice for the language, preferring on-device voices', () => {
    const spoken: Array<{ text: string; lang: string; voice: unknown }> = [];
    const voices = [{ lang: 'en-US', localService: true }, { lang: 'en-GB', localService: false }, { lang: 'en-GB', localService: true }];
    vi.stubGlobal('speechSynthesis', { speak: (u: { text: string; lang: string; voice: unknown }) => spoken.push(u), cancel: vi.fn(), getVoices: () => voices });
    vi.stubGlobal('SpeechSynthesisUtterance', class { lang = ''; rate = 1; voice: unknown = null; constructor(public text: string) {} });
    const tts = new WebSpeechOutput('en-GB');
    expect(tts.available).toBe(true);
    tts.speak('Boiler message on Saturday.');
    expect(spoken).toHaveLength(1);
    expect(spoken[0]).toMatchObject({ text: 'Boiler message on Saturday.', lang: 'en-GB', voice: voices[2] });
  });
});

/** An input that decides turns itself, as the voice relay does in auto mode; the test says what the user did. */
class HandsFreeInput implements SpeechInput {
  readonly available = true;
  starts: Array<SpeechStartOptions | undefined> = [];
  handlers: SpeechInputHandlers | null = null;
  cancels = 0;
  start(handlers: SpeechInputHandlers, options?: SpeechStartOptions) {
    this.starts.push(options);
    this.handlers = handlers;
    handlers.onListening?.();
  }
  stop() { const h = this.handlers; this.handlers = null; h?.onFinal('', 'en-GB'); }
  cancel() { this.cancels++; this.handlers = null; }
  /** The user says something and pauses. */
  says(text: string) {
    const h = this.handlers!;
    this.handlers = null;
    h.onSpeech?.();
    h.onFinal(text, 'en-GB');
  }
  /** The user says nothing for the quiet period. */
  silent() { const h = this.handlers!; this.handlers = null; h.onError('no-speech'); }
}

describe('Conversation: hands-free', () => {
  /** Let time pass for the conversation's own timers too. */
  const advance = (ms: number) => { clock += ms; vi.advanceTimersByTime(ms); };
  const reply = (c: Conversation, text: string, n: number) =>
    c.setMessages([...Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` })), { role: 'assistant', content: text }], false);

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('one press starts it; each turn ends at a pause and is sent; it listens again once the reply is done', () => {
    const input = new HandsFreeInput();
    const c = conversation(input);
    c.setMessages([], false);
    c.converse();
    expect(c.inConversation).toBe(true);
    // A moment for the app's greeting sound, then the mic opens.
    expect(input.starts).toEqual([]);
    advance(600);
    expect(input.starts).toEqual([{ auto: { quietMs: 30_000 } }]);
    expect(c.mic).toBe('listening');
    input.says('plan dinner for sunday');
    expect(sent).toEqual([{ text: 'plan dinner for sunday', via: 'voice', language: 'en-GB' }]);
    // Waiting for the reply: not listening.
    advance(2000);
    expect(input.starts).toHaveLength(1);
    reply(c, 'Dinner is on Sunday.', 1);
    advance(1000);
    expect(input.starts).toHaveLength(2);
    expect(c.mic).toBe('listening');
  });

  it('lets a cough go quietly, but says it did not catch real talk that came back empty', () => {
    const input = new HandsFreeInput();
    const c = conversation(input);
    c.converse();
    advance(600);
    // A cough: a moment of sound, no words.
    const h = input.handlers!;
    input.handlers = null;
    h.onSpeech?.();
    advance(300);
    h.onFinal('', 'en-GB');
    expect(c.mic).toBe('ready');
    advance(500);
    expect(input.starts).toHaveLength(2);
    // Two seconds of talk the transcriber could not make out.
    const h2 = input.handlers!;
    input.handlers = null;
    h2.onSpeech?.();
    advance(2000);
    h2.onFinal('', 'en-GB');
    expect(c.mic).toBe('missed');
    expect(sent).toEqual([]);
  });

  it('ends after the user says nothing for a while, and on a second press while listening', () => {
    const input = new HandsFreeInput();
    const c = conversation(input);
    c.converse();
    advance(600);
    input.silent();
    expect(c.inConversation).toBe(false);
    advance(2000);
    expect(input.starts).toHaveLength(1);
    c.converse();
    expect(c.inConversation).toBe(true);
    advance(600);
    c.converse();
    expect(c.inConversation).toBe(false);
    expect(input.cancels).toBe(1);
    expect(sent).toEqual([]);
  });

  it('a press to finish sends what was said even when it was not taken for talking', () => {
    const input = new HandsFreeInput();
    let stops = 0;
    input.stop = () => { stops++; const h = input.handlers; input.handlers = null; h?.onFinal('plan my day', 'en-GB'); };
    const c = conversation(input);
    c.converse();
    advance(600);
    input.handlers!.onSound?.();
    c.converse();
    expect(c.inConversation).toBe(false);
    expect(stops).toBe(1);
    expect(input.cancels).toBe(0);
    expect(sent).toEqual([{ text: 'plan my day', via: 'voice', language: 'en-GB' }]);
  });

  it('ends after the reply when the user says goodbye (or the app\'s own words)', () => {
    const input = new HandsFreeInput();
    const c = new Conversation({ input, output, player: new SilentPlayer(), language: 'en-GB', endPhrase: /thanks,? skipper/i, send: (text, details) => sent.push({ text, ...details }) });
    c.setMessages([], false);
    c.converse();
    advance(600);
    input.says('Thanks Skipper');
    expect(c.inConversation).toBe(true);
    reply(c, 'Goodnight!', 1);
    advance(1000);
    expect(c.inConversation).toBe(false);
    expect(input.starts).toHaveLength(1);
  });
});

describe('Conversation: open microphone', () => {
  const advance = (ms: number) => { clock += ms; vi.advanceTimersByTime(ms); };
  const reply = (c: Conversation, text: string, n: number) =>
    c.setMessages([...Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` })), { role: 'assistant', content: text }], false);

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('listens with no press and no time limit, turn after turn, until closed', () => {
    const input = new HandsFreeInput();
    const c = conversation(input);
    c.setMessages([], false);
    c.openMic();
    expect(c.micOpen).toBe(true);
    advance(600);
    expect(input.starts).toEqual([{ auto: {} }]);
    // Waiting for the user is not them talking, and lasts as long as it takes.
    expect(c.status).toBe('idle');
    advance(10 * 60_000);
    expect(input.starts).toHaveLength(1);
    expect(sent).toEqual([]);
    input.says('thanks skipper');
    expect(sent).toEqual([{ text: 'thanks skipper', via: 'voice', language: 'en-GB' }]);
    // An end phrase doesn't close it: it listens again after the reply.
    reply(c, 'You are welcome.', 1);
    advance(1000);
    expect(input.starts).toHaveLength(2);
    expect(c.inConversation).toBe(true);
    c.closeMic();
    expect(c.micOpen).toBe(false);
    expect(c.inConversation).toBe(false);
  });

  it('lets sounds without words go quietly, and keeps listening after an error', () => {
    const input = new HandsFreeInput();
    const c = conversation(input);
    c.openMic();
    advance(600);
    const h = input.handlers!;
    input.handlers = null;
    h.onSpeech?.();
    advance(3000);
    h.onFinal('', 'en-GB');
    expect(c.mic).toBe('ready');
    advance(500);
    expect(input.starts).toHaveLength(2);
    input.handlers!.onError('transcription');
    expect(c.inConversation).toBe(true);
    // The browser's recognition gives up after a quiet spell: an open microphone listens on.
    advance(3000);
    input.silent();
    expect(c.inConversation).toBe(true);
    advance(500);
    expect(input.starts.length).toBeGreaterThan(2);
  });

  it("hands-free, a sound alone doesn't cut the agent short (it may be its own voice); the user's first words do, over the relay too", () => {
    const input = new HandsFreeInput();
    const c = conversation(input);
    c.openMic();
    advance(600);
    const player = (c as unknown as { player: { playing: boolean } }).player;
    const playing = vi.spyOn(player, 'playing', 'get').mockReturnValue(true);
    const hushes: number[] = [];
    (c as unknown as { options: { relay?: { hush(): void } } }).options.relay = { hush: () => { hushes.push(1); } };
    const before = output.cancels;
    const h = input.handlers!;
    h.onSpeech?.();
    expect(output.cancels).toBe(before);
    // No words: it goes on.
    h.onPartial?.('');
    expect(output.cancels).toBe(before);
    expect(hushes).toEqual([]);
    h.onPartial?.('Wait');
    expect(output.cancels).toBeGreaterThan(before);
    expect(hushes).toEqual([1]);
    // Once: later words don't hush it again.
    h.onPartial?.('Wait a');
    expect(hushes).toEqual([1]);
    playing.mockRestore();
  });

  it('hands-free, words hush a reply still on its way, though nothing plays yet', () => {
    const input = new HandsFreeInput();
    const c = conversation(input);
    c.openMic();
    advance(600);
    const hushes: number[] = [];
    (c as unknown as { options: { relay?: { hush(): void } } }).options.relay = { hush: () => { hushes.push(1); } };
    input.handlers!.onSpeech?.();
    input.handlers!.onPartial?.('Actually');
    expect(hushes).toEqual([1]);
  });

  it("over the agent's voice, a sound that was never words lets the reply play on", () => {
    const input = new HandsFreeInput();
    const c = conversation(input);
    c.openMic();
    advance(600);
    const player = (c as unknown as { player: { playing: boolean } }).player;
    const playing = vi.spyOn(player, 'playing', 'get').mockReturnValue(true);
    const before = output.cancels;
    const h = input.handlers!;
    h.onSpeech?.();
    advance(3000);
    h.onFinal('', 'en-GB');
    expect(output.cancels).toBe(before);
    playing.mockRestore();
  });

  it('stops when the microphone is blocked', () => {
    const input = new HandsFreeInput();
    const c = conversation(input);
    c.openMic();
    advance(600);
    input.handlers!.onError('not-allowed');
    expect(c.mic).toBe('blocked');
    expect(c.inConversation).toBe(false);
  });

  it('times a long turn from the first word, not from when it began waiting', () => {
    const input = new HandsFreeInput();
    let stops = 0;
    input.stop = () => { stops++; const h = input.handlers; input.handlers = null; h?.onFinal('a long story', 'en-GB'); };
    const c = conversation(input);
    c.openMic();
    advance(600);
    advance(5 * 60_000);
    expect(stops).toBe(0);
    input.handlers!.onSpeech?.();
    expect(c.status).toBe('listening');
    advance(120_000);
    expect(stops).toBe(1);
  });

  it('mute drops what is being said and stops listening; unmute (or a press) listens again', () => {
    const input = new HandsFreeInput();
    const c = conversation(input);
    c.openMic();
    advance(600);
    input.handlers!.onSpeech?.();
    c.setMuted(true);
    expect(c.muted).toBe(true);
    expect(input.cancels).toBe(1);
    expect(c.inConversation).toBe(false);
    advance(60_000);
    expect(input.starts).toHaveLength(1);
    expect(sent).toEqual([]);
    // A press on the talk control unmutes.
    c.converse();
    expect(c.muted).toBe(false);
    advance(600);
    expect(input.starts).toHaveLength(2);
    // Muted before it opens, it opens muted.
    c.closeMic();
    c.setMuted(true);
    c.openMic();
    advance(600);
    expect(input.starts).toHaveLength(2);
    expect(c.micOpen).toBe(true);
  });

  it('while silent (the user is away), the agent\'s replies over the relay are not heard, and the one playing stops', () => {
    let listener: { onAudio?: (pcm: Float32Array, rate: number) => void; onSay?: (text: string) => void } = {};
    const relay = { available: true, listen: (l: typeof listener) => { listener = l; return () => {}; }, start: vi.fn(), stop: vi.fn(), cancel: vi.fn(), hush: vi.fn() };
    class CountingPlayer extends SilentPlayer {
      chunks = 0;
      override enqueue() { this.chunks++; }
    }
    const player = new CountingPlayer();
    const c = new Conversation({ relay: relay as never, input: null, output, player, language: 'en-GB', send: () => {} });
    c.setSilent(true);
    expect(relay.hush).toHaveBeenCalledTimes(1);
    listener.onAudio?.(new Float32Array(8), 16000);
    listener.onSay?.('Hello');
    expect(player.chunks).toBe(0);
    expect(output.spoken).toEqual([]);
    // Back: heard again.
    c.setSilent(false);
    listener.onAudio?.(new Float32Array(8), 16000);
    listener.onSay?.('Hello');
    expect(player.chunks).toBe(1);
    expect(output.spoken).toEqual(['Hello']);
    c.dispose();
  });

  it('a press while the agent speaks over the relay cuts the rest of the reply short there too', () => {
    const relay = { available: true, listen: () => () => {}, start: vi.fn(), stop: vi.fn(), cancel: vi.fn(), hush: vi.fn() };
    class SpeakingPlayer extends SilentPlayer {
      speaking = true;
      override get playing() { return this.speaking; }
    }
    const player = new SpeakingPlayer();
    const c = new Conversation({ relay: relay as never, input: null, output, player, language: 'en-GB', send: () => {} });
    c.openMic();
    advance(600);
    // The agent is speaking: the microphone waits.
    expect(relay.start).not.toHaveBeenCalled();
    c.converse();
    expect(relay.hush).toHaveBeenCalledTimes(1);
    expect(c.inConversation).toBe(true);
    // Quiet again: it listens at once, without waiting for the rest of the reply.
    player.speaking = false;
    advance(600);
    expect(relay.start).toHaveBeenCalled();
    c.dispose();
  });

  it('a press while the agent speaks interrupts it, and never ends the conversation', () => {
    const input = new HandsFreeInput();
    const c = conversation(input);
    c.openMic();
    advance(600);
    c.converse();
    expect(c.inConversation).toBe(true);
    expect(input.cancels).toBe(0);
  });
});

describe('Conversation over a VoiceChannel of the app\'s own', () => {
  it('plays the channel\'s spoken replies on the app\'s player, speaks its text replies, and transcribes through it', () => {
    let events: Partial<VoiceChannelEvents> = {};
    const started: string[] = [];
    const channel: VoiceChannel = {
      available: true,
      listen: (e) => { events = e; return () => { events = {}; }; },
      hush: () => {},
      connect: () => {},
      disconnect: () => {},
      start: () => { started.push('start'); },
      stop: () => {},
      cancel: () => {},
    };
    const played: number[] = [];
    const player: AudioPlayer = { unlock: () => {}, enqueue: (_pcm, rate) => { played.push(rate); }, stop: () => {}, playing: false, level: () => 0 };
    const c = new Conversation({ relay: channel, input: null, output, player, language: 'en-GB', send: () => {} });
    c.hold();
    expect(started).toEqual(['start']);
    events.onAudio?.(new ArrayBuffer(16), 22050, 'Hello');
    events.onSay?.('Over here');
    expect(played).toEqual([22050]);
    expect(output.spoken).toEqual(['Over here']);
    c.dispose();
    expect(events).toEqual({});
  });
});
