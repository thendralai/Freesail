// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Speech output: reading replies aloud on the client
 *
 * Used for replies that arrive as text only (no voice relay, or a relay
 * without a synthesizer). Replies the relay speaks itself arrive as audio and
 * are played by the channel's player instead. Any client-side voice service can be
 * plugged in by implementing SpeechOutput.
 */

export interface SpeechOutput {
  /** Whether this voice can run here. */
  readonly available: boolean;
  /** Speak `text`, replacing anything still being spoken. */
  speak(text: string, language?: string): void;
  /** Speak `text` after whatever is already queued (streamed replies, sentence by sentence). */
  queue?(text: string, language?: string): void;
  /** Stop speaking at once (e.g. the user starts talking). */
  cancel(): void;
}

/** Longest reply spoken, characters; replies are short by design. */
const MAX_SPOKEN = 600;

/** Plain text for speaking: no markdown, collapsed whitespace, capped at a sentence. */
export function spokenText(reply: string): string {
  const plain = reply.replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
  if (plain.length <= MAX_SPOKEN) return plain;
  const cut = plain.slice(0, MAX_SPOKEN);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  return stop > 0 ? cut.slice(0, stop + 1) : cut;
}

interface SynthesisVoice {
  lang: string;
  localService?: boolean;
  default?: boolean;
}

interface Synthesis {
  speak(utterance: unknown): void;
  cancel(): void;
  getVoices(): SynthesisVoice[];
}

type UtteranceCtor = new (text: string) => { lang: string; rate: number; voice: SynthesisVoice | null };

function synthesis(): { synth: Synthesis; Utterance: UtteranceCtor } | null {
  const g = globalThis as unknown as { speechSynthesis?: Synthesis; SpeechSynthesisUtterance?: UtteranceCtor };
  return g.speechSynthesis && g.SpeechSynthesisUtterance ? { synth: g.speechSynthesis, Utterance: g.SpeechSynthesisUtterance } : null;
}

/** The browser's speechSynthesis (Quest Browser supports it). */
export class WebSpeechOutput implements SpeechOutput {
  private readonly language: string;

  constructor(language?: string) {
    this.language = language ?? (typeof navigator !== 'undefined' ? navigator.language : 'en-GB');
  }

  get available(): boolean {
    return synthesis() !== null;
  }

  speak(text: string, language = this.language): void {
    synthesis()?.synth.cancel();
    this.queue(text, language);
  }

  queue(text: string, language = this.language): void {
    const s = synthesis();
    const words = spokenText(text);
    if (!s || !words) return;
    const utterance = new s.Utterance(words);
    utterance.lang = language;
    utterance.rate = 1;
    // Prefer an on-device voice for the language; fall back to the browser default.
    const prefix = language.split('-')[0]!.toLowerCase();
    const voices = s.synth.getVoices().filter((v) => v.lang.toLowerCase().startsWith(prefix));
    utterance.voice = voices.find((v) => v.lang === language && v.localService) ?? voices.find((v) => v.lang === language) ?? voices[0] ?? null;
    s.synth.speak(utterance);
  }

  cancel(): void {
    synthesis()?.synth.cancel();
  }
}
