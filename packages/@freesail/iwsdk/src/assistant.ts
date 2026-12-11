// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview The assistant host
 *
 * An app's assistant (a talk button, a character, a conversation board) is an
 * AssistantComponent: a spatial component that also receives the
 * Conversation. The host places it like any surface (by its anchor, on
 * the client-managed `__assistant` surface) and keeps the conversation fed;
 * the app decides how the assistant looks and behaves.
 * @freesail/assistant-iwsdk has ready-made ones to start from.
 */

import { ASSISTANT_CATALOG_ID, ASSISTANT_COMPONENT, NOTICE_COMPONENT, type SpatialBlock, type SpatialPermissionsControl, type XRPreferencesControl } from '@freesail/xr';
import type { Conversation } from '@freesail/voice';
import type { CatalogDefinition, SpatialComponent, SpatialComponentProps, SpatialNode } from './types.js';

/** What an assistant component receives: the usual props, the conversation, and the user's privacy choices and preferences. */
export interface AssistantProps extends SpatialComponentProps {
  conversation: Conversation;
  permissions: SpatialPermissionsControl;
  preferences: XRPreferencesControl;
}

/** An assistant: like any spatial component, it declares a near and a far gesture. */
export type AssistantComponent = ((props: AssistantProps) => SpatialNode) & {
  gestures?: SpatialComponent['gestures'];
};

export interface AssistantOptions {
  component: AssistantComponent;
  /** Where it lives, as for any surface. Default: following the user, as a tool. */
  spatial?: SpatialBlock;
}

/**
 * The client-only catalog that hosts the app's assistant on the `__assistant`
 * surface, and its notice about surfaces put away on `__notice`. Never advertised.
 */
export function assistantCatalog(
  assistant: AssistantOptions | undefined,
  conversation: () => Conversation,
  permissions: SpatialPermissionsControl,
  preferences: XRPreferencesControl,
  notice?: SpatialComponent,
  fixtures: Readonly<Record<string, SpatialComponent>> = {},
): CatalogDefinition {
  // The app's fixtures first: the assistant and the notice keep their own names.
  const components: Record<string, SpatialComponent> = { ...fixtures };
  if (notice) components[NOTICE_COMPONENT] = notice;
  if (assistant) {
    const Assistant: SpatialComponent = (props) => assistant.component({ ...props, conversation: conversation(), permissions, preferences });
    Assistant.gestures = assistant.component.gestures;
    components[ASSISTANT_COMPONENT] = Assistant;
  }
  return { namespace: ASSISTANT_CATALOG_ID, components, requireGestures: true };
}
