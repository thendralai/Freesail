// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * What the gateway tells every agent (its system prompt and its tools'
 * descriptions) is generic: no particular room, app or placement. Where
 * things are and how an app's agent speaks of them is the app's to say, in
 * its own instructions (29 Nov 2026: on a page the agent said a board was
 * "up on the table", from the prompt's headset examples).
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
const prompt = ['./system-prompt.md', './system-prompt.page.md', './system-prompt.spatial.md'].map(read).join('\n');
const tools = read('./mcp.ts');

/** Words of a particular room or app, or of where the headset puts things. */
const PARTICULAR = [/couch/i, /shelves/i, /door-1/, /window-1/, /table-1/, /on the table/i, /flat on a table/i, /things to handle/i, /things to look at/i, /skipper/i, /harbour/i, /quiet room/i, /\bgarden\b/i, /\bcabin\b/i];

describe('what the gateway tells every agent', () => {
  it('names no particular room, app or placement in its system prompt, any part of it', () => {
    for (const word of PARTICULAR) expect(prompt, String(word)).not.toMatch(word);
  });

  it('names none in its tools\' descriptions either', () => {
    for (const word of PARTICULAR) expect(tools, String(word)).not.toMatch(word);
  });
});
