// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { TurnQueue, type Turn } from './turns.js';

/** A turn runner whose turns end when the test says, recording what each saw. */
function runner() {
  const ran: Array<Turn & { joined: string[] }> = [];
  const ends: Array<() => void> = [];
  let queue!: TurnQueue;
  queue = new TurnQueue({
    run: (turn) => new Promise<void>((resolve) => {
      const record = { ...turn, joined: [] as string[] };
      ran.push(record);
      ends.push(() => {
        // A tool round boundary: what joined the turn meanwhile.
        const joined = queue.takeInterrupts();
        if (joined) record.joined.push(joined);
        resolve();
      });
    }),
  });
  const endTurn = async () => { ends.shift()!(); await new Promise((r) => setTimeout(r, 0)); };
  return { queue, ran, endTurn };
}

describe('TurnQueue', () => {
  it('runs one turn at a time: what is typed meanwhile waits for its own turn', async () => {
    const { queue, ran, endTurn } = runner();
    void queue.submit({ message: 'first', fromUser: true });
    void queue.submit({ message: 'second', fromUser: true, display: 'second' });
    expect(ran.map((t) => t.message)).toEqual(['first']);
    expect(queue.busy).toBe(true);
    await endTurn();
    expect(ran.map((t) => t.message)).toEqual(['first', 'second']);
    await endTurn();
    expect(queue.busy).toBe(false);
  });

  it('puts an action that arrives during a turn before the model at its next tool round', async () => {
    const { queue, ran, endTurn } = runner();
    void queue.submit({ message: 'plan my week', fromUser: true });
    void queue.interrupt('[UI Action] pressed');
    void queue.join({ message: '[Voice] The user said: "and Friday"', fromUser: true });
    await endTurn();
    expect(ran[0]!.joined).toEqual(['[UI Action] pressed\n[Voice] The user said: "and Friday"']);
    expect(ran).toHaveLength(1);
  });

  it('gives what joined too late a turn of its own, as not the user\'s, before a waiting one', async () => {
    const { queue, ran, endTurn } = runner();
    void queue.submit({ message: 'one', fromUser: true });
    void queue.submit({ message: 'typed', fromUser: true });
    // Ending the turn takes what joined; then one more arrives after its last tool round.
    await endTurn();
    void queue.interrupt('late');
    expect(ran.map((t) => t.message)).toEqual(['one', 'typed']);
    await endTurn();
    expect(ran[1]!.joined).toEqual(['late']);
    // An action with no turn running starts one.
    void queue.interrupt('alone');
    expect(ran[2]).toMatchObject({ message: 'alone', fromUser: false });
    await endTurn();
  });

  it('carries on after a turn that fails', async () => {
    const seen: string[] = [];
    const errors: string[] = [];
    let release!: () => void;
    const queue = new TurnQueue({
      run: async (turn) => {
        seen.push(turn.message);
        if (turn.message === 'boom') {
          await new Promise<void>((r) => { release = r; });
          throw new Error('model down');
        }
      },
      onError: (error) => errors.push((error as Error).message),
    });
    const done = queue.submit({ message: 'boom', fromUser: true });
    void queue.interrupt('after');
    release();
    await done;
    expect(seen).toEqual(['boom', 'after']);
    expect(errors).toEqual(['model down']);
    expect(queue.busy).toBe(false);
  });
});
