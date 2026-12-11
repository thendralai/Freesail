// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview @freesail/voice - Public API
 *
 * The client side of Freesail conversation, framework-free: one Conversation
 * for typed and spoken turns, with speech input and output as plug-ins. The
 * agent side is @freesail-pro/voice-relay.
 */

export {
  Conversation,
  CONVERSATION_QUIET_MS,
  MAX_TALK_MS,
  MIN_HOLD_MS,
  type ConversationOptions,
  type ConversationMessage,
  type ConversationStatus,
  type ConnectionState,
  type MicState,
} from './conversation.js';
export { WebSpeechInput, FallbackSpeechInput, type SpeechInput, type SpeechInputHandlers, type SpeechStartOptions } from './input.js';
export { TurnDetector, pcmLevel, type TurnDetectorOptions, type TurnEvent } from './turn-detector.js';
export { WebSpeechOutput, spokenText, type SpeechOutput } from './output.js';
export { SilentPlayer, type VoiceChannel, type VoiceChannelEvents, type AudioPlayer } from './channel.js';
export { microphonePermission, requestMicrophone, watchMicrophonePermission, type MicrophonePermission } from './microphone.js';
