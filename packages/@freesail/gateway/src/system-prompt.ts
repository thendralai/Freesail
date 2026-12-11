// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The agent's system prompt, by the kind of client
 *
 * One shared base (`system-prompt.md`) and one part per kind of renderer a
 * client declares in its capabilities (`renderer.kind`): `page`
 * (`system-prompt.page.md`) and `spatial` (`system-prompt.spatial.md`). The
 * agent asks for the prompt of a session (`a2ui_system` with `sessionId`) and
 * gets the base and the part for that session's client; asked without one, or
 * for a client that declared no kind the gateway has a part for, it gets the
 * base and every part, each headed by when it applies (as one prompt was
 * before 29 Nov 2026). An app may add parts or replace any of them.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The base and the part for each kind of client. */
export interface SystemPromptParts {
  base: string;
  kinds: Record<string, { title: string; text: string }>;
}

/** What an app may give the gateway: its own base, or parts added or replaced by kind. */
export interface SystemPromptOptions {
  base?: string;
  kinds?: Record<string, { title: string; text: string }>;
}

/** The kinds the gateway has parts for, and how a heading names each. */
const BUILT_IN: Record<string, string> = { page: 'a page in a browser', spatial: 'a headset' };

function readOr(dir: string, file: string, onError: (file: string, err: unknown) => void): string {
  try {
    return readFileSync(join(dir, file), 'utf-8');
  } catch (err) {
    onError(file, err);
    return '';
  }
}

/** The parts as shipped beside this file, with an app's own over them. */
export function loadSystemPrompt(dir: string, options: SystemPromptOptions = {}, onError: (file: string, err: unknown) => void = () => {}): SystemPromptParts {
  const kinds: SystemPromptParts['kinds'] = {};
  for (const [kind, title] of Object.entries(BUILT_IN)) {
    const text = readOr(dir, `system-prompt.${kind}.md`, onError);
    if (text) kinds[kind] = { title, text };
  }
  return {
    base: options.base ?? readOr(dir, 'system-prompt.md', onError),
    kinds: { ...kinds, ...(options.kinds ?? {}) },
  };
}

/** The prompt for a client of this kind: the base and its part, or every part when the kind has none. */
export function composeSystemPrompt(parts: SystemPromptParts, kind?: string): string {
  const base = parts.base.trimEnd();
  const own = kind !== undefined ? parts.kinds[kind] : undefined;
  if (own) return `${base}\n\n## This client: ${own.title}\n${own.text.trim()}\n`;
  const all = Object.values(parts.kinds).map((p) => `## If the client is ${p.title}\n${p.text.trim()}`);
  return all.length > 0 ? `${base}\n\n${all.join('\n\n')}\n` : `${base}\n`;
}
