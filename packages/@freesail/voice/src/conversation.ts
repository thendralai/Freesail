// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Conversation: one conversation, by text and by voice
 *
 * Text chat and voice are two ways into the same conversation. A Conversation
 * holds what every assistant UI needs (the messages, what the user is saying
 * right now, whether the agent is thinking or speaking) and runs the talk
 * logic: hold to talk, press to toggle, a hands-free conversation (press
 * once, then just talk: each turn ends at a pause, and it listens again when
 * the agent has finished speaking), or an open microphone (no press at all:
 * the user just talks until they mute it); interrupting the agent when the
 * user starts talking, switching off after a long turn, ignoring stray taps.
 *
 * It is framework-free. A renderer feeds it the agent's messages and the
 * gateway connection, and its UI reads it (subscribe for changes, `status` and
 * `speechLevel()` each frame for animation). Where speech is transcribed and
 * how replies are voiced are plug-ins: a SpeechInput, a SpeechOutput, and the
 * agent's voice relay.
 */

import { FallbackSpeechInput, type SpeechInput, type SpeechStartOptions } from './input.js';
import type { SpeechOutput } from './output.js';
import { SilentPlayer, type AudioPlayer, type VoiceChannel } from './channel.js';

/** What the microphone is doing. */
export type MicState = 'ready' | 'starting' | 'listening' | 'sent' | 'missed' | 'blocked' | 'unavailable' | 'unreachable';

/** The gateway connection, as the renderer reports it. */
export type ConnectionState = 'connected' | 'connecting' | 'reconnecting' | 'disconnected';

/** The conversation at a glance, for an assistant's body or status light. */
export type ConversationStatus = 'idle' | 'listening' | 'thinking' | 'speaking';

export interface ConversationMessage {
  /** 'user' or 'assistant'. */
  role: string;
  content: string;
  timestamp?: string;
}

export interface ConversationOptions {
  /**
   * Deliver the user's words to the agent: typed text, and transcripts the
   * speech input has not already delivered (the relay delivers its own).
   */
  send(text: string, details: { via: 'text' | 'voice'; language: string }): void;
  /** Transcribes speech on the client (e.g. the browser's Web Speech). Used when the relay is not connected. */
  input?: SpeechInput | null;
  /**
   * A direct voice connection to the agent (see channel.ts), such as Freesail
   * Pro's relay client: transcription and spoken replies over it.
   */
  relay?: VoiceChannel | null;
  /** Reads replies that arrive as text only aloud on the client; null keeps them silent. */
  output?: SpeechOutput | null;
  /** Plays replies the channel speaks itself. Default: the channel's own player, else none (SilentPlayer). */
  player?: AudioPlayer;
  /** Longest single turn, ms: the mic switches itself off (and sends) after this. Default two minutes. */
  maxTalkMs?: number;
  /** A hands-free conversation ends when the user says nothing for this long, ms. Default 30 s. */
  conversationQuietMs?: number;
  /** Words that end a hands-free conversation (after the agent's reply), e.g. /thanks,? skipper/i. */
  endPhrase?: RegExp;
  language?: string;
}

