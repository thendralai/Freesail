// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Speech input: where the user's words come from
 *
 * Voice reaches the agent as text, never audio. A Conversation talks to a
 * SpeechInput and does not care where transcripts come from: the browser
 * (Web Speech API), the agent's voice relay, or any other service.
 */

export interface SpeechInputHandlers {
  /** The microphone is actually capturing audio (not just requested). */
  onListening?(): void;
  /** In `auto` mode: the user started talking. */
  onSpeech?(): void;
  /** In `auto` mode: something rose above the room's background, perhaps too briefly to be talking (a word, or a knock). */
  onSound?(): void;
  /** Interim text while the user is speaking (shown locally, never sent). */
  onPartial(text: string): void;
  /**
   * The final transcript for the utterance. Empty if nothing was heard.
   * `delivered` is true when the provider has already handed the transcript to the agent
   * (the direct voice channel); the caller must then not send it again.
   */
  onFinal(text: string, language: string, delivered?: boolean): void;
  /**
   * Recognition failed, e.g. 'not-allowed' when microphone permission is
   * denied, or 'no-speech' in `auto` mode when the user said nothing.
   */
  onError(code: string): void;
}

export interface SpeechStartOptions {
  /**
   * No push-to-talk: the input notices when the user starts talking and ends
   * the turn itself after a pause. If they say nothing for `quietMs`, it
   * stops with 'no-speech'; without `quietMs` it waits as long as it takes
   * (an input that can't, such as the browser's own recognition, may still
   * stop with 'no-speech'). A sound alone doesn't cut the agent's reply short
   * (it may be the agent's own voice through the speaker): the caller does,
   * at the user's first words.
   */
  auto?: { quietMs?: number };
}

export interface SpeechInput {
  /** Whether this provider can run here. */
  readonly available: boolean;
  /** Start listening (push-to-talk pressed, or a conversation turn with `auto`). */
  start(handlers: SpeechInputHandlers, options?: SpeechStartOptions): void;
  /** Stop listening and deliver the final transcript (push-to-talk released). */
  stop(): void;
  /** Stop without delivering a transcript. */
  cancel(): void;
}

interface RecognitionResult {
  isFinal: boolean;
  0: { transcript: string };
}

interface RecognitionEvent {
  resultIndex: number;
  results: ArrayLike<RecognitionResult>;
}

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onaudiostart: (() => void) | null;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionCtor = new () => Recognition;

function recognitionCtor(): RecognitionCtor | null {
  const g = globalThis as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return g.SpeechRecognition ?? g.webkitSpeechRecognition ?? null;
}

/** The Web Speech API. No server and no key; availability varies by browser. */
export class WebSpeechInput implements SpeechInput {
  private recognition: Recognition | null = null;
  private handlers: SpeechInputHandlers | null = null;
  private finalText = '';
  private cancelled = false;
  private readonly language: string;

  constructor(language?: string) {
    this.language = language ?? (typeof navigator !== 'undefined' ? navigator.language : 'en-GB');
  }

  get available(): boolean {
    return recognitionCtor() !== null;
  }

  start(handlers: SpeechInputHandlers, options: SpeechStartOptions = {}): void {
    const Ctor = recognitionCtor();
    if (!Ctor) {
      handlers.onError('unsupported');
      return;
    }
    this.cancel();
    this.handlers = handlers;
    this.finalText = '';
    this.cancelled = false;
    const rec = new Ctor();
    rec.lang = this.language;
    // In auto mode the browser ends the turn itself after a pause.
    rec.continuous = !options.auto;
    rec.interimResults = true;
    rec.onaudiostart = () => this.handlers?.onListening?.();
    let spoke = false;
    rec.onresult = (e) => {
      if (!spoke) {
        spoke = true;
        this.handlers?.onSpeech?.();
      }
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i]!;
        if (r.isFinal) this.finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      this.handlers?.onPartial((this.finalText + interim).trim());
    };
    rec.onerror = (e) => {
      if (e.error === 'aborted') return;
      if (e.error === 'no-speech') {
        if (options.auto) {
          const h = this.handlers;
          this.handlers = null;
          h?.onError('no-speech');
        }
        return;
      }
      this.handlers?.onError(e.error);
    };
    rec.onend = () => {
      const h = this.handlers;
      this.recognition = null;
      this.handlers = null;
      if (h && !this.cancelled) h.onFinal(this.finalText.trim(), this.language);
    };
    this.recognition = rec;
    try {
      rec.start();
    } catch {
      handlers.onError('start-failed');
    }
  }

  stop(): void {
    this.recognition?.stop();
  }

  cancel(): void {
    if (!this.recognition) return;
    this.cancelled = true;
    this.recognition.abort();
  }
}

/**
 * Uses `primary` whenever it is available (e.g. the agent voice channel once
 * connected) and `fallback` otherwise (e.g. the browser's own recognition).
 */
export class FallbackSpeechInput implements SpeechInput {
  private active: SpeechInput | null = null;

  constructor(private readonly primary: SpeechInput, private readonly fallback: SpeechInput | null) {}

  get available(): boolean {
    return this.primary.available || !!this.fallback?.available;
  }

  start(handlers: SpeechInputHandlers, options?: SpeechStartOptions): void {
    this.active = this.primary.available ? this.primary : this.fallback;
    if (!this.active) {
      handlers.onError('unsupported');
      return;
    }
    this.active.start(handlers, options);
  }

  stop(): void {
    this.active?.stop();
  }

  cancel(): void {
    this.active?.cancel();
  }
}
