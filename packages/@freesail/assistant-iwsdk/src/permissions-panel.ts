// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * SpatialPermissionsPanel: what the agent may sense, chosen by the user
 *
 * A building block for assistants: one row per sense the agent can read with
 * get_spatial_model (the room, where you are, what you look at) and get_photo
 * (camera photos), each with an on/off switch. Poke a row, or point
 * and pinch, to switch it. The choice is kept in this browser; turning a
 * sense off also forgets what it had gathered. Under a second heading it can
 * also list the user's preferences (`XRPreferences`), which never reach the
 * agent.
 */

import { Group, PokeInteractable, RayInteractable, UIKitDocument, type Entity } from '@iwsdk/core';
import { Container, Text } from '@pmndrs/uikit';
import {
  SPATIAL_SENSES,
  XR_PREFERENCES,
  type SpatialPermissions,
  type SpatialPermissionsControl,
  type SpatialSense,
  type XRPreferences,
  type XRPreferencesControl,
} from '@freesail/xr';
import { registerPressable, unregisterPressable, type SpatialMountContext } from '@freesail/iwsdk';
import { LIGHT_BOARD, type BoardTheme } from './conversation-board.js';

/** How each sense is described to the user. Plain words, plain ASCII. */
export const SENSE_LABELS: Record<SpatialSense, { title: string; detail: string }> = {
  room: { title: 'Room layout', detail: 'Tables, walls and furniture' },
  position: { title: 'Where you are', detail: 'Seated or standing, which way you face' },
  gaze: { title: 'What you look at', detail: 'Now and over the last two minutes' },
  view: { title: 'Camera photos', detail: 'What your headset cameras see' },
};

/** How each preference is described to the user. */
export const PREFERENCE_LABELS: Record<keyof XRPreferences, { title: string; detail: string }> = {
  moveOnRoomScan: { title: 'Follow room scans', detail: 'Move things to a table or wall once found' },
  steadySolids: { title: 'Keep 3D things one size', detail: 'Bring them nearer to see them bigger' },
  grabAtFingertips: { title: 'Grab at the fingertips', detail: 'Off: grab round the palm, as standard' },
};

export interface SpatialPermissionsPanelOptions {
  /** Who is sensing, for the heading. Default 'The assistant'. */
  name?: string;
  /** Width, metres. Default 0.34. One layout unit is a millimetre at the default width. */
  width?: number;
  theme?: BoardTheme;
  /** Also list the user's preferences, under their own heading. Default false. */
  preferences?: boolean;
}

const ROW_HEIGHT = 74;
const HEADER_HEIGHT = 56;
const GAP = 8;

/** A row is a sense the agent may read, or one of the user's preferences. */
type RowItem = { sense: SpatialSense; preference?: undefined } | { sense?: undefined; preference: keyof XRPreferences };

type Row = RowItem & {
  entity: Entity | undefined;
  doc: UIKitDocument;
  track: Container;
  knob: Container;
};

export class SpatialPermissionsPanel {
  /** Position this; it hangs from its top edge. */
  readonly object = new Group();
  readonly width: number;
  readonly height: number;
  private readonly theme: BoardTheme;
  private readonly headers: UIKitDocument[] = [];
  private readonly rows: Row[] = [];
  private control: SpatialPermissionsControl | undefined;
  private prefs: XRPreferencesControl | undefined;
  private readonly unsubscribes: Array<() => void> = [];
  private shown = true;

  constructor(private readonly options: SpatialPermissionsPanelOptions = {}) {
    this.width = options.width ?? 0.34;
    this.theme = options.theme ?? LIGHT_BOARD;
    let y = 0;
    this.addHeading(`${options.name ?? 'The assistant'} can sense`, y);
    y += HEADER_HEIGHT + GAP;
    for (const sense of SPATIAL_SENSES) {
      this.addRow({ sense }, y);
      y += ROW_HEIGHT + GAP;
    }
    if (options.preferences) {
      this.addHeading('Settings', y);
      y += HEADER_HEIGHT + GAP;
      for (const preference of XR_PREFERENCES) {
        this.addRow({ preference }, y);
        y += ROW_HEIGHT + GAP;
      }
    }
    this.height = y / 1000;
  }

  /** A heading, `y` layout units below the top. */
  private addHeading(text: string, y: number): void {
    const t = this.theme;
    const panel = new Container({
      width: this.width * 1000, height: HEADER_HEIGHT, paddingX: 16, alignItems: 'center',
      backgroundColor: t.background, borderRadius: 10, borderWidth: 4, borderColor: t.frame, anchorY: 'top',
    });
    panel.add(new Text({ text, fontSize: 24, fontWeight: 'bold', color: t.text }));
    const doc = new UIKitDocument(panel);
    doc.setTargetDimensions(this.width, this.width * 4);
    doc.position.y = -y / 1000;
    this.object.add(doc);
    this.headers.push(doc);
  }