/** Longest single turn by default, ms. */
export const MAX_TALK_MS = 120_000;
/** A hold shorter than this is a stray tap, not speech: abandoned without a "did not catch that", ms. */
export const MIN_HOLD_MS = 300;
/** How long the sent transcript stays visible, ms. */
const SHOW_SENT_MS = 4000;
/** How long "did not catch that" stays before the mic is ready again, ms. */
const SHOW_MISSED_MS = 2500;
/** Longest the agent is shown as thinking without saying so itself, ms. */
const AWAIT_REPLY_MS = 20_000;
/** Speech louder than this counts as speaking. */
const SPEAKING_LEVEL = 0.02;
/** A hands-free conversation ends after this long without the user saying anything, ms. */
export const CONVERSATION_QUIET_MS = 30_000;
/** Ends a hands-free conversation unless the app gives its own words. */
const END_PHRASE = /^(?:ok(?:ay)?[,.]?\s*)?(?:that'?s all|goodbye|bye(?: now)?|stop listening)\b/i;
/**
 * Hands-free, a turn that came back empty after less than this much sound was
 * a cough or a knock, not words: it is let go quietly rather than "did not
 * catch that", ms.
 */
const NOISE_MS = 1000;
/** How often a conversation checks whether to listen again, and how long after the agent stops speaking, ms. */
const CONVERSATION_TICK_MS = 200;
const LISTEN_AGAIN_MS = 400;

/** The latest assistant reply and a key that changes with every new reply (even a repeated one). */
function latestReply(messages: readonly ConversationMessage[]): { text: string; key: string } {
  let count = 0;
  let text = '';
  for (const m of messages) {
    if (m.role === 'assistant' && m.content.trim()) {
      count++;
      text = m.content.trim();
    }
  }
  return { text, key: count > 0 ? `${count}:${text}` : '' };
}

export class Conversation {
  private readonly options: ConversationOptions;
  private readonly input: SpeechInput | null;
  private readonly player: AudioPlayer;
  /** The agent's replies are not spoken (setSilent). */
  private silent = false;
  private readonly language: string;
  private readonly listeners = new Set<() => void>();
  private readonly cleanups: Array<() => void> = [];

  private _mic: MicState;
  private _heard = '';
  private _messages: ConversationMessage[] = [];
  private _typing = false;
  private _connection: ConnectionState | undefined;
  private awaitingSince = 0;
  /** The reply last spoken (or present at the first update, which is never replayed). */
  private spokenKey: string | null = null;
  private heldSince = 0;
  private clearTimer: ReturnType<typeof setTimeout> | null = null;
  private talkTimer: ReturnType<typeof setTimeout> | null = null;
  /** Hands-free: the conversation's check timer, whether a reply is still coming, when the agent last made a sound. */
  private conversationTimer: ReturnType<typeof setInterval> | null = null;
  /** When the user's last hands-free turn was sent, while its reply is still coming (0 when none is). */
  private replyPendingSince = 0;
  private endAfterReply = false;
  private lastSoundAt = 0;
  /** Whether the user has started talking this turn (hands-free turns open at the first word), and when. */
  private speechHeard = false;
  private speechAt = 0;
  /**
   * A hands-free turn opened by a sound: it may be the agent's own voice
   * through the speaker (echo cancellation leaves a trace) or a knock, so the
   * agent's reply (playing, or on its way) is cut short only once words come.
   */
  private waitForWords = false;
  /** Whether anything rose above the room this turn, even if it was not taken for talking. */
  private soundHeard = false;
  /** Open microphone: listening turn after turn from openMic() to closeMic(), unless muted. */
  private open = false;
  private _muted = false;

  constructor(options: ConversationOptions) {
    this.options = options;
    this.language = options.language ?? (typeof navigator !== 'undefined' ? navigator.language : 'en-GB');
    this.player = options.player ?? options.relay?.player ?? new SilentPlayer();
    const relay = options.relay ?? null;
    const local = options.input ?? null;
    this.input = relay ? new FallbackSpeechInput(relay, local) : local;
    this._mic = this.idleState();

    if (relay) {
      this.cleanups.push(relay.listen({
        onAudio: (pcm, sampleRate) => { if (!this.silent) this.player.enqueue(pcm, sampleRate); },
        onSay: (text) => this.speakText(text, true),
        onThinking: () => this.awaitReply(),
        onReplyEnd: () => { this.replyPendingSince = 0; },
        onStateChange: () => this.refresh(),
      }));
    }
    const onVisibility = () => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'hidden') {
        this.endConversation();
        this.cancel();
        this.interrupt();
      } else if (this.open && !this._muted) {
        // Back again with the microphone open: listen again.
        this.startConversation();
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
      this.cleanups.push(() => document.removeEventListener('visibilitychange', onVisibility));
    }
  }

  // ---------------------------------------------------------------------------
  // Reading the conversation
  // ---------------------------------------------------------------------------

  /** Call `fn` whenever the conversation changes (not every frame: read `status` for that). */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get mic(): MicState {
    return this._mic;
  }

  /** What the user has said so far this turn (or what was just sent). */
  get heard(): string {
    return this._heard;
  }

  get messages(): readonly ConversationMessage[] {
    return this._messages;
  }

  get connection(): ConnectionState | undefined {
    return this._connection;
  }

  /** Whether the user can talk now (some speech input is available). */
  get canListen(): boolean {
    return this.input?.available === true;
  }

  /** True during a hands-free conversation (from the press that starts it to the one that ends it), and while an open microphone listens. */
  get inConversation(): boolean {
    return this.conversationTimer !== null;
  }

  /** True from openMic() to closeMic(), muted or not. */
  get micOpen(): boolean {
    return this.open;
  }

  /** True while the user has muted the microphone: nothing they say is heard or sent. */
  get muted(): boolean {
    return this._muted;
  }

  /** True while the microphone is (being) opened. */
  get talking(): boolean {
    return this._mic === 'listening' || this._mic === 'starting';
  }

  /** True while the agent is working on a reply. */
  get thinking(): boolean {
    return this._typing || (this.awaitingSince > 0 && Date.now() - this.awaitingSince < AWAIT_REPLY_MS);
  }

  /** How loud the agent is speaking right now, 0..1 (for lip sync). */
  speechLevel(): number {
    return this.player.level();
  }

  /**
   * The conversation at a glance. Cheap: read it every frame. With the
   * microphone open it is 'listening' only once the user starts talking,
   * not while it waits for them.
   */
  get status(): ConversationStatus {
    if (this.talking && (!this.open || this.speechHeard)) return 'listening';
    if (this.player.playing || this.speechLevel() > SPEAKING_LEVEL) return 'speaking';
    if (this.thinking) return 'thinking';
    return 'idle';
  }

  // ---------------------------------------------------------------------------
  // Fed by the renderer
  // ---------------------------------------------------------------------------

  /**
   * The conversation as the agent records it (in Freesail, the `__chat`
   * surface's `/messages` and `/isTyping`). Each new reply that arrives as
   * text only is read aloud once; history present at the first update is not.
   */
  setMessages(messages: readonly unknown[], typing: boolean): void {
    this._messages = messages
      .filter((m): m is { role: unknown; content: unknown; timestamp?: unknown } => !!m && typeof m === 'object')
      .filter((m) => typeof m.role === 'string' && typeof m.content === 'string')
      .map((m) => ({ role: m.role as string, content: m.content as string, ...(typeof m.timestamp === 'string' ? { timestamp: m.timestamp } : {}) }));
    this._typing = typing;
    const latest = latestReply(this._messages);
    if (this.spokenKey === null) {
      this.spokenKey = latest.key;
    } else if (!typing && latest.key && latest.key !== this.spokenKey) {
      this.spokenKey = latest.key;
      this.awaitingSince = 0;
      // Without the relay there is no end-of-reply signal: the reply is this message.
      if (!this.options.relay?.available) this.replyPendingSince = 0;
      // The relay speaks replies itself while it is connected.
      if (!this.options.relay?.available) this.speakText(latest.text, false);
    }
    this.notify();
  }

  setConnection(state: ConnectionState | undefined): void {
    if (state === this._connection) return;
    this._connection = state;
    this.notify();
  }

  /** Speech availability may have changed (e.g. the relay connected). */
  refresh(): void {
    if (this._mic === 'ready' || this._mic === 'unavailable' || this._mic === 'unreachable') {
      const next = this.idleState();
      if (next !== this._mic) this.set(next, '');
      else this.notify();
    } else {
      this.notify();
    }
    // The microphone is open and speech is back (the relay reconnected): listen again.
    if (this.open && !this._muted && !this.inConversation && this.canListen) this.startConversation();
  }

  // ---------------------------------------------------------------------------
  // Talking and typing
  // ---------------------------------------------------------------------------

  /** Hold to talk: the press went down on the talk control. */
  hold(): void {
    this.player.unlock();
    this.heldSince = Date.now();
    if (!this.talking) this.startTalking();
  }

  /** Hold to talk: let go. Sends what was said; a stray tap is abandoned quietly. */
  release(): void {
    if (!this.talking) return;
    if (Date.now() - this.heldSince < MIN_HOLD_MS) this.cancel();
    else this.stopTalking();
  }

  /** Press to talk, press again to send. */
  toggle(): void {
    this.player.unlock();
    if (this.talking) this.stopTalking();
    else this.startTalking();
  }

  /**
   * Hands-free conversation: press once to start; then the user just talks.
   * Pressed while the agent speaks, it interrupts and listens; pressed while
   * listening, it ends the conversation (sending anything already said).
   * With the microphone open there is nothing to start or end: a press
   * interrupts the agent while it speaks, and unmutes the microphone.
   */
  converse(): void {
    this.player.unlock();
    if (this.open) {
      if (this.status === 'speaking') {
        // Cut short: the user may talk at once, without waiting for the rest of the reply.
        this.interrupt();
        this.replyPendingSince = 0;
      } else if (this._muted) {
        this.setMuted(false);
      }
      return;
    }
    if (!this.inConversation) this.startConversation();
    else if (this.status === 'speaking') this.interrupt();
    else this.endConversation();
  }

  startConversation(): void {
    if (this.inConversation) return;
    this.endAfterReply = false;
    this.replyPendingSince = 0;
    // Leave a moment for the app's "I'm listening" sound before the mic opens.
    this.lastSoundAt = Date.now();
    this.conversationTimer = setInterval(() => this.conversationTick(), CONVERSATION_TICK_MS);
    this.notify();
    this.conversationTick();
  }

  /**
   * End the hands-free conversation: what the user is saying is sent if they
   * have started, or if anything was heard at all (a pinch to finish means
   * "I'm done", even if the turn detector missed their words); silence is
   * dropped.
   */
  endConversation(): void {
    if (!this.inConversation) return;
    if (this.conversationTimer) clearInterval(this.conversationTimer);
    this.conversationTimer = null;
    if (this.talking) {
      if (this.speechHeard || this.soundHeard) this.stopTalking();
      else this.cancel();
    }
    this.notify();
  }

  /**
   * Open the microphone: from now on the user just talks, with no press at
   * all. Each turn opens at their first word and ends at a pause; it listens
   * again once the agent has finished speaking. Saying nothing never ends it,
   * nor does an end phrase: only muting it, or closeMic(). Call it from a user
   * gesture (it unlocks audio playback), e.g. the press that enters XR.
   */
  openMic(): void {
    this.player.unlock();
    if (this.open) return;
    this.open = true;
    if (!this._muted) this.startConversation();
    this.notify();
  }

  /** Close the microphone (e.g. leaving XR): what the user has started saying is sent. */
  closeMic(): void {
    if (!this.open) return;
    this.open = false;
    this.endConversation();
    this.notify();
  }

  /**
   * Mute or unmute the microphone. Muting drops what is being said and stops
   * listening at once; unmuting listens again if the microphone is open.
   * Muted before openMic(), it opens muted.
   */
  setMuted(muted: boolean): void {
    if (muted === this._muted) return;
    this._muted = muted;
    if (this.open) {
      if (muted) {
        this.cancel();
        this.endConversation();
      } else {
        this.startConversation();
      }
    }
    this.notify();
  }

  /** Listen again once the agent has finished its reply (and has stopped making a sound). */
  private conversationTick(): void {
    if (!this.inConversation || this.talking) return;
    if (this.player.playing || this.speechLevel() > SPEAKING_LEVEL) this.lastSoundAt = Date.now();
    // A reply that never says it has ended does not hold the conversation up for ever.
    if (this.replyPendingSince > 0 && Date.now() - this.replyPendingSince > 2 * AWAIT_REPLY_MS) this.replyPendingSince = 0;
    if (this.replyPendingSince > 0 || this.thinking || Date.now() - this.lastSoundAt < LISTEN_AGAIN_MS) return;
    if (this.endAfterReply) {
      this.endConversation();
      return;
    }
    if (this._mic === 'ready' || this._mic === 'sent' || this._mic === 'missed') this.startTalking(true);
  }

  /** Turn the mic off and send what was said. */
  stopTalking(): void {
    this.clearTalkTimer();
    this.input?.stop();
  }

  /** Abandon the current utterance (page hidden, component removed). */
  cancel(): void {
    if (!this.talking) return;
    this.clearTalkTimer();
    this.input?.cancel();
    this.set('ready', '');
  }


  /** Send typed text, as a chat message. */
  sendText(text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.interrupt();
    this.awaitReply();
    this.options.send(trimmed, { via: 'text', language: this.language });
  }

  /** The agent's voice is playing. */
  private agentSpeaking(): boolean {
    return this.player.playing || this.speechLevel() > SPEAKING_LEVEL;
  }

  /**
   * The user's first words in a hands-free turn: the agent stops, and over
   * the relay the rest of its reply too, even a sentence on its way and not
   * yet playing (speech sent before the relay answers is not played).
   */
  private wordsCame(text: string): void {
    if (!this.waitForWords || !text.trim()) return;
    this.waitForWords = false;
    this.stopAgent(true);
  }

  /**
   * Stop the agent talking at once (the user started talking or typing, or
   * cut it short): what is playing stops, and over the relay the rest of the
   * reply is not spoken either. Its words still reach the conversation.
   */
  interrupt(): void {
    this.stopAgent(false);
  }

  /**
   * While silent (the user is away from the app, on a page), the agent's
   * replies are not spoken: still shown, never heard. Turning it on stops
   * any reply playing now.
   */
  setSilent(on: boolean): void {
    this.silent = on;
    if (on) this.stopAgent(true);
  }

  /** Stop the agent's voice; over the relay hush the reply if it is playing, or `always`. */
  private stopAgent(always: boolean): void {
    const speaking = this.agentSpeaking();
    this.options.output?.cancel();
    this.player.stop();
    if (speaking || always) this.options.relay?.hush();
  }

  dispose(): void {
    this.endConversation();
    this.cancel();
    if (this.clearTimer) clearTimeout(this.clearTimer);
    this.clearTalkTimer();
    for (const fn of this.cleanups.splice(0)) fn();
    this.interrupt();
    this.listeners.clear();
  }

  // ---------------------------------------------------------------------------

  private startTalking(handsFree = false): void {
    const input = this.input;
    if (!input?.available) {
      this.set(this.idleState(), '');
      this.endConversation();
      return;
    }
    this.speechHeard = !handsFree;
    this.soundHeard = !handsFree;
    if (this.clearTimer) clearTimeout(this.clearTimer);
    // The user talking interrupts the agent talking.
    this.interrupt();
    this.set('starting', '');
    // Never leave the mic on indefinitely: switch off (and send) after a long turn. With the
    // microphone open, the turn starts when the user does: waiting for them is not a turn.
    this.clearTalkTimer();
    const startTurnTimer = () => { this.talkTimer = setTimeout(() => this.stopTalking(), this.options.maxTalkMs ?? MAX_TALK_MS); };
    if (!this.open) startTurnTimer();
    // An open microphone waits as long as it takes for the user to say something.
    const options: SpeechStartOptions | undefined = !handsFree
      ? undefined
      : this.open ? { auto: {} } : { auto: { quietMs: this.options.conversationQuietMs ?? CONVERSATION_QUIET_MS } };
    input.start({
      onListening: () => { if (this._mic === 'starting') this.set('listening'); },
      onSpeech: () => {
        this.speechHeard = true;
        this.speechAt = Date.now();
        if (this.open && !this.talkTimer) startTurnTimer();
        // Hands-free, wait for words: the sound may be the agent's own voice.
        this.waitForWords = handsFree;
        if (!handsFree) this.interrupt();
      },
      onSound: () => { this.soundHeard = true; },
      onPartial: (text) => {
        this.wordsCame(text);
        this.set('listening', text);
      },
      onFinal: (text, language, delivered) => {
        this.wordsCame(text);
        this.waitForWords = false;
        this.finish(text, language, delivered === true);
      },
      onError: (code) => {
        this.clearTalkTimer();
        // Hands-free and nothing said for a while: the conversation is over (an open microphone listens on).
        if (code === 'no-speech') {
          this.set('ready', '');
          if (!this.open) this.endConversation();
          return;
        }
        // An open microphone stops only when the microphone can't be used; anything else, it listens again.
        const fatal = code === 'not-allowed' || code === 'service-not-allowed' || code === 'unsupported' || code === 'audio-capture';
        if (code !== 'no-audio' && code !== 'network' && (fatal || !this.open)) this.endConversation();
        if (code === 'not-allowed' || code === 'service-not-allowed') this.set('blocked', '');
        else if (code === 'unsupported' || code === 'audio-capture') this.set('unavailable', '');
        else if (code === 'network') this.showBriefly('unreachable');
        // Anything else, including 'no-audio' (the mic opened but gave nothing; it reopens next time).
        else this.showBriefly('missed');
      },
    }, options);
  }

  private finish(text: string, language: string, delivered: boolean): void {
    this.clearTalkTimer();
    if (this._mic === 'blocked' || this._mic === 'unavailable' || this._mic === 'unreachable') return;
    if (!text) {
      // Hands-free, a short sound with no words was not the user talking: listen on quietly. With
      // the microphone open, sounds come and go all the time: no words, nothing to say about it.
      if (this.open || (this.inConversation && Date.now() - this.speechAt < NOISE_MS)) {
        this.set('ready', '');
      } else {
        this.showBriefly('missed');
        // A moment for the app's "say that again?" sound before listening again.
        this.lastSoundAt = Date.now();
      }
      return;
    }
    this.set('sent', text);
    this.awaitReply();
    if (this.inConversation) {
      this.replyPendingSince = Date.now();
      if (!this.open && (this.options.endPhrase ?? END_PHRASE).test(text.trim())) this.endAfterReply = true;
    }
    // Over the relay the agent already has the transcript; sending it again would answer twice.
    if (!delivered) this.options.send(text, { via: 'voice', language });
    this.clearTimer = setTimeout(() => this.set('ready', ''), SHOW_SENT_MS);
  }

  /** Show a transient state, then return to ready. */
  private showBriefly(state: MicState): void {
    this.set(state, '');
    if (this.clearTimer) clearTimeout(this.clearTimer);
    this.clearTimer = setTimeout(() => this.set(this.idleState(), ''), SHOW_MISSED_MS);
  }

  /**
   * The mic's state when nobody is talking: ready, or why not. With a relay
   * that is not connected (the agent is not there yet, or restarting) that is
   * 'unreachable', not 'unavailable': the microphone is fine.
   */
  private idleState(): MicState {
    if (this.input?.available) return 'ready';
    return this.options.relay ? 'unreachable' : 'unavailable';
  }

  private speakText(text: string, queued: boolean): void {
    const output = this.options.output;
    if (!output?.available || this.silent) return;
    if (queued && output.queue) output.queue(text, this.language);
    else output.speak(text, this.language);
  }

  private awaitReply(): void {
    this.awaitingSince = Date.now();
    this.notify();
  }

  private clearTalkTimer(): void {
    if (this.talkTimer) clearTimeout(this.talkTimer);
    this.talkTimer = null;
  }

  private set(state: MicState, heard = this._heard): void {
    this._mic = state;
    this._heard = heard;
    this.notify();
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }
}
