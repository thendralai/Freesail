// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A direct voice connection to the agent
 *
 * A Conversation can talk to the agent over a voice channel besides the
 * gateway: the user's speech goes straight to the agent, which transcribes
 * it and streams its reply back, spoken (audio) or as text to speak here.
 * Audio never goes through the gateway. Freesail Pro's relay client
 * (`@freesail-pro/voice-relay-client`) is one; without a channel, speech is
 * the browser's own (Web Speech) both ways.
 */

import type { SpeechInput } from './input.js';

/** What a channel reports besides transcripts. */
export interface VoiceChannelEvents {
  /** A reply sentence that arrived as text only; speak it locally. */
  onSay(text: string): void;
  /** A reply sentence the agent spoke itself: 16-bit mono PCM to play at `sampleRate`. */
  onAudio(pcm: ArrayBuffer, sampleRate: number, text: string): void;
  /** The agent has the user's words and is working on a reply. */
  onThinking(): void;
  /** The reply finished. */
  onReplyEnd(): void;
  /** Connection to the agent changed. */
  onStateChange(ready: boolean): void;
}

/** A direct voice connection to the agent: a speech input whose replies come back over it too. */
export interface VoiceChannel extends SpeechInput {
  /** Listen for replies and the connection; returns a function that stops listening. */
  listen(events: Partial<VoiceChannelEvents>): () => void;
  /** Stop the agent's reply (the user cut it short). */
  hush(): void;
  /** Connect for this gateway session (the agent owns it there). */
  connect(sessionId: string): void;
  disconnect(): void;
  /** Plays the replies the agent speaks over the channel (a Conversation uses it unless given another). */
  readonly player?: AudioPlayer;
}

/** Plays the agent's spoken replies (16-bit mono PCM). */
export interface AudioPlayer {
  /** Allow audio, from within a user gesture (browsers require one). */
  unlock(): void;
  enqueue(pcm: ArrayBuffer, sampleRate: number): void;
  stop(): void;
  readonly playing: boolean;
  /** How loud what is playing is now, 0 to 1. */
  level(): number;
}

/** A player for when nothing is spoken as audio (no channel, or one that only sends text): plays nothing. */
export class SilentPlayer implements AudioPlayer {
  unlock(): void {}
  enqueue(): void {}
  stop(): void {}
  get playing(): boolean { return false; }
  level(): number { return 0; }
}