  /** A row with a switch, `y` layout units below the top. */
  private addRow(item: RowItem, y: number): void {
    const t = this.theme;
    const label = item.sense ? SENSE_LABELS[item.sense] : PREFERENCE_LABELS[item.preference];
    const knob = new Container({ width: 26, height: 26, borderRadius: 13, backgroundColor: '#ffffff' });
    const track = new Container({ width: 56, height: 32, borderRadius: 16, padding: 3, flexShrink: 0, backgroundColor: t.icons.dim });
    track.add(knob);
    const words = new Container({ flexDirection: 'column', flexGrow: 1, flexShrink: 1, gap: 2 });
    words.add(
      new Text({ text: label.title, fontSize: 21, fontWeight: 'bold', color: t.text }),
      new Text({ text: label.detail, fontSize: 16, color: t.muted }),
    );
    const row = new Container({
      flexDirection: 'row', alignItems: 'center', gap: 12, width: this.width * 1000, height: ROW_HEIGHT, paddingX: 16,
      backgroundColor: t.background, borderRadius: 10, borderWidth: 3, borderColor: t.frame, anchorY: 'top',
    });
    row.add(words, track);
    const doc = new UIKitDocument(row);
    doc.setTargetDimensions(this.width, this.width * 4);
    doc.position.y = -y / 1000;
    this.rows.push({ ...item, entity: undefined, doc, track, knob });
  }

  /** Each row is its own entity under `parent`: press it to switch that sense or preference. */
  mount(ctx: SpatialMountContext, parent: Entity, control: SpatialPermissionsControl, preferences?: XRPreferencesControl): void {
    this.control = control;
    this.prefs = preferences;
    const holder = ctx.createEntity(this.object, parent);
    for (const row of this.rows) {
      const group = new Group();
      group.add(row.doc);
      row.entity = ctx.createEntity(group, holder);
      registerPressable(row.entity, { onPressStart: () => (row.sense ? this.flip(row.sense) : this.flipPreference(row.preference!)) });
    }
    this.unsubscribes.push(control.subscribe((p) => this.render(p)));
    if (preferences) this.unsubscribes.push(preferences.subscribe((p) => this.renderPreferences(p)));
    this.setShown(this.shown);
    this.render(control.get());
    if (preferences) this.renderPreferences(preferences.get());
  }

  /** Show or hide the panel (hidden rows can't be pressed). */
  setShown(shown: boolean): void {
    this.shown = shown;
    this.object.visible = shown;
    for (const row of this.rows) {
      const e = row.entity;
      if (!e) continue;
      if (shown) {
        if (!e.hasComponent(RayInteractable)) e.addComponent(RayInteractable);
        if (!e.hasComponent(PokeInteractable)) e.addComponent(PokeInteractable);
      } else {
        if (e.hasComponent(RayInteractable)) e.removeComponent(RayInteractable);
        if (e.hasComponent(PokeInteractable)) e.removeComponent(PokeInteractable);
      }
    }
  }

  get isShown(): boolean {
    return this.shown;
  }

  private flip(sense: SpatialSense): void {
    if (!this.control || !this.shown) return;
    const current = this.control.get();
    this.control.set({ ...current, [sense]: !current[sense] });
  }

  private flipPreference(key: keyof XRPreferences): void {
    if (!this.prefs || !this.shown) return;
    const current = this.prefs.get();
    this.prefs.set({ ...current, [key]: !current[key] });
  }

  private showSwitch(row: Row, on: boolean): void {
    row.track.setProperties({ backgroundColor: on ? this.theme.icons.good : this.theme.icons.dim, justifyContent: on ? 'flex-end' : 'flex-start' });
  }

  /** Show the current choices. */
  render(permissions: SpatialPermissions): void {
    for (const row of this.rows) if (row.sense) this.showSwitch(row, permissions[row.sense]);
  }

  /** Show the current preferences. */
  renderPreferences(preferences: XRPreferences): void {
    for (const row of this.rows) if (row.preference) this.showSwitch(row, preferences[row.preference]);
  }

  dispose(): void {
    for (const off of this.unsubscribes) off();
    for (const row of this.rows) {
      if (row.entity) unregisterPressable(row.entity);
      row.doc.dispose();
      row.entity?.destroy();
    }
    for (const doc of this.headers) doc.dispose();
    this.object.removeFromParent();
  }
}
