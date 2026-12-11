// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * Status wording, colours and icon choices shared by the starter assistants:
 * how the microphone and the gateway connection are shown to the user.
 */

import { Container, Text } from '@pmndrs/uikit';
import type { ConnectionState, ConversationStatus, MicState } from '@freesail/voice';
import type { TalkMode } from '@freesail/xr';

export const GREEN = '#3f9a52';
export const AMBER = '#d99a1e';
export const RED = '#d23f2f';
export const GREY = '#8a8f98';

/** Status line and colour for the microphone. Plain ASCII: runtime fonts may lack typographic glyphs. */
export function micStatus(state: MicState, connection: ConnectionState | undefined): { text: string; color: string } {
  switch (state) {
    case 'starting': return { text: 'Mic starting...', color: AMBER };
    case 'listening': return { text: 'Mic on - listening', color: RED };
    case 'sent': return connection === 'connected'
      ? { text: 'Mic off - sent', color: GREEN }
      : { text: 'Mic off - will send when connected', color: AMBER };
    case 'missed': return { text: 'Mic off - did not catch that', color: GREY };
    case 'blocked': return { text: 'Mic blocked - allow the microphone', color: RED };
    case 'unavailable': return { text: 'Mic not available here', color: GREY };
    case 'unreachable': return { text: 'Voice not connected - retrying', color: AMBER };
    // Ready: the speech input is available; green like any healthy status light.
    default: return { text: 'Mic ready - press to talk', color: GREEN };
  }
}

/** Whether the mic state needs words (the user must act on it), not just an icon. */
export function micNeedsWords(state: MicState, connection: ConnectionState | undefined): boolean {
  return state === 'blocked' || state === 'unavailable' || state === 'unreachable' || state === 'missed'
    || (state === 'sent' && connection !== 'connected');
}

/**
 * The talk prompt: what the user can do now with the talk control, or why
 * they can't. `prompt` is the app's own wording for the idle state.
 */
export function talkPrompt(
  conversation: { mic: MicState; connection: ConnectionState | undefined; inConversation: boolean; status: ConversationStatus; micOpen?: boolean; muted?: boolean },
  mode: TalkMode,
  prompt?: string,
): string {
  const { mic, connection } = conversation;
  // An open microphone: nothing to press to talk, only to mute.
  if (conversation.micOpen) {
    if (conversation.muted) return 'Muted';
    if (conversation.status === 'speaking') return 'Pinch to interrupt';
    if (micNeedsWords(mic, connection) && mic !== 'missed') return micStatus(mic, connection).text;
    if (conversation.status === 'listening') return 'Listening...';
    if (conversation.status === 'thinking') return 'Thinking...';
    if (mic === 'starting') return 'Starting...';
    return 'Just talk';
  }
  if (mode === 'conversation' && conversation.inConversation) {
    if (conversation.status === 'speaking') return 'Pinch to interrupt';
    if (mic === 'listening') return 'Listening... just talk (pinch to finish)';
    if (mic === 'starting') return 'Starting...';
    if (micNeedsWords(mic, connection)) return micStatus(mic, connection).text;
    return 'Thinking...';
  }
  if (mic === 'listening') return mode === 'hold' ? 'Listening... let go to send' : 'Listening... press again to send';
  if (mic === 'starting') return 'Starting...';
  if (micNeedsWords(mic, connection)) return micStatus(mic, connection).text;
  return prompt ?? (mode === 'hold' ? 'Pinch and hold to talk' : mode === 'conversation' ? 'Pinch to talk' : 'Press to talk');
}

/** Status line and colour for the gateway connection. */
export function connectionStatus(connection: ConnectionState | undefined): { text: string; color: string } {
  switch (connection) {
    case 'connected': return { text: 'Gateway connected', color: GREEN };
    case 'connecting': return { text: 'Connecting to gateway...', color: AMBER };
    case 'reconnecting': return { text: 'Reconnecting to gateway...', color: AMBER };
    case 'disconnected': return { text: 'Gateway offline', color: RED };
    default: return { text: 'Gateway status unknown', color: GREY };
  }
}

/** Colours for icon states; themes override them to read on their background. */
export interface IconColors {
  good: string;
  busy: string;
  alert: string;
  dim: string;
}

export const DEFAULT_ICON_COLORS: IconColors = { good: GREEN, busy: AMBER, alert: RED, dim: GREY };

/** The mic icon: crossed out when the mic cannot be used; alert-coloured while it is live. */
export function micIcon(state: MicState, colors: IconColors = DEFAULT_ICON_COLORS): { off: boolean; color: string } {
  switch (state) {
    case 'listening': return { off: false, color: colors.alert };
    case 'starting': return { off: false, color: colors.busy };
    case 'blocked':
    case 'unreachable': return { off: true, color: colors.alert };
    case 'unavailable': return { off: true, color: colors.dim };
    case 'missed': return { off: false, color: colors.dim };
    default: return { off: false, color: colors.good };
  }
}

/** The connection icon for the gateway. */
export function linkIcon(connection: ConnectionState | undefined, colors: IconColors = DEFAULT_ICON_COLORS): { off: boolean; color: string } {
  switch (connection) {
    case 'connected': return { off: false, color: colors.good };
    case 'connecting':
    case 'reconnecting': return { off: false, color: colors.busy };
    case 'disconnected': return { off: true, color: colors.alert };
    default: return { off: true, color: colors.dim };
  }
}

/**
 * Text as the panels can draw it: typographic punctuation (dashes, curly
 * quotes, ellipses, non-breaking spaces) becomes its plain equivalent, since
 * the runtime panel font only has basic Latin glyphs.
 */
export function displayText(text: string): string {
  return text
    .replace(/[‐-―−]/g, '-')
    .replace(/[‘’‚′]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/…/g, '...')
    .replace(/[   ]/g, ' ');
}

/** A small coloured dot followed by a line of text. */
export function statusRow(fontSize = 24, color = '#333333'): { row: Container; dot: Container; text: Text } {
  const dot = new Container({ width: 16, height: 16, borderRadius: 8, backgroundColor: GREY, flexShrink: 0 });
  const text = new Text({ text: '', fontSize, color, flexShrink: 1 });
  const row = new Container({ flexDirection: 'row', alignItems: 'center', gap: 10, width: '100%' });
  row.add(dot, text);
  return { row, dot, text };
}
