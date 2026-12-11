// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview @freesail/assistant-iwsdk - starter assistants for Freesail XR
 *
 * Ready-made assistants and the building blocks they are made of. Use one as
 * it is, restyle it, or build your own assistant from the same pieces: an
 * assistant is any AssistantComponent given to FreesailXR.
 *
 * @example
 * ```ts
 * import { deskMicAssistant } from '@freesail/assistant-iwsdk';
 *
 * new FreesailXR({ world, catalogs, voice: { relay: { url: '/voice' } },
 *   assistant: { component: deskMicAssistant(), spatial: { anchor: 'table' } } });
 * ```
 */

// Ready-made assistants
export { deskMicAssistant, type DeskMicOptions } from './desk-mic.js';
export { noticeCard, noticeText } from './notice.js';

// Building blocks
export { ConversationBoard, LIGHT_BOARD, type BoardTheme, type ConversationBoardOptions } from './conversation-board.js';
export { CaptionPanel, captionText, type CaptionPanelOptions } from './caption.js';
export { SpatialPermissionsPanel, SENSE_LABELS, PREFERENCE_LABELS, type SpatialPermissionsPanelOptions } from './permissions-panel.js';
export { createDeskMic, type DeskMic, type DeskMicState } from './desk-mic-model.js';
export {
  micStatus,
  micNeedsWords,
  talkPrompt,
  connectionStatus,
  micIcon,
  linkIcon,
  displayText,
  statusRow,
  DEFAULT_ICON_COLORS,
  GREEN,
  AMBER,
  RED,
  GREY,
  type IconColors,
} from './status.js';
