// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview One turn at a time
 *
 * An agent takes one turn at a time. What arrives meanwhile either joins the
 * turn running (an action, a client error, something said: the model sees it
 * before its next tool round, `takeInterrupts`) or waits for its own turn
 * (something typed in the chat). When a turn ends, whatever joined too late
 * gets a turn of its own, then whatever waited, until nothing is left; a turn
 * that fails doesn't stop that. Moved here from the example agent
 * (29 Nov 2026), so every agent built on the runtime has it.
 */

/** A turn to run: the message for the model, whether the user started it (typed or said), and what the chat shows. */
export interface Turn {
  message: string;
  fromUser: boolean;
  /** For the chat: the user's own words. Defaults to the message. */
  display?: string;
}

export interface TurnQueueOptions {
  /** Runs one turn: the model and its tool rounds. */
  run: (turn: Turn) => Promise<void>;
  /** A turn that threw (it should catch its own errors; this is the last resort). */
  onError?: (error: unknown, turn: Turn) => void;
}

export class TurnQueue {
  private running = false;
  /** What joined the running turn and the model has not seen yet. */
  private pending: string[] = [];
  /** Turns of their own, waiting for the running one to end. */
  private waiting: Turn[] = [];

  constructor(private readonly options: TurnQueueOptions) {}

  /** Whether a turn is running. */
  get busy(): boolean {
    return this.running;
  }

  /** A turn of its own (something typed): now, or after the running one. */
  async submit(turn: Turn): Promise<void> {
    if (this.running) {
      this.waiting.push(turn);
      return;
    }
    await this.drain(turn);
  }

  /** Something said: it joins the running turn, or starts one. */
  async join(turn: Turn): Promise<void> {
    if (this.running) {
      this.pending.push(turn.message);
      return;
    }
    await this.drain(turn);
  }

  /** An action or an error: it joins the running turn, or starts one of its own (not the user's). */
  async interrupt(message: string): Promise<void> {
    this.pending.push(message);
    if (!this.running) await this.drain(null);
  }

  /** For the running turn, between tool rounds: what joined it since, as one message, or null. */
  takeInterrupts(): string | null {
    return this.pending.length > 0 ? this.pending.splice(0).join('\n') : null;
  }

  private next(): Turn | null {
    const joined = this.takeInterrupts();
    if (joined !== null) return { message: joined, fromUser: false };
    return this.waiting.shift() ?? null;
  }

  private async drain(first: Turn | null): Promise<void> {
    this.running = true;
    try {
      for (let turn = first ?? this.next(); turn; turn = this.next()) {
        try {
          await this.options.run(turn);
        } catch (error) {
          this.options.onError?.(error, turn);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
