// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * noticeCard: tells the user the agent changed (or deleted) a surface they
 * put away, with a Show button that brings it out, and OK to let it be.
 *
 * Freesail XR places it (by the chest, if the app's chest says where) and
 * takes it down after a while; this only draws it. Give it to FreesailXR as
 * `notice`. A starter: copy it, or draw notices your own way.
 */

import { Group, PokeInteractable, RayInteractable, UIKitDocument, type Entity } from '@iwsdk/core';
import { Text } from '@pmndrs/uikit';
import { Button, Panel } from '@pmndrs/uikit-horizon';
import { registerPressable, unregisterPressable, type SpatialComponent, type SpatialComponentProps, type SpatialMountContext, type SpatialNode } from '@freesail/iwsdk';
import type { SurfaceNotice } from '@freesail/xr';

/** Most notices shown at once (the newest). */
const MAX_ROWS = 3;
/** Sizes, layout units: one is a millimetre at the reference distance (1 m). */
const WIDTH = 340;
const ROW_HEIGHT = 64;
const GAP = 8;
const BUTTON_HEIGHT = 44;
const SHOW_WIDTH = 84;
const OK_WIDTH = 60;
const BUTTON_GAP = 8;
/**
 * The words' panel is as wide as what the buttons beside it leave. Each is
 * its own document, side by side, never over one another: overlapping
 * see-through documents are drawn in an order that changes as the head moves.
 */
const TEXT_WIDTH = WIDTH - SHOW_WIDTH - OK_WIDTH - 2 * BUTTON_GAP;

/** What a notice says. Plain words, plain ASCII. */
export function noticeText(notice: SurfaceNotice): string {
  return notice.kind === 'deleted' ? `${notice.title} was deleted` : `${notice.title} has changed`;
}

/** The notices on the surface's data model (the newest last), the newest `MAX_ROWS` of them. */
function noticesOf(props: SpatialComponentProps): SurfaceNotice[] {
  const list = props.dataModel['notices'];
  if (!Array.isArray(list)) return [];
  return list.filter((n): n is SurfaceNotice => !!n && typeof n.surfaceId === 'string' && typeof n.title === 'string').slice(-MAX_ROWS);
}

/** A pressable button: its own document and entity. */
interface PressButton {
  doc: UIKitDocument;
  entity: Entity | undefined;
  shown: boolean;
}

interface Row {
  doc: UIKitDocument;
  text: Text;
  show: PressButton;
  ok: PressButton;
  notice: SurfaceNotice | undefined;
}

function makeButton(label: string, variant: 'primary' | 'secondary', width: number): PressButton {
  const button = new Button({ variant, width, height: BUTTON_HEIGHT, borderRadius: BUTTON_HEIGHT / 2, anchorX: 'right', anchorY: 'top' });
  button.add(new Text({ text: label, fontSize: 20, fontWeight: 'bold' }));
  const doc = new UIKitDocument(button);
  doc.setTargetDimensions(width / 1000, (width / 1000) * 4);
  return { doc, entity: undefined, shown: false };
}

class NoticeNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private readonly object = new Group();
  private readonly rows: Row[] = [];
  private count = 0;

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  get size(): { width: number; height: number } {
    const n = Math.max(1, this.count);
    return { width: WIDTH / 1000, height: (n * ROW_HEIGHT + (n - 1) * GAP) / 1000 };
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    const holder = ctx.createEntity(this.object, parent);
    this._entity = holder;
    for (let i = 0; i < MAX_ROWS; i++) {
      const text = new Text({ text: '', fontSize: 22, flexShrink: 1 });
      const panel = new Panel({
        flexDirection: 'row', alignItems: 'center', width: TEXT_WIDTH, height: ROW_HEIGHT,
        paddingX: 18, borderRadius: 20, anchorX: 'left', anchorY: 'top',
      });
      panel.add(text);
      const doc = new UIKitDocument(panel);
      doc.setTargetDimensions(TEXT_WIDTH / 1000, (TEXT_WIDTH / 1000) * 4);
      this.object.add(doc);
      const row: Row = { doc, text, show: makeButton('Show', 'primary', SHOW_WIDTH), ok: makeButton('OK', 'secondary', OK_WIDTH), notice: undefined };
      for (const [button, name] of [[row.show, 'show'], [row.ok, 'dismiss']] as const) {
        const group = new Group();
        group.add(button.doc);
        button.entity = ctx.createEntity(group, holder);
        registerPressable(button.entity, { onPressStart: () => this.press(row, name) });
      }
      this.rows.push(row);
    }
    this.render();
  }

  /** Show or Dismiss on a row: to the host, which never sends it to the agent. */
  private press(row: Row, name: 'show' | 'dismiss'): void {
    if (!row.notice || !(name === 'show' ? row.show : row.ok).shown) return;
    this.props.onAction(name, { surfaceId: row.notice.surfaceId });
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    this.render();
  }

  private render(): void {
    const notices = noticesOf(this.props);
    this.count = notices.length;
    const height = this.size.height;
    this.rows.forEach((row, i) => {
      const notice = notices[i];
      row.notice = notice;
      // Laid out around the middle: the first row at the top.
      const top = height / 2 - (i * (ROW_HEIGHT + GAP)) / 1000;
      row.doc.visible = !!notice;
      row.doc.position.set(-WIDTH / 2000, top, 0);
      if (notice) row.text.setProperties({ text: noticeText(notice) });
      const middle = top - ROW_HEIGHT / 2000;
      const right = WIDTH / 2000;
      this.place(row.ok, !!notice, right, middle);
      this.place(row.show, !!notice && notice.kind === 'changed', right - (OK_WIDTH + BUTTON_GAP) / 1000, middle);
    });
  }

  /** Put a button at its spot (its right edge at `right`, centred on `middle`), and let it be pressed only while shown. */
  private place(button: PressButton, shown: boolean, right: number, middle: number): void {
    button.shown = shown;
    const object = button.entity?.object3D;
    if (object) {
      object.visible = shown;
      object.position.set(right, middle + BUTTON_HEIGHT / 2000, 0);
    }
    const e = button.entity;
    if (!e) return;
    for (const c of [RayInteractable, PokeInteractable]) {
      if (shown && !e.hasComponent(c)) e.addComponent(c);
      if (!shown && e.hasComponent(c)) e.removeComponent(c);
    }
  }

  dispose(): void {
    for (const row of this.rows) {
      row.doc.dispose();
      for (const b of [row.show, row.ok]) {
        if (b.entity) unregisterPressable(b.entity);
        b.doc.dispose();
        b.entity?.destroy();
      }
    }
    this.rows.length = 0;
    this._entity?.destroy();
    this._entity = undefined;
  }
}

/** The notice about surfaces the user put away: give it to FreesailXR as `notice`. */
export function noticeCard(): SpatialComponent {
  const component: SpatialComponent = (props) => new NoticeNode(props);
  component.gestures = { near: ['poke'], far: ['pinch'] };
  return component;
}
