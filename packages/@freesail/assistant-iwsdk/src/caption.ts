// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * CaptionPanel: the agent's latest reply, or "Thinking..." while it works.
 *
 * A building block for assistants. It only shows the conversation; reading
 * replies aloud is the Conversation's job.
 */

import { Group, UIKitDocument } from '@iwsdk/core';
import { Container, Text } from '@pmndrs/uikit';
import { Panel } from '@pmndrs/uikit-horizon';
import type { Conversation } from '@freesail/voice';
import { displayText } from './status.js';

/** Longest reply shown in full, characters; longer replies are cut at a sentence. */
const MAX_CHARS = 280;
const DESIGN_WIDTH = 420;

/** Trim to MAX_CHARS, preferring a sentence boundary, without typographic punctuation. */
export function captionText(reply: string): string {
  const plain = displayText(reply).replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
  if (plain.length <= MAX_CHARS) return plain;
  const cut = plain.slice(0, MAX_CHARS);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  return stop > MAX_CHARS / 2 ? cut.slice(0, stop + 1) : `${cut.trimEnd()}...`;
}

export interface CaptionPanelOptions {
  /** Width, metres. Default 0.34. */
  width?: number;
}

export class CaptionPanel {
  /** Add this to the scene; it is bottom-anchored, so it stands on whatever is below it. */
  readonly object = new Group();
  readonly width: number;
  private readonly doc: UIKitDocument;
  private readonly panel: Panel;
  private readonly dot: Container;
  private readonly text: Text;

  constructor(options: CaptionPanelOptions = {}) {
    this.width = options.width ?? 0.34;
    this.dot = new Container({ width: 18, height: 18, borderRadius: 9, backgroundColor: '#e0a030', flexShrink: 0 });
    this.text = new Text({ text: '', fontSize: 22, color: '#1f1f1f', flexGrow: 1, flexShrink: 1 });
    this.panel = new Panel({
      flexDirection: 'row',
      alignItems: 'center',
      width: DESIGN_WIDTH,
      paddingX: 22,
      paddingY: 16,
      gap: 14,
      borderRadius: 22,
      anchorY: 'bottom',
      display: 'none',
    });
    this.panel.add(this.dot, this.text);
    this.doc = new UIKitDocument(this.panel);
    this.doc.setTargetDimensions(this.width, this.width * 4);
    this.object.add(this.doc);
  }

  /** Show the conversation's current state. */
  update(conversation: Conversation): void {
    const thinking = conversation.thinking && !conversation.talking;
    let reply = '';
    for (const m of conversation.messages) if (m.role === 'assistant' && m.content.trim()) reply = m.content;
    const text = thinking ? 'Thinking...' : captionText(reply);
    this.text.setProperties({ text });
    this.dot.setProperties({ display: thinking ? 'flex' : 'none' });
    this.panel.setProperties({ display: text ? 'flex' : 'none' });
  }

  dispose(): void {
    this.doc.dispose();
    this.object.removeFromParent();
  }
}
