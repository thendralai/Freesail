// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * ConversationBoard: the conversation on a fixed-size, scrollable board
 *
 * A building block for assistants: a header (the prompt on the left, a mic
 * and a connection icon on the right), what the user is saying right now, and
 * the recent messages, labelled. It keeps the newest message in view unless
 * the user has scrolled back.
 *
 * To scroll, slide the knob on the track beside it (grab it within reach, or
 * point and pinch from further away). The board itself can be a talk target
 * (`registerTalkTarget` on the entity `mount` returns). With `muteButton`, a
 * Mute button hangs below it, for an open microphone
 * (`Conversation.openMic`): pinch or poke it to mute, again to unmute.
 *
 * Restyle it with a BoardTheme (Harbour's is stained wood).
 */

import {
  CylinderGeometry,
  Grabbed,
  Group,
  Hovered,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  PokeInteractable,
  RayInteractable,
  SphereGeometry,
  UIKitDocument,
  Vector3,
  type Entity,
} from '@iwsdk/core';
import { Container, Text, type Svg } from '@pmndrs/uikit';
import { Camera, Mic, MicOff, Wifi, WifiOff } from '@pmndrs/uikit-lucide';
import type { Conversation } from '@freesail/voice';
import { chooseGrabMode, registerPressable, unregisterPressable, type SpatialMountContext } from '@freesail/iwsdk';
import type { TalkMode } from '@freesail/xr';
import { DEFAULT_ICON_COLORS, displayText, linkIcon, micIcon, talkPrompt, type IconColors } from './status.js';

export interface BoardTheme {
  background: string;
  frame: string;
  /** Body text. */
  text: string;
  /** What the user is saying right now. */
  muted: string;
  /** Speaker labels. */
  user: string;
  assistant: string;
  icons: IconColors;
}

export const LIGHT_BOARD: BoardTheme = {
  background: '#f5f5f7',
  frame: '#c9cdd4',
  text: '#1f1f1f',
  muted: '#5f6368',
  user: '#2f6fb3',
  assistant: '#2f8a4a',
  icons: DEFAULT_ICON_COLORS,
};

export interface ConversationBoardOptions {
  /** Labels the assistant's lines. Default 'Assistant'. */
  name?: string;
  /** Shown when the mic is ready. */
  prompt?: string;
  /** How the talk control works, for the "listening" wording. Default 'hold'. */
  mode?: TalkMode;
  /** Size, metres. Default 0.42 x 0.36. One design pixel is a millimetre at the default width. */
  width?: number;
  height?: number;
  /** Messages kept (older ones scroll off the top). Default 20. */
  messages?: number;
  theme?: BoardTheme;
  /** A Mute button below the board, for an open microphone. Default false. */
  muteButton?: boolean;
}

const DESIGN_WIDTH = 420;
/** Scroll knob radius, metres: about 2.5 degrees across at a metre, a comfortable target. */
const KNOB_RADIUS = 0.022;
/** The track's distance from the board's right edge, and its ends below the header and above the bottom, metres. */
const TRACK_GAP = 0.035;
const TRACK_TOP = 0.075;
const TRACK_BOTTOM = 0.03;
/** The Mute button, metres (one design unit is a millimetre): a comfortable pinch target, and its gap below the board. */
const MUTE_WIDTH = 0.17;
const MUTE_HEIGHT = 0.052;
const MUTE_GAP = 0.03;

/** The Mute button: a pill with a mic icon and a word, in its own entity so pressing it never talks. */
interface MuteButton {
  object: Group;
  doc: UIKitDocument;
  pill: Container;
  label: Text;
  mic: Svg;
  micOff: Svg;
  entity?: Entity;
  /** What it last showed, so it is set only on changes. */
  shown?: string;
}

/** The most of what the user is saying the board shows at once, characters: the latest words (it fills the board in about this many). */
const HEARD_MAX = 260;

export class ConversationBoard {
  /** Position and tilt this; the board hangs from its top edge. */
  readonly object = new Group();
  readonly width: number;
  readonly height: number;
  private readonly options: ConversationBoardOptions;
  private readonly theme: BoardTheme;
  private readonly doc: UIKitDocument;
  private readonly prompt: Text;
  /** The conversation last shown, and the prompt text on the board (it changes with speaking, which is read each frame). */
  private conversation: Conversation | null = null;
  private promptText = '';
  private readonly heard: Text;
  private readonly list: Container;
  private readonly lines: Array<{ who: Text; text: Text; row: Container }> = [];
  private readonly icons: { mic: Svg; micOff: Svg; link: Svg; linkOff: Svg; camera: Svg };
  private entity: Entity | undefined;
  /** Keep the newest message in view until the user scrolls back. */
  private followNewest = true;
  /** How many messages there were when last shown. */
  private messageCount = 0;
  private readonly track: Mesh;
  private readonly knob: Mesh;
  private knobEntity: Entity | undefined;
  private readonly knobMaterial = new MeshBasicMaterial({ color: 0xffffff });
  private readonly local = new Vector3();
  private readonly inverse = new Matrix4();
  private readonly mute: MuteButton | null;

  constructor(options: ConversationBoardOptions = {}) {
    this.options = options;
    this.theme = options.theme ?? LIGHT_BOARD;
    this.width = options.width ?? 0.42;
    this.height = options.height ?? 0.36;
    const t = this.theme;
    const designHeight = Math.round((DESIGN_WIDTH * this.height) / this.width);

    this.prompt = new Text({ text: '', fontSize: 24, fontWeight: 'bold', color: t.text, flexGrow: 1, flexShrink: 1 });
    const icon = { width: 26, height: 26, flexShrink: 0 };
    this.icons = {
      mic: new Mic(icon),
      micOff: new MicOff({ ...icon, display: 'none' }),
      link: new Wifi(icon),
      linkOff: new WifiOff({ ...icon, display: 'none' }),
      // Shown while the assistant may take photos with the headset cameras.
      camera: new Camera({ ...icon, display: 'none', color: t.icons.busy }),
    };
    const status = new Container({ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 });
    status.add(this.icons.camera, this.icons.mic, this.icons.micOff, this.icons.link, this.icons.linkOff);
    const header = new Container({ flexDirection: 'row', alignItems: 'center', gap: 10, width: '100%', flexShrink: 0 });
    header.add(this.prompt, status);

    // What the user is saying, while they say it: it takes the whole board, in place of the
    // conversation (17 Nov 2026: a line above it, the talk still showing round it, was confusing).
    this.heard = new Text({ text: '', fontSize: 26, color: t.text, display: 'none', flexGrow: 1, flexShrink: 1, width: '100%', overflow: 'hidden', verticalAlign: 'bottom' });
    this.list = new Container({
      flexDirection: 'column',
      gap: 10,
      width: '100%',
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 0,
      overflow: 'scroll',
      paddingRight: 12,
      scrollbarWidth: 0,
      // Scrolled by the knob only: pinching the board is for talking.
      pointerEvents: 'none',
    });
    for (let i = 0; i < (options.messages ?? 20); i++) {
      const who = new Text({ text: '', fontSize: 18, fontWeight: 'bold' });
      const text = new Text({ text: '', fontSize: 22, color: t.text });
      const row = new Container({ flexDirection: 'column', gap: 2, width: '100%', flexShrink: 0, display: 'none' });
      row.add(who, text);
      this.list.add(row);
      this.lines.push({ who, text, row });
    }
    const panel = new Container({
      flexDirection: 'column',
      width: DESIGN_WIDTH,
      height: designHeight,
      padding: 18,
      gap: 8,
      borderRadius: 10,
      borderWidth: 8,
      borderColor: t.frame,
      backgroundColor: t.background,
      anchorY: 'top',
    });
    panel.add(header, this.heard, this.list);
    this.doc = new UIKitDocument(panel);
    this.doc.setTargetDimensions(this.width, this.height);
    this.object.add(this.doc);

    // The scroll track beside the board, and its knob (its own entity, so grabbing it never talks).
    const trackLength = this.height - TRACK_TOP - TRACK_BOTTOM;
    this.track = new Mesh(new CylinderGeometry(0.004, 0.004, trackLength, 8), new MeshBasicMaterial({ color: t.frame }));
    this.track.position.set(this.width / 2 + TRACK_GAP, -TRACK_TOP - trackLength / 2, 0);
    this.object.add(this.track);
    this.knob = new Mesh(new SphereGeometry(KNOB_RADIUS, 20, 14), this.knobMaterial);
    this.knob.name = 'freesail:board-knob';
    this.mute = options.muteButton ? this.createMuteButton() : null;
  }

  private createMuteButton(): MuteButton {
    const t = this.theme;
    const icon = { width: 26, height: 26, flexShrink: 0, color: t.text };
    const mic = new Mic(icon);
    const micOff = new MicOff({ ...icon, display: 'none' });
    const label = new Text({ text: 'Mute', fontSize: 22, fontWeight: 'bold', color: t.text });
    const pill = new Container({
      flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
      width: MUTE_WIDTH * 1000, height: MUTE_HEIGHT * 1000,
      backgroundColor: t.background, borderRadius: (MUTE_HEIGHT * 1000) / 2, borderWidth: 4, borderColor: t.frame, anchorY: 'top',
    });
    pill.add(mic, micOff, label);
    const doc = new UIKitDocument(pill);
    doc.setTargetDimensions(MUTE_WIDTH, MUTE_HEIGHT);
    const object = new Group();
    object.add(doc);
    return { object, doc, pill, label, mic, micOff };
  }

  /** Where the knob runs, board-local y: the top (newest-first scroll 0) and the bottom (scrolled to the end). */
  private get trackTop(): number {
    return -TRACK_TOP;
  }

  private get trackBottom(): number {
    return -this.height + TRACK_BOTTOM;
  }

  /**
   * Give the board its own entity under `parent`: interactable only so a
   * pinch-drag or touch-drag scrolls it (it is not a talk target).
   */
  mount(ctx: SpatialMountContext, parent: Entity): Entity {
    const entity = ctx.createEntity(this.object, parent);
    entity.addComponent(RayInteractable);
    entity.addComponent(PokeInteractable);
    this.entity = entity;
    // The knob is a sibling of the board (same parent), positioned on the board's track each frame.
    this.knobEntity = ctx.createEntity(this.knob, parent);
    this.knobEntity.addComponent(RayInteractable);
    chooseGrabMode(this.knobEntity, Infinity);
    // The Mute button is a sibling too, hung below the board each frame.
    const mute = this.mute;
    if (mute) {
      mute.entity = ctx.createEntity(mute.object, parent);
      mute.entity.addComponent(RayInteractable);
      mute.entity.addComponent(PokeInteractable);
      registerPressable(mute.entity, {
        onPressStart: () => {
          const c = this.conversation;
          if (c) c.setMuted(!c.muted);
        },
      });
    }
    return entity;
  }

  /** Show (or hide) the camera icon: on while the assistant may take photos. */
  setCamera(on: boolean): void {
    this.icons.camera.setProperties({ display: on ? 'flex' : 'none' });
  }

  /** The talk prompt for the conversation's state, set only when it changes. */
  private showPrompt(): void {
    if (!this.conversation) return;
    const text = talkPrompt(this.conversation, this.options.mode ?? 'hold', this.options.prompt);
    if (text === this.promptText) return;
    this.promptText = text;
    this.prompt.setProperties({ text });
  }

  /** Show the conversation's current state (call on every conversation change). */
  update(conversation: Conversation): void {
    const t = this.theme;
    const state = conversation.mic;
    const connection = conversation.connection;
    this.conversation = conversation;
    this.showPrompt();
    const showHeard = state === 'listening' && conversation.heard !== '';
    // A long one: its latest words (what they are saying now), not its start.
    const said = showHeard ? displayText(conversation.heard) : '';
    const shown = said.length > HEARD_MAX ? `…${said.slice(-HEARD_MAX).replace(/^\S*\s/, '')}` : said;
    this.heard.setProperties({ text: shown, display: showHeard ? 'flex' : 'none' });
    this.list.setProperties({ display: showHeard ? 'none' : 'flex' });
    // A new message (what they said, now part of the talk, or the answer): the newest is shown.
    const count = conversation.messages.length;
    if (count !== this.messageCount) {
      this.messageCount = count;
      this.followNewest = true;
    }

    const recent = conversation.messages.filter((m) => m.content.trim()).slice(-this.lines.length);
    this.lines.forEach((line, i) => {
      const m = recent[i];
      if (!m) {
        line.row.setProperties({ display: 'none' });
        return;
      }
      const user = m.role === 'user';
      const text = displayText(m.content).replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim();
      line.who.setProperties({ text: user ? 'You' : this.options.name ?? 'Assistant', color: user ? t.user : t.assistant });
      line.text.setProperties({ text: text.length > 600 ? `${text.slice(0, 597)}...` : text });
      line.row.setProperties({ display: 'flex' });
    });

    // Muted, the mic is off whatever it was doing.
    const mic = conversation.muted ? { off: true, color: t.icons.dim } : micIcon(state, t.icons);
    this.icons.mic.setProperties({ color: mic.color, display: mic.off ? 'none' : 'flex' });
    this.icons.micOff.setProperties({ color: mic.color, display: mic.off ? 'flex' : 'none' });
    this.showMute(conversation.muted);
    const link = linkIcon(connection, t.icons);
    this.icons.link.setProperties({ color: link.color, display: link.off ? 'none' : 'flex' });
    this.icons.linkOff.setProperties({ color: link.color, display: link.off ? 'flex' : 'none' });
  }

  /** The Mute button says what pressing it does: "Mute", or "Unmute" (crossed-out mic, alert colour) while muted. */
  private showMute(muted: boolean): void {
    const mute = this.mute;
    if (!mute) return;
    const hovered = mute.entity?.hasComponent(Hovered) === true;
    const key = `${muted}:${hovered}`;
    if (key === mute.shown) return;
    mute.shown = key;
    const t = this.theme;
    mute.label.setProperties({ text: muted ? 'Unmute' : 'Mute', color: muted ? t.icons.alert : t.text });
    mute.mic.setProperties({ display: muted ? 'none' : 'flex' });
    mute.micOff.setProperties({ display: muted ? 'flex' : 'none', color: t.icons.alert });
    mute.pill.setProperties({ borderColor: hovered ? t.text : t.frame });
  }

  /**
   * Call each frame. Slides the list with the knob while it is held (to the
   * bottom resumes following the newest message); otherwise keeps the newest
   * message in view unless the user has scrolled back, and puts the knob where
   * the list is. `head` (the eyes) picks a near or a far grab for the knob.
   */
  tick(head?: Vector3): void {
    this.showPrompt();
    const list = this.list;
    const maxY = list.maxScrollPosition.peek()[1] ?? 0;
    const [x, y] = list.scrollPosition.peek();
    const knob = this.knobEntity;
    const scrollable = maxY > 1;
    this.knob.visible = this.track.visible = scrollable;
    this.object.updateMatrix();
    if (this.mute) {
      // Hang the Mute button below the board, tilted with it.
      this.mute.object.position.set(0, -this.height - MUTE_GAP, 0).applyMatrix4(this.object.matrix);
      this.mute.object.quaternion.copy(this.object.quaternion);
      this.showMute(this.conversation?.muted === true);
    }

    if (knob && scrollable && knob.hasComponent(Grabbed)) {
      // Where the hand has the knob, in the board's frame, held to the track.
      this.local.copy(this.knob.position).applyMatrix4(this.inverse.copy(this.object.matrix).invert());
      const ky = Math.min(this.trackTop, Math.max(this.trackBottom, this.local.y));
      const fraction = (this.trackTop - ky) / (this.trackTop - this.trackBottom);
      list.scrollPosition.value = [x, fraction * maxY];
      this.followNewest = fraction > 0.98;
      this.putKnob(ky);
      this.knobMaterial.color.setHex(0x3383e6);
      return;
    }

    if (this.followNewest && Math.abs(y - maxY) > 0.5) list.scrollPosition.value = [x, maxY];
    const fraction = scrollable ? Math.min(1, Math.max(0, list.scrollPosition.peek()[1] / maxY)) : 1;
    this.putKnob(this.trackTop - fraction * (this.trackTop - this.trackBottom));
    this.knobMaterial.color.setHex(knob?.hasComponent(Hovered) ? 0xffffff : 0xd8d2c4);
    if (knob && head) {
      this.knob.getWorldPosition(this.local);
      chooseGrabMode(knob, this.local.distanceTo(head));
    }
  }

  /** Put the knob on the track at board-local `y` (the knob lives in the board's parent frame). */
  private putKnob(y: number): void {
    this.knob.position.set(this.width / 2 + TRACK_GAP, y, 0.01).applyMatrix4(this.object.matrix);
    this.knob.quaternion.identity();
  }

  dispose(): void {
    if (this.mute) {
      if (this.mute.entity) {
        unregisterPressable(this.mute.entity);
        this.mute.entity.destroy();
      }
      this.mute.doc.dispose();
    }
    this.doc.dispose();
    this.knobEntity?.destroy();
    this.knob.geometry.dispose();
    this.knobMaterial.dispose();
    this.track.geometry.dispose();
    this.entity?.destroy();
    this.entity = undefined;
    this.object.removeFromParent();
  }
}
