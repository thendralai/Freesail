// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The conversation, mirrored into the client's `__chat` surface
 *
 * The chat catalog draws the conversation from `__chat`'s data model:
 * `/messages` (role, content, timestamp), `/isTyping`, and `/stream` (the
 * reply's tokens as they come, and whether one is streaming). This is the one
 * writer of those paths. Best effort: a client without `__chat` (a headset
 * with only a microphone) must never fail a turn. Moved here from the example
 * agent (29 Nov 2026).
 */

import type { FreesailSessionClient } from './session-client.js';

/** One message in the chat. */
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

export const CHAT_SURFACE = '__chat';

export class ChatMirror {
  private messages: ChatMessage[] = [];
  private missing = false;

  constructor(
    private readonly session: Pick<FreesailSessionClient, 'updateDataModel'>,
    private readonly options: { now?: () => Date; onSkipped?: (path: string, error: unknown) => void } = {},
  ) {}

  /** The conversation so far, as shown. */
  get history(): readonly ChatMessage[] {
    return this.messages;
  }

  /**
   * Carry on from a chat already shown (a thread's, when a session starts):
   * the client shows it again from the same list, so the first reply adds to
   * it instead of replacing it.
   */
  load(messages: readonly ChatMessage[]): void {
    this.messages = [...messages];
  }

  /** Forget the chat (the session ended). */
  clear(): void {
    this.messages = [];
  }

  private write(path: string, value: unknown): Promise<void> {
    return this.session.updateDataModel(CHAT_SURFACE, path, value).catch((error: unknown) => {
      // Said once: a client without the chat surface would say it on every token.
      if (!this.missing) this.options.onSkipped?.(path, error);
      this.missing = true;
    });
  }

  private stamp(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  /** The user's words, shown at once, with the reply starting. */
  async start(userText?: string): Promise<void> {
    if (userText !== undefined) this.messages.push({ role: 'user', content: userText, timestamp: this.stamp() });
    await Promise.all([
      this.write('/messages', [...this.messages]),
      this.write('/isTyping', true),
      this.write('/stream', { token: '', active: true }),
    ]);
  }

  /** A piece of the reply as it streams. */
  token(token: string): Promise<void> {
    return this.write('/stream/token', token);
  }

  /** The reply is done: kept in the chat (when there is one), and the stream stopped. */
  async finish(reply: string | undefined): Promise<void> {
    if (reply && reply.trim() !== '') this.messages.push({ role: 'assistant', content: reply, timestamp: this.stamp() });
    await this.end();
  }

  /** The turn failed: the chat says so, and the stream stops. */
  async fail(text = 'An error occurred.'): Promise<void> {
    this.messages.push({ role: 'assistant', content: text, timestamp: this.stamp() });
    await this.end();
  }

  private async end(): Promise<void> {
    await Promise.all([
      this.write('/messages', [...this.messages]),
      this.write('/isTyping', false),
      this.write('/stream', { token: '', active: false }),
    ]);
  }
}
