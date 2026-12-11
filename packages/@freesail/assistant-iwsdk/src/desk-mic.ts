// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * deskMicAssistant: a desk microphone with an on/off button
 *
 * Press the button (poke it, or point and pinch) to turn the mic on and talk
 * as long as you like; press again to send. A card above the mic shows the
 * prompt, what you are saying, and two status lines (the gateway connection
 * and whether the microphone is actually capturing); the agent's latest reply
 * shows above it.
 *
 * A starter: copy it, or build your own assistant from the same pieces.
 */

import { Group, UIKitDocument, type Entity } from '@iwsdk/core';
import { Container, Text } from '@pmndrs/uikit';
import { Panel } from '@pmndrs/uikit-horizon';
import type { Conversation } from '@freesail/voice';
import { registerTalkTarget, type AssistantComponent, type AssistantProps, type SpatialMountContext, type SpatialNode } from '@freesail/iwsdk';
import type { TalkMode } from '@freesail/xr';
import { createDeskMic, type DeskMic } from './desk-mic-model.js';
import { CaptionPanel } from './caption.js';
import { connectionStatus, displayText, micStatus, statusRow } from './status.js';

export interface DeskMicOptions {
  /** Shown when the mic is ready. Default 'Press to talk'. */
  prompt?: string;
  /** Default 'toggle': press to talk, press again to send. */
  mode?: TalkMode;
  /** Show the agent's latest reply above the mic. Default true. */
  caption?: boolean;
}

/** Status card width, metres: keeps its text above the 1.5 degree minimum at arm's length. */
const CARD_WIDTH = 0.24;
const DESIGN_WIDTH = 360;

class DeskMicNode implements SpatialNode {
  private _entity: Entity | undefined;
  private doc: UIKitDocument | undefined;
  private deskMic: DeskMic | undefined;
  private caption: CaptionPanel | undefined;
  private label!: Text;
  private transcript!: Text;
  private micRow!: ReturnType<typeof statusRow>;
  private gatewayRow!: ReturnType<typeof statusRow>;
  private readonly conversation: Conversation;
  private readonly cleanups: Array<() => void> = [];

  readonly size = { width: CARD_WIDTH, height: 0.3 };
  /** A real object on the table: it keeps its size in metres. */
  readonly sizing = 'physical' as const;
  /** Built up from its base on the table. */
  readonly origin = 'base' as const;

  constructor(props: AssistantProps, private readonly options: DeskMicOptions) {
    this.conversation = props.conversation;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this.label = new Text({ text: '', fontSize: 28, fontWeight: 'bold', color: '#1f1f1f' });
    this.transcript = new Text({ text: '', fontSize: 24, color: '#555555', display: 'none', textAlign: 'center' });
    this.micRow = statusRow();
    this.gatewayRow = statusRow();
    const status = new Container({ flexDirection: 'column', gap: 6, width: '100%', marginTop: 4 });
    status.add(this.micRow.row, this.gatewayRow.row);
    const panel = new Panel({
      flexDirection: 'column',
      alignItems: 'center',
      width: DESIGN_WIDTH,
      padding: 18,
      gap: 10,
      borderRadius: 24,
      // Anchor at the bottom edge so the card sits on top of the mic, never in the table.
      anchorY: 'bottom',
    });
    panel.add(this.label, this.transcript, status);
    this.doc = new UIKitDocument(panel);
    this.doc.setTargetDimensions(CARD_WIDTH, CARD_WIDTH * 4);

    this.deskMic = createDeskMic();
    this.doc.position.y = this.deskMic.height + 0.03;

    const group = new Group();
    group.add(this.deskMic.object, this.doc);
    if (this.options.caption !== false) {
      this.caption = new CaptionPanel();
      // Above the status card (whose height follows its content; 0.16 m clears it).
      this.caption.object.position.y = this.deskMic.height + 0.2;
      group.add(this.caption.object);
    }
    const entity = ctx.createEntity(group, parent);
    this._entity = entity;
    this.cleanups.push(
      registerTalkTarget(entity, this.conversation, { mode: this.options.mode ?? 'toggle' }),
      this.conversation.subscribe(() => this.render()),
    );
    this.render();
  }

  update(): void {
    this.render();
  }

  private render(): void {
    if (!this.label) return;
    const c = this.conversation;
    const state = c.mic;
    const mic = micStatus(state, c.connection);
    const gateway = connectionStatus(c.connection);
    this.deskMic?.setState(state === 'listening' ? 'on' : state === 'starting' ? 'starting' : state === 'unavailable' ? 'unavailable' : 'off');
    const hold = (this.options.mode ?? 'toggle') === 'hold';
    this.label.setProperties({
      text: state === 'listening' ? (hold ? 'Listening... let go to send' : 'Listening... press to send')
        : state === 'starting' ? 'Starting...'
        : this.options.prompt ?? (hold ? 'Hold to talk' : 'Press to talk'),
    });
    const showTranscript = (state === 'listening' || state === 'sent') && c.heard !== '';
    this.transcript.setProperties({ text: showTranscript ? displayText(c.heard) : '', display: showTranscript ? 'flex' : 'none' });
    this.micRow.dot.setProperties({ backgroundColor: mic.color });
    this.micRow.text.setProperties({ text: mic.text });
    this.gatewayRow.dot.setProperties({ backgroundColor: gateway.color });
    this.gatewayRow.text.setProperties({ text: gateway.text });
    this.caption?.update(c);
  }

  dispose(): void {
    for (const fn of this.cleanups.splice(0)) fn();
    this.deskMic?.dispose();
    this.caption?.dispose();
    this.doc?.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

/** A desk microphone assistant. Pass it as FreesailXR's `assistant.component`. */
export function deskMicAssistant(options: DeskMicOptions = {}): AssistantComponent {
  const component: AssistantComponent = (props) => new DeskMicNode(props, options);
  component.gestures = { near: ['poke'], far: ['pinch'] };
  return component;
}
