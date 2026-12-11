// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview XR catalog components (IWSDK implementation)
 *
 * The agent is offered a small set that is reliable and still complete, one
 * component per job, built the way the standard catalog builds pages:
 * containers that hold children (Column, Row, FluidGrid, and Card, a panel you
 * can pick up), what
 * is shown (Text, Image), hands-on objects (Piece, and Slot, a socket for
 * pieces) and controls: Meta Horizon's flat panel controls (Button,
 * Toggle, Slider) and physical 3D ones (PushButton, Switch, Dial). The agent
 * picks which, and where. Dialog (a question with answer
 * buttons) is ready-made from parts that are not offered on their own.
 *
 * Names follow Meta's Horizon design system wherever it has the same thing
 * (Button and its variants, Toggle, Slider, Card, Dialog), and everything is drawn with
 * Meta's Horizon Kit (@pmndrs/uikit-horizon) components, so it looks and
 * behaves as Meta's design asks. Where Horizon has no such component,
 * Freesail's standard catalog is the model (Text, Image). Panels are Horizon Kit components built in
 * code, wrapped in IWSDK's UIKitDocument, and updated with setProperties():
 * a data change never rebuilds a card.
 *
 * Sizes come from meaning, never from the agent: text and media use the A2UI
 * standard variants (h1 to caption, icon to header), sized in dmm by the
 * spatial core. Everything is laid out as seen from the reference distance
 * (1 m); the renderer scales each surface for where it really is, so a card
 * reads the same on a near table and a far wall.
 */

import {
  BoxGeometry,
  CanvasTexture,
  CapsuleGeometry,
  Color,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  MeshBasicMaterial,
  type Object3D,
  CircleGeometry,
  LatheGeometry,
  Vector2,
  CylinderGeometry,
  ExtrudeGeometry,
  Group as ThreeGroup,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  RingGeometry,
  ShapeGeometry,
  SphereGeometry,
  type BufferGeometry,
  type Vector3,
  PokeInteractable,
  RayInteractable,
  Shape,
  UIKitDocument,
  type Entity,
} from '@iwsdk/core';
import { Container, Text } from '@pmndrs/uikit';
import type { A2UIComponent, FunctionCall } from '@freesail/core';
import { FLOAT_GAP, FLOAT_SHARE, floatPairs, floatSplit, type FloatKind, type FloatSide } from '@freesail/xr';
import { LIST_HINT_ROOM, LIST_MAX_HEIGHT, clampScroll, listLength, itemsInView, pageScroll, scrollHints, settleScroll, snapScroll, type ListItemSpan } from '@freesail/xr';
import { BUTTON_TRAVEL, DialTurn, dialAngle, dialRange, dialSteps, dialValueAt, formatDialValue, progressOf, settledDialValue, snapDialValue, stepDial, type DialRange, GALLERY_MAX_WIDTH, ROW_MAX_WIDTH, wrapRow, flowColumns, COLUMN_GAP, HIT_AREA_DMM, LAYOUT_GAP, LeverPull, LEVER_THROW, MIN_HIT_DMM, PIECE_SIZES, PIECE_VARIANTS, SLOT_OPENINGS, pieceSize, sizeScale, socketCanHold, galleryColumns, grid, isAlign, type Align, leverRest, stack, stepButtonTravel, stepLever, type Laid, type Size, isMediaRole, isTextRole, mediaSize, textSize, type MediaRole, type PieceVariant, type SlotVariant, SLOT_VARIANTS, isPieceVariant, matchesHolds, slotCanHold, type MovingThing, type TextRole } from '@freesail/xr';
import { playCue } from './sounds.js';
import { ModelLook, hasModel } from '../models.js';
import { Button as HorizonButton, Panel, ProgressBar as HorizonProgressBar, Slider as HorizonSlider, Toggle as HorizonToggle } from '@pmndrs/uikit-horizon';
import {
  FreesailSlot,
  FreesailToken,
  isHeld,
  registerDrag,
  keepPointerToSelf,
  registerPressable,
  registerTicker,
  registerScrollable,
  registerToken,
  setLayoutPosition,
  unregisterPressable,
  unregisterToken,
  type DropTarget,
  type SpatialComponent,
  type SpatialComponentProps,
  type SpatialMountContext,
  type SpatialNode,
} from '@freesail/iwsdk';

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/**
 * Layout density: every panel in this catalog is authored at this many
 * layout units per dmm, so a semantic size converts the same way everywhere.
 */
const UNITS_PER_DMM = 1.6;
/** Font size, layout units, for a text role. */
const font = (role: TextRole): number => Math.round(textSize(role) * UNITS_PER_DMM);
/** Metres at the reference distance for a size in layout units. */
const metres = (units: number): number => units / UNITS_PER_DMM / 1000;
/** Layout units for a size in metres at the reference distance. */
const units = (m: number): number => m * 1000 * UNITS_PER_DMM;

/**
 * Wrap a document whose size follows its content (no target dimensions) so
 * its layout units come out at this catalog's density. UIKit units are
 * centimetres, and the document resets its own scale as its content resizes,
 * so the scale lives on a wrapper.
 */
function atDensity(doc: UIKitDocument): ThreeGroup {
  const scaler = new ThreeGroup();
  scaler.scale.setScalar(metres(100));
  scaler.add(doc);
  const group = new ThreeGroup();
  group.add(scaler);
  return group;
}

/** Images load through the DOM; outside a browser (tests) their sources are left unset. */
const canLoadImages = typeof document !== 'undefined';

/** Card width, layout units (0.2 m at the reference distance). */
const DESIGN_WIDTH = 320;

/** Whether a component has a label to show (optional on the 3D ones: a red ball is plainly a red ball). */
function captioned(props: SpatialComponentProps): boolean {
  return str(props.component['label']).trim() !== '';
}

/**
 * Printed words, everywhere on the 3D components (a cap, a plate, a dial's
 * face, a name plate): one size, metres (the font's size), so things of a size
 * read alike; smaller only where they would not fit (15 Nov 2026: the user
 * found a switch's printed label readable, and asked for the rest to match).
 */
const PRINT_FONT = 0.0078;
const PRINT_FAMILY = 'Inter, Roboto, Arial, sans-serif';
/** A name plate's height, metres: room for the words and a little around them. */
const PLAQUE_HEIGHT = PRINT_FONT * 1.7;
/** Room either side of a name plate's words, metres. */
const PLAQUE_PAD = 0.004;
/** The ink for words printed on a light plate. */
const PRINT_INK = '#3c4043';

/** Ink that reads on a background: dark on light, white on dark. */
function inkFor(background: string): string {
  const c = new Color(background);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b > 0.55 ? PRINT_INK : '#ffffff';
}

let measurer: CanvasRenderingContext2D | null | undefined;
/** How wide words are printed at PRINT_FONT, metres (measured in a browser, estimated elsewhere). */
function printedWidth(text: string): number {
  if (measurer === undefined) measurer = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  if (!measurer) return text.length * PRINT_FONT * 0.6;
  measurer.font = `bold 100px ${PRINT_FAMILY}`;
  return (measurer.measureText(text).width / 100) * PRINT_FONT;
}

/**
 * Words printed on a thing, as big as fits a box `width` × `height` metres,
 * centred, on a transparent canvas (laid over a plate, a rim, a plaque).
 * Null outside a browser.
 */
function printedText(text: string, ink: string, width: number, height: number): Texture | null {
  if (typeof document === 'undefined' || !text) return null;
  const pxPerM = 6000;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(8, Math.round(width * pxPerM));
  canvas.height = Math.max(8, Math.round(height * pxPerM));
  const g = canvas.getContext('2d');
  if (!g) return null;
  // The one size for printed words; smaller only if they would not fit.
  let size = Math.min(Math.round(PRINT_FONT * pxPerM), Math.round(canvas.height * 0.95));
  const fits = () => {
    g.font = `bold ${size}px ${PRINT_FAMILY}`;
    return g.measureText(text).width <= canvas.width * 0.96;
  };
  while (size > 8 && !fits()) size -= 2;
  g.fillStyle = ink;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, canvas.width / 2, canvas.height / 2);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/**
 * Words printed along the bottom of a round face, in the gap a dial's sweep
 * leaves there, reading left to right with their tops towards the middle:
 * drawn on a square canvas the size of the face (`radius` metres), on a ring
 * of `ringRadius`, as big as fits an arc of at most `arc` radians. Null
 * outside a browser.
 */
function arcText(text: string, ink: string, radius: number, ringRadius: number, letter: number, arc: number): Texture | null {
  if (typeof document === 'undefined' || !text) return null;
  const px = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  const g = canvas.getContext('2d');
  if (!g) return null;
  const toPx = px / (2 * radius);
  const r = ringRadius * toPx;
  let size = Math.round(letter * toPx);
  const span = () => {
    g.font = `bold ${size}px ${PRINT_FAMILY}`;
    return g.measureText(text).width / r;
  };
  while (size > 10 && span() > arc) size -= 1;
  g.font = `bold ${size}px ${PRINT_FAMILY}`;
  g.fillStyle = ink;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  // The canvas's y runs down: the bottom of the face is at π/2; left of it, larger angles.
  let at = Math.PI / 2 + span() / 2;
  for (const ch of text) {
    const w = g.measureText(ch).width / r;
    const a = at - w / 2;
    g.save();
    g.translate(px / 2 + r * Math.cos(a), px / 2 + r * Math.sin(a));
    g.rotate(a - Math.PI / 2);
    g.fillText(ch, 0, 0);
    g.restore();
    at -= w;
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

/**
 * A name plate: a thin tab in `color`, at least `minWidth` wide, its words
 * printed on its face (+Z). Its top edge is at y = 0, so it hangs from what it
 * labels.
 */
class Plaque {
  readonly group = new ThreeGroup();
  readonly width: number;
  private readonly body: Mesh;
  private readonly face: Mesh;

  constructor(text: string, color: string) {
    // As wide as its words, not as what it hangs from.
    const words = printedWidth(text);
    this.width = words + 2 * PLAQUE_PAD;
    this.body = new Mesh(new BoxGeometry(this.width, PLAQUE_HEIGHT, 0.004), new MeshStandardMaterial({ color, roughness: 0.8 }));
    this.body.position.set(0, -PLAQUE_HEIGHT / 2, 0.002);
    const map = printedText(text, inkFor(color), words * 1.04, PLAQUE_HEIGHT * 0.9);
    this.face = new Mesh(new PlaneGeometry(words * 1.04, PLAQUE_HEIGHT * 0.9), new MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false, visible: map !== null }));
    this.face.position.set(0, -PLAQUE_HEIGHT / 2, 0.0045);
    this.group.add(this.body, this.face);
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const m of [this.body, this.face]) {
      m.geometry.dispose();
      const material = m.material as MeshBasicMaterial;
      material.map?.dispose();
      material.dispose();
    }
  }
}

/** A 3D control's caption shows only when it has a label. */
function showCaption(caption: { entity?: Entity }, props: SpatialComponentProps): void {
  const obj = caption.entity?.object3D;
  if (obj) obj.visible = captioned(props);
}

function str(value: unknown, fallback = ''): string {
  return value === undefined || value === null ? fallback : printable(String(value));
}

/** Fractions the panels' font has no glyphs for (they showed as a box: "1■ hours"), written out. */
const FRACTIONS: Record<string, string> = { '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4', '⅕': '1/5', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' };

/** Text as the panels can draw it: "1½" becomes "1 1/2"; a middle dot (no glyph either: "2 pizzas ■ 1 hour") a comma. */
export function printable(text: string): string {
  return text
    .replace(/(\d)?([½⅓⅔¼¾⅕⅛⅜⅝⅞])/g, (_m, digit: string | undefined, f: string) => `${digit ? `${digit} ` : ''}${FRACTIONS[f]}`)
    .replace(/\s*·\s*/g, ', ');
}

/** Build a panel's document, sized to `widthM` metres wide (height follows the content). */
function makeDocument(root: Panel, widthM: number): UIKitDocument {
  const doc = new UIKitDocument(root);
  // Height is generous so width always decides the scale.
  doc.setTargetDimensions(widthM, widthM * 4);
  return doc;
}

interface ServerActionShape {
  event?: { name?: string; context?: Record<string, unknown> };
  /** A function run on the headset instead (e.g. show or hide), as in the standard catalog. */
  functionCall?: { call?: string; args?: Record<string, unknown> };
  call?: string;
  args?: Record<string, unknown>;
}

/**
 * A control was used: run its action, as the standard catalog's Button does.
 * A function call (`functionCall`, or a bare `call`) runs on the headset (show
 * or hide something, set a value) and is not sent; an event goes to the agent
 * once, with `extra` (e.g. the control's new value) added to its context.
 */
function runAction(props: SpatialComponentProps, extra: Record<string, unknown> = {}): void {
  const action = props.component['action'] as ServerActionShape | undefined;
  if (!action) return;
  if (action.functionCall?.call) props.onFunctionCall(action.functionCall as FunctionCall);
  else if (typeof action.call === 'string') props.onFunctionCall(action as FunctionCall);
  const name = action.event?.name;
  if (name) props.onAction(name, { ...(action.event?.context ?? {}), ...extra });
}

// ---------------------------------------------------------------------------
// Card — a panel you pick up, turn over and drop on a day; it holds children
// ---------------------------------------------------------------------------

const NOTE_WIDTH = metres(DESIGN_WIDTH);
const NOTE_HEIGHT_ESTIMATE = 0.1;
/** Card thickness, metres at the reference distance: a thick playing card, visible edge on. */
const CARD_THICKNESS = 0.002;
/** Corner radius, layout units (matches the Horizon panel's). */
const CARD_RADIUS = 18;
/** The faint bars at the ends of something that scrolls, showing there is more (a List's, a page's). */
const LIST_HINT_COLOR = 0x9aa4b2;
const LIST_HINT_LENGTH = 0.05;
const LIST_HINT_THICKNESS = 0.004;

/** The card stock, off-white like paper: its faces and edges, at every size. */
const CARD_STOCK = 0xf1ede4;
const CARD_STOCK_CSS = '#f1ede4';
/** Padding above and below the back's text, layout units. */
const BACK_PADDING_Y = 16;
/** Padding inside a card, layout units. */
const CARD_PADDING_X = 22;
const CARD_PADDING_BOTTOM = 20;

/** A card's paper sizes, smallest first: the ISO A series. The catalog offers A6 to A2 (16 Nov 2026: A1 and A0 are past the 36° a surface may take up and down; kept here to offer later). */
export const PAPER_SIZES = ['a6', 'a5', 'a4', 'a3', 'a2', 'a1', 'a0'] as const;
export type PaperSize = (typeof PAPER_SIZES)[number];
/** A4's page, layout units: 210 x 297 mm as seen from the reference distance (laid out bigger by 1 / CARD_CONTENT_SCALE). */
const A4_WIDTH = Math.round(units(0.21));
const A4_HEIGHT = Math.round(units(0.297));

/** A card's page: laid out as an A4 of that shape (words at the usual sizes), the whole page drawn bigger or smaller by `scale`, as print is. */
export interface CardPage {
  /** Layout units, at A4. */
  width: number;
  /** The least it is tall, layout units, at A4 (its content may make it taller). */
  height: number;
  /** How it is drawn: CARD_CONTENT_SCALE at A4; each size up the series the square root of 2 bigger (A0 four times A4, A6 half). */
  scale: number;
}

/**
 * How big words and pictures are drawn on a card, against the catalog's usual
 * sizes (16 Nov 2026: at the usual sizes an A4 page held a picture and a few
 * lines). The card stays its paper's size: its page is laid out this much
 * bigger and drawn this much smaller.
 */
export const CARD_CONTENT_SCALE = 0.72;

/** The page for a card's `size` (default A4) and `orientation` (default portrait). */
export function cardPage(size: unknown, orientation: unknown): CardPage {
  const i = PAPER_SIZES.indexOf(typeof size === 'string' ? (size.toLowerCase() as PaperSize) : 'a4');
  const paper = Math.SQRT2 ** ((i < 0 ? PAPER_SIZES.indexOf('a4') : i) - PAPER_SIZES.indexOf('a4'));
  const landscape = orientation === 'landscape';
  const w = Math.round(A4_WIDTH / CARD_CONTENT_SCALE);
  const h = Math.round(A4_HEIGHT / CARD_CONTENT_SCALE);
  return { width: landscape ? h : w, height: landscape ? w : h, scale: paper * CARD_CONTENT_SCALE };
}
/** Space between a card's children, metres (clear for hands, as Meta asks: at least 12 mm). */
const CARD_CHILD_GAP = LAYOUT_GAP / 2;

const sizeOf = (node: SpatialNode): Size => node.size ?? { width: 0.1, height: 0.05 };

/**
 * A movable component let go over a container that takes its type: the host
 * moves it (or refuses: scope, room, a different kind of children). On a move,
 * its own action goes to the agent with `move` added to the context.
 */
function dropInto(props: SpatialComponentProps, target: DropTarget): boolean {
  const result = props.onMove(target, Number.MAX_SAFE_INTEGER);
  if (typeof result === 'string') return false;
  const action = props.component['action'] as ServerActionShape | undefined;
  const name = action?.event?.name;
  if (name) props.onAction(name, { ...(action?.event?.context ?? {}), move: result });
  return true;
}

/** Smallest hit area of a part a hand takes hold of, metres at the reference distance: 5 degrees. */
const HIT_AREA = HIT_AREA_DMM / 1000;
const HIT_MATERIAL = new MeshBasicMaterial({ visible: false });

/**
 * An invisible ball around a small part, so a hand nearly on it still has it
 * (Meta: hit areas bigger than what is drawn; hand tracking wavers). Side by
 * side, two equal balls split the space between them evenly: a ray enters
 * the one whose centre is nearer first.
 */
function hitBall(diameter: number): Mesh {
  const ball = new Mesh(new SphereGeometry(Math.max(diameter, HIT_AREA) / 2, 12, 8), HIT_MATERIAL);
  ball.name = 'hit-area';
  return ball;
}

/** A container's smallest drop area, metres: an empty one can still be dropped on. */
const MIN_DROP_AREA: Size = { width: 0.24, height: 0.12 };

/** Make `entity` a place things can be moved into: the component types it takes (the host checks the rest). */
function makeDropZone(entity: Entity, ctx: SpatialMountContext, accepts: readonly string[]): void {
  entity.addComponent(FreesailSlot, { surfaceId: ctx.surfaceId as string, key: ctx.key, accepts: accepts.join(','), width: MIN_DROP_AREA.width, height: MIN_DROP_AREA.height });
}

/** Keep a container's drop area its size: at least the smallest, unless `exact` (a socket is as big as its opening). */
function sizeDropZone(entity: Entity | undefined, size: Size, exact = false): void {
  if (!entity?.hasComponent(FreesailSlot)) return;
  const width = exact ? size.width : Math.max(size.width, MIN_DROP_AREA.width);
  const height = exact ? size.height : Math.max(size.height, MIN_DROP_AREA.height);
  if (Math.abs((entity.getValue(FreesailSlot, 'width') ?? 0) - width) > 1e-3) entity.setValue(FreesailSlot, 'width', width);
  if (Math.abs((entity.getValue(FreesailSlot, 'height') ?? 0) - height) > 1e-3) entity.setValue(FreesailSlot, 'height', height);
}

/** A rounded rectangle centred on the origin. */
function roundedRect(w: number, h: number, r: number): Shape {
  const s = new Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

const TONES: Record<string, { accent: string; title: string; detail: string; opacity: number }> = {
  default: { accent: '#3d6fb6', title: '#1f1f1f', detail: '#555555', opacity: 1 },
  urgent: { accent: '#d9480f', title: '#1f1f1f', detail: '#a33a0c', opacity: 1 },
  waiting: { accent: '#8a8f98', title: '#3a3a3a', detail: '#6b6f76', opacity: 1 },
  done: { accent: '#4c9a5b', title: '#7a7a7a', detail: '#9a9a9a', opacity: 0.7 },
};

// Journal entries: a card's date, time, mood and importance -----------------

/** The moods a card can show, as a face in its corner (a journal entry's). */
export const MOODS = ['awful', 'low', 'okay', 'good', 'great'] as const;
export type Mood = (typeof MOODS)[number];
export const isMood = (v: unknown): v is Mood => typeof v === 'string' && (MOODS as readonly string[]).includes(v);
export type Importance = 'low' | 'normal' | 'high';
const importanceOf = (v: unknown): Importance => (v === 'low' || v === 'high' ? v : 'normal');

/**
 * The line above a card's title for its `date` (a day, `YYYY-MM-DD`, or a
 * month, `YYYY-MM`, for a plan without a day yet) and `time` (`HH:MM`):
 * "Fri 14 Nov, 18:30", "Plans for December". The year only when it isn't
 * this one. Empty without a date.
 */
export function whenLine(date: unknown, time: unknown, now = new Date()): string {
  const d = typeof date === 'string' ? date.trim() : '';
  const t = typeof time === 'string' && /^\d{1,2}:\d{2}$/.test(time.trim()) ? time.trim() : '';
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  const month = /^(\d{4})-(\d{2})$/.exec(d);
  if (day) {
    const at = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
    const text = at.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(at.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
    // A comma, not a middle dot: the card's font has no "·" (it showed as a box).
    return t ? `${text}, ${t}` : text;
  }
  if (month) {
    const at = new Date(Number(month[1]), Number(month[2]) - 1, 1);
    return `Plans for ${at.toLocaleDateString('en-GB', { month: 'long', ...(at.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })}`;
  }
  return t;
}

/** 'Yesterday', 'Today' or 'Tomorrow' for a day ('YYYY-MM-DD') where the headset is, or null for any other. */
export function relativeDay(date: unknown, now = new Date()): 'Yesterday' | 'Today' | 'Tomorrow' | null {
  if (typeof date !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!m) return null;
  const day = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const offset = Math.round((day - today) / 86_400_000);
  return offset === -1 ? 'Yesterday' : offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : null;
}

/**
 * The picture on a card's back (19 Nov 2026): the agent's `backImage`, or,
 * when the back has nothing of the agent's, the app's own (setCardBack). As
 * wide as this share of the card at most, and no taller than this share of it.
 */
const BACK_PICTURE_WIDTH = 0.62;
const BACK_PICTURE_HEIGHT = 0.6;
/** Space between the back's picture and its words, layout units. */
const BACK_PICTURE_GAP = 10;
/** The app's picture for a card's back when the agent gave it nothing there (a URL), or none. */
let defaultCardBack: string | null = null;

/**
 * Set the picture a card shows on its back when the agent put nothing there
 * (the app's own, e.g. its assistant's picture), or none (null): with none,
 * a card with nothing on its back doesn't turn over (it nudges instead).
 */
export function setCardBack(url: string | null): void {
  defaultCardBack = url && url.trim() ? url : null;
}

/** A tap on a card with nothing on its back: a small rock, so the press is felt. */
const NUDGE_ANGLE = 0.06;
const NUDGE_TIME = 0.4;


/** The underline under today's title: the accent blue of Horizon's primary. */
const TODAY_COLOR = '#3d7bd9';

/** A mood's face colour. */
const MOOD_COLORS: Record<Mood, string> = { awful: '#e05252', low: '#f08a3c', okay: '#e8c547', good: '#8cc152', great: '#3aa859' };
/** How a mood's mouth curves: -1 a frown, 0 straight, 1 a broad smile. */
const MOOD_CURVE: Record<Mood, number> = { awful: -1, low: -0.5, okay: 0, good: 0.55, great: 1 };
/** The accent of an important card (without a tone of its own). */
const IMPORTANT_ACCENT = '#e8710a';
/** How see-through a card of low importance is drawn (opacity). */
const LOW_IMPORTANCE_OPACITY = 0.72;
/** The corner marks' size (a face, a star), layout units. */
const CARD_MARK = 34;
/** A compact card's padding, layout units: an entry's, and a day's around its entries. */
const BRIEF_PAD = 6;
const BRIEF_HOLDER_PAD = 4;
/** The most lines a compact card's title takes; the rest of it shows when the card is opened (17 Nov 2026). */
export const BRIEF_LINES = 2;
/** One line of a compact card's title, layout units (its caption size, at 115%). */
const BRIEF_LINE = font('caption') * 1.15;
/** A compact card's height, layout units: its padding, accent and BRIEF_LINES of title. */
const BRIEF_HEIGHT_UNITS = Math.ceil(BRIEF_PAD + 4 + 4 + BRIEF_LINES * BRIEF_LINE + BRIEF_PAD);
/**
 * A compact card (`compact`): its title only, on a strip as wide as an A4
 * sheet and as tall as two lines of its title (17 Nov 2026: it was a third of
 * A4, 99 mm, mostly empty). Metres at the reference distance.
 */
export const BRIEF_WIDTH = metres(A4_WIDTH);
/** The least a compact card is tall, metres at the reference distance (taller only to hold the cards put on it). */
export const BRIEF_HEIGHT = metres(BRIEF_HEIGHT_UNITS);
/** A compact card's corner marks, layout units. */
const BRIEF_MARK = 18;
/** How far an opened compact card comes forward of its surface, metres at the reference distance, and how much bigger it is drawn. */
const OPEN_LIFT = 0.12;
const OPEN_GROW = 1.5;
/** The minimise button on an opened card, metres (before the card grows): drawn, and its hit area. */
const MINIMISE_SIZE = 0.03;
const MINIMISE_HIT = 0.05;
/** A poke on a card shorter than this, ms, is a tap (it turns the card over, or opens a compact one). */
const CARD_POKE_MS = 500;
/**
 * A tap anywhere on a card's words or pictures turns it over (19 Nov 2026;
 * only its title did): a pinch or poke let go within CARD_TAP_MS, having
 * moved no further than tapSlop (where it touches the card) and scrolled
 * nothing, and not followed by another within CARD_TAP_WAIT_MS (a held pinch
 * on Quest flickers off for a moment). A drag still scrolls, once it has gone
 * further than that.
 */
export const CARD_TAP_MS = 300;
/** The least a tap may move where it touches the card, metres (near, by a poke or a pinch within reach). */
export const CARD_TAP_SLOP = 0.01;
/**
 * The angle a tap may move, as seen from where the ray starts, radians: the
 * ray shakes as the fingers close, and on a far wall 1 cm is a fifth of a
 * degree (20 Nov 2026: a card on the far wall never turned over).
 */
export const CARD_TAP_ANGLE = (2.5 * Math.PI) / 180;
export const CARD_TAP_WAIT_MS = 250;
/**
 * A touch begun within this long, ms, of the last one on the card ending is
 * the same poke bouncing (a fingertip resting on the card touches and lifts
 * again and again), not a new tap (20 Nov 2026: a poke from near flickered
 * the card over and back).
 */
export const CARD_TAP_REST_MS = 400;
/**
 * A card turns over (or nudges) at most once in this long, ms (0.7 s): taps sooner
 * are ignored, so a flurry of them never flips it back and forth (20 Nov 2026).
 */
export const CARD_TURN_REST_MS = 700;
let turnRest = CARD_TURN_REST_MS;
/** For tests: how long a card rests after turning before it turns again, ms (0: never). */
export function settleTurns(ms: number): void {
  turnRest = Math.max(0, ms);
}
/** Taps by two ways (a grab, a poke on the title, a tap on the page) this close together, ms, are one press. */
const CARD_TAP_SAME_PRESS_MS = 150;
/** The ways a tap reaches a card. */
type TapRoute = 'grab' | 'title' | 'page' | 'swipe';

/** How far a pinch or poke at `distance` metres (from where its ray starts) may move and still be a tap, not a drag, metres. */
export function tapSlop(distance: number | undefined): number {
  return Math.max(CARD_TAP_SLOP, (Number.isFinite(distance) ? distance! : 0) * Math.tan(CARD_TAP_ANGLE));
}

let minimiseTex: Texture | null | undefined;
/** The minimise button's picture: collapse arrows (drawn once; null outside a browser). */
function minimiseTexture(): Texture | null {
  if (minimiseTex !== undefined) return minimiseTex;
  if (typeof document === 'undefined') return (minimiseTex = null);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const g = canvas.getContext('2d');
  if (!g) return (minimiseTex = null);
  // Collapse (17 Nov 2026: it was a bar, read as "remove"): two arrows pointing in, as leaving full
  // screen, in quiet ink on a disc a shade darker than the paper, so it doesn't compete with the title.
  g.fillStyle = '#e8e2d4';
  g.beginPath();
  g.arc(64, 64, 60, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = '#c4bcaa';
  g.lineWidth = 4;
  g.stroke();
  g.strokeStyle = '#4a5563';
  g.lineWidth = 10;
  g.lineCap = 'round';
  g.lineJoin = 'round';
  const arrow = (fromX: number, fromY: number, toX: number, toY: number, headX: number, headY: number) => {
    g.beginPath();
    g.moveTo(fromX, fromY);
    g.lineTo(toX, toY);
    g.moveTo(toX, headY);
    g.lineTo(toX, toY);
    g.lineTo(headX, toY);
    g.stroke();
  };
  // From the top right in towards the middle, and from the bottom left.
  arrow(96, 32, 72, 56, 90, 38);
  arrow(32, 96, 56, 72, 38, 90);
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  return (minimiseTex = tex);
}

const markTextures = new Map<string, Texture>();

/** A small picture drawn once: a mood's face, or the star of an important card. Null outside a browser. */
function markTexture(kind: Mood | 'star'): Texture | null {
  if (typeof document === 'undefined') return null;
  const cached = markTextures.get(kind);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const g = canvas.getContext('2d');
  if (!g) return null;
  if (kind === 'star') {
    g.fillStyle = '#f2a93b';
    g.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 60 : 26;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      g.lineTo(64 + r * Math.cos(a), 66 + r * Math.sin(a));
    }
    g.closePath();
    g.fill();
  } else {
    g.fillStyle = MOOD_COLORS[kind];
    g.beginPath();
    g.arc(64, 64, 60, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#2b2b2b';
    for (const x of [44, 84]) {
      g.beginPath();
      g.arc(x, 50, 8, 0, Math.PI * 2);
      g.fill();
    }
    // The mouth: a curve whose middle sits lower for a smile, higher for a frown.
    const curve = MOOD_CURVE[kind];
    g.strokeStyle = '#2b2b2b';
    g.lineWidth = 9;
    g.lineCap = 'round';
    g.beginPath();
    g.moveTo(36, 84 - curve * 4);
    g.quadraticCurveTo(64, 84 + curve * 22, 92, 84 - curve * 4);
    g.stroke();
  }
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  markTextures.set(kind, texture);
  return texture;
}

/** A thing on a card's page that scrolls into and out of view whole: a child, or one line of a tall Text. */
interface ScrollItem {
  entity: Entity;
  span: ListItemSpan;
  /** The Text this is a line of, and which line. */
  text?: TextNode;
  line?: number;
}

/** How a card is drawn: in full; small by its title (`compact`); or small, holding a day of cards. */
type CardMode = 'full' | 'brief' | 'holder';

class CardNode implements SpatialNode {
  private props: SpatialComponentProps;
  private ctx!: SpatialMountContext;
  private _entity: Entity | undefined;
  private doc: UIKitDocument | undefined;
  private panel!: Panel;
  private accent!: Container;
  /** The underline under the title of a day that is today (a card holding a Slot, dated today on the headset). */
  private todayMark!: Container;
  /** When the day was last checked (the clock, seconds), and what it was ('Today', 'Yesterday', 'Tomorrow' or none). */
  private todayCheckedAt = -Infinity;
  private dayWord: string | null = null;
  /** Whether it held a Slot when last checked (it may only learn so once its children are laid out). */
  private heldSlot = false;
  private title!: Text;
  private detail!: Text;
  /** A journal entry's date and time, above the title. */
  private when!: Text;
  /** Room beside the title for the corner marks (a mood's face, an important card's star). */
  private marksBox!: Container;
  private readonly faceMark = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
  /** The picture on its back (the agent's backImage, or the app's default), a plain textured face like other pictures. */
  private readonly backPicture: Mesh<BufferGeometry, MeshBasicMaterial> = new Mesh(new PlaneGeometry(1, 1) as BufferGeometry, new MeshBasicMaterial({ toneMapped: false }));
  /** The back picture's URL (shown or loading), and the picture once it is in. */
  private backPictureUrl = '';
  private backPictureTexture: Texture | null = null;
  /** A nudge in progress (a tap on a card with nothing on its back): seconds since it began, or null. */
  private nudging: number | null = null;
  private readonly starMark = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
  /** The date line and title, with the corner marks' room beside them. */
  private top: Container | undefined;
  /** Room in the panel for the card's children, which sit over it on the front face. */
  private childSpace!: Container;
  private children: SpatialNode[] = [];
  /** Turns about the card's vertical axis to show the back. */
  private readonly flipper = new ThreeGroup();
  private backDoc: UIKitDocument | undefined;
  private backPanel!: Panel;
  private backText!: Text;
  private slab: Mesh | undefined;
  private slabHeight = 0;
  private readonly slabMaterial = new MeshStandardMaterial({ color: CARD_STOCK, roughness: 0.85 });
  /** Showing the back (local to the headset; the agent never hears about it). */
  private flipped = false;
  private untick: (() => void) | undefined;
  /** Its width, metres at A4 (before its page's scale): a card's, or wider to hold the cards put on it. */
  private width = NOTE_WIDTH;
  /** A compact card brought forward to show everything (local to the headset). */
  private open = false;
  /** How far it has come forward: 0 in its place, 1 fully open. */
  private openness = 0;
  /** A compact card's size in its place, which it keeps while open (so nothing around it moves). */
  private briefSize: Size = { width: BRIEF_WIDTH, height: BRIEF_HEIGHT };
  /** How it was last drawn. */
  private mode: CardMode | null = null;
  /** On an opened card: puts it back. */
  private readonly minimise = new Mesh(new CircleGeometry(MINIMISE_SIZE / 2, 32), new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
  private readonly minimiseHit = new Mesh(new PlaneGeometry(MINIMISE_HIT, MINIMISE_HIT), new MeshBasicMaterial({ visible: false }));

  get size(): Size {
    if (this.compact && !this.holds) return this.briefSize;
    const k = this.page().scale;
    return { width: this.width * k, height: this.height() * k };
  }

  /** Its page (`size`, `orientation`); a compact card is a strip of two lines, A4 wide, whatever its size. */
  private page(): CardPage {
    if (this.compact) return { width: A4_WIDTH, height: BRIEF_HEIGHT_UNITS, scale: 1 };
    // A card holding a Slot of cards: drawn at full size (its cards are drawn at their own).
    if (this.holds) return { width: A4_WIDTH, height: 0, scale: 1 };
    return cardPage(this.props.component['size'], this.props.component['orientation']);
  }

  /** How wide its children may be, metres at A4 (before its page's scale). */
  private innerWidth(): number {
    return metres(this.page().width - 2 * CARD_PADDING_X);
  }

  /** Drawn small, by its title (`compact`). */
  private get compact(): boolean {
    return this.props.component['compact'] === true;
  }

  /**
   * Whether the user can pick it up: only where it has somewhere to go, in a
   * Slot that holds cards (an entry in a day, a card in a tray), or when it
   * may be moved (moveScope). A card holding a Slot (a day) is a place for
   * cards, so a pinch on an entry lifts only that. Any other card (a recipe,
   * a note on its own) is part of its surface, which moves only by its grab bar
   * (20 Nov 2026: touching a recipe card and moving the hand carried it off).
   */
  private get liftable(): boolean {
    if (this.props.component['moveScope'] !== undefined) return true;
    return !this.holds && (this.ctx?.inside ?? []).includes('Slot');
  }

  /** Holds a Slot (a day of cards): a compact one stays small and holds them, and never opens. */
  private get holds(): boolean {
    return this.children.some((c) => c instanceof SlotNode);
  }

  /** How it is drawn now: in full, small by its title, or small holding cards. */
  private currentMode(): CardMode {
    if (!this.compact) return 'full';
    if (this.holds) return 'holder';
    return this.open ? 'full' : 'brief';
  }

  /** Opened (for tests and debugging). */
  get isOpen(): boolean {
    return this.open;
  }

  /** Bring a compact card forward, showing everything, or put it back. */
  setOpen(open: boolean): void {
    if (open && (!this.compact || this.holds)) return;
    this.open = open;
    this.flipped = false;
    this.applyMode();
  }

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this.ctx = ctx;
    const c = this.props.component;
    const tone = TONES[str(c['tone'], 'default')] ?? TONES['default']!;

    // Never squeezed (a page's height is fixed: only the room for its children under them gives).
    this.accent = new Container({ width: '100%', height: 8, borderRadius: 4, backgroundColor: tone.accent, flexShrink: 0 });
    this.title = new Text({ text: str(c['title']), fontSize: font('h5'), fontWeight: 'bold', color: tone.title, lineHeight: '120%', flexShrink: 0 });
    this.when = new Text({ text: '', fontSize: font('caption'), fontWeight: 'bold', color: '#5f6368', display: 'none', flexShrink: 0 });
    this.when.name = 'card-when';
    // The date line and the title, with room beside them for the corner marks.
    const words = new Container({ flexDirection: 'column', flexGrow: 1, flexShrink: 1, gap: 2 });
    this.todayMark = new Container({ width: '100%', height: 5, borderRadius: 3, backgroundColor: TODAY_COLOR, display: 'none', flexShrink: 0 });
    words.add(this.when, this.title, this.todayMark);
    this.marksBox = new Container({ width: CARD_MARK, height: CARD_MARK, flexShrink: 0, display: 'none' });
    const top = new Container({ flexDirection: 'row', alignItems: 'flex-start', gap: 8, width: '100%', flexShrink: 0 });
    top.add(words, this.marksBox);
    this.top = top;
    const detail = str(c['detail']);
    this.detail = new Text({ text: detail, fontSize: font('body'), color: tone.detail, display: detail ? 'flex' : 'none', flexShrink: 0 });
    this.childSpace = new Container({ width: '100%', height: 0, display: 'none', flexShrink: 1 });
    this.panel = new Panel({
      flexDirection: 'column',
      width: DESIGN_WIDTH,
      paddingX: CARD_PADDING_X,
      paddingTop: 16,
      paddingBottom: CARD_PADDING_BOTTOM,
      gap: 8,
      borderRadius: 18,
      backgroundColor: CARD_STOCK_CSS,
      opacity: tone.opacity,
    });
    this.panel.add(this.accent, top, this.detail, this.childSpace);
    this.doc = makeDocument(this.panel, NOTE_WIDTH);
    this.doc.position.z = CARD_THICKNESS / 2 + 0.0003;

    // The back: the card's back text, or plain card stock when it has none.
    // Never squeezed by the back's fixed height: their own height decides how tall the card is.
    this.backText = new Text({ text: '', fontSize: font('body'), color: '#2b2b2b', flexShrink: 0 });
    this.backPanel = new Panel({
      flexDirection: 'column',
      justifyContent: 'center',
      alignItems: 'center',
      width: DESIGN_WIDTH,
      paddingX: 22,
      paddingY: BACK_PADDING_Y,
      borderRadius: CARD_RADIUS,
      backgroundColor: CARD_STOCK_CSS,
    });
    this.backPanel.add(this.backText);
    this.backDoc = makeDocument(this.backPanel, NOTE_WIDTH);
    this.backDoc.rotation.y = Math.PI;
    this.backDoc.position.z = -CARD_THICKNESS / 2 - 0.0003;
    this.applyBack();

    this.flipper.add(this.doc, this.backDoc);
    // The corner marks lie on the front face (and turn over with it).
    for (const mark of [this.faceMark, this.starMark]) {
      mark.visible = false;
      mark.scale.setScalar(metres(CARD_MARK));
      this.flipper.add(mark);
    }
    // The back's picture, facing out of the back (turned with it); a pinch there is the card's.
    this.backPicture.visible = false;
    this.backPicture.rotation.y = Math.PI;
    (this.backPicture as unknown as { pointerEvents?: string }).pointerEvents = 'none';
    this.flipper.add(this.backPicture);
    this.applyJournal();
    // Draw the faces before other see-through things (uikit's text and panels write no depth, so
    // three.js orders them by distance, and a tilted card's lower children could fall behind its
    // face). Safe: the card's solid body, just behind each face, hides anything further away.
    // On the documents themselves: three.js takes the order from the nearest group above a mesh.
    this.doc.renderOrder = -1;
    this.backDoc.renderOrder = -1;
    const group = new ThreeGroup();
    group.add(this.flipper);
    const entity = ctx.createEntity(group, parent);
    this._entity = entity;
    entity.addComponent(RayInteractable);
    // Moved by hand between Slots that hold cards.
    entity.addComponent(FreesailToken, { type: 'Card' });
    registerToken(entity, {
      onDrop: (target) => {
        // Carried somewhere else, an opened card goes back to its place there, small.
        if (this.open) this.setOpen(false);
        const moved = dropInto(this.props, target);
        if (moved) playCue('snap', this._entity?.object3D);
        return moved;
      },
      canDrop: (target) => this.props.canMove(target),
      onRefused: () => playCue('refuse', this._entity?.object3D),
      // A quick pinch or grab brings a compact card forward, open (it never turns a card over).
      onTap: () => this.tap('grab'),
      facesUserWhenHeld: true,
      grabbable: () => this.liftable,
    });
    // A quick poke on its title (or a face) does what a quick pinch does (17 Nov 2026: only a pinch
    // did). Pokes on its words, pictures and controls never get here: they keep their own (a page
    // scrolls, a button presses).
    entity.addComponent(PokeInteractable);
    const pokes = new Map<number, number>();
    const face = group as unknown as { addEventListener(type: string, fn: (e: ListPointerEvent & { pointerType: string }) => void): void };
    // A card that is not picked up (see liftable) has no grab to tell its quick pinch by: a quick
    // pinch by ray on its title does it here too.
    const counts = (e: { pointerType: string }) => e.pointerType === 'touch' || !this.liftable;
    face.addEventListener('pointerdown', (e) => {
      // A bounce of the last poke (begun just after it ended) is no new one.
      if (counts(e) && !(e.pointerType === 'touch' && this.bounce())) pokes.set(e.pointerId, performance.now());
    });
    face.addEventListener('pointerup', (e) => {
      const began = pokes.get(e.pointerId);
      pokes.delete(e.pointerId);
      if (e.pointerType === 'touch') this.contactEndedAt = performance.now();
      const quick = e.pointerType === 'touch' ? CARD_POKE_MS : CARD_TAP_MS;
      if (counts(e) && began !== undefined && performance.now() - began < quick) this.tap('title');
    });
    face.addEventListener('pointercancel', (e) => pokes.delete(e.pointerId));
    // The minimise button, at the top right corner of an opened card's front; its press is its own
    // (it never picks the card up).
    (this.minimise.material as MeshBasicMaterial).map = minimiseTexture();
    this.minimise.visible = false;
    // Its hit area is in the scene only while the button shows: hidden, it would still catch rays
    // (pointers don't skip hidden things) and swallow the pinch that opens the card.
    this.minimiseHit.position.z = 0.0005;
    const button = this.minimiseHit as unknown as { addEventListener(type: string, fn: (e: { stopPropagation(): void }) => void): void };
    button.addEventListener('pointerdown', (e) => e.stopPropagation());
    button.addEventListener('pointerup', (e) => {
      e.stopPropagation();
      if (this.open && this.minimise.visible) {
        this.setOpen(false);
        playCue('snap', this._entity?.object3D);
      }
    });
    this.flipper.add(this.minimise);
    // A page that scrolls: a drag on it (between its children) scrolls rather than picking it up.
    this.scrollBacking.scale.set(1e-6, 1e-6, 1);
    const backing = ctx.createEntity(this.scrollBacking, entity);
    backing.addComponent(RayInteractable);
    backing.addComponent(PokeInteractable);
    this.hook(this.scrollBacking);
    for (const hint of this.scrollHints) {
      hint.visible = false;
      group.add(hint);
    }
    this.unscroll = registerScrollable({
      object: group,
      vertical: () => true,
      scrolls: () => this.onPage && this.scrollContent > this.scrollViewport + 1e-4,
      size: () => this.size,
      page: (direction) => this.pageScroll(direction),
      owns: (hit) => this.ownsHit(hit, group),
      // A swipe across it turns it over.
      turn: () => {
        if (this.compact && this.holds) return false;
        this.tap('swipe');
        return true;
      },
    });
    this.applyMode();
    this.untick = registerTicker(({ dt }) => this.tick(dt));
  }

  private todayClock = 0;
  /**
   * A day of cards (holding a Slot) dated yesterday, today or tomorrow on
   * the headset: that word above its title, and today's title underlined.
   * Worked out here, every few seconds, never stored, so a surface kept from
   * another day marks the right days (17 Nov 2026).
   */
  private markToday(dt: number): void {
    this.todayClock += dt;
    const holds = this.holds;
    if (holds !== this.heldSlot) {
      // Learned only now that it holds a Slot (or no longer does): its date line as such.
      this.heldSlot = holds;
      this.applyJournal();
    }
    if (this.todayClock - this.todayCheckedAt < 5) return;
    this.todayCheckedAt = this.todayClock;
    const word = holds ? relativeDay(this.props.component['date']) : null;
    if (word === this.dayWord) return;
    this.dayWord = word;
    this.todayMark.setProperties({ display: word === 'Today' ? 'flex' : 'none' });
    if (holds) this.when.setProperties({ text: word ?? '', color: word === 'Today' ? TODAY_COLOR : '#5f6368', display: word ? 'flex' : 'none' });
  }

  /** When it last turned over (or nudged), ms (performance.now). */
  private turnedAt = -Infinity;
  /** When a touch or pinch on it last ended, ms (performance.now): a touch begun soon after is a bounce (CARD_TAP_REST_MS). */
  private contactEndedAt = -Infinity;
  /** When it last took a tap, and by which way (a pinch or grab, a poke on its title, one on its page), ms. */
  private tapped: { at: number; by: TapRoute } = { at: -Infinity, by: 'grab' };

  /** Whether a touch begun now is the last one bouncing, not a new one. */
  private bounce(): boolean {
    return performance.now() - this.contactEndedAt < CARD_TAP_REST_MS;
  }

  /** A quick pinch or poke opens a compact card; a swipe across one turns it over. */
  private tap(by: TapRoute): void {
    if (this.compact && this.holds) return;
    // A swipe is its own gesture, never one press seen twice.
    if (by !== 'swipe') {
      // One press that reached it by two ways at once (a poke is also seen as a quick grab): taken once.
      if (by !== this.tapped.by && performance.now() - this.tapped.at < CARD_TAP_SAME_PRESS_MS) return;
      this.tapped = { at: performance.now(), by };
    }
    if (this.compact && !this.open) {
      this.setOpen(true);
      return;
    }
    // Only a swipe across it turns it over (21 Nov 2026: a pinch to scroll it up or down, taken
    // for a quick one, turned it over); a pinch or poke opens a compact one and no more.
    if (by === 'swipe') this.turnOver();
  }

  /** Whether it has something on its back: the agent's words or picture, or the app's default picture. */
  get hasBack(): boolean {
    return this.backWords() !== '' || this.backPictureFor() !== '';
  }

  /** The words on its back (the agent's `back`). */
  private backWords(): string {
    return str(this.props.component['back']).trim();
  }

  /** The picture on its back: the agent's `backImage`, else (nothing of the agent's there) the app's default, else none. */
  private backPictureFor(): string {
    const own = str(this.props.component['backImage']).trim();
    if (own) return own;
    return this.backWords() === '' && defaultCardBack ? defaultCardBack : '';
  }

  /**
   * Turn it over, when there is something on its back; with nothing there it
   * stays as it is and gives a little nudge instead, so the press is felt
   * (17 Nov 2026: it turned over to a blank back).
   */
  private turnOver(): void {
    // Just turned: it rests a moment first (CARD_TURN_REST_MS).
    const now = performance.now();
    if (now - this.turnedAt < turnRest) return;
    this.turnedAt = now;
    if (this.hasBack || this.flipped) this.flipped = !this.flipped;
    else this.nudging = 0;
  }

  /** Showing the back (for tests and debugging). */
  get showingBack(): boolean {
    return this.flipped;
  }

  /** The tallest its children may be now, metres (they flow into columns beside); null: as tall as they are. */
  private tallest: number | null = null;
  /**
   * On a page, what is on it scrolls under its text when it does not fit
   * (the card never grows; 16 Nov 2026): how far (metres at A4), where a
   * let-go scroll or a swipe settles, and a drag under way.
   */
  private scrollOffset = 0;
  private scrollTarget = 0;
  /** A pinch or poke on its page that may scroll it: from where (along the card, and the point), and whether it has moved past a tap yet (tapSlop). */
  private scrollDrag: { pointerId: number; from: number; offset: number; at: Vector3; slop: number; moving: boolean } | null = null;
  /** The scrolled things (each child, or a Column's children) and their spans, as last laid out. */
  private scrollItems: ScrollItem[] = [];
  private scrollContent = 0;
  private scrollViewport = 0;
  /** Where a drag on what is on it lands (behind the children, in front of the face). */
  private readonly scrollBacking = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ visible: false }));
  private readonly scrollHintMaterial = new MeshBasicMaterial({ color: LIST_HINT_COLOR, transparent: true, opacity: 0.6, depthWrite: false });
  private readonly scrollHints: [Mesh, Mesh] = [new Mesh(new PlaneGeometry(1, 1), this.scrollHintMaterial), new Mesh(new PlaneGeometry(1, 1), this.scrollHintMaterial)];
  /** Child objects already listening for drags. */
  private readonly hooked = new WeakSet<Object3D>();
  private unscroll: (() => void) | undefined;

  /** With more than one child: from all of them in one column down to the tallest (see flowColumns). */
  get lengthRange(): { usual: number; least: number } | null {
    // On a page it is its paper's size: what does not fit scrolls.
    if (this.children.length < 2 || this.onPage) return null;
    const sizes = this.children.map(sizeOf);
    const k = this.page().scale;
    return { usual: stack(sizes, 'column', CARD_CHILD_GAP).height * k, least: Math.max(...sizes.map((s) => s.height)) * k };
  }

  limitLength(longest: number | null): void {
    this.tallest = longest === null ? null : longest / this.page().scale;
  }

  /** Its children: as wide as the card's inside at most. */
  layoutChildren(children: readonly SpatialNode[]): void {
    this.children = [...children];
    const inner = this.innerWidth();
    for (const child of this.children) child.fitWidth?.(inner);
    this.applyMode();
    this.placeChildren();
  }

  /** Padding across, layout units, as drawn now. */
  private padX(mode = this.currentMode()): number {
    return mode === 'full' ? CARD_PADDING_X : mode === 'brief' ? BRIEF_PAD : BRIEF_HOLDER_PAD;
  }

  /** The corner marks' size, layout units, as drawn now. */
  private markSize(mode = this.currentMode()): number {
    return mode === 'full' ? CARD_MARK : BRIEF_MARK;
  }

  /** Draw it in full or small, by what it is now (only when that changes). */
  private applyMode(): void {
    if (!this.panel) return;
    const mode = this.currentMode();
    if (mode === this.mode) return;
    this.mode = mode;
    const full = mode === 'full';
    this.title.setProperties({ fontSize: font(full ? 'h5' : 'caption'), lineHeight: full ? '120%' : '115%' });
    this.panel.setProperties({
      paddingX: this.padX(mode),
      paddingTop: full ? 16 : 6,
      paddingBottom: full ? CARD_PADDING_BOTTOM : mode === 'brief' ? 6 : BRIEF_HOLDER_PAD,
      gap: full ? 8 : 4,
      borderRadius: full ? CARD_RADIUS : 10,
    });
    this.accent.setProperties({ height: full ? 8 : 4 });
    for (const mark of [this.faceMark, this.starMark]) mark.scale.setScalar(metres(this.markSize(mode)));
    this.update(this.props);
  }

  /** Whether its front faces the way it lies (past halfway through a turn, its back does). */
  private facesFront(): boolean {
    return Math.abs(this.flipper.rotation.y) < Math.PI / 2;
  }

  /**
   * Show or hide one of the things on its front: the one place that decides
   * (layout and scrolling only say whether it has room and is in view). It
   * shows only while the front faces the user, and anything held stays shown;
   * hidden, it takes no pointers. 28 Nov 2026: the turn hid a picture and the
   * scroll showed it again, over the back's picture; with two writers each
   * keeping its own rule, neither saw the other.
   */
  private showOnCard(entity: Entity, roomInView: boolean): void {
    setShown(entity.object3D as PointerObject | undefined, (roomInView && this.facesFront()) || isHeld(entity));
  }

  /**
   * The children, stacked under the text on the front face (hidden while it
   * shows its back). The card widens for children wider than its inside (a
   * Slot of task cards, on a day).
   */
  private placeChildren(): void {
    const mode = this.currentMode();
    // Small, by its title: its children (pictures) wait until it is opened.
    const shown = mode === 'brief' ? [] : this.children;
    const pad = metres(this.padX(mode));
    // In full: words flow round small pictures, and a picture alone is centred.
    const plan = mode === 'full' ? planFloats(shown, this.innerWidth()) : null;
    for (const child of shown) if (child instanceof ColumnNode) child.carryOn(!this.onPage);
    if (this.onPage && plan) {
      this.placeOnPage(plan, shown);
      return;
    }
    this.showScroll(false);
    const { laid, inner } = (() => {
      const blocks = plan ? plan.expand(flowColumns(plan.sizes, this.tallest, CARD_CHILD_GAP, 'start', plan.keeps)) : flowColumns(shown.map(sizeOf), this.tallest, CARD_CHILD_GAP, 'start', shown.map((c) => c.keepsWithNext === true));
      return { laid: blocks, inner: mode === 'brief' ? BRIEF_WIDTH - 2 * pad : Math.max(mode === 'full' ? this.innerWidth() : BRIEF_WIDTH - 2 * pad, blocks.width) };
    })();
    this.resize(inner + 2 * pad);
    const roomHeight = laid.height;
    const room = Math.round(units(roomHeight));
    if (this.childSpace.properties.peek().height !== room) this.childSpace.setProperties({ height: room, display: room > 0 ? 'flex' : 'none' });
    if (this.children.length === 0) return;
    const bottomPad = mode === 'full' ? CARD_PADDING_BOTTOM : BRIEF_HOLDER_PAD;
    const top = -this.height() / 2 + metres(bottomPad) + roomHeight;
    // Opened, they come forward and grow with the card's faces; and they are drawn at its page's scale.
    const grow = (1 + (OPEN_GROW - 1) * this.openness) * this.page().scale;
    const lift = OPEN_LIFT * this.openness;
    this.children.forEach((child) => {
      const entity = child.entity;
      if (!entity?.object3D) return;
      const i = shown.indexOf(child);
      if (i < 0) {
        this.showOnCard(entity, false);
        return;
      }
      setLayoutPosition(entity, (-inner / 2 + laid.width / 2 + laid.positions[i]!.x) * grow, (top - laid.height / 2 + laid.positions[i]!.y) * grow, CARD_THICKNESS / 2 + 0.002 + lift);
      entity.object3D.scale.setScalar(grow);
      this.showOnCard(entity, true);
    });
  }

  /** The room under its text on a page, metres at A4: what is on it shows there, and scrolls. */
  private pageRoom(): number {
    return Math.max(0.02, metres(this.page().height) - this.textHeight() - metres(8 + CARD_PADDING_BOTTOM));
  }

  /**
   * On a page: its paper's size, never more. What is on it lies in one column
   * under its text; what does not fit scrolls there, by a pinch or a poke and
   * drag on it (which never picks the card up) or a thumb swipe, showing only
   * whole things, as a List does.
   */
  private placeOnPage(plan: FloatPlan, shown: readonly SpatialNode[]): void {
    const inner = this.innerWidth();
    this.resize(inner + 2 * metres(CARD_PADDING_X));
    const viewport = this.pageRoom();
    // A List on it is no longer than the room (it scrolls by itself).
    for (const child of shown) if (!(child instanceof ColumnNode) && child.lengthRange) child.limitLength?.(viewport);
    const blocks = flowColumns(plan.sizes, null, onlyReading(shown) ? READING_GAP : CARD_CHILD_GAP, 'start', plan.keeps);
    const laid = plan.expand(blocks);
    const content = laid.height;
    const room = Math.round(units(viewport));
    if (this.childSpace.properties.peek().height !== room) this.childSpace.setProperties({ height: room, display: 'flex' });
    // What scrolls, whole: each child, or a Column's children (a Column is often all of it).
    const items: ScrollItem[] = [];
    // On a page that scrolls, every paragraph scrolls by its lines, each a whole thing (see
    // TextNode.scrollByLines); on one that fits, a paragraph stays whole.
    const scrolls = content > viewport + 1e-4;
    const push = (node: SpatialNode, entity: Entity, span: ListItemSpan) => {
      if (!(node instanceof TextNode)) return void items.push({ entity, span });
      node.scrollByLines(scrolls);
      const lines = node.lineSpans();
      if (!lines) return void items.push({ entity, span });
      lines.forEach((line, i) => items.push({ entity, span: { start: span.start + line.start, length: line.length }, text: node, line: i }));
    };
    shown.forEach((child, i) => {
      const entity = child.entity;
      const at = laid.positions[i];
      if (!entity || !at) return;
      const size = sizeOf(child);
      const start = content / 2 - (at.y + size.height / 2);
      if (child instanceof ColumnNode || child instanceof FluidGridNode) {
        for (const leaf of child.laidChildren()) {
          const e = leaf.node.entity;
          if (!e) continue;
          push(leaf.node, e, { start: start + size.height / 2 - (leaf.y + leaf.height / 2), length: leaf.height });
        }
        return;
      }
      push(child, entity, { start, length: size.height });
    });
    this.scrollItems = items;
    const scrolled = new Set(items.map((item) => item.entity));
    this.scrollContent = content;
    this.scrollViewport = viewport;
    if (!this.scrollDrag) {
      this.scrollTarget = clampScroll(this.scrollTarget, content, viewport);
      this.scrollOffset = settleScroll(this.scrollOffset, this.scrollTarget, this.lastDt);
    }
    this.scrollOffset = clampScroll(this.scrollOffset, content, viewport);
    const offset = this.scrollOffset;

    const top = -this.height() / 2 + metres(CARD_PADDING_BOTTOM) + viewport;
    const scale = this.page().scale;
    const lift = OPEN_LIFT * this.openness;
    const grow = (1 + (OPEN_GROW - 1) * this.openness) * scale;
    this.children.forEach((child) => {
      const entity = child.entity;
      if (!entity?.object3D) return;
      const i = shown.indexOf(child);
      if (i < 0) {
        this.showOnCard(entity, false);
        return;
      }
      // Moved up by how far it has scrolled.
      setLayoutPosition(entity, (-inner / 2 + laid.width / 2 + laid.positions[i]!.x) * grow, (top - content / 2 + laid.positions[i]!.y + offset) * grow, CARD_THICKNESS / 2 + 0.002 + lift);
      entity.object3D.scale.setScalar(grow);
      // A List scrolls by itself (the page doesn't take its drags too).
      if (!(child instanceof ListNode)) this.hook(entity.object3D);
      // What scrolls is shown or hidden below, by what is in view (a Column by its children).
      if (!scrolled.has(entity)) this.showOnCard(entity, true);
    });
    // Only whole things show (one taller than the room shows while its top is in it), a row as one:
    // a picture and the words beside it show together or not at all (21 Nov 2026: the words of a
    // row showed without the picture beside them, as if the card were drawn wrong).
    const rows = new Map<number, number>();
    const rowOf = (span: ListItemSpan) => Math.round(span.start * 1000);
    for (const { span } of items) rows.set(rowOf(span), Math.max(rows.get(rowOf(span)) ?? 0, span.length));
    const entityShown = new Map<Entity, boolean>();
    const linesShown = new Map<TextNode, boolean[]>();
    for (const { entity, span: own, text, line } of items) {
      const span = { start: own.start, length: rows.get(rowOf(own)) ?? own.length };
      const inView = span.length > viewport ? span.start >= offset - 0.002 && span.start < offset + viewport : span.start >= offset - 0.002 && span.start + span.length <= offset + viewport + 0.002;
      entityShown.set(entity, (entityShown.get(entity) ?? false) || inView);
      if (text && line !== undefined) {
        const shownLines = linesShown.get(text) ?? [];
        shownLines[line] = inView;
        linesShown.set(text, shownLines);
      }
    }
    for (const [entity, inView] of entityShown) this.showOnCard(entity, inView);
    for (const [text, shownLines] of linesShown) text.showLines(shownLines);
    this.showScroll(content > viewport + 1e-4, top, viewport, inner, scrollHints(offset, content, viewport));
  }

  /** Time since the last frame, seconds (for settling a scroll). */
  private lastDt = 0;

  /** The drag area and the hints that there is more, on a page that scrolls; hidden otherwise. */
  private showScroll(scrolls: boolean, top = 0, viewport = 0, inner = 0, hints = { before: false, after: false }): void {
    const front = this.facesFront();
    this.scrollBacking.scale.set(scrolls ? inner : 1e-6, scrolls ? viewport : 1e-6, 1);
    this.scrollBacking.position.set(0, top - viewport / 2, CARD_THICKNESS / 2 + 0.001);
    const [before, after] = this.scrollHints;
    for (const [hint, more, y] of [[before, hints.before, top + 0.004], [after, hints.after, top - viewport - 0.004]] as const) {
      hint.visible = scrolls && more && front;
      hint.scale.set(LIST_HINT_LENGTH, LIST_HINT_THICKNESS, 1);
      hint.position.set(0, y, CARD_THICKNESS / 2 + 0.0015);
    }
    if (!scrolls) {
      this.scrollOffset = 0;
      this.scrollTarget = 0;
      for (const { entity, text } of this.scrollItems) {
        this.showOnCard(entity, true);
        text?.scrollByLines(false);
      }
      this.scrollItems = [];
    }
  }

  /**
   * Listen on a child for drags that scroll the page. A pinch or poke on
   * words or a picture only ever scrolls (when there is more): it never lifts
   * or turns the card, which is lifted by its title (16 Nov 2026: pinching a
   * picture picked the card up). Things that take pointers themselves (a
   * button, a slider) keep theirs.
   */
  private hook(obj: Object3D): void {
    if (this.hooked.has(obj)) return;
    this.hooked.add(obj);
    const target = obj as unknown as { addEventListener(type: string, fn: (e: ListPointerEvent) => void): void };
    target.addEventListener('pointerdown', (e) => {
      if (!this.onPage || takesPointers(e.object, obj)) return;
      this.tapStart(e);
      if (this.scrollContent > this.scrollViewport + 1e-4) this.scrollStart(e);
      else e.stopPropagation();
    });
    target.addEventListener('pointermove', (e) => {
      this.tapMove(e);
      this.scrollMove(e);
    });
    target.addEventListener('pointerup', (e) => {
      this.scrollEnd(e);
      this.tapEnd(e);
    });
    target.addEventListener('pointercancel', (e) => {
      this.scrollEnd(e);
      this.taps.delete(e.pointerId);
    });
  }

  /** Pinches and pokes on its words or pictures under way: when each began, where, and whether it has moved or scrolled. */
  private readonly taps = new Map<number, { at: number; point: Vector3; slop: number; scroll: number; moved: boolean; bounce: boolean }>();
  /** A tap waiting to act (CARD_TAP_WAIT_MS, in case the pinch only flickered). */
  private tapTimer: ReturnType<typeof setTimeout> | null = null;

  private tapStart(e: ListPointerEvent): void {
    const poke = e.pointerType === 'touch';
    // Another pinch begun so soon: the last one only flickered, so it was no tap. (A poke bouncing
    // is the other way round: the first touch was the tap, and the bounce is ignored.)
    if (this.tapTimer && !poke) {
      clearTimeout(this.tapTimer);
      this.tapTimer = null;
    }
    this.taps.set(e.pointerId, { at: performance.now(), point: e.point.clone(), slop: tapSlop(e.distance), scroll: this.scrollOffset, moved: false, bounce: poke && this.bounce() });
  }

  private tapMove(e: ListPointerEvent): void {
    const tap = this.taps.get(e.pointerId);
    if (tap && !tap.moved && e.point.distanceTo(tap.point) > tap.slop) tap.moved = true;
  }

  private tapEnd(e: ListPointerEvent): void {
    const tap = this.taps.get(e.pointerId);
    this.taps.delete(e.pointerId);
    if (e.pointerType === 'touch') this.contactEndedAt = performance.now();
    if (!tap || tap.bounce || tap.moved || performance.now() - tap.at > CARD_TAP_MS) return;
    // A poke turns it at once (the wait is for a pinch's flicker; a bounce is ignored instead).
    if (e.pointerType === 'touch') {
      if (Math.abs(this.scrollOffset - tap.scroll) <= 1e-4) this.tap('page');
      return;
    }
    if (Math.abs(this.scrollOffset - tap.scroll) > 1e-4) return;
    this.tapTimer = setTimeout(() => {
      this.tapTimer = null;
      this.tap('page');
    }, CARD_TAP_WAIT_MS);
  }

  /**
   * Whether `hit` is on the card and not a control on it (a button, its
   * minimise button): what a thumb swipe may page or turn. Its title, its
   * faces and its back are the card's.
   */
  private ownsHit(hit: Object3D, group: Object3D): boolean {
    if (hit === this.scrollBacking) return true;
    // The child it is in (one of the card's own), and whether anything from it down takes pointers itself.
    let child: Object3D | null = hit;
    while (child && child.parent !== group) child = child.parent;
    if (!child) return false;
    // Its faces (front and back, its title, the paper between things): a swipe there is for the card,
    // all but its minimise button (21 Nov 2026: a card on its back, or swiped on its title, never turned).
    if (child === this.flipper) {
      for (let o: Object3D | null = hit; o && o !== child; o = o.parent) if (o === this.minimise) return false;
      return true;
    }
    return !takesPointers(hit, child) && !this.isControl(child);
  }

  /** Whether one of its children's objects is a control (something a hand presses), not words or pictures. */
  private isControl(obj: Object3D): boolean {
    const node = this.children.find((c) => c.entity?.object3D === obj);
    return !!node && !(node instanceof TextNode || node instanceof ImageNode || node instanceof ColumnNode || node instanceof FluidGridNode);
  }

  /** Where `point` (world) is up the card, metres at A4. */
  private alongCard(point: Vector3): number {
    const obj = this._entity?.object3D;
    if (!obj) return 0;
    return obj.worldToLocal(point.clone()).y / this.page().scale;
  }

  private scrollStart(e: ListPointerEvent): void {
    e.stopPropagation(); // a scroll, not picking the card up
    if (this.scrollDrag) return;
    e.object.setPointerCapture?.(e.pointerId);
    this.scrollDrag = { pointerId: e.pointerId, from: this.alongCard(e.point), offset: this.scrollOffset, at: e.point.clone(), slop: tapSlop(e.distance), moving: false };
  }

  private scrollMove(e: ListPointerEvent): void {
    if (!this.scrollDrag || e.pointerId !== this.scrollDrag.pointerId) return;
    e.stopPropagation();
    // Not until it has moved further than a tap may (the ray shakes as a pinch closes); then from there, without a jump.
    if (!this.scrollDrag.moving) {
      if (e.point.distanceTo(this.scrollDrag.at) <= this.scrollDrag.slop) return;
      this.scrollDrag.moving = true;
      this.scrollDrag.from = this.alongCard(e.point);
      this.scrollDrag.offset = this.scrollOffset;
    }
    // What is on it follows the hand: drag up to see what comes next.
    this.scrollOffset = clampScroll(this.scrollDrag.offset + this.alongCard(e.point) - this.scrollDrag.from, this.scrollContent, this.scrollViewport);
    this.scrollTarget = this.scrollOffset;
  }

  private scrollEnd(e: ListPointerEvent): void {
    if (!this.scrollDrag || e.pointerId !== this.scrollDrag.pointerId) return;
    e.stopPropagation();
    if (e.object.hasPointerCapture?.(e.pointerId)) e.object.releasePointerCapture?.(e.pointerId);
    this.scrollDrag = null;
    this.scrollTarget = snapScroll(this.scrollOffset, this.scrollItems.map((i) => i.span).sort((a, b) => a.start - b.start), this.scrollContent, this.scrollViewport);
  }

  /** A page on or back (a thumb swipe); whether it moved. A drag the swipe's thumb started by pressing the pinch gives way. */
  pageScroll(direction: 1 | -1): boolean {
    if (this.scrollDrag) {
      this.scrollOffset = this.scrollDrag.offset;
      this.scrollDrag = null;
    }
    const to = pageScroll(this.scrollTarget, this.scrollItems.map((i) => i.span).sort((a, b) => a.start - b.start), this.scrollContent, this.scrollViewport, direction);
    if (Math.abs(to - this.scrollTarget) < 1e-4) return false;
    this.scrollTarget = to;
    return true;
  }

  /** Its text (date, title, detail) with the padding above it, metres at A4 (an estimate until the panel's first layout). */
  private textHeight(): number {
    const top = this.top?.size.peek()?.[1];
    if (top === undefined) return NOTE_HEIGHT_ESTIMATE - metres(CARD_PADDING_BOTTOM);
    const detail = this.detail.properties.peek().display === 'none' ? 0 : (this.detail.size.peek()?.[1] ?? 0) + 8;
    return metres(16 + 8 + 8 + top + detail);
  }

  /** Drawn as a page, its paper's size: in full, not compact, and not a card holding a Slot of cards (which widens to hold them). */
  private get onPage(): boolean {
    return this.mode === 'full' && !this.compact && !this.holds;
  }

  /** Its width, metres: both faces, and the slab between them. */
  private resize(width: number): void {
    if (Math.abs(width - this.width) < 0.001) return;
    this.width = width;
    this.panel.setProperties({ width: Math.round(units(width)) });
    this.backPanel.setProperties({ width: Math.round(units(width)) });
    this.doc?.setTargetDimensions(width, width * 4);
    this.backDoc?.setTargetDimensions(width, width * 4);
    this.slabHeight = 0; // rebuilt at the new width
  }

  /** Its whole title, as the agent gave it. */
  private fullTitle = '';
  /** Compact, how many of its title's words it shows (followed by "…"); null: all of them. */
  private titleKept: number | null = null;

  /** Its title as drawn now: compact, cut to BRIEF_LINES lines; otherwise whole. */
  private shownTitle(): string {
    if (this.currentMode() !== 'brief' || this.titleKept === null) return this.fullTitle;
    return `${this.fullTitle.split(/\s+/).slice(0, this.titleKept).join(' ')}…`;
  }

  /**
   * Compact, a title longer than BRIEF_LINES lines loses a word at a time
   * (as laid out, one each frame) until it fits; opened, it shows whole.
   */
  private fitTitle(): void {
    const brief = this.currentMode() === 'brief';
    const shown = this.shownTitle();
    if (this.title.properties.peek().text !== shown) {
      this.title.setProperties({ text: shown });
      return; // laid out again before it is measured
    }
    if (!brief) return;
    const height = this.title.size.peek()?.[1];
    if (height === undefined || height <= BRIEF_LINES * BRIEF_LINE + 1) return;
    const words = this.fullTitle.split(/\s+/).length;
    const kept = (this.titleKept ?? words) - 1;
    if (kept < 1) return;
    this.titleKept = kept;
    this.title.setProperties({ text: this.shownTitle() });
  }

  /** Turn over smoothly; keep the card's body and back the size of the front. */
  private tick(dt: number): void {
    this.lastDt = dt;
    this.applyMode();
    this.fitTitle();
    this.markToday(dt);
    // Coming forward when opened, going back when minimised.
    const want = this.open ? 1 : 0;
    this.openness = Math.abs(want - this.openness) < 0.01 ? want : this.openness + (want - this.openness) * Math.min(1, dt * 8);
    const scale = this.page().scale;
    const grow = (1 + (OPEN_GROW - 1) * this.openness) * scale;
    this.flipper.position.z = OPEN_LIFT * this.openness;
    this.flipper.scale.setScalar(grow);
    this.placeMarks();
    const target = this.flipped ? Math.PI : 0;
    const y = this.flipper.rotation.y;
    if (Math.abs(target - y) > 1e-3) this.flipper.rotation.y = y + (target - y) * Math.min(1, dt * 10);
    // A nudge: a small rock about its upright that settles, NUDGE_TIME long.
    if (this.nudging !== null) {
      this.nudging += dt;
      const p = Math.min(1, this.nudging / NUDGE_TIME);
      this.flipper.rotation.z = Math.sin(p * Math.PI * 3) * NUDGE_ANGLE * (1 - p);
      if (p >= 1) {
        this.nudging = null;
        this.flipper.rotation.z = 0;
      }
    }
    this.placeChildren();
    const h = this.height();
    if (!this.slab || Math.abs(h - this.slabHeight) > 0.001) this.buildSlab(h);
    if (this.mode === 'brief' && this.openness === 0) this.briefSize = { width: this.width, height: h };
    // The minimise button: on the front of an opened card, at its top right corner, only once it is
    // fully open (not while it comes forward or goes back).
    const showMinimise = this.open && this.openness === 1 && Math.abs(this.flipper.rotation.y) < 1e-3;
    this.minimise.visible = showMinimise;
    if (showMinimise && this.minimiseHit.parent !== this.minimise) this.minimise.add(this.minimiseHit);
    else if (!showMinimise && this.minimiseHit.parent) this.minimiseHit.removeFromParent();
    this.minimise.position.set(this.width / 2 - MINIMISE_SIZE * 0.2, h / 2 - MINIMISE_SIZE * 0.2, CARD_THICKNESS / 2 + 0.0016);
    // Its face's size, so carried things stop against it rather than pass through.
    const entity = this._entity;
    if (entity && (Math.abs((entity.getValue(FreesailToken, 'width') ?? 0) - this.width * scale) > 1e-3 || Math.abs((entity.getValue(FreesailToken, 'height') ?? 0) - h * scale) > 1e-3)) {
      entity.setValue(FreesailToken, 'width', this.width * scale);
      entity.setValue(FreesailToken, 'height', h * scale);
    }
    // At least its page's height; both faces as tall as the taller one: a long back makes the card grow, never overflow.
    const backContent = str(this.props.component['back']) ? this.backText.size.peek()?.[1] : undefined;
    const picture = this.backPictureSize();
    const pictureUnits = picture ? Math.ceil(units(picture.height)) + (backContent !== undefined ? BACK_PICTURE_GAP : 0) : 0;
    const backUnits = backContent !== undefined || picture ? Math.ceil((backContent ?? 0) + pictureUnits + 2 * BACK_PADDING_Y) : 0;
    // On a page: its paper's height, never more (what does not fit scrolls).
    const page = this.page();
    const least = this.onPage ? page.height : Math.max(backUnits, this.mode === 'full' ? 0 : page.height);
    if (this.panel.properties.peek().minHeight !== least) this.panel.setProperties({ minHeight: least, maxHeight: this.onPage ? page.height : undefined });
    const frontUnits = this.panel.size.peek()?.[1];
    if (frontUnits && this.backPanel.properties.peek().height !== frontUnits) this.backPanel.setProperties({ height: frontUnits });
  }

  /** The card's body: a thin rounded slab between the two faces. */
  private buildSlab(height: number): void {
    this.slab?.geometry.dispose();
    this.slab?.removeFromParent();
    const geometry = new ExtrudeGeometry(roundedRect(this.width, height, metres(CARD_RADIUS)), { depth: CARD_THICKNESS, bevelEnabled: false, curveSegments: 6 });
    geometry.translate(0, 0, -CARD_THICKNESS / 2);
    this.slab = new Mesh(geometry, this.slabMaterial);
    this.slabHeight = height;
    this.flipper.add(this.slab);
  }

  private applyBack(): void {
    const back = str(this.props.component['back']);
    this.backText.setProperties({ text: back, display: back ? 'flex' : 'none' });
    this.loadBackPicture();
    this.layBackPicture();
    // Its back emptied while it showed: turned to the front again.
    if (!this.hasBack && this.flipped) this.flipped = false;
  }

  /** Load the back's picture when it changed (outside a browser, in tests, it stays unloaded). */
  private loadBackPicture(): void {
    const url = this.backPictureFor();
    if (url === this.backPictureUrl) return;
    this.backPictureUrl = url;
    this.setBackPicture(null);
    if (!url || !canLoadImages) return;
    pictureLoader.load(url, (texture) => {
      if (this.backPictureUrl !== url) {
        texture.dispose();
        return;
      }
      this.setBackPicture(texture);
    });
  }

  /** Take the back's picture (the loader's, or a test's). */
  setBackPicture(texture: Texture | null): void {
    if (this.backPictureTexture && this.backPictureTexture !== texture) this.backPictureTexture.dispose();
    this.backPictureTexture = texture;
    if (texture) {
      texture.colorSpace = SRGBColorSpace;
      texture.anisotropy = 4;
      texture.needsUpdate = true;
    }
    const material = this.backPicture.material as MeshBasicMaterial;
    material.map = texture;
    material.needsUpdate = true;
    this.layBackPicture();
  }

  /** The back picture's size, metres: within its share of the card's width and height, as the picture is shaped. */
  private backPictureSize(): { width: number; height: number } | null {
    const picture = this.backPictureTexture?.image as { width?: number; height?: number } | undefined;
    if (!this.backPictureTexture || !picture?.width || !picture.height) return null;
    const aspect = picture.width / picture.height;
    const words = this.backWords() !== '';
    const tallest = this.height() * (words ? BACK_PICTURE_HEIGHT / 1.6 : BACK_PICTURE_HEIGHT);
    let width = this.width * BACK_PICTURE_WIDTH;
    let height = width / aspect;
    if (height > tallest) { height = tallest; width = height * aspect; }
    return { width, height };
  }

  /** Make room for the picture above the back's words (or none), and draw it at its size. */
  private layBackPicture(): void {
    const size = this.backPictureSize();
    const words = this.backWords() !== '';
    // With words, the picture stands at the top and the words follow under it; alone, it is centred.
    const top = size && words ? BACK_PADDING_Y + Math.ceil(units(size.height)) + BACK_PICTURE_GAP : BACK_PADDING_Y;
    if (this.backPanel && this.backPanel.properties.peek().paddingTop !== top) {
      this.backPanel.setProperties({ paddingTop: top, justifyContent: size && words ? 'flex-start' : 'center' });
    }
    if (size) {
      const key = `${size.width.toFixed(4)}x${size.height.toFixed(4)}`;
      if (this.backPicture.userData['drawn'] !== key) {
        this.backPicture.userData['drawn'] = key;
        this.backPicture.geometry.dispose();
        this.backPicture.geometry = pictureFace(size.width, size.height, metres(12));
      }
    }
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    const c = props.component;
    const tone = TONES[str(c['tone'], 'default')] ?? TONES['default']!;
    const detail = str(c['detail']);
    if (str(c['title']) !== this.fullTitle) this.titleKept = null;
    this.fullTitle = str(c['title']);
    this.title.setProperties({ text: this.shownTitle(), color: tone.title });
    this.detail.setProperties({ text: detail, color: tone.detail, display: detail ? 'flex' : 'none' });
    this.accent.setProperties({ backgroundColor: tone.accent });
    this.panel.setProperties({ opacity: tone.opacity });
    this.applyBack();
    this.applyJournal();
  }

  /**
   * A journal entry's facts: its date and time above the title; its mood as
   * a face and, when important, a star, in the top corner; drawn quieter when
   * of low importance, with a warm accent when high (unless a tone is given).
   */
  private applyJournal(): void {
    const c = this.props.component;
    const line = whenLine(c['date'], c['time']);
    const brief = this.mode === 'brief';
    // A day of cards (it holds a Slot) says its day by its title; its date only marks today (see markToday).
    if (this.holds) {
      this.dayWord = null;
      this.todayCheckedAt = -Infinity;
      this.when.setProperties({ display: 'none' });
    } else {
      this.when.setProperties({ text: line, color: '#5f6368', display: line && !brief ? 'flex' : 'none' });
    }
    if (brief) this.detail.setProperties({ display: 'none' });
    const mood = isMood(c['mood']) ? c['mood'] : null;
    const importance = importanceOf(c['importance']);
    const face = mood ? markTexture(mood) : null;
    const star = importance === 'high' ? markTexture('star') : null;
    (this.faceMark.material as MeshBasicMaterial).map = face;
    (this.starMark.material as MeshBasicMaterial).map = star;
    for (const mark of [this.faceMark, this.starMark]) (mark.material as MeshBasicMaterial).needsUpdate = true;
    this.faceMark.userData['shown'] = mood !== null;
    this.starMark.userData['shown'] = importance === 'high';
    const marks = (mood ? 1 : 0) + (importance === 'high' ? 1 : 0);
    const size = this.markSize(this.mode ?? 'full');
    const room = this.open ? units(MINIMISE_SIZE * 0.6) : 0;
    this.marksBox.setProperties({ display: marks || room ? 'flex' : 'none', width: marks * size + Math.max(0, marks - 1) * 4 + room, height: size });
    const toned = c['tone'] !== undefined && c['tone'] !== 'default';
    const tone = TONES[str(c['tone'], 'default')] ?? TONES['default']!;
    if (!toned && importance === 'high') this.accent.setProperties({ backgroundColor: IMPORTANT_ACCENT });
    this.panel.setProperties({ opacity: importance === 'low' ? Math.min(tone.opacity, LOW_IMPORTANCE_OPACITY) : tone.opacity });
  }

  /** The corner marks over the room left for them: top right of the front, beside the title. */
  private placeMarks(): void {
    const mode = this.currentMode();
    const mark = this.markSize(mode);
    // Opened, clear of the minimise button in the corner.
    const x = this.width / 2 - metres(this.padX(mode)) - metres(mark) / 2 - (this.open ? MINIMISE_SIZE * 0.6 : 0);
    const y = this.height() / 2 - metres(mode === 'full' ? 16 + 8 + 8 : 6 + 4 + 4) - metres(mark) / 2;
    const z = CARD_THICKNESS / 2 + 0.0012;
    const face = this.faceMark.userData['shown'] === true;
    const star = this.starMark.userData['shown'] === true;
    this.faceMark.visible = face && (this.faceMark.material as MeshBasicMaterial).map !== null;
    this.starMark.visible = star && (this.starMark.material as MeshBasicMaterial).map !== null;
    this.faceMark.position.set(x, y, z);
    this.starMark.position.set(face ? x - metres(mark + 4) : x, y, z);
    // The back's picture: at the top of the back with words under it, or in its middle alone (not on a
    // compact card shown small: its strip is only its title).
    this.layBackPicture();
    const picture = this.backPictureSize();
    this.backPicture.visible = picture !== null && mode !== 'brief';
    if (picture) {
      const y = this.backWords() !== '' ? this.height() / 2 - metres(BACK_PADDING_Y) - picture.height / 2 : 0;
      this.backPicture.position.set(0, y, -z);
    }
  }

  /** Laid-out height, metres (an estimate until the panel's first layout). */
  private height(): number {
    // On a page: its paper's height, exactly.
    if (this.onPage) return metres(this.page().height);
    const size = this.panel?.size.peek();
    const drawn = size ? metres(size[1]) : NOTE_HEIGHT_ESTIMATE + metres(Number(this.childSpace?.properties.peek().height ?? 0));
    if (this.compact && this.mode !== 'full') return Math.max(drawn, BRIEF_HEIGHT);
    return drawn;
  }

  dispose(): void {
    if (this.tapTimer) clearTimeout(this.tapTimer);
    this.backPictureTexture?.dispose();
    this.backPictureTexture = null;
    for (const mark of [this.faceMark, this.starMark, this.backPicture, this.minimise, this.minimiseHit]) {
      mark.geometry.dispose();
      (mark.material as MeshBasicMaterial).dispose();
    }
    if (this._entity) unregisterToken(this._entity);
    this.untick?.();
    this.unscroll?.();
    this.scrollBacking.geometry.dispose();
    (this.scrollBacking.material as MeshBasicMaterial).dispose();
    this.scrollHints[0].geometry.dispose();
    this.scrollHints[1].geometry.dispose();
    this.scrollHintMaterial.dispose();
    this.doc?.dispose();
    this.backDoc?.dispose();
    this.slab?.geometry.dispose();
    this.slabMaterial.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

export const Card: SpatialComponent = (props) => new CardNode(props);
Card.gestures = { near: ['grab'], far: ['distance-grab'] };
Card.movable = true;

// ---------------------------------------------------------------------------
// Slot — a container things are put in: a tray, a bucket, a bottle (or nothing drawn)
// ---------------------------------------------------------------------------

function slotVariant(props: SpatialComponentProps): SlotVariant {
  // 'pot' was the bucket's name until 22 Nov 2026: surfaces saved with it still draw one.
  const v = str(props.component['variant'], 'tray') === 'pot' ? 'bucket' : str(props.component['variant'], 'tray');
  return (SLOT_VARIANTS as readonly string[]).includes(v) ? (v as SlotVariant) : 'tray';
}

/** A slot's or socket's colour; 'transparent' (the default) draws nothing. */
function placeColor(props: SpatialComponentProps): string | null {
  const c = str(props.component['color'], 'transparent');
  return c === 'transparent' ? null : PIECE_COLORS[c] ?? PIECE_COLORS['white']!;
}

/** Which particular things it takes (`holds`): ids, id families, or a list's items. */
function holdsOf(props: SpatialComponentProps): string[] | undefined {
  const h = props.component['holds'];
  return Array.isArray(h) ? h.map(String) : undefined;
}

/** Room around a tray's contents, and the smallest a slot is, metres. */
const TRAY_PADDING = 0.015;
/** Space between a slot and its label, metres. */
const SLOT_LABEL_GAP = 0.01;
const SLOT_MIN: Size = { width: 0.24, height: 0.16 };
/**
 * The smallest a slot on a card is (a day of cards): one card's width and
 * about one card's height, so a card of slots (a week of days) stays narrow
 * enough to take in, and an empty one stays a place to drop a card.
 */
const SLOT_IN_CARD_MIN: Size = { width: 0.082, height: 0.035 };
/**
 * A bucket's and a bottle's size at the usual size step (`m`), metres: a bucket
 * holds a handful, a bottle stands a hand tall. Their mouths are the
 * engine's openings (SLOT_OPENINGS), so what is drawn is what fits: a bucket's
 * rim is 1.15 of its body, a bottle's neck takes a marble with room to spare.
 */
const BUCKET = { radius: SLOT_OPENINGS.bucket / 2 / 1.15, height: 0.08 };
const BOTTLE = { radius: 0.032, neck: SLOT_OPENINGS.bottle / 2, height: 0.13 };

/** A bucket or a bottle at a size (`scale` of the usual), turned on a lathe, its mouth facing out of the surface (+Z). */
function vesselGeometry(variant: 'bucket' | 'bottle', scale = 1): BufferGeometry {
  const p = (x: number, y: number) => new Vector2(x * scale, y * scale);
  const profile = variant === 'bucket'
    ? [p(0, 0), p(BUCKET.radius * 0.8, 0), p(BUCKET.radius, BUCKET.height * 0.2), p(BUCKET.radius * 1.05, BUCKET.height * 0.85), p(BUCKET.radius * 1.15, BUCKET.height), p(BUCKET.radius * 1.05, BUCKET.height)]
    : [p(0, 0), p(BOTTLE.radius, 0), p(BOTTLE.radius, BOTTLE.height * 0.6), p(BOTTLE.neck * 1.25, BOTTLE.height * 0.78), p(BOTTLE.neck, BOTTLE.height * 0.85), p(BOTTLE.neck, BOTTLE.height), p(BOTTLE.neck * 1.2, BOTTLE.height)];
  return new LatheGeometry(profile, 40).rotateX(Math.PI / 2);
}

/**
 * A container things are put in, and moved between (Meta's snap zones):
 * cards and pieces are only ever moved into Slots and Sockets. Its variant
 * is the kind of container, and decides what it can physically hold (a tray:
 * cards and any piece; a bucket: any piece; a bottle: what passes its neck);
 * `holds` narrows that to particular things. Transparent (the default), it
 * draws nothing and what it holds floats; while something it would take is
 * carried, its outline shows. Its children are what it holds.
 */
class SlotNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private children: SpatialNode[] = [];
  private vessel: Mesh | undefined;
  private tray: Mesh | undefined;
  /** Drawn with the catalog's model of this kind of slot, when it has one (built shape until it loads). */
  private look: ModelLook | undefined;
  private readonly material = new MeshStandardMaterial({ roughness: 0.6, side: 2 });
  /** Its label, on a name plate under it. */
  private plaque: Plaque | undefined;
  private plaqueKey = '';
  /** Inside a Card (a day): cards stack in one column. */
  private inCard = false;
  private _size: Size = SLOT_MIN;
  private untick: (() => void) | undefined;

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  /** Its room in a layout: the slot and, below it, its label (counted on both sides, as layouts centre on the slot). */
  /**
   * Solid as a bucket or a bottle; a tray (the default: a place cards and pieces
   * are put) isn't, so a surface of trays of cards (a week) is still sized for
   * its distance, not kept at its real size far off on a wall.
   */
  get solid(): boolean {
    return slotVariant(this.props) !== 'tray';
  }

  get size(): Size {
    if (!this.plaque) return this._size;
    const below = PLAQUE_HEIGHT + SLOT_LABEL_GAP;
    return { width: Math.max(this._size.width, this.plaque.width), height: this._size.height + 2 * below };
  }

  /** Its label on a name plate under it, in its colour (or a socket's rim's, when it has none), made again when the words or colour change. */
  private applyPlaque(): void {
    const text = captioned(this.props) ? str(this.props.component['label']).trim() : '';
    const color = placeColor(this.props) ?? SOCKET_RIM;
    const key = text ? `${text}|${color}` : '';
    if (key === this.plaqueKey) return;
    this.plaqueKey = key;
    this.plaque?.dispose();
    this.plaque = undefined;
    if (!text || !this._entity?.object3D) return;
    this.plaque = new Plaque(text, color);
    this._entity.object3D.add(this.plaque.group);
  }

  private capacity(): number {
    const n = Math.floor(Number(this.props.component['capacity']));
    return Number.isFinite(n) && n >= 1 ? n : Infinity;
  }

  takes(thing: MovingThing): boolean {
    return slotCanHold(slotVariant(this.props), thing.type, str(thing.props['variant']), { slot: this.props.component['size'], piece: thing.props['size'] })
      && matchesHolds(holdsOf(this.props), { componentId: thing.componentId, ...(thing.path ? { path: thing.path } : {}) });
  }

  room(): number {
    return this.capacity() - this.children.length;
  }

  nestedIn(parentType: string | null): void {
    const inCard = parentType === 'Card';
    if (inCard === this.inCard) return;
    this.inCard = inCard;
    this.layout();
  }

  /** What is drawn now (variant, colour, size), to redraw when the agent changes any of them. */
  private drawn = '';

  /** Its size step as a share of the usual size. */
  private scale(): number {
    return sizeScale(this.props.component['size']);
  }

  /** Draw the container as it is now: a tray, a bucket or a bottle in its colour and size, or nothing (transparent). */
  private draw(): void {
    const entity = this._entity;
    if (!entity) return;
    const variant = slotVariant(this.props);
    const color = placeColor(this.props);
    this.drawn = `${variant}|${color ?? ''}|${this.scale()}`;
    for (const mesh of [this.tray, this.vessel]) {
      if (!mesh) continue;
      entity.object3D!.remove(mesh);
      mesh.geometry.dispose();
    }
    this.tray = undefined;
    this.vessel = undefined;
    if (this.look) {
      entity.object3D!.remove(this.look.object);
      this.look.dispose();
      this.look = undefined;
    }
    if (color) {
      this.material.color.set(color);
      if (variant === 'tray') {
        this.tray = new Mesh(new PlaneGeometry(1, 1), this.material);
        this.tray.position.z = -0.004;
        entity.object3D!.add(this.tray);
      } else {
        this.vessel = new Mesh(vesselGeometry(variant, this.scale()), this.material);
        entity.object3D!.add(this.vessel);
      }
      const part = `slot.${variant}` as const;
      if (hasModel(part)) {
        this.look = new ModelLook(part, () => {
          if (this.tray) this.tray.visible = false;
          if (this.vessel) this.vessel.visible = false;
        });
        entity.object3D!.add(this.look.object);
      }
    }
    // What it can be dropped on with: a tray takes cards and pieces, a bucket or a bottle pieces.
    if (entity.hasComponent(FreesailSlot)) entity.setValue(FreesailSlot, 'accepts', variant === 'tray' ? 'Card,Piece' : 'Piece');
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    const variant = slotVariant(this.props);
    const entity = ctx.createEntity(new ThreeGroup(), parent);
    this._entity = entity;
    this.draw();
    makeDropZone(entity, ctx, variant === 'tray' ? ['Card', 'Piece'] : ['Piece']);
    this.layout();
    this.untick = registerTicker(() => this.layout());
  }

  layoutChildren(children: readonly SpatialNode[]): void {
    this.children = [...children];
    this.layout();
  }

  /** Where its children sit: inside the bucket or bottle, or laid out on the tray (or in the air). */
  private layout(): void {
    const entity = this._entity;
    if (!entity) return;
    const variant = slotVariant(this.props);
    let size: Size;
    if (this.vessel || (variant !== 'tray' && placeColor(this.props))) {
      // Inside the vessel: a bucket's pieces sit side by side on its floor; a bottle's stack up its body.
      const r = (variant === 'bucket' ? BUCKET.radius : BOTTLE.radius) * this.scale();
      this.children.forEach((child, i) => {
        if (!child.entity) return;
        const s = sizeOf(child);
        if (variant === 'bottle') setLayoutPosition(child.entity, 0, 0, s.height / 2 + i * s.height);
        else setLayoutPosition(child.entity, ((i % 3) - 1) * r * 0.55, (Math.floor(i / 3) % 2 ? 1 : -1) * r * 0.25 * Math.min(1, Math.floor(i / 3)), s.height / 2 + 0.006);
      });
      size = { width: r * 2.4, height: r * 2.4 };
      this.look?.fitTo({ x: r * 2.3, y: r * 2.3, z: (variant === 'bucket' ? BUCKET.height : BOTTLE.height) * this.scale() });
    } else {
      const sizes = this.children.map(sizeOf);
      // Cards are far wider than any piece: they go in a gallery (or a column on a day), pieces in a row.
      // Cards (by what they are: a compact one is no wider than some pieces) go in a gallery, or a column on a day.
      const cards = this.children.some((c) => c instanceof CardNode) || sizes.some((z) => z.width > PIECE_SIZE * 2);
      const laid = !cards ? wrapRow(sizes, ROW_MAX_WIDTH, GAP)
        : this.inCard ? stack(sizes, 'column', CARD_CHILD_GAP)
        : grid(sizes, galleryColumns(sizes.length, Math.max(0.05, ...sizes.map((z) => z.width)), GAP), GAP);
      const pad = this.tray ? TRAY_PADDING : 0;
      const least = this.inCard ? SLOT_IN_CARD_MIN : SLOT_MIN;
      size = { width: Math.max(least.width, laid.width + 2 * pad), height: Math.max(least.height, laid.height + 2 * pad) };
      this.children.forEach((child, i) => {
        if (child.entity) setLayoutPosition(child.entity, laid.positions[i]!.x, laid.positions[i]!.y, 0.005);
      });
      if (this.tray) this.tray.scale.set(size.width, size.height, 1);
      this.look?.fitTo({ x: size.width, y: size.height, z: 0 });
    }
    this._size = size;
    this.applyPlaque();
    this.plaque?.group.position.set(0, -size.height / 2 - SLOT_LABEL_GAP, 0);
    sizeDropZone(entity, size, !!this.vessel);
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    // Another kind, colour or size (bottles made buckets): drawn again; else only the colour changes.
    if (`${slotVariant(props)}|${placeColor(props) ?? ''}|${this.scale()}` !== this.drawn) this.draw();
    else {
      const color = placeColor(props);
      if (color) this.material.color.set(color);
    }
    this.layout();
  }

  dispose(): void {
    this.untick?.();
    this.plaque?.dispose();
    this.look?.dispose();
    this.vessel?.geometry.dispose();
    this.tray?.geometry.dispose();
    this.material.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

// ---------------------------------------------------------------------------
// Socket — a place shaped to fit one piece
// ---------------------------------------------------------------------------

/**
 * A place shaped for one piece variant, holding exactly one: the right piece
 * snaps in, a wrong one won't go in. Coloured, it is a hole with a rim in
 * that colour; transparent (the default), nothing is drawn, so it holds a
 * piece still in the air (to show it to the user); its outline shows while a
 * piece that fits is carried. `holds` narrows which piece (the blue marble).
 */
class SocketNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private socket: SocketView | undefined;
  private children: SpatialNode[] = [];

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  private variant(): PieceVariant {
    return pieceVariant(this.props.component['variant']);
  }

  /** Its size step as a share of the usual size. */
  private scale(): number {
    return sizeScale(this.props.component['size']);
  }

  /** Its room in a layout: the opening and, below it, its label (counted on both sides, as layouts centre on the opening). */
  get size(): Size {
    const opening = socketSize(this.variant(), 1, this.scale());
    const label = this.socket?.labelRoom;
    if (!label) return opening;
    return { width: Math.max(opening.width, label.width), height: Math.max(opening.height, 2 * label.below) };
  }

  takes(thing: MovingThing): boolean {
    return thing.type === 'Piece' && socketCanHold(this.variant(), this.props.component['size'], thing.props['variant'], thing.props['size'])
      && matchesHolds(holdsOf(this.props), { componentId: thing.componentId, ...(thing.path ? { path: thing.path } : {}) });
  }

  room(): number {
    return 1 - this.children.length;
  }

  private ctx: SpatialMountContext | undefined;
  /** What is drawn now (variant, colour, size), to redraw when the agent changes any of them. */
  private drawn = '';

  /** Draw the opening as it is now (a hole with a rim in its colour), or nothing when transparent. */
  private draw(): void {
    if (!this.ctx || !this._entity) return;
    const color = placeColor(this.props);
    this.drawn = `${this.variant()}|${color ?? ''}|${this.scale()}`;
    this.socket?.dispose();
    this.socket = color ? new SocketView(this.ctx, this._entity, this.props, this.variant(), 1, color, this.scale()) : undefined;
    sizeDropZone(this._entity, socketSize(this.variant(), 1, this.scale()), true);
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this.ctx = ctx;
    this._entity = ctx.createEntity(new ThreeGroup(), parent);
    makeDropZone(this._entity, ctx, ['Piece']);
    this.draw();
  }

  layoutChildren(children: readonly SpatialNode[]): void {
    this.children = [...children];
    for (const child of this.children) if (child.entity) setLayoutPosition(child.entity, 0, 0, 0.01);
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    if (`${this.variant()}|${placeColor(props) ?? ''}|${this.scale()}` !== this.drawn) this.draw();
    else this.socket?.update(props);
  }

  dispose(): void {
    this.socket?.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

// ---------------------------------------------------------------------------
// Piece — a solid thing you pick up, put in a Slot or fit into a Socket
// ---------------------------------------------------------------------------

/** The largest piece, metres at the reference distance: a ball fits comfortably in the hand. */
const PIECE_SIZE = PIECE_SIZES.ball;
/** Room around a piece in its socket, metres. */
const SOCKET_CLEARANCE = 0.022;

/** Piece colours: what each means is the agent's choice. Tuned to read on Horizon's light panels and on passthrough. */
const PIECE_COLORS: Record<string, string> = {
  amber: '#f2a93b',
  blue: '#3d7bd9',
  green: '#3fa35a',
  red: '#d9483b',
  purple: '#8a5cd1',
  teal: '#2aa8a0',
  grey: '#9aa0a6',
  white: '#f1ede4',
};

function pieceVariant(value: unknown): PieceVariant {
  return isPieceVariant(value) ? value : 'ball';
}

/** A piece's body, sized by its variant and size step. Its face (+Z) looks at the user; a peg points into its hole, a capsule lies across. */
function pieceGeometry(variant: PieceVariant, step?: unknown): BufferGeometry {
  const size = pieceSize(variant, step);
  const r = size / 2;
  switch (variant) {
    case 'block': return new BoxGeometry(size * 0.86, size * 0.86, size * 0.86);
    case 'coin': return new CylinderGeometry(r, r, size * 0.18, 40).rotateX(Math.PI / 2);
    case 'peg': return new CylinderGeometry(r * 0.45, r * 0.45, size, 24).rotateX(Math.PI / 2);
    case 'capsule': return new CapsuleGeometry(size * 0.2, size * 0.6, 8, 20).rotateZ(Math.PI / 2);
    default: return new SphereGeometry(r, 32, 16);
  }
}

/** Space between a piece and its label, metres. */
const LABEL_GAP = 0.008;

/** The pieces that can carry a picture: a block (on each face) and a coin (on both faces). */
const PICTURED = new Set<PieceVariant>(['block', 'coin']);
/** Pictures on pieces load with CORS, as UIKit's do. */
const pictureLoader = new TextureLoader().setCrossOrigin('anonymous');

/** A picture's middle square, so it fills a square face without being squashed. */
export function cropToSquare(texture: Texture): Texture {
  const picture = texture.image as { width?: number; height?: number } | undefined;
  const aspect = picture?.width && picture.height ? picture.width / picture.height : 1;
  if (aspect >= 1) {
    texture.repeat.set(1 / aspect, 1);
    texture.offset.set((1 - 1 / aspect) / 2, 0);
  } else {
    texture.repeat.set(1, aspect);
    texture.offset.set(0, (1 - aspect) / 2);
  }
  return texture;
}

/** How much a piece lights itself (0..1): enough to keep its colour true without looking flat. */
const PIECE_GLOW = 0.35;

/** A gentle bob for floating pieces, so they read as in the air, not stuck to a panel. */
const BOB_HEIGHT = 0.006;
const BOB_SPEED = 1.6;

class PieceNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  /** Bobs while floating; the token system moves the entity itself. */
  private readonly body = new ThreeGroup();
  private mesh: Mesh | undefined;
  /** Drawn with the catalog's model of this variant, when it has one (built shape until it loads). */
  private look: ModelLook | undefined;
  private readonly material = new MeshStandardMaterial({ roughness: 0.45, metalness: 0.05 });
  /** An invisible hit area, for a piece smaller than one. */
  private hit: Mesh | undefined;
  /** Its label, on a name plate hanging under it while it floats. */
  private plaque: Plaque | undefined;
  private plaqueText = '';
  private untick: (() => void) | undefined;
  private clock = Math.random() * 10;
  /** In a socket: put away (no label, no bobbing). Known from its parent's type. */
  private inSocket = false;
  private variant: PieceVariant;
  /** Its size step, as drawn. */
  private step: unknown;
  /** Its picture (a block or a coin with `image`): the URL asked for, the texture once in, and how it is drawn. */
  private pictureUrl = '';
  private picture: Texture | undefined;
  private pictureMaterial: MeshStandardMaterial | undefined;

  constructor(props: SpatialComponentProps) {
    this.props = props;
    this.variant = pieceVariant(props.component['variant']);
    this.step = props.component['size'];
  }

  /** Its size, metres (its largest extent). */
  private extent(): number {
    return pieceSize(this.variant, this.step);
  }

  /**
   * Its room in a layout: the piece and, while it floats, its label below it
   * (counted on both sides, as layouts centre a node on its origin, the piece).
   * Docked in a socket it is just the piece.
   */
  get size(): { width: number; height: number } {
    const labelled = this.plaque !== undefined && !this.inSocket;
    const label = labelled ? { width: this.plaque!.width, height: PLAQUE_HEIGHT } : { width: 0, height: 0 };
    const below = labelled ? label.height + LABEL_GAP : 0;
    const size = this.extent();
    return { width: Math.max(size, label.width), height: size + 2 * below };
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    const c = this.props.component;
    this.mesh = new Mesh(pieceGeometry(this.variant, this.step), this.material);
    this.body.add(this.mesh);
    this.fitHitArea();
    this.useModel();
    this.applyColor();
    this.applyPicture();
    const group = new ThreeGroup();
    group.add(this.body);
    const entity = ctx.createEntity(group, parent);
    this._entity = entity;
    entity.addComponent(RayInteractable);
    entity.addComponent(FreesailToken, { type: 'Piece', kind: this.variant, size: this.extent() });
    // The label: a name plate under the piece while it is loose.
    this.applyPlaque();
    registerToken(entity, {
      onDrop: (target) => {
        const moved = dropInto(this.props, target);
        if (moved) playCue('snap', this._entity?.object3D);
        return moved;
      },
      canDrop: (target) => this.props.canMove(target),
      onGrab: () => playCue('pick', this._entity?.object3D),
      onRefused: () => playCue('refuse', this._entity?.object3D),
      turnsWithHand: true,
      twoHands: true,
    });
    this.untick = registerTicker(({ dt }) => this.tick(dt));
  }

  /** An invisible hit area around a piece smaller than one (a marble, a small ball). */
  private fitHitArea(): void {
    if (this.hit) {
      this.body.remove(this.hit);
      this.hit.geometry.dispose();
      this.hit = undefined;
    }
    const size = this.extent();
    if (size >= HIT_AREA) return;
    this.hit = hitBall(size);
    this.body.add(this.hit);
  }

  /** The catalog's model of its variant, if it has one: it replaces the built shape once loaded. */
  private useModel(): void {
    this.look?.dispose();
    this.look = undefined;
    if (this.mesh) this.mesh.visible = true;
    const part = `piece.${this.variant}` as const;
    // A picture is drawn on the built shape.
    if (!hasModel(part) || this.wantsPicture()) return;
    const look = new ModelLook(part, () => { if (this.mesh && this.look === look) this.mesh.visible = false; });
    const size = this.extent();
    look.fitTo({ x: size, y: size, z: size });
    this.body.add(look.object);
    this.look = look;
  }

  /** The picture it should carry: its `image`, on a block or a coin. Empty for none. */
  private wantsPicture(): string {
    return PICTURED.has(this.variant) ? str(this.props.component['image']) : '';
  }

  /** Load its picture when it is asked for or changes; drop it when it goes. */
  private applyPicture(): void {
    const url = this.wantsPicture();
    if (url === this.pictureUrl) {
      this.wearPicture();
      return;
    }
    this.pictureUrl = url;
    this.picture?.dispose();
    this.picture = undefined;
    this.wearPicture();
    // Pictures load through the DOM; outside a browser (tests) they are left unloaded.
    if (!url || !canLoadImages) return;
    pictureLoader.load(url, (texture) => {
      if (this.pictureUrl !== url || !this.mesh) {
        texture.dispose();
        return;
      }
      this.showPicture(texture);
    });
  }

  /** The picture is in: on each face of a block, on both faces of a coin, its middle square. */
  showPicture(texture: Texture): void {
    texture.colorSpace = SRGBColorSpace;
    this.picture = cropToSquare(texture);
    this.wearPicture();
  }

  /** Draw with the picture when it is in (the piece's colour on a coin's rim), else in its colour. */
  private wearPicture(): void {
    if (!this.mesh) return;
    if (!this.picture || !this.wantsPicture()) {
      this.mesh.material = this.material;
      return;
    }
    if (!this.pictureMaterial) {
      // A little light of its own, from the picture itself, so it reads in a dim room without a tint.
      this.pictureMaterial = new MeshStandardMaterial({ roughness: 0.6, metalness: 0, color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.25 });
    }
    this.pictureMaterial.map = this.picture;
    this.pictureMaterial.emissiveMap = this.picture;
    this.pictureMaterial.needsUpdate = true;
    // A coin's groups: its rim, then its two faces.
    this.mesh.material = this.variant === 'coin' ? [this.material, this.pictureMaterial, this.pictureMaterial] : this.pictureMaterial;
  }

  /** Its colour, with a little glow of its own so it stays bright in a dim room or on passthrough. */
  private applyColor(): void {
    const color = PIECE_COLORS[str(this.props.component['color'], 'amber')] ?? PIECE_COLORS['amber']!;
    this.look?.tint(color);
    this.material.color.set(color);
    this.material.emissive.set(color);
    this.material.emissiveIntensity = PIECE_GLOW;
  }

  /** Bob while floating; the label shows only then (in a socket the piece has been put away). */
  private tick(dt: number): void {
    this.clock += dt;
    const entity = this._entity;
    if (!entity) return;
    const loose = !this.inSocket;
    this.body.position.y = loose && !isHeld(entity) ? Math.sin(this.clock * BOB_SPEED) * BOB_HEIGHT : 0;
    if (this.plaque) {
      this.plaque.group.visible = loose;
      this.plaque.group.position.set(0, -this.extent() / 2 - LABEL_GAP, 0);
    }
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    const variant = pieceVariant(props.component['variant']);
    const step = props.component['size'];
    if ((variant !== this.variant || sizeScale(step) !== sizeScale(this.step)) && this.mesh) {
      this.variant = variant;
      this.step = step;
      this.mesh.geometry.dispose();
      this.mesh.geometry = pieceGeometry(variant, step);
      this._entity?.setValue(FreesailToken, 'kind', variant);
      this._entity?.setValue(FreesailToken, 'size', this.extent());
      this.fitHitArea();
      this.useModel();
    }
    this.applyColor();
    this.applyPicture();
    this.applyPlaque();
  }

  /** Its name plate, made again when the words change (none without a label). */
  private applyPlaque(): void {
    const text = captioned(this.props) ? str(this.props.component['label']).trim() : '';
    if (text === this.plaqueText) return;
    this.plaqueText = text;
    this.plaque?.dispose();
    this.plaque = undefined;
    if (!text || !this._entity?.object3D) return;
    this.plaque = new Plaque(text, SOCKET_RIM);
    this._entity.object3D.add(this.plaque.group);
  }

  /** Put away in a drawn Slot or Socket (no label, still); in a transparent one it floats, labelled. */
  nestedIn(parentType: string | null, parentProps?: Record<string, unknown>): void {
    this.inSocket = (parentType === 'Slot' || parentType === 'Socket') && str(parentProps?.['color'], 'transparent') !== 'transparent';
  }

  dispose(): void {
    if (this._entity) unregisterToken(this._entity);
    this.untick?.();
    this.plaque?.dispose();
    this.look?.dispose();
    this.mesh?.geometry.dispose();
    this.hit?.geometry.dispose();
    this.material.dispose();
    this.picture?.dispose();
    this.pictureMaterial?.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

export const Piece: SpatialComponent = (props) => new PieceNode(props);
Piece.movable = true;
Piece.solid = true;
Piece.gestures = { near: ['grab'], far: ['distance-grab'] };

/** Pieces per row in a socket box. */
const SOCKET_COLUMNS = 4;

/** A socket's opening, metres: one hole, or a box with room for `capacity` pieces, at a size (`scale` of the usual). */
function socketSize(accepts: string, capacity: number, scale = 1): { width: number; height: number } {
  const cell = ((isPieceVariant(accepts) ? PIECE_SIZES[accepts] : PIECE_SIZE) + SOCKET_CLEARANCE) * scale;
  const columns = Math.min(capacity, SOCKET_COLUMNS);
  const rows = Math.ceil(capacity / SOCKET_COLUMNS);
  return { width: columns * cell, height: rows * cell };
}

/** Socket colours: a dark well inside a light rim, so the opening reads as a hole. */
const SOCKET_RIM = '#e7e2d8';
const SOCKET_WELL = '#5b544c';

/**
 * A socket for pieces: a dark well with a light rim, round for round pieces
 * and square for blocks (a box when it holds several), its label on a name
 * plate fixed under its rim.
 */
class SocketView {
  readonly entity: Entity;
  private readonly meshes: Mesh[] = [];
  /** Its label, on a name plate fixed under its rim. */
  private plaque: Plaque | undefined;
  private plaqueText = '';
  private readonly group: ThreeGroup;
  private readonly rimColor: string;
  /** How far below its centre its rim reaches, and how wide it is, metres. */
  private readonly rimBelow: number;
  private readonly rimWidth: number;

  constructor(ctx: SpatialMountContext, parent: Entity, props: SpatialComponentProps, accepts: string, capacity: number, rimColor = SOCKET_RIM, scale = 1) {
    const group = new ThreeGroup();
    this.group = group;
    this.rimColor = rimColor;
    this.entity = ctx.createEntity(group, parent);
    const { width, height } = socketSize(accepts, capacity, scale);
    const rim = new MeshStandardMaterial({ color: rimColor, roughness: 0.8 });
    const well = new MeshStandardMaterial({ color: SOCKET_WELL, roughness: 1 });
    const round = capacity === 1 && accepts !== 'block';
    const t = 0.012;
    if (round) {
      const r = width / 2;
      this.add(group, new CircleGeometry(r, 40), well, -0.004);
      this.add(group, new RingGeometry(r, r + t, 40), rim, 0);
    } else {
      this.add(group, new PlaneGeometry(width, height), well, -0.004);
      for (const [w, h, x, y] of [[width + 2 * t, t, 0, height / 2 + t / 2], [width + 2 * t, t, 0, -height / 2 - t / 2], [t, height, -width / 2 - t / 2, 0], [t, height, width / 2 + t / 2, 0]] as const) {
        const bar = this.add(group, new BoxGeometry(w, h, 0.01), rim, 0);
        bar.position.set(x, y, 0);
      }
    }
    this.rimBelow = height / 2 + t;
    this.rimWidth = width + 2 * t;
    this.placeLabel(props);
  }

  /** The label's room under the opening: how wide its plate is, and how far below the centre it reaches. Null without a label. */
  get labelRoom(): { width: number; below: number } | null {
    if (!this.plaque) return null;
    return { width: this.plaque.width, below: this.rimBelow + PLAQUE_HEIGHT };
  }

  /** Its label on a name plate in the rim's colour, hanging from the rim (made again when the words change). */
  private placeLabel(props: SpatialComponentProps): void {
    const text = captioned(props) ? str(props.component['label']).trim() : '';
    if (text === this.plaqueText) return;
    this.plaqueText = text;
    this.plaque?.dispose();
    this.plaque = undefined;
    if (!text) return;
    this.plaque = new Plaque(text, this.rimColor);
    this.plaque.group.position.set(0, -this.rimBelow + 0.001, 0);
    this.group.add(this.plaque.group);
  }

  private add(group: ThreeGroup, geometry: BufferGeometry, material: MeshStandardMaterial, z: number): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.position.z = z;
    group.add(mesh);
    this.meshes.push(mesh);
    return mesh;
  }

  update(props: SpatialComponentProps): void {
    this.placeLabel(props);
  }

  dispose(): void {
    this.plaque?.dispose();
    for (const m of this.meshes) {
      m.geometry.dispose();
      (m.material as MeshStandardMaterial).dispose();
    }
    this.entity.destroy();
  }
}

export const Slot: SpatialComponent = (props) => new SlotNode(props);
Slot.accepts = ['Card', 'Piece'];
Slot.solid = true; // as a bucket or a bottle; see SlotNode.solid for a tray
Slot.gestures = 'display-only';
export const Socket: SpatialComponent = (props) => new SocketNode(props);
Socket.accepts = ['Piece'];
Socket.solid = true;
Socket.gestures = 'display-only';

// ---------------------------------------------------------------------------
// Column, Row, FluidGrid — containers that lay out their children
// ---------------------------------------------------------------------------

/** Gap between children, metres. */
const GAP = LAYOUT_GAP;
/**
 * Gap between words and pictures on a card, metres: a reading gap, as
 * between paragraphs (16 Nov 2026: the hand gap, 3 cm, between each line of a
 * recipe). Things a hand presses keep GAP between them.
 */
const READING_GAP = 0.008;

/** Words and pictures only (nothing a hand presses): they sit a reading gap apart. */
const onlyReading = (nodes: readonly SpatialNode[]): boolean => nodes.every((n) => n instanceof TextNode || n instanceof ImageNode || (n instanceof ColumnNode && n.readingOnly));

/**
 * A container: its children mount under its entity, and it keeps them laid
 * out as their sizes settle (text and pictures know their size only after
 * their first layout). It only lays things out: things are moved by hand
 * between Slots, never into a layout.
 */
abstract class ContainerNode implements SpatialNode {
  protected props: SpatialComponentProps;
  private _entity: Entity | undefined;
  protected children: SpatialNode[] = [];
  /** The widest it may be, when it is inside a card (metres). */
  protected widest: number | undefined;
  private _size: Size = { width: 0, height: 0 };
  private untick: (() => void) | undefined;

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  get size(): Size {
    return this._size;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this._entity = ctx.createEntity(new ThreeGroup(), parent);
    this.untick = registerTicker(() => this.layout());
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
  }

  layoutChildren(children: readonly SpatialNode[]): void {
    this.children = [...children];
    this.fitChildren();
    this.layout();
  }

  fitWidth(width: number): void {
    this.widest = width;
    this.fitChildren();
  }

  protected fitChildren(): void {
    if (this.widest === undefined) return;
    const each = this.childWidth(this.widest);
    for (const child of this.children) child.fitWidth?.(each);
  }

  /** Its children where it last laid them (centre y and height, metres), to scroll whole on a card. */
  laidChildren(): Array<{ node: SpatialNode; y: number; height: number }> {
    return this.children.map((node) => ({ node, y: node.entity?.object3D?.position.y ?? 0, height: sizeOf(node).height }));
  }

  /** How wide each child may be, inside a container `width` wide. */
  protected childWidth(width: number): number {
    return width;
  }

  protected abstract arrange(sizes: Size[]): Laid;

  protected layout(): void {
    const laid = this.arrange(this.children.map(sizeOf));
    this.children.forEach((child, i) => {
      if (child.entity) setLayoutPosition(child.entity, laid.positions[i]!.x, laid.positions[i]!.y, 0);
    });
    this._size = { width: laid.width, height: laid.height };
  }

  dispose(): void {
    this.untick?.();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

const alignOf = (value: unknown, otherwise: Align = 'center') => (isAlign(value) ? value : otherwise);

/**
 * Children laid out in a card's column, with words flowing round small
 * pictures (see @freesail/xr's float.ts): each picture followed by words is
 * one block with them, the picture at its top on its side; a picture alone
 * is centred across the column. `sizes` and `keeps` are the blocks', to lay
 * out; `expand` turns the blocks' places into each child's.
 */
interface FloatPlan {
  sizes: Size[];
  keeps: boolean[];
  /** Each block's children (indices). */
  blocks: number[][];
  expand(laid: Laid): Laid;
}

function floatKind(node: SpatialNode): FloatKind {
  if (node instanceof ImageNode && node.floatable) return 'picture';
  if (node instanceof TextNode && node.hasWords) return 'text';
  return 'other';
}

function planFloats(children: readonly SpatialNode[], column: number): FloatPlan {
  const pairs = floatPairs(children.map(floatKind));
  const byPicture = new Map(pairs.map((p) => [p.picture, p]));
  const flowing = new Set(pairs.map((p) => p.text));
  children.forEach((child, i) => {
    if (child instanceof ImageNode) child.floatAt(byPicture.has(i) ? column * FLOAT_SHARE : null);
    if (child instanceof TextNode && !flowing.has(i)) child.wrapAround(null);
  });
  const blocks: number[][] = [];
  const sizes: Size[] = [];
  for (let i = 0; i < children.length; i++) {
    const pair = byPicture.get(i);
    if (pair) {
      const picture = sizeOf(children[i]!);
      const words = children[i + 1] as TextNode;
      words.wrapAround({ width: picture.width, height: picture.height, side: pair.side });
      blocks.push([i, i + 1]);
      sizes.push({ width: column, height: Math.max(picture.height, sizeOf(words).height) });
      i++;
      continue;
    }
    const size = sizeOf(children[i]!);
    blocks.push([i]);
    // A picture alone: centred across the column.
    sizes.push(children[i] instanceof ImageNode ? { width: Math.max(column, size.width), height: size.height } : size);
  }
  const keeps = blocks.map((b) => children[b[b.length - 1]!]!.keepsWithNext === true);
  return {
    sizes,
    keeps,
    blocks,
    expand(laid) {
      const positions: Array<{ x: number; y: number }> = new Array(children.length);
      blocks.forEach((block, n) => {
        const at = laid.positions[n]!;
        if (block.length === 1) {
          positions[block[0]!] = at;
          return;
        }
        const [p, t] = block as [number, number];
        const top = at.y + sizes[n]!.height / 2;
        const picture = sizeOf(children[p]!);
        const words = sizeOf(children[t]!);
        const side = byPicture.get(p)!.side;
        positions[p] = { x: at.x + (side === 'left' ? -1 : 1) * (column / 2 - picture.width / 2), y: top - picture.height / 2 };
        positions[t] = { x: at.x, y: top - words.height / 2 };
      });
      return { positions, width: laid.width, height: laid.height };
    },
  };
}

/**
 * Children one under another. Inside a card, a column too tall to read
 * without moving the head carries on in a column beside (flowColumns): the
 * headset fits it (see XRSurfaceRenderer.fitHeight), never the agent.
 */
class ColumnNode extends ContainerNode {
  /** The tallest it may be now, metres; null: as tall as it is. */
  private tallest: number | null = null;
  /** Whether it carries on in columns beside when too tall (in a card; not on a page, where it scrolls). */
  private carries = true;

  /** The tallest it may be, by the headset's fit; none on a page. */
  private limit(): number | null {
    return this.carries ? this.tallest : null;
  }

  /** Carry on in columns beside when too tall, or not (on a page, which scrolls instead). */
  carryOn(carries: boolean): void {
    if (this.carries === carries) return;
    this.carries = carries;
    this.layout();
  }

    protected arrange(sizes: Size[]): Laid {
    const align = alignOf(this.props.component['align']);
    if (this.widest === undefined) return stack(sizes, 'column', GAP, align);
    // In a card: words flow round small pictures, and a picture alone is centred; words a reading gap apart.
    const plan = planFloats(this.children, this.widest);
    return plan.expand(flowColumns(plan.sizes, this.limit(), this.readingOnly ? READING_GAP : GAP, align, plan.keeps));
  }

  /** Holding words and pictures only. */
  get readingOnly(): boolean {
    return onlyReading(this.children);
  }

  /** In a card, with more than one child: from all of it in one column down to its tallest child. */
  get lengthRange(): { usual: number; least: number } | null {
    if (this.widest === undefined || this.children.length < 2) return null;
    const sizes = this.children.map(sizeOf);
    return { usual: stack(sizes, 'column', GAP).height, least: Math.max(...sizes.map((s) => s.height)) };
  }

  limitLength(longest: number | null): void {
    if (this.tallest === longest) return;
    this.tallest = longest;
    this.layout();
  }
}

/**
 * Children side by side; inside a card they share its width. Elsewhere a row
 * is never wider than can be taken in without turning the head: it carries on
 * in the next line (the headset decides, never the agent).
 */
class RowNode extends ContainerNode {
  protected arrange(sizes: Size[]): Laid {
    // Top-aligned unless asked otherwise (17 Nov 2026: days of different lengths sat at odd heights).
    const align = alignOf(this.props.component['align'], 'start');
    return this.widest !== undefined ? stack(sizes, 'row', GAP, align) : wrapRow(sizes, ROW_MAX_WIDTH, GAP, align);
  }

  protected override childWidth(width: number): number {
    const n = Math.max(1, this.children.length);
    return (width - GAP * (n - 1)) / n;
  }
}

/** On a card, a gallery's least cell, metres (before the card's scale): about 4 cm as drawn. */
const CARD_GRID_LEAST_CELL = 0.06;

/**
 * A gallery: as many equal columns as fit, about square (the headset
 * chooses, never the agent). On a card: at least two columns (when it holds
 * more than one), each picture made to fit its cell rather than the card's
 * width, a reading gap apart (16 Nov 2026: on a card it was one long column).
 */
class FluidGridNode extends ContainerNode {
  /** Space between cells: a reading gap for pictures and words, the hand gap otherwise. */
  private gap(): number {
    return this.widest !== undefined && onlyReading(this.children) ? READING_GAP : GAP;
  }

  /** How many columns on a card `width` wide. */
  private cardColumns(width: number): number {
    const n = this.children.length;
    if (n <= 1) return 1;
    const gap = this.gap();
    const most = Math.max(1, Math.floor((width + gap) / (CARD_GRID_LEAST_CELL + gap)));
    return Math.max(1, Math.min(n, most, Math.max(2, Math.ceil(Math.sqrt(n)))));
  }

  protected override childWidth(width: number): number {
    const n = this.cardColumns(width);
    return (width - this.gap() * (n - 1)) / n;
  }

  protected override fitChildren(): void {
    if (this.widest === undefined) return;
    const cell = this.childWidth(this.widest);
    // A picture fills its cell (its role's size at most), not a share of a card's width.
    for (const child of this.children) {
      if (child instanceof ImageNode) child.fillCell(cell);
      else child.fitWidth?.(cell);
    }
  }

  protected arrange(sizes: Size[]): Laid {
    if (this.widest !== undefined) return grid(sizes, this.cardColumns(this.widest), this.gap());
    const cell = Math.max(0.05, ...sizes.map((s) => s.width));
    return grid(sizes, galleryColumns(sizes.length, cell, GAP, GALLERY_MAX_WIDTH), GAP);
  }
}

export const Column: SpatialComponent = (props) => new ColumnNode(props);
Column.gestures = 'display-only';
export const Row: SpatialComponent = (props) => new RowNode(props);
Row.gestures = 'display-only';
export const FluidGrid: SpatialComponent = (props) => new FluidGridNode(props);
FluidGrid.gestures = 'display-only';

// ---------------------------------------------------------------------------
// List — the standard catalog's scrollable list
// ---------------------------------------------------------------------------

/** The hints at either end that there is more: a short, faint bar, in room kept for it inside the list (metres). */
const LIST_HINT = { length: LIST_HINT_LENGTH, thickness: LIST_HINT_THICKNESS, color: LIST_HINT_COLOR, opacity: 0.6 };

/** A pointer event from IWSDK's pointer system (the parts used here). */
interface ListPointerEvent {
  object: Object3D & { setPointerCapture?(id: number): void; hasPointerCapture?(id: number): boolean; releasePointerCapture?(id: number): void };
  pointerId: number;
  point: Vector3;
  /** From where the pointer's ray starts to the point, metres. */
  distance?: number;
  /** 'touch' for a poke; a ray's or a grab's otherwise. */
  pointerType?: string;
  stopPropagation(): void;
}

/** An object as the pointer system sees it. */
type PointerObject = Object3D & { pointerEvents?: Object3D['pointerEvents']; intersectChildren?: boolean };

const shownStates = new WeakMap<Object3D, { pointerEvents: PointerObject['pointerEvents']; intersectChildren: boolean | undefined }>();
/** Show or hide something scrolled; a hidden one takes no pointer events either (they would reach it unseen). */
function setShown(obj: PointerObject | undefined, visible: boolean): void {
  if (!obj || obj.visible === visible) return;
  obj.visible = visible;
  if (!visible) {
    // Shown again by someone else in between (a card showing its face): what it took before is kept.
    if (!shownStates.has(obj)) shownStates.set(obj, { pointerEvents: obj.pointerEvents, intersectChildren: obj.intersectChildren });
    obj.pointerEvents = 'none';
    obj.intersectChildren = false;
  } else {
    const before = shownStates.get(obj);
    obj.pointerEvents = before?.pointerEvents;
    obj.intersectChildren = before?.intersectChildren;
    shownStates.delete(obj);
  }
}

/** How an object took pointer events before the list hid it. */
interface PointerState {
  pointerEvents: PointerObject['pointerEvents'];
  intersectChildren: boolean | undefined;
}

/** Pointer events an item handles itself: a press, a click, a hover. */
const OWN_POINTER_EVENTS = ['pointerdown', 'pointerup', 'click', 'pointerover', 'pointerenter'];

/**
 * Whether what a pointer hit, or anything between it and `list`, handles
 * pointers itself (a button, a slider, a card or piece to pick up), so a
 * pinch there is its own, not a scroll. Words and pictures handle none.
 */
export function takesPointers(hit: Object3D | undefined, list: Object3D): boolean {
  for (let o: Object3D | null | undefined = hit; o && o !== list; o = o.parent) {
    const listeners = (o as unknown as { _listeners?: Record<string, unknown[] | undefined> })._listeners;
    if (listeners && OWN_POINTER_EVENTS.some((t) => (listeners[t]?.length ?? 0) > 0)) return true;
  }
  return false;
}

/**
 * Children one after another, down (vertical) or along (horizontal), that
 * scroll when they do not fit. The headset decides how long it is (rule 1):
 * a vertical list up to LIST_MAX_HEIGHT, a horizontal one as wide as its
 * container allows. Only whole items show, and a let-go scroll settles with
 * an item at the start; faint bars at the ends show there is more.
 *
 * Near: touch and drag (poke). Far: pinch and drag, on the list between its
 * items. Either way the drag stays with the list, so a list in a card
 * scrolls without picking the card up; the card is lifted by its title.
 * A thumb swipe pages the list the user is looking at (forward and back a
 * vertical one, right and left a horizontal one), as a shortcut.
 */
class ListNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private children: SpatialNode[] = [];
  private widest: number | undefined;
  private _size: Size = { width: 0, height: 0 };
  private untick: (() => void) | undefined;
  private unscroll: (() => void) | undefined;
  private offset = 0;
  private target = 0;
  private items: ListItemSpan[] = [];
  private content = 0;
  private viewport = 0;
  /** The longest it may be now (the headset fits a tall surface to the view); null: LIST_MAX_HEIGHT. */
  private longest: number | null = null;
  private dragging: { pointerId: number; from: number; offset: number } | null = null;
  private readonly backing = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial({ visible: false }));
  private readonly hintMaterial = new MeshBasicMaterial({ color: LIST_HINT.color, transparent: true, opacity: LIST_HINT.opacity, depthWrite: false });
  private readonly hints: [Mesh, Mesh];
  private readonly pointerStates = new WeakMap<Object3D, PointerState>();

  constructor(props: SpatialComponentProps) {
    this.props = props;
    const hint = () => new Mesh(new PlaneGeometry(1, 1), this.hintMaterial);
    this.hints = [hint(), hint()];
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  /** Up and down: its usual length (all of it, up to LIST_MAX_HEIGHT) and its least (its longest item). */
  get lengthRange(): { usual: number; least: number } | null {
    if (!this.vertical) return null;
    const longestItem = Math.max(0, ...this.items.map((i) => i.length));
    const least = Math.min(this.content, longestItem + 2 * LIST_HINT_ROOM);
    return { usual: Math.min(this.content, LIST_MAX_HEIGHT), least };
  }

  /** The longest it may be now, metres; null: its usual most. */
  limitLength(longest: number | null): void {
    this.longest = longest;
  }

  get size(): Size {
    return this._size;
  }

  private get vertical(): boolean {
    return str(this.props.component['direction'], 'vertical') !== 'horizontal';
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    const group = new ThreeGroup();
    for (const h of this.hints) {
      h.visible = false;
      group.add(h);
    }
    this._entity = ctx.createEntity(group, parent);
    // Behind the items: what a drag between them lands on.
    this.backing.position.z = -0.002;
    const backing = ctx.createEntity(this.backing, this._entity);
    backing.addComponent(RayInteractable);
    backing.addComponent(PokeInteractable);
    // On the list itself, not only its backing: a pinch on an item's words or picture comes up to
    // here too, and scrolls the list instead of reaching the card it sits on (14 Nov 2026: pinching
    // a recipe's lines picked the card up). Items that take pinches themselves keep them.
    const target = group as unknown as { addEventListener(type: string, fn: (e: ListPointerEvent) => void): void };
    target.addEventListener('pointerdown', (e) => {
      if (!takesPointers(e.object, group)) this.dragStart(e);
    });
    target.addEventListener('pointermove', (e) => this.dragMove(e));
    target.addEventListener('pointerup', (e) => this.dragEnd(e));
    target.addEventListener('pointercancel', (e) => this.dragEnd(e));
    this.untick = registerTicker(({ dt }) => this.layout(dt));
    this.unscroll = registerScrollable({
      object: group,
      vertical: () => this.vertical,
      scrolls: () => this.content > this.viewport + 1e-4,
      size: () => this._size,
      page: (direction) => this.page(direction),
      owns: (hit) => !takesPointers(hit, group),
    });
  }

  /** A page on or back (a thumb swipe); whether it moved. A drag the swipe's thumb started by pressing the pinch gives way. */
  page(direction: 1 | -1): boolean {
    if (this.dragging) {
      this.offset = this.dragging.offset;
      this.dragging = null;
    }
    const to = pageScroll(this.target, this.items, this.content, this.viewport, direction);
    if (Math.abs(to - this.target) < 1e-4) return false;
    this.target = to;
    return true;
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
  }

  layoutChildren(children: readonly SpatialNode[]): void {
    this.children = [...children];
    this.fitChildren();
    this.layout(0);
  }

  fitWidth(width: number): void {
    this.widest = width;
    this.fitChildren();
  }

  /** A vertical list's items are as wide as it may be; a horizontal one's keep their width and scroll. */
  private fitChildren(): void {
    if (this.widest === undefined || !this.vertical) return;
    for (const child of this.children) child.fitWidth?.(this.widest);
  }

  /** Where `point` (world) is along the list. */
  private along(point: Vector3): number {
    const local = this._entity!.object3D!.worldToLocal(point.clone());
    return this.vertical ? local.y : local.x;
  }

  private dragStart(e: ListPointerEvent): void {
    e.stopPropagation(); // the list's, not the card's it sits on
    if (this.dragging || !this._entity?.object3D) return;
    e.object.setPointerCapture?.(e.pointerId);
    this.dragging = { pointerId: e.pointerId, from: this.along(e.point), offset: this.offset };
  }

  private dragMove(e: ListPointerEvent): void {
    if (!this.dragging || e.pointerId !== this.dragging.pointerId) return;
    e.stopPropagation();
    const moved = this.along(e.point) - this.dragging.from;
    // The content follows the hand: drag up (or left) to see what comes next.
    this.offset = clampScroll(this.dragging.offset + (this.vertical ? moved : -moved), this.content, this.viewport);
    this.target = this.offset;
  }

  private dragEnd(e: ListPointerEvent): void {
    if (!this.dragging || e.pointerId !== this.dragging.pointerId) return;
    e.stopPropagation();
    if (e.object.hasPointerCapture?.(e.pointerId)) e.object.releasePointerCapture?.(e.pointerId);
    this.dragging = null;
    this.target = snapScroll(this.offset, this.items, this.content, this.viewport);
  }

  private layout(dt: number): void {
    const vertical = this.vertical;
    const align = str(this.props.component['align'], 'center');
    const laid = stack(this.children.map(sizeOf), vertical ? 'column' : 'row', GAP, align === 'stretch' ? 'start' : alignOf(align));
    const content = vertical ? laid.height : laid.width;
    const items = this.children.map((child, i) => {
      const s = sizeOf(child);
      const p = laid.positions[i]!;
      return vertical ? { start: content / 2 - p.y - s.height / 2, length: s.height } : { start: content / 2 + p.x - s.width / 2, length: s.width };
    });
    const most = this.longest === null ? LIST_MAX_HEIGHT : Math.min(LIST_MAX_HEIGHT, this.longest);
    const { length, viewport, scrolls } = listLength(content, vertical ? most : this.widest ?? GALLERY_MAX_WIDTH, items.map((i) => i.length));
    this.items = items;
    this.content = content;
    this.viewport = viewport;

    if (!this.dragging) {
      this.target = clampScroll(this.target, content, viewport);
      this.offset = settleScroll(this.offset, this.target, dt);
    }
    this.offset = clampScroll(this.offset, content, viewport);

    const shown = itemsInView(this.items, this.offset, viewport);
    // The content's start sits at the list's start, moved on by how far it has scrolled.
    const shift = content / 2 - viewport / 2 - this.offset;
    this.children.forEach((child, i) => {
      const entity = child.entity;
      if (!entity) return;
      const p = laid.positions[i]!;
      setLayoutPosition(entity, vertical ? p.x : p.x + shift, vertical ? p.y - shift : p.y, 0);
      // One being carried out of the list stays visible wherever it is.
      this.show(entity, shown[i]! || isHeld(entity));
    });

    this._size = vertical ? { width: laid.width, height: length } : { width: length, height: laid.height };
    // The backing takes drags only when there is something to scroll; otherwise the list is just a column.
    this.backing.scale.set(scrolls ? this._size.width : 1e-6, scrolls ? this._size.height : 1e-6, 1);

    const hints = scrollHints(this.offset, content, viewport);
    const [before, after] = this.hints;
    const edge = viewport / 2 + LIST_HINT_ROOM / 2;
    for (const [hint, more, sign] of [[before, hints.before, 1], [after, hints.after, -1]] as const) {
      hint.visible = more;
      if (!more) continue;
      if (vertical) {
        hint.scale.set(LIST_HINT.length, LIST_HINT.thickness, 1);
        hint.position.set(0, sign * edge, 0.001);
      } else {
        hint.scale.set(LIST_HINT.thickness, LIST_HINT.length, 1);
        hint.position.set(-sign * edge, 0, 0.001);
      }
    }
  }

  /** Show or hide an item; a hidden one takes no pointer events either (they would reach it unseen). */
  private show(entity: Entity, visible: boolean): void {
    const obj = entity.object3D as PointerObject | undefined;
    if (!obj || obj.visible === visible) return;
    obj.visible = visible;
    if (!visible) {
      this.pointerStates.set(obj, { pointerEvents: obj.pointerEvents, intersectChildren: obj.intersectChildren });
      obj.pointerEvents = 'none';
      obj.intersectChildren = false;
    } else {
      const before = this.pointerStates.get(obj);
      obj.pointerEvents = before?.pointerEvents;
      obj.intersectChildren = before?.intersectChildren;
      this.pointerStates.delete(obj);
    }
  }

  dispose(): void {
    this.untick?.();
    this.unscroll?.();
    this.backing.geometry.dispose();
    (this.backing.material as MeshBasicMaterial).dispose();
    for (const h of this.hints) h.geometry.dispose();
    this.hintMaterial.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

export const List: SpatialComponent = (props) => new ListNode(props);
List.gestures = { near: ['poke'], far: ['pinch-drag'] };

// ---------------------------------------------------------------------------
// Button: Meta Horizon's panel button (also Dialog's answer buttons)
// ---------------------------------------------------------------------------

/** Meta Horizon's button variants, as the catalog names them. */
type HorizonVariant = 'primary' | 'secondary' | 'tertiary' | 'positive' | 'negative';
const BUTTON_VARIANTS: readonly string[] = ['primary', 'secondary', 'tertiary', 'positive', 'negative'];

/**
 * Button height, layout units: roomy for its heading-sized label, and above
 * Meta's smallest comfortable target (2.5 to 3 degrees) at any distance the
 * headset places it (the surface is scaled to keep its angular size).
 */
const BUTTON_HEIGHT = Math.round(Math.max(textSize('h5') * 2.2, MIN_HIT_DMM * 1.2) * UNITS_PER_DMM);

class ButtonNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private backed: Backed | undefined;
  private button!: HorizonButton;
  private label!: Text;
  /**
   * Its picture, before its label (`image`): a space of its size in the
   * button's layout, and the picture drawn over that space as a plain face
   * (UIKit's own image wasn't drawn in the headset).
   */
  private picture: Container | undefined;
  private pictureUrl = '';
  private readonly pictureMaterial = new MeshBasicMaterial({ toneMapped: false, visible: false });
  private pictureFace: Mesh<BufferGeometry, MeshBasicMaterial> | undefined;
  private pictureTexture: Texture | null = null;
  private untick: (() => void) | undefined;

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  get size(): { width: number; height: number } {
    const measured = this.backed?.root.size.peek();
    if (measured) return { width: metres(measured[0]), height: metres(measured[1]) };
    const label = str(this.props.component['label']);
    return { width: metres(font('h5') * (label.length * 0.6 + 3)), height: metres(font('h5') * 3) };
  }

  /** The variant (unknown ones are primary, Horizon's default). */
  private variant(): HorizonVariant {
    const v = str(this.props.component['variant'], 'primary');
    return (BUTTON_VARIANTS.includes(v) ? v : 'primary') as HorizonVariant;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this.label = new Text({ text: str(this.props.component['label']), fontSize: font('h5'), fontWeight: 'bold' });
    // Sized from its label, not Horizon's fixed sizes: a comfortable target for a poke or a far pinch.
    this.button = new HorizonButton({
      variant: this.variant(),
      height: BUTTON_HEIGHT,
      minWidth: BUTTON_HEIGHT * 3,
      paddingX: font('h5'),
      borderRadius: BUTTON_HEIGHT / 2,
    });
    this.button.add(this.label);
    this.applyPicture();
    this.backed = new Backed(this.button);
    const entity = ctx.createEntity(atDensity(this.backed.doc), parent);
    this._entity = entity;
    entity.addComponent(RayInteractable);
    entity.addComponent(PokeInteractable);
    registerPressable(entity, { onPressStart: () => this.press() });
    keepPointerToSelf(entity); // on a Card, the control moves, not the Card
    if (this.pictureFace) entity.object3D?.add(this.pictureFace);
    this.untick = registerTicker(() => this.placePicture());
  }

  /**
   * Over its space in the layout: first in the button's centred row (picture,
   * gap, label), in front of the button's face.
   */
  private placePicture(): void {
    const face = this.pictureFace;
    if (!face || !this.picture) return;
    const side = metres(Math.round(BUTTON_HEIGHT * 0.66));
    const gap = str(this.props.component['label']) ? metres(Math.round(font('h5') * 0.5)) : 0;
    const label = this.label.size.peek();
    const labelWidth = label ? metres(label[0]) : 0;
    const row = side + gap + labelWidth;
    face.position.set(-row / 2 + side / 2, 0, 0.002);
    face.visible = this.pictureTexture !== null;
  }

  /** One press, one action, with the context the agent gave it. */
  private press(): void {
    playCue('tap', this._entity?.object3D);
    runAction(this.props);
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    this.label.setProperties({ text: str(props.component['label']) });
    this.button.setProperties({ variant: this.variant() });
    this.applyPicture();
  }

  /** Its picture (`image`), a small rounded square before its label (its middle square); gone when taken away. */
  private applyPicture(): void {
    const url = str(this.props.component['image']);
    if (url === this.pictureUrl) return;
    this.pictureUrl = url;
    if (this.picture) {
      this.button.remove(this.picture);
      this.picture.dispose();
      this.picture = undefined;
    }
    this.pictureTexture?.dispose();
    this.pictureTexture = null;
    this.pictureMaterial.map = null;
    this.pictureMaterial.visible = false;
    if (!url) {
      this.pictureFace?.removeFromParent();
      return;
    }
    const side = Math.round(BUTTON_HEIGHT * 0.66);
    // Its space in the layout, before the label (removed and added again to keep the order).
    this.picture = new Container({ width: side, height: side, flexShrink: 0, marginRight: str(this.props.component['label']) ? Math.round(font('h5') * 0.5) : 0 });
    this.button.remove(this.label);
    this.button.add(this.picture, this.label);
    if (!this.pictureFace) {
      const m = metres(side);
      this.pictureFace = new Mesh(pictureFace(m, m, m / 4), this.pictureMaterial);
      this.pictureFace.visible = false;
    }
    if (this._entity?.object3D && !this.pictureFace.parent) this._entity.object3D.add(this.pictureFace);
    // Pictures load through the DOM; outside a browser (tests) they are left unloaded.
    if (!canLoadImages) return;
    pictureLoader.load(url, (texture) => {
      if (this.pictureUrl !== url) {
        texture.dispose();
        return;
      }
      texture.colorSpace = SRGBColorSpace;
      cropToSquare(texture);
      this.pictureTexture = texture;
      this.pictureMaterial.map = texture;
      this.pictureMaterial.visible = true;
      this.pictureMaterial.needsUpdate = true;
    });
  }

  /** Whether it shows a picture (for tests). */
  get hasPicture(): boolean {
    return this.picture !== undefined;
  }

  /** On a card (or in a dialog): the card is its backing. */
  fitWidth(): void {
    this.backed?.drop();
  }

  dispose(): void {
    this.untick?.();
    if (this._entity) unregisterPressable(this._entity);
    this.pictureTexture?.dispose();
    this.pictureFace?.geometry.dispose();
    this.pictureMaterial.dispose();
    this.backed?.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}


// ---------------------------------------------------------------------------
// PushButton — a physical push button: poke it down, it clicks and springs back
// ---------------------------------------------------------------------------

/** The cap's colour for each of Meta Horizon's button variants. */
const BUTTON_CAP_COLORS: Record<string, string> = {
  primary: '#3d7bd9',
  secondary: '#9aa0a6',
  positive: '#3fa35a',
  negative: '#d9483b',
};

/** Sizes, metres at the reference distance: a cap a fingertip finds easily (well above Meta's smallest target). */
const BUTTON_CAP_RADIUS = 0.032;
const BUTTON_CAP_HEIGHT = 0.014;
const BUTTON_BASE_RADIUS = 0.045;
const BUTTON_BASE_HEIGHT = 0.018;
/** Space between the button and its caption, metres. */
const CAPTION_GAP = 0.014;
/** Words on a button's cap: their face's share of the cap, and the canvas they are drawn on, pixels. */
const LEGEND_SHARE = 0.86;
const LEGEND_PIXELS = 256;

/**
 * A button's label printed on its cap, like a real button's legend: as big as
 * fits (two lines at most), white on a dark cap, dark on a light one. Null
 * outside a browser.
 */
function legendTexture(text: string, cap: string): Texture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = LEGEND_PIXELS;
  const g = canvas.getContext('2d');
  if (!g) return null;
  const c = new Color(cap);
  const light = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b > 0.55;
  g.fillStyle = light ? '#202124' : '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  // Room inside the round cap: a square in the circle, a little narrower for the rounding.
  const room = LEGEND_PIXELS * 0.7;
  const words = text.trim().split(/\s+/);
  const lineSets = [[words.join(' ')]];
  // Two lines, split where they come out most even.
  for (let i = 1; i < words.length; i++) lineSets.push([words.slice(0, i).join(' '), words.slice(i).join(' ')]);
  let best = { lines: lineSets[0]!, size: 0 };
  // The one size for printed words (see PRINT_FONT), smaller only if they would not fit.
  const usual = Math.round((PRINT_FONT * LEGEND_PIXELS) / (2 * BUTTON_CAP_RADIUS * LEGEND_SHARE));
  for (const lines of lineSets) {
    let size = usual;
    const fits = () => {
      g.font = `bold ${size}px ${PRINT_FAMILY}`;
      return lines.every((l) => g.measureText(l).width <= room) && lines.length * size * 1.1 <= room;
    };
    while (size > 12 && !fits()) size -= 2;
    // One line at the usual size wins; else the split that keeps the words biggest.
    if (size > best.size || (size === best.size && lines.length < best.lines.length)) best = { lines, size };
  }
  g.font = `bold ${best.size}px ${PRINT_FAMILY}`;
  const lineHeight = best.size * 1.1;
  best.lines.forEach((line, i) => g.fillText(line, LEGEND_PIXELS / 2, LEGEND_PIXELS / 2 + (i - (best.lines.length - 1) / 2) * lineHeight));
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

class PushButtonNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private readonly capMaterial = new MeshStandardMaterial({ roughness: 0.35, metalness: 0.05 });
  private readonly baseMaterial = new MeshStandardMaterial({ color: '#e7e2d8', roughness: 0.8 });
  private cap: Mesh | undefined;
  private base: Mesh | undefined;
  private caption: TextNode | undefined;
  /** Its label printed on the cap's top. */
  private readonly legendMaterial = new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false });
  private readonly legend = new Mesh(new CircleGeometry(BUTTON_CAP_RADIUS * LEGEND_SHARE, 40), this.legendMaterial);
  private legendKey = '';
  private pressed = false;
  /** Its picture on the cap's top (`image`): the URL asked for, the texture once in, and its material. */
  private pictureUrl = '';
  private picture: Texture | undefined;
  private pictureMaterial: MeshStandardMaterial | undefined;
  /** How far down the cap is, 0 (up) to 1 (all the way). */
  private depth = 0;
  private untick: (() => void) | undefined;

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  /** Its room in a layout: the button, and its caption below it (counted on both sides, as layouts centre on the button). */
  get size(): { width: number; height: number } {
    // Its label is printed on its cap; only with a picture there too does it go below as a caption.
    if (!this.labelBelow()) return { width: BUTTON_BASE_RADIUS * 2, height: BUTTON_BASE_RADIUS * 2 };
    const caption = this.caption?.size ?? { width: 0.1, height: 0.03 };
    return { width: Math.max(BUTTON_BASE_RADIUS * 2, caption.width), height: BUTTON_BASE_RADIUS * 2 + 2 * (caption.height + CAPTION_GAP) };
  }

  /** Whether the cap is down (for tests). */
  get isDown(): boolean {
    return this.pressed;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    // A base, and a cap that stands proud of it; both face +Z (out of a wall, or up from a table).
    this.base = new Mesh(new CylinderGeometry(BUTTON_BASE_RADIUS * 0.92, BUTTON_BASE_RADIUS, BUTTON_BASE_HEIGHT, 48).rotateX(Math.PI / 2), this.baseMaterial);
    this.base.position.z = BUTTON_BASE_HEIGHT / 2;
    this.cap = new Mesh(new CylinderGeometry(BUTTON_CAP_RADIUS, BUTTON_CAP_RADIUS, BUTTON_CAP_HEIGHT, 48).rotateX(Math.PI / 2), this.capMaterial);
    this.applyVariant();
    this.applyPicture();
    // On the cap's top face, so it goes down with the cap.
    this.legend.position.z = BUTTON_CAP_HEIGHT / 2 + 0.0004;
    this.legend.visible = false;
    this.cap.add(this.legend);
    this.applyLegend();
    const group = new ThreeGroup();
    group.add(this.base, this.cap);
    this.placeCap();
    const entity = ctx.createEntity(group, parent);
    this._entity = entity;
    entity.addComponent(RayInteractable);
    entity.addComponent(PokeInteractable);
    registerPressable(entity, { onPressStart: () => this.down(), onPressEnd: () => this.up() });
    keepPointerToSelf(entity); // on a Card, the control moves, not the Card
    this.caption = new TextNode(this.captionProps());
    this.caption.mount(ctx, entity);
    showCaption(this.caption, { ...this.props, component: { ...this.props.component, label: this.labelBelow() ? this.props.component['label'] : '' } });
    this.untick = registerTicker(({ dt }) => this.tick(dt));
  }

  private captionProps(): SpatialComponentProps {
    return partProps(this.props, `${this.props.component.id}.caption`, { component: 'Text', text: this.labelBelow() ? str(this.props.component['label']) : '', variant: 'h5' });
  }

  /** Its label goes below it, as a caption, only when its cap carries a picture. */
  private labelBelow(): boolean {
    return captioned(this.props) && str(this.props.component['image']) !== '';
  }

  /** The label printed on the cap (without a picture there): redrawn when the words or the cap's colour change. */
  private applyLegend(): void {
    const text = captioned(this.props) && !this.labelBelow() ? str(this.props.component['label']).trim() : '';
    const color = this.capColor();
    const key = text ? `${text}|${color}` : '';
    if (key === this.legendKey) return;
    this.legendKey = key;
    this.legendMaterial.map?.dispose();
    this.legendMaterial.map = key ? legendTexture(text, color) : null;
    this.legendMaterial.needsUpdate = true;
    this.legend.visible = this.legendMaterial.map !== null;
  }

  private capColor(): string {
    return BUTTON_CAP_COLORS[str(this.props.component['variant'], 'primary')] ?? BUTTON_CAP_COLORS['primary']!;
  }

  private applyVariant(): void {
    const color = this.capColor();
    this.capMaterial.color.set(color);
    this.capMaterial.emissive.set(color);
    this.capMaterial.emissiveIntensity = PIECE_GLOW;
  }

  private placeCap(): void {
    if (this.cap) this.cap.position.z = BUTTON_BASE_HEIGHT + BUTTON_CAP_HEIGHT / 2 - this.depth * BUTTON_TRAVEL;
  }

  private down(): void {
    this.pressed = true;
    playCue('press', this._entity?.object3D);
  }

  /** Back up: the action goes once, as the cap springs back (a press is complete when let go). */
  private up(): void {
    if (!this.pressed) return;
    this.pressed = false;
    playCue('release', this._entity?.object3D);
    runAction(this.props);
  }

  private tick(dt: number): void {
    this.depth = stepButtonTravel(this.depth, this.pressed, dt);
    this.placeCap();
    const obj = this.caption?.entity?.object3D;
    if (obj) obj.position.set(0, -BUTTON_BASE_RADIUS - this.caption!.size.height / 2 - CAPTION_GAP, 0);
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    this.applyVariant();
    this.applyPicture();
    this.applyLegend();
    this.caption?.update(this.captionProps());
    if (this.caption) showCaption(this.caption, { ...this.props, component: { ...this.props.component, label: this.labelBelow() ? this.props.component['label'] : '' } });
  }

  /** Load its picture when it is asked for or changes; drop it when it goes. */
  private applyPicture(): void {
    const url = str(this.props.component['image']);
    if (url === this.pictureUrl) return;
    this.pictureUrl = url;
    this.picture?.dispose();
    this.picture = undefined;
    this.wearPicture();
    if (!url || !canLoadImages) return;
    pictureLoader.load(url, (texture) => {
      if (this.pictureUrl !== url || !this.cap) {
        texture.dispose();
        return;
      }
      this.showPicture(texture);
    });
  }

  /** The picture is in: on the cap's top, its middle square; the cap's rim keeps the variant's colour. */
  showPicture(texture: Texture): void {
    texture.colorSpace = SRGBColorSpace;
    this.picture = cropToSquare(texture);
    this.wearPicture();
  }

  private wearPicture(): void {
    if (!this.cap) return;
    if (!this.picture) {
      this.cap.material = this.capMaterial;
      return;
    }
    if (!this.pictureMaterial) this.pictureMaterial = new MeshStandardMaterial({ roughness: 0.4, metalness: 0, color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.25 });
    this.pictureMaterial.map = this.picture;
    this.pictureMaterial.emissiveMap = this.picture;
    this.pictureMaterial.needsUpdate = true;
    // The cap's groups: its side, its top (facing out, +Z), its bottom.
    this.cap.material = [this.capMaterial, this.pictureMaterial, this.capMaterial];
  }

  dispose(): void {
    if (this._entity) unregisterPressable(this._entity);
    this.untick?.();
    this.caption?.dispose();
    this.cap?.geometry.dispose();
    this.base?.geometry.dispose();
    this.capMaterial.dispose();
    this.baseMaterial.dispose();
    this.legend.geometry.dispose();
    this.legendMaterial.map?.dispose();
    this.legendMaterial.dispose();
    this.picture?.dispose();
    this.pictureMaterial?.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

/** Meta Horizon's panel button. */
export const Button: SpatialComponent = (props) => new ButtonNode(props);
/** A physical push button, for the room. */
export const PushButton: SpatialComponent = (props) => new PushButtonNode(props);
Button.gestures = { near: ['poke'], far: ['pinch'] };
PushButton.gestures = { near: ['poke'], far: ['pinch'] };
PushButton.solid = true;

// ---------------------------------------------------------------------------
// Switch — a lever: pull it down for on, push it up for off; it stays
// ---------------------------------------------------------------------------

/** Sizes, metres at the reference distance. */
const LEVER_PLATE = { width: 0.06, height: 0.11, depth: 0.01 };
const LEVER_ARM = 0.07;
const LEVER_ARM_RADIUS = 0.006;
const LEVER_KNOB_RADIUS = 0.017;
/**
 * How far below the plate its caption sits, metres: clear of the knob, which
 * stands out of the plate and, seen from above, falls over what is under it.
 */
const LEVER_CAPTION_DROP = 2 * LEVER_KNOB_RADIUS + CAPTION_GAP;
/** The plate's margin beside the knob's path, where its label is printed, metres. */
const LEVER_PRINT_WIDTH = LEVER_PLATE.width / 2 - LEVER_KNOB_RADIUS - 0.002;
/** The knob's colour: Meta Horizon's primary blue when on, its secondary grey when off. */
const LEVER_ON = '#3d7bd9';
const LEVER_OFF = '#9aa0a6';

function isOn(value: unknown): boolean {
  return value === true || value === 'true';
}

class SwitchNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private readonly plateMaterial = new MeshStandardMaterial({ color: '#e7e2d8', roughness: 0.8 });
  private readonly grooveMaterial = new MeshStandardMaterial({ color: SOCKET_WELL, roughness: 0.9 });
  private readonly armMaterial = new MeshStandardMaterial({ color: '#d8d3c9', roughness: 0.5, metalness: 0.1 });
  private readonly knobMaterial = new MeshStandardMaterial({ roughness: 0.35, metalness: 0.05 });
  private readonly meshes: Mesh[] = [];
  /** Where the handle is hinged (does not turn), and the handle that turns in it. */
  private readonly hinge = new ThreeGroup();
  private readonly handle = new ThreeGroup();
  private caption: TextNode | undefined;
  /** Its label, printed on the plate. */
  private readonly print = new Mesh(new PlaneGeometry(LEVER_PLATE.height * 0.9, LEVER_PRINT_WIDTH * 0.85), new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
  private printed = '';
  private on = false;
  private angle = leverRest(false);
  private holding = false;
  private pull: LeverPull | undefined;
  /** What pressed it last: within reach ('touch', 'grab') only a pull flips it, a tap from afar ('ray') flips it too. */
  private pointerType = '';
  private clock = 0;
  private undrag: (() => void) | undefined;
  private untick: (() => void) | undefined;

  constructor(props: SpatialComponentProps) {
    this.props = props;
    this.on = isOn(props.component['value']);
    this.angle = leverRest(this.on);
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  /** Its room in a layout: the plate (its label is printed up the plate's side, clear of the knob). */
  get size(): { width: number; height: number } {
    return { width: LEVER_PLATE.width, height: LEVER_PLATE.height };
  }

  /** Its label printed up the plate's left side, reading upwards, where the knob never passes. */
  private applyPrint(): void {
    const text = captioned(this.props) ? str(this.props.component['label']).trim() : '';
    if (text === this.printed) return;
    this.printed = text;
    const material = this.print.material as MeshBasicMaterial;
    material.map?.dispose();
    material.map = printedText(text, PRINT_INK, LEVER_PLATE.height * 0.9, LEVER_PRINT_WIDTH * 0.85);
    material.needsUpdate = true;
    this.print.visible = material.map !== null;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    // A plate on the surface with a groove the handle moves along; the handle stands out of it (+Z) and leans up or down.
    const plate = new Mesh(new BoxGeometry(LEVER_PLATE.width, LEVER_PLATE.height, LEVER_PLATE.depth), this.plateMaterial);
    plate.position.z = LEVER_PLATE.depth / 2;
    const groove = new Mesh(new BoxGeometry(LEVER_ARM_RADIUS * 3, LEVER_PLATE.height * 0.75, 0.002), this.grooveMaterial);
    groove.position.z = LEVER_PLATE.depth + 0.001;
    const arm = new Mesh(new CylinderGeometry(LEVER_ARM_RADIUS, LEVER_ARM_RADIUS, LEVER_ARM, 16).rotateX(Math.PI / 2).translate(0, 0, LEVER_ARM / 2), this.armMaterial);
    const knob = new Mesh(new SphereGeometry(LEVER_KNOB_RADIUS, 24, 16), this.knobMaterial);
    knob.position.z = LEVER_ARM;
    const hit = hitBall(LEVER_KNOB_RADIUS * 2);
    hit.position.z = LEVER_ARM;
    this.meshes.push(plate, groove, arm, knob, hit, this.print);
    this.hinge.name = 'toggle:hinge';
    this.handle.name = 'toggle:handle';
    this.hinge.position.z = LEVER_PLATE.depth;
    this.handle.add(arm, knob, hit);
    this.hinge.add(this.handle);
    const group = new ThreeGroup();
    // The label: along the plate's left margin, turned to read from the bottom up.
    this.print.rotation.z = Math.PI / 2;
    this.print.position.set(-LEVER_PLATE.width / 2 + LEVER_PRINT_WIDTH / 2 + 0.002, 0, LEVER_PLATE.depth + 0.0012);
    this.print.visible = false;
    this.applyPrint();
    group.add(plate, groove, this.print, this.hinge);
    this.placeHandle();
    const entity = ctx.createEntity(group, parent);
    this._entity = entity;
    entity.addComponent(RayInteractable);
    entity.addComponent(PokeInteractable);
    registerPressable(entity, { onPressStart: () => this.grab(), onPressEnd: () => this.letGo() });
    keepPointerToSelf(entity); // on a Card, the control moves, not the Card
    this.undrag = registerDrag(entity, { onMove: (point, pointerType) => this.handAt(point, pointerType) });
    this.caption = new TextNode(this.captionProps());
    this.caption.mount(ctx, entity);
    // Printed on the plate instead (see applyPrint): no caption below.
    if (this.caption.entity?.object3D) this.caption.entity.object3D.visible = false;
    this.untick = registerTicker(({ dt }) => this.tick(dt));
  }

  private captionProps(): SpatialComponentProps {
    return partProps(this.props, `${this.props.component.id}.caption`, { component: 'Text', text: str(this.props.component['label']), variant: 'h5' });
  }

  /** Whether a tap flips it: from afar (or when nothing said what pressed it), not a hand within reach. */
  private get tapFlips(): boolean {
    return this.pointerType !== 'touch' && this.pointerType !== 'grab';
  }

  private placeHandle(): void {
    // Turning about X by -angle leans the handle's tip to y = sin(angle).
    this.handle.rotation.x = -this.angle;
    const color = (this.pull ? this.angle < 0 : this.on) ? LEVER_ON : LEVER_OFF;
    this.knobMaterial.color.set(color);
    this.knobMaterial.emissive.set(color);
    this.knobMaterial.emissiveIntensity = PIECE_GLOW;
  }

  private grab(): void {
    this.holding = true;
    this.pull = undefined;
  }

  /**
   * The held hand moved: the pull starts where it first is, and the handle
   * turns with it (a hand nearer the hinge than the knob turns it as if at
   * the knob, so it never swings wildly).
   */
  private handAt(point: Vector3, pointerType?: string): void {
    if (pointerType) this.pointerType = pointerType;
    if (!this.holding) return;
    this.hinge.updateWorldMatrix(true, false);
    const local = this.hinge.worldToLocal(point.clone());
    if (!this.pull) this.pull = new LeverPull(this.angle, local.y, local.z, LEVER_ARM * Math.cos(LEVER_THROW));
    else this.pull.move(local.y, local.z, this.clock);
  }

  /**
   * Let go: it clicks over or falls back; a change writes 'value' and sends
   * the action once. Within reach only a pull flips it (a hand brushing past
   * does not), and what the hand does as it leaves doesn't count.
   */
  private letGo(): void {
    if (!this.holding) return;
    this.holding = false;
    const was = this.on;
    const tap = this.tapFlips;
    this.on = this.pull ? this.pull.settle(was, { tap, releasedAt: this.clock }) : tap ? !was : was;
    this.pull = undefined;
    if (this.on === was) return;
    playCue(this.on ? 'switch-on' : 'switch-off', this._entity?.object3D);
    const binding = this.props.meta.getBinding('value');
    if (binding) this.props.onDataChange(binding.path, this.on);
    runAction(this.props, { value: this.on });
  }

  private tick(dt: number): void {
    this.clock += dt;
    this.angle = this.pull ? this.pull.angle : stepLever(this.angle, leverRest(this.on), dt);
    this.placeHandle();
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    // While the user holds it, the lever is theirs; otherwise it eases to what the data says.
    if (!this.holding) this.on = isOn(props.component['value']);
    this.applyPrint();
  }

  dispose(): void {
    if (this._entity) unregisterPressable(this._entity);
    this.undrag?.();
    this.untick?.();
    this.caption?.dispose();
    for (const m of this.meshes) m.geometry.dispose();
    (this.print.material as MeshBasicMaterial).map?.dispose();
    (this.print.material as MeshBasicMaterial).dispose();
    for (const m of [this.plateMaterial, this.grooveMaterial, this.armMaterial, this.knobMaterial]) m.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

/** A physical switch: a lever, usually in the room (Meta Horizon's panel switch is `Toggle`). */
export const Switch: SpatialComponent = (props) => new SwitchNode(props);
Switch.gestures = { near: ['poke', 'grab'], far: ['pinch', 'pinch-drag'] };
Switch.solid = true;

// ---------------------------------------------------------------------------
// Dial — a knob for an amount: turn it by hand, it clicks at each step
// ---------------------------------------------------------------------------

/** Sizes, metres at the reference distance. */
const DIAL_PLATE_RADIUS = 0.05;
const DIAL_PLATE_DEPTH = 0.01;
const DIAL_KNOB_RADIUS = 0.032;
const DIAL_KNOB_DEPTH = 0.024;
/** Tick marks round the knob: one per step up to this many steps, else at the ends and quarters. */
const DIAL_MAX_TICKS = 24;
/** The value's screen in the middle of the knob, at most this big (metres): clear of the pointer mark at the rim. */
const DIAL_SCREEN_MAX = { width: 0.03, height: 0.016 };
const DIAL_SCREEN_COLOR = '#1d2731';
const DIAL_DIGITS_COLOR = '#f4efe4';

function dialRangeOf(component: Record<string, unknown>): DialRange {
  return dialRange(component['min'], component['max'], component['step']);
}

class DialNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private readonly plateMaterial = new MeshStandardMaterial({ color: '#e7e2d8', roughness: 0.8 });
  private readonly tickMaterial = new MeshStandardMaterial({ color: SOCKET_WELL, roughness: 0.9 });
  private readonly knobMaterial = new MeshStandardMaterial({ color: '#d8d3c9', roughness: 0.5, metalness: 0.1 });
  private readonly pointerMaterial = new MeshStandardMaterial({ color: LEVER_ON, emissive: LEVER_ON, emissiveIntensity: PIECE_GLOW, roughness: 0.4 });
  private readonly meshes: Mesh[] = [];
  /** The face (does not turn), the ticks on it, and the knob that turns on it. */
  private readonly face = new ThreeGroup();
  private readonly ticks = new ThreeGroup();
  private readonly knob = new ThreeGroup();
  /** The value, on a small screen in the middle of the knob that stays upright as the knob turns. */
  private screen: Container | undefined;
  private digits: Text | undefined;
  private screenDoc: UIKitDocument | undefined;
  private screenEntity: Entity | undefined;
  private caption: TextNode | undefined;
  /** Its label, printed round the bottom of the plate. */
  private readonly print = new Mesh(new CircleGeometry(DIAL_PLATE_RADIUS, 48), new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
  private printed = '';
  private range: DialRange;
  private value: number;
  /** Where the knob is drawn: it eases to the value's angle. */
  private shown: number;
  private ticksFor = '';
  private holding = false;
  private grabbedAt = 0;
  /** The values it took while held, and when (the frame clock): undone if they came as the hand let go. */
  private steps: Array<{ at: number; value: number }> = [];
  private clock = 0;
  private turn: DialTurn | undefined;
  private undrag: (() => void) | undefined;
  private untick: (() => void) | undefined;

  constructor(props: SpatialComponentProps) {
    this.props = props;
    this.range = dialRangeOf(props.component);
    this.value = snapDialValue(props.component['value'], this.range);
    this.shown = dialAngle(this.value, this.range);
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  /**
   * Its room in a layout: the plate and the caption below, with as much
   * again above (layouts centre on the knob). The value is on the knob.
   */
  get size(): { width: number; height: number } {
    // Its label is printed on the plate (see applyPrint): just the plate.
    return { width: 2 * DIAL_PLATE_RADIUS, height: 2 * DIAL_PLATE_RADIUS };
  }

  /** Its label printed along the bottom of the plate, in the gap its sweep leaves there, as on a real knob. */
  private applyPrint(): void {
    const text = captioned(this.props) ? str(this.props.component['label']).trim() : '';
    if (text === this.printed) return;
    this.printed = text;
    const material = this.print.material as MeshBasicMaterial;
    material.map?.dispose();
    // Between the knob and the plate's edge; no wider than the gap (a quarter turn, less a little).
    material.map = arcText(text, PRINT_INK, DIAL_PLATE_RADIUS, (DIAL_KNOB_RADIUS + DIAL_PLATE_RADIUS) / 2, PRINT_FONT, Math.PI / 2 - 0.1);
    material.needsUpdate = true;
    this.print.visible = material.map !== null;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    // A round plate on the surface, ticks round its edge, and a knob standing out of it (+Z) with a blue pointer line.
    const plate = new Mesh(new CylinderGeometry(DIAL_PLATE_RADIUS, DIAL_PLATE_RADIUS, DIAL_PLATE_DEPTH, 48).rotateX(Math.PI / 2), this.plateMaterial);
    plate.position.z = DIAL_PLATE_DEPTH / 2;
    const knob = new Mesh(new CylinderGeometry(DIAL_KNOB_RADIUS, DIAL_KNOB_RADIUS * 1.04, DIAL_KNOB_DEPTH, 40).rotateX(Math.PI / 2), this.knobMaterial);
    knob.position.z = DIAL_KNOB_DEPTH / 2;
    // The pointer is a mark at the knob's rim, leaving its middle to the value.
    const pointer = new Mesh(new BoxGeometry(0.005, DIAL_KNOB_RADIUS * 0.3, 0.003), this.pointerMaterial);
    pointer.position.set(0, DIAL_KNOB_RADIUS * 0.78, DIAL_KNOB_DEPTH + 0.0015);
    this.meshes.push(plate, knob, pointer, this.print);
    this.face.name = 'dial:face';
    this.knob.name = 'dial:knob';
    this.face.position.z = DIAL_PLATE_DEPTH;
    this.knob.add(knob, pointer);
    this.face.add(this.ticks, this.knob);
    const group = new ThreeGroup();
    this.print.position.z = DIAL_PLATE_DEPTH + 0.0008;
    this.print.visible = false;
    this.applyPrint();
    group.add(plate, this.print, this.face);
    this.drawTicks();
    this.placeKnob();
    const entity = ctx.createEntity(group, parent);
    this._entity = entity;
    entity.addComponent(RayInteractable);
    entity.addComponent(PokeInteractable);
    registerPressable(entity, { onPressStart: () => this.grab(), onPressEnd: () => this.letGo() });
    keepPointerToSelf(entity); // on a Card, the control moves, not the Card
    this.undrag = registerDrag(entity, { onMove: (point) => this.handAt(point) });
    this.digits = new Text({ text: formatDialValue(this.value, this.range), fontSize: font('h5'), fontWeight: 'bold', color: DIAL_DIGITS_COLOR });
    this.screen = new Container({ backgroundColor: DIAL_SCREEN_COLOR, borderRadius: 10, paddingX: 10, paddingY: 2, alignItems: 'center', justifyContent: 'center' });
    this.screen.add(this.digits);
    this.screenDoc = new UIKitDocument(this.screen);
    this.screenEntity = ctx.createEntity(atDensity(this.screenDoc), entity);
    this.caption = new TextNode(this.captionProps());
    this.caption.mount(ctx, entity);
    // Printed on the plate instead (see applyPrint): no caption below.
    if (this.caption.entity?.object3D) this.caption.entity.object3D.visible = false;
    this.untick = registerTicker(({ dt }) => this.tick(dt));
  }

  private captionProps(): SpatialComponentProps {
    return partProps(this.props, `${this.props.component.id}.caption`, { component: 'Text', text: str(this.props.component['label']), variant: 'h5' });
  }

  /** Marks round the knob at each step (or the ends and quarters, when there are many), redrawn when the range changes. */
  private drawTicks(): void {
    const key = `${this.range.min}:${this.range.max}:${this.range.step}`;
    if (key === this.ticksFor) return;
    this.ticksFor = key;
    for (const t of [...this.ticks.children] as Mesh[]) {
      t.geometry.dispose();
      this.ticks.remove(t);
    }
    const steps = dialSteps(this.range);
    const marks = steps <= DIAL_MAX_TICKS ? Array.from({ length: steps + 1 }, (_, i) => i / steps) : [0, 0.25, 0.5, 0.75, 1];
    const r = (DIAL_KNOB_RADIUS + DIAL_PLATE_RADIUS) / 2 + 0.002;
    for (const t of marks) {
      const end = t === 0 || t === 1;
      const tick = new Mesh(new BoxGeometry(0.0025, end ? 0.012 : 0.007, 0.002), this.tickMaterial);
      const angle = dialAngle(this.range.min + t * (this.range.max - this.range.min), this.range);
      tick.position.set(r * Math.sin(angle), r * Math.cos(angle), 0.001);
      tick.rotation.z = -angle;
      this.ticks.add(tick);
    }
  }

  private placeKnob(): void {
    // Clockwise as the user sees it is a negative turn about +Z.
    this.knob.rotation.z = -this.shown;
  }

  private grab(): void {
    this.holding = true;
    this.turn = undefined;
    this.grabbedAt = this.value;
    this.steps = [];
  }

  /** The held hand moved: the turn starts where it first is, and the value steps with it (written at once, on the headset). */
  private handAt(point: Vector3): void {
    if (!this.holding) return;
    this.face.updateWorldMatrix(true, false);
    const local = this.face.worldToLocal(point.clone());
    if (!this.turn) {
      this.turn = new DialTurn(dialAngle(this.value, this.range), local.x, local.y, DIAL_KNOB_RADIUS);
      return;
    }
    const value = dialValueAt(this.turn.move(local.x, local.y), this.range);
    if (value === this.value) return;
    this.steps.push({ at: this.clock, value });
    this.setValue(value);
    playCue('detent', this._entity?.object3D);
  }

  /** Show a value and write it to the data model (on the headset; the agent hears on release). */
  private setValue(value: number): void {
    this.value = value;
    this.digits?.setProperties({ text: formatDialValue(value, this.range) });
    const binding = this.props.meta.getBinding('value');
    if (binding) this.props.onDataChange(binding.path, value);
  }

  /** Let go: if the value changed, the action goes once, with the value. */
  private letGo(): void {
    if (!this.holding) return;
    this.holding = false;
    this.turn = undefined;
    // What the hand did as it left (a finger lifting off still moves) is not a choice: undone.
    const kept = settledDialValue(this.steps, this.clock, this.grabbedAt);
    if (kept !== this.value) this.setValue(kept);
    if (this.value === this.grabbedAt) return;
    runAction(this.props, { value: this.value });
  }

  private tick(dt: number): void {
    this.clock += dt;
    this.shown = stepDial(this.shown, dialAngle(this.value, this.range), dt);
    this.placeKnob();
    this.placeScreen();
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    this.range = dialRangeOf(props.component);
    this.drawTicks();
    // While the user holds it, the dial is theirs; otherwise it turns to what the data says.
    if (!this.holding) this.value = snapDialValue(props.component['value'], this.range);
    this.digits?.setProperties({ text: formatDialValue(this.value, this.range) });
    this.applyPrint();
  }

  /** The screen on the knob's top, upright, shrunk to fit inside the pointer mark when the value is long. */
  private placeScreen(): void {
    const obj = this.screenEntity?.object3D;
    const measured = this.screen?.size.peek();
    if (!obj || !measured) return;
    const fit = Math.min(1, DIAL_SCREEN_MAX.width / metres(measured[0]), DIAL_SCREEN_MAX.height / metres(measured[1]));
    obj.scale.setScalar(fit);
    obj.position.set(0, 0, DIAL_PLATE_DEPTH + DIAL_KNOB_DEPTH + 0.002);
  }

  dispose(): void {
    if (this._entity) unregisterPressable(this._entity);
    this.undrag?.();
    this.untick?.();
    this.screenDoc?.dispose();
    this.screenEntity?.destroy();
    this.caption?.dispose();
    for (const m of [...this.meshes, ...(this.ticks.children as Mesh[])]) m.geometry.dispose();
    (this.print.material as MeshBasicMaterial).map?.dispose();
    (this.print.material as MeshBasicMaterial).dispose();
    for (const m of [this.plateMaterial, this.tickMaterial, this.knobMaterial, this.pointerMaterial]) m.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

/** A physical knob, for the room (Meta Horizon's Slider is `Slider`). */
export const Dial: SpatialComponent = (props) => new DialNode(props);
Dial.gestures = { near: ['grab', 'poke'], far: ['pinch-drag'] };
Dial.solid = true;

// ---------------------------------------------------------------------------
// Meta Horizon's panel controls: Toggle and Slider, for Cards and panels
// ---------------------------------------------------------------------------

/** A panel control's row: its caption, then the control (layout units). */
const PANEL_ROW_GAP = 16;

/** Toggle: Meta Horizon's switch beside its caption. A tap flips it. */
class HorizonToggleNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private backed: Backed | undefined;
  private row!: Container;
  private caption!: Text;
  private toggle!: HorizonToggle;
  private on = false;

  constructor(props: SpatialComponentProps) {
    this.props = props;
    this.on = isOn(props.component['value']);
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  get size(): { width: number; height: number } {
    const measured = this.backed?.root.size.peek();
    if (measured) return { width: metres(measured[0]), height: metres(measured[1]) };
    return { width: metres(DESIGN_WIDTH * 0.8), height: metres(BUTTON_HEIGHT) };
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this.caption = new Text({ text: str(this.props.component['label']), fontSize: font('body'), flexGrow: 1 });
    this.toggle = new HorizonToggle({ checked: this.on });
    this.row = new Container({ flexDirection: 'row', alignItems: 'center', gap: PANEL_ROW_GAP, minHeight: BUTTON_HEIGHT, minWidth: DESIGN_WIDTH * 0.6 });
    this.row.add(this.caption, this.toggle);
    this.backed = new Backed(this.row);
    const entity = ctx.createEntity(atDensity(this.backed.doc), parent);
    this._entity = entity;
    entity.addComponent(RayInteractable);
    entity.addComponent(PokeInteractable);
    registerPressable(entity, { onPressStart: () => this.flip() });
    keepPointerToSelf(entity); // on a Card, the control moves, not the Card
  }

  /** A tap: it flips, writes 'value' and sends the action once. */
  private flip(): void {
    this.on = !this.on;
    this.toggle.setProperties({ checked: this.on });
    playCue('tap', this._entity?.object3D);
    const binding = this.props.meta.getBinding('value');
    if (binding) this.props.onDataChange(binding.path, this.on);
    runAction(this.props, { value: this.on });
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    this.on = isOn(props.component['value']);
    this.caption.setProperties({ text: str(props.component['label']) });
    this.toggle.setProperties({ checked: this.on });
  }

  /** On a card: the card is its backing. */
  fitWidth(): void {
    this.backed?.drop();
  }

  dispose(): void {
    if (this._entity) unregisterPressable(this._entity);
    this.backed?.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

/**
 * A panel control's own light backing (Meta Horizon's panel) when it isn't on
 * a card: its dark words and thin parts are made for a card, and on the dark
 * room around it they vanished (14 Nov 2026: a toggle, a slider and a
 * progress bar on their own could hardly be seen). On a card (`fitWidth` is
 * called), the card is its backing and this one goes.
 */
class Backed {
  private outer: Panel | null;
  doc: UIKitDocument;

  constructor(private readonly inner: Container) {
    this.outer = new Panel({ paddingX: 18, paddingY: 12, borderRadius: 18 });
    this.outer.add(inner);
    this.doc = new UIKitDocument(this.outer);
  }

  /** What is drawn: the backing, or, on a card, the control alone. */
  get root(): Container {
    return this.outer ?? this.inner;
  }

  get backed(): boolean {
    return this.outer !== null;
  }

  /** On a card: no backing of its own. */
  drop(): void {
    if (!this.outer) return;
    const scaler = this.doc.parent;
    this.outer.remove(this.inner);
    this.doc.dispose();
    this.outer = null;
    this.doc = new UIKitDocument(this.inner);
    scaler?.add(this.doc);
  }

  dispose(): void {
    this.doc.dispose();
  }
}

/** Width of a slider's track on a card, layout units. */
const SLIDER_WIDTH = Math.round(DESIGN_WIDTH * 0.85);

/**
 * Slider: Meta Horizon's large slider under its caption, the value on its
 * rounded handle. Pinch or
 * touch it and move along the track: the value goes where the hand is on the
 * track (Horizon's own drag), clicking at each step, written as it moves;
 * the action goes once on release, and what the hand did as it left is
 * undone, as on the knob.
 *
 * Horizon's slider keeps the pointer events of its drag to itself, so IWSDK
 * never sees it pressed: the hold is followed on the slider instead (its
 * values while held, and the pointer leaving it).
 */
class SliderNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private backed: Backed | undefined;
  private column!: Container;
  private caption!: Text;
  private slider!: HorizonSlider;
  private range: DialRange;
  private value: number;
  private holding = false;
  private grabbedAt = 0;
  private steps: Array<{ at: number; value: number }> = [];
  private clock = 0;
  private untick: (() => void) | undefined;
  private readonly released = () => this.letGo();

  constructor(props: SpatialComponentProps) {
    this.props = props;
    this.range = dialRangeOf(props.component);
    this.value = snapDialValue(props.component['value'], this.range);
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  get size(): { width: number; height: number } {
    const measured = this.backed?.root.size.peek();
    if (measured) return { width: metres(measured[0]), height: metres(measured[1]) };
    return { width: metres(SLIDER_WIDTH), height: metres(BUTTON_HEIGHT * 2) };
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this.caption = new Text({ text: str(this.props.component['label']), fontSize: font('body'), flexGrow: 1 });
    const top = new Container({ flexDirection: 'row', alignItems: 'center', gap: PANEL_ROW_GAP, width: SLIDER_WIDTH });
    top.add(this.caption);
    // Horizon's large slider: a rounded handle wide enough to take hold of easily, with the value on it.
    this.slider = new HorizonSlider({
      size: 'lg',
      valueFormat: this.format(),
      value: this.value,
      min: this.range.min,
      max: this.range.max,
      step: this.range.step,
      width: SLIDER_WIDTH,
      onValueChange: (value: number) => this.handTo(value),
    });
    // Its own drag ends here (Horizon stops the release going further up).
    this.slider.addEventListener('pointerup', this.released);
    this.slider.addEventListener('pointercancel', this.released);
    this.column = new Container({ flexDirection: 'column', gap: 8, paddingY: 8 });
    this.column.add(top, this.slider);
    this.backed = new Backed(this.column);
    const entity = ctx.createEntity(atDensity(this.backed.doc), parent);
    this._entity = entity;
    entity.addComponent(RayInteractable);
    entity.addComponent(PokeInteractable);
    keepPointerToSelf(entity); // on a Card, the control moves, not the Card
    this.untick = registerTicker(({ dt }) => { this.clock += dt; });
  }

  /** The value as the slider shows it (on its handle and at its ends), to the step's decimal places. */
  private format(): (value: number) => string {
    const range = this.range;
    return (value: number) => formatDialValue(value, range);
  }

  /** Horizon's slider says where the hand is on the track (the first time, it was just taken). */
  private handTo(raw: number): void {
    if (!this.holding) {
      this.holding = true;
      this.grabbedAt = this.value;
      this.steps = [];
    }
    const value = snapDialValue(raw, this.range);
    if (value === this.value) return;
    this.steps.push({ at: this.clock, value });
    this.setValue(value);
    playCue('detent', this._entity?.object3D);
  }

  private setValue(value: number): void {
    this.value = value;
    this.slider.setProperties({ value });
    const binding = this.props.meta.getBinding('value');
    if (binding) this.props.onDataChange(binding.path, value);
  }

  private letGo(): void {
    if (!this.holding) return;
    this.holding = false;
    const kept = settledDialValue(this.steps, this.clock, this.grabbedAt);
    if (kept !== this.value) this.setValue(kept);
    if (this.value !== this.grabbedAt) runAction(this.props, { value: this.value });
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    this.range = dialRangeOf(props.component);
    if (!this.holding) this.value = snapDialValue(props.component['value'], this.range);
    this.caption.setProperties({ text: str(props.component['label']) });
    this.slider.setProperties({ value: this.value, min: this.range.min, max: this.range.max, step: this.range.step, valueFormat: this.format() });
  }

  /** On a card: the card is its backing. */
  fitWidth(): void {
    this.backed?.drop();
  }

  dispose(): void {
    this.slider?.removeEventListener('pointerup', this.released);
    this.slider?.removeEventListener('pointercancel', this.released);
    this.untick?.();
    this.backed?.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

// ---------------------------------------------------------------------------
// ProgressBar: Meta Horizon's progress bar, a number against its limit
// ---------------------------------------------------------------------------

/** A progress bar's fill when the value is over its limit: the urgent card colour. */
const PROGRESS_OVER = TONES['urgent']!.accent;

/**
 * ProgressBar: Meta Horizon's progress bar under its caption and "5 of 6".
 * It only shows; how full it is comes from its value and max (bound to the
 * data model, so it changes the moment the data does). Over its limit it is
 * full and turns the urgent colour.
 */
class ProgressBarNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private backed: Backed | undefined;
  private column!: Container;
  private caption!: Text;
  private readout!: Text;
  private bar!: HorizonProgressBar;
  private fillColor: string | undefined;

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  get size(): { width: number; height: number } {
    const measured = this.backed?.root.size.peek();
    if (measured) return { width: metres(measured[0]), height: metres(measured[1]) };
    return { width: metres(SLIDER_WIDTH), height: metres(BUTTON_HEIGHT) };
  }

  /** Whether it is over its limit (for tests). */
  get isOver(): boolean {
    return progressOf(this.props.component['value'], this.props.component['max']).over;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this.caption = new Text({ text: str(this.props.component['label']), fontSize: font('body'), flexGrow: 1 });
    this.readout = new Text({ text: '', fontSize: font('body'), fontWeight: 'bold' });
    const top = new Container({ flexDirection: 'row', alignItems: 'center', gap: PANEL_ROW_GAP, width: SLIDER_WIDTH });
    top.add(this.caption, this.readout);
    this.bar = new HorizonProgressBar({ value: 0, width: SLIDER_WIDTH });
    this.column = new Container({ flexDirection: 'column', gap: 8, paddingY: 8 });
    this.column.add(top, this.bar);
    this.backed = new Backed(this.column);
    this._entity = ctx.createEntity(atDensity(this.backed.doc), parent);
    this.show();
  }

  private show(): void {
    const c = this.props.component;
    const progress = progressOf(c['value'], c['max']);
    this.caption.setProperties({ text: str(c['label']) });
    this.readout.setProperties({ text: progress.readout });
    this.bar.setProperties({ value: progress.percent });
    const fill = progress.over ? PROGRESS_OVER : undefined;
    if (fill !== this.fillColor) {
      this.fillColor = fill;
      this.bar.fill.setProperties({ backgroundColor: fill });
    }
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    this.show();
  }

  /** On a card: the card is its backing. */
  fitWidth(): void {
    this.backed?.drop();
  }

  dispose(): void {
    this.backed?.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

// ---------------------------------------------------------------------------
// Text: a line or paragraph, sized by its role
// ---------------------------------------------------------------------------

/** Longest line of text before it wraps, layout units (about 0.35 m at the reference distance). */
const TEXT_MAX_WIDTH = 560;

function textRole(value: unknown): TextRole {
  return isTextRole(value) ? value : 'body';
}

/** Words with runs of spaces and line breaks made one space, as UIKit lays them out (so its line breaks index them). */
const collapsed = (text: string): string => text.replace(/[\t\n ]+/g, ' ').trim();

class TextNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private doc: UIKitDocument | undefined;
  /** A light Horizon panel behind the text, or, inside a card, a plain box (the card is the backing). */
  private panel!: Container;
  private text!: Text;
  /** Inside a card: how wide it may be, metres. */
  private widest: number | undefined;
  /** Flowing round a picture: the picture's size and side (see wrapAround); null when not. */
  private hole: { width: number; height: number; side: FloatSide } | null = null;
  /** What it was last wrapped for, so it is measured again only on a change. */
  private wrapKey = '';
  /** Where the paragraph splits, under the picture: undefined until measured, null when it all fits beside. */
  private split: number | null | undefined = undefined;
  /** The words under the picture, once split. */
  private rest: Text | undefined;
  /** The measure last seen (lines and height), to split only once it is steady. */
  private seen = '';
  private untick: (() => void) | undefined;
  /**
   * On a card whose page scrolls: its lines, each its own Text (split at
   * UIKit's own breaks), so the card scrolls it a whole line at a time and
   * shows only the lines in view, the same for every paragraph (22 Nov 2026: a
   * long recipe method hung below the card, then vanished, leaving the card
   * blank, once scrolled past its top).
   */
  private byLines = false;
  private lineTexts: Text[] = [];
  private lineShown: boolean[] = [];
  private linesSeen = '';

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  /** On a card: scroll by its lines (true, on a page that scrolls) or as one paragraph. */
  scrollByLines(on: boolean): void {
    if (on && this.hole) on = false; // flowing round a picture, it is split there instead
    if (on === this.byLines) return;
    this.byLines = on;
    this.linesSeen = '';
    if (on) this.untick ??= registerTicker(() => this.tick());
    else this.joinLines();
  }

  /** Each line's span from its top, metres, once split; null while it is one paragraph. */
  lineSpans(): ListItemSpan[] | null {
    if (this.lineTexts.length === 0) return null;
    const total = this.panel?.size.peek()?.[1];
    const each = total ? metres(total) / this.lineTexts.length : 0;
    let at = 0;
    return this.lineTexts.map((line) => {
      const h = line.size.peek()?.[1];
      const length = h ? metres(h) : each;
      const span = { start: at, length };
      at += length;
      return span;
    });
  }

  /** Shows the lines in view, hiding the rest (their room is kept, so nothing moves). */
  showLines(shown: readonly boolean[]): void {
    this.lineTexts.forEach((line, i) => {
      const on = shown[i] ?? false;
      if (this.lineShown[i] === on) return;
      this.lineShown[i] = on;
      line.setProperties({ visibility: on ? 'visible' : 'hidden' });
    });
  }

  private tick(): void {
    this.measureWrap();
    this.measureLines();
  }

  /** Once laid out as one paragraph (and steady for a frame), split it into its lines. */
  private measureLines(): void {
    if (!this.byLines || this.lineTexts.length > 0 || this.hole || !this.text) return;
    const lines = (this.text as unknown as { textLayout?: { peek(): { lines: Array<{ charIndexOffset: number }> } | undefined } }).textLayout?.peek()?.lines;
    const height = this.text.size.peek()?.[1];
    if (!lines || lines.length < 2 || !height) return;
    const seen = `${lines.length}|${height.toFixed(2)}`;
    if (seen !== this.linesSeen) {
      this.linesSeen = seen;
      return;
    }
    const full = collapsed(str(this.props.component['text']));
    const role = textRole(this.props.component['variant']);
    const starts = lines.map((l) => l.charIndexOffset);
    this.panel.setProperties({ flexDirection: 'column' });
    this.text.setProperties({ display: 'none' });
    this.lineTexts = starts.map((start, i) => {
      const line = new Text({
        text: full.slice(start, starts[i + 1] ?? full.length).trim(),
        fontSize: font(role),
        fontWeight: role === 'body' || role === 'caption' ? 'normal' : 'bold',
        color: role === 'caption' ? '#555555' : '#1f1f1f',
        // Each exactly a line high, so the lines take the paragraph's room.
        height: height / lines.length,
      });
      this.panel.add(line);
      return line;
    });
    this.lineShown = [];
  }

  /** Back to one paragraph. */
  private joinLines(): void {
    if (this.lineTexts.length === 0) return;
    for (const line of this.lineTexts) {
      this.panel.remove(line);
      (line as unknown as { dispose?(): void }).dispose?.();
    }
    this.lineTexts = [];
    this.lineShown = [];
    this.linesSeen = '';
    this.text?.setProperties({ display: 'flex' });
  }

  /** A heading (h1 to h5) never ends a column a tall column flows into. */
  get keepsWithNext(): boolean {
    return /^h[1-5]$/.test(textRole(this.props.component['variant']));
  }

  get size(): { width: number; height: number } {
    const measured = this.panel?.size.peek();
    // Flowing round a picture: as wide as its column (the picture is in it), at least as tall as the picture.
    if (this.hole && this.widest !== undefined) {
      const height = measured ? metres(measured[1]) : metres(font(textRole(this.props.component['variant'])) * 1.6);
      return { width: this.widest, height: Math.max(height, this.hole.height) };
    }
    if (measured) return { width: metres(measured[0]), height: metres(measured[1]) };
    // Before its first layout: an estimate, wrapped to its card's column when it is in one.
    const size = font(textRole(this.props.component['variant']));
    const long = size * str(this.props.component['text']).length * 0.55;
    const widest = this.widest !== undefined ? Math.min(TEXT_MAX_WIDTH, units(this.widest)) : TEXT_MAX_WIDTH;
    const lines = Math.max(1, Math.ceil(long / widest));
    return { width: metres(Math.min(widest, long)), height: metres(size * 1.2 * lines + size * 0.4) };
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    const c = this.props.component;
    const role = textRole(c['variant']);
    this.text = new Text({
      text: str(c['text']),
      fontSize: font(role),
      fontWeight: role === 'body' || role === 'caption' ? 'normal' : 'bold',
      color: role === 'caption' ? '#555555' : '#1f1f1f',
    });
    // A light backing keeps text readable on any wall or table (passthrough shows the real room).
    this.panel = new Panel({ maxWidth: TEXT_MAX_WIDTH, paddingX: 16, paddingY: 10, borderRadius: 14 });
    this.panel.add(this.text);
    this.doc = new UIKitDocument(this.panel);
    this._entity = ctx.createEntity(atDensity(this.doc), parent);
    // Loose words (a title, a label under a piece) turn back to read from the user when a surface
    // lying flat is spun (see SurfaceView.turnText); words on a card stay on the card.
    this._entity.object3D!.userData['freesailFacesUser'] = true;
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    const role = textRole(props.component['variant']);
    this.text.setProperties({ fontSize: font(role) });
    this.rest?.setProperties({ fontSize: font(role) });
    this.joinLines();
    if (this.hole) this.wrapAround(this.hole);
    else this.text.setProperties({ text: str(props.component['text']) });
  }

  /** Whether it has words to flow round a picture. */
  get hasWords(): boolean {
    return str(this.props.component['text']).trim() !== '';
  }

  /**
   * On a card, flow round a picture on one side (`hole`, metres) or not
   * (null): its first lines beside the picture, narrower; the rest at full
   * width under it. Where the lines break is measured once laid out (UIKit's
   * own breaks, never mid-word), and the paragraph split there.
   */
  wrapAround(hole: { width: number; height: number; side: FloatSide } | null): void {
    const full = collapsed(str(this.props.component['text']));
    const key = hole && this.widest !== undefined ? `${hole.width.toFixed(4)}|${hole.height.toFixed(4)}|${hole.side}|${this.widest.toFixed(4)}|${full}` : '';
    if (key === this.wrapKey) return;
    this.wrapKey = key;
    this.hole = key ? hole : null;
    this.split = undefined;
    this.seen = '';
    this.applyWrap();
  }

  /** Its height beside a picture, at least (metres): the picture's. */
  get wrapsHeight(): number {
    return this.hole?.height ?? 0;
  }

  private applyWrap(): void {
    if (!this.text) return;
    const full = collapsed(str(this.props.component['text']));
    const hole = this.hole;
    if (!hole || this.widest === undefined) {
      this.text.setProperties({ text: full, marginLeft: 0, marginRight: 0, minHeight: 0 });
      this.rest?.setProperties({ text: '', display: 'none' });
      if (this.widest !== undefined) this.panel.setProperties({ width: undefined });
      return;
    }
    const margin = Math.round(units(hole.width + FLOAT_GAP));
    this.panel.setProperties({ width: Math.floor(units(this.widest)), flexDirection: 'column' });
    const split = this.split;
    const beside = split === undefined || split === null ? full : full.slice(0, split).trimEnd();
    this.text.setProperties({
      text: beside,
      marginLeft: hole.side === 'left' ? margin : 0,
      marginRight: hole.side === 'right' ? margin : 0,
      // Measured first at its own height (its line height comes from it); then at least the picture's.
      minHeight: split === undefined ? 0 : Math.ceil(units(hole.height)),
    });
    if (typeof split === 'number') {
      if (!this.rest) {
        const role = textRole(this.props.component['variant']);
        this.rest = new Text({ text: '', fontSize: font(role), fontWeight: role === 'body' || role === 'caption' ? 'normal' : 'bold', color: role === 'caption' ? '#555555' : '#1f1f1f' });
        this.panel.add(this.rest);
      }
      this.rest.setProperties({ text: full.slice(split).trimStart(), display: 'flex' });
    } else {
      this.rest?.setProperties({ text: '', display: 'none' });
    }
    this.untick ??= registerTicker(() => this.tick());
  }

  /** Once the paragraph is laid out beside the picture (and steady for a frame), split it under the picture. */
  private measureWrap(): void {
    if (!this.hole || this.split !== undefined) return;
    const lines = (this.text as unknown as { textLayout?: { peek(): { lines: Array<{ charIndexOffset: number }> } | undefined } }).textLayout?.peek()?.lines;
    const height = this.text.size.peek()?.[1];
    if (!lines || lines.length === 0 || !height) return;
    const seen = `${lines.length}|${height.toFixed(2)}`;
    if (seen !== this.seen) {
      this.seen = seen;
      return;
    }
    this.split = floatSplit(lines.map((l) => l.charIndexOffset), metres(height) / lines.length, this.hole.height);
    this.applyWrap();
  }

  /** Inside a card: wrap to its width, with no backing of its own (the card is the backing). */
  fitWidth(width: number): void {
    this.widest = width;
    const obj = this._entity?.object3D;
    if (obj) {
      obj.userData['freesailFacesUser'] = false;
      obj.rotation.z = 0;
    }
    const maxWidth = Math.floor(units(width));
    if (!(this.panel instanceof Panel)) {
      if (this.panel.properties.peek().maxWidth !== maxWidth) this.joinLines();
      this.panel.setProperties({ maxWidth });
      return;
    }
    const scaler = this.doc?.parent;
    this.panel.remove(this.text);
    this.doc?.dispose();
    this.panel = new Container({ maxWidth });
    this.panel.add(this.text);
    this.doc = new UIKitDocument(this.panel);
    scaler?.add(this.doc);
  }

  dispose(): void {
    this.untick?.();
    this.doc?.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

export const TextComponent: SpatialComponent = (props) => new TextNode(props);
TextComponent.gestures = 'display-only';

// ---------------------------------------------------------------------------
// Image: a picture, sized by its role
// ---------------------------------------------------------------------------

function mediaRole(value: unknown): MediaRole {
  return isMediaRole(value) ? value : 'mediumFeature';
}

/** A rounded rectangle, metres, centred, its UVs across it (0..1): the face a picture is drawn on. */
function pictureFace(width: number, height: number, radius: number): BufferGeometry {
  const g = new ShapeGeometry(roundedRect(width, height, Math.max(0, Math.min(radius, width / 2, height / 2))), 6);
  const pos = g.getAttribute('position');
  const uv = g.getAttribute('uv');
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / width + 0.5, pos.getY(i) / height + 0.5);
  uv.needsUpdate = true;
  return g;
}

/** How far a picture sits in front of what it lies on, metres: clear of the card's face. */
const PICTURE_LIFT = 0.0006;

/**
 * A picture. Drawn as a plain, opaque textured face (the way pieces carry
 * pictures), not UIKit's Image: in the headset UIKit's image was laid out
 * (its space was kept) but never drawn, while the same page showed it outside
 * VR (14 Nov 2026). Opaque, it writes depth, so whatever it lies on never
 * covers it.
 */
class ImageNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private readonly material = new MeshBasicMaterial({ toneMapped: false });
  private readonly face: Mesh<BufferGeometry, MeshBasicMaterial> = new Mesh(new PlaneGeometry(1, 1) as BufferGeometry, this.material);
  /** The picture, once it is in. */
  private picture: Texture | null = null;
  /** The URL being shown (or loaded). */
  private url = '';
  /** What the face was last drawn for, so it is rebuilt only on a change. */
  private drawn = '';
  /** The widest it may be, inside a card (metres). */
  private widest = Infinity;
  /** Floating beside words on a card: the widest it is drawn (metres); null when it stands alone. */
  private floatMax: number | null = null;
  /** In a gallery's cell on a card: it fills the cell (no card share). */
  private inCell = false;

  constructor(props: SpatialComponentProps) {
    this.props = props;
    this.face.visible = false;
    this.face.position.z = PICTURE_LIFT;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  /** Its role's size, or less inside a card (no more than CARD_CONTENT_SCALE of its width), or floating (metres). */
  private side(): number {
    return Math.min(mediaSize(mediaRole(this.props.component['variant'])) / 1000, this.widest * (this.inCell ? 1 : CARD_CONTENT_SCALE), this.floatMax ?? Infinity);
  }

  /** In a gallery's cell `width` wide (metres): as wide as the cell at most. */
  fillCell(width: number): void {
    this.inCell = true;
    this.widest = width;
    this.apply();
  }

  /** A small picture (an icon, an avatar, a small feature), which floats beside words that follow it on a card. */
  get floatable(): boolean {
    const role = mediaRole(this.props.component['variant']);
    return role === 'icon' || role === 'avatar' || role === 'smallFeature';
  }

  /** Float beside words, drawn no wider than `max` (metres), or stand alone (null). */
  floatAt(max: number | null): void {
    if (max === this.floatMax) return;
    this.floatMax = max;
    this.apply();
  }

  private fit(): string {
    return str(this.props.component['fit'], 'contain');
  }

  /** The box: its role's size on the longer side, the other from the picture (contain), or square. */
  get size(): { width: number; height: number } {
    const side = this.side();
    const fit = this.fit();
    const aspect = this.aspect();
    if (fit === 'cover' || fit === 'fill' || !aspect) return { width: side, height: side };
    return aspect >= 1 ? { width: side, height: side / aspect } : { width: side * aspect, height: side };
  }

  /** The picture's width over its height, once it has loaded; null before. */
  private aspect(): number | null {
    const picture = this.picture?.image as { width?: number; height?: number } | undefined;
    return picture?.width && picture.height ? picture.width / picture.height : null;
  }

  /** Take a loaded picture (the loader's, or a test's). */
  setPicture(texture: Texture | null): void {
    if (this.picture && this.picture !== texture) this.picture.dispose();
    this.picture = texture;
    if (texture) {
      texture.colorSpace = SRGBColorSpace;
      texture.anisotropy = 4;
      if (this.fit() === 'cover') cropToSquare(texture);
      texture.needsUpdate = true;
    }
    this.material.map = texture;
    this.material.needsUpdate = true;
    this.drawn = '';
    this.apply();
  }

  private load(): void {
    const url = str(this.props.component['url']);
    if (url === this.url) return;
    this.url = url;
    this.setPicture(null);
    // Pictures load through the DOM; outside a browser (tests) they are left unloaded.
    if (!url || !canLoadImages) return;
    pictureLoader.load(url, (texture) => {
      if (this.url !== url || !this._entity) {
        texture.dispose();
        return;
      }
      this.setPicture(texture);
    });
  }

  private apply(): void {
    const { width, height } = this.size;
    const role = mediaRole(this.props.component['variant']);
    const radius = role === 'avatar' ? Math.min(width, height) / 2 : role === 'icon' ? 0 : metres(12);
    const key = `${width.toFixed(4)}x${height.toFixed(4)}r${radius.toFixed(4)}`;
    if (key !== this.drawn) {
      this.drawn = key;
      this.face.geometry.dispose();
      this.face.geometry = pictureFace(width, height, radius);
    }
    // Hidden till the picture is in (its space is kept).
    this.face.visible = this.picture !== null;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    const group = new ThreeGroup();
    group.add(this.face);
    this._entity = ctx.createEntity(group, parent);
    this.apply();
    this.load();
  }

  update(props: SpatialComponentProps): void {
    const fitChanged = str(props.component['fit'], 'contain') !== this.fit();
    this.props = props;
    if (fitChanged && this.picture) this.setPicture(this.picture);
    this.load();
    this.apply();
  }

  fitWidth(width: number): void {
    this.widest = width;
    this.apply();
  }

  dispose(): void {
    this.url = '';
    this.picture?.dispose();
    this.picture = null;
    this.face.geometry.dispose();
    this.material.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

export const ImageComponent: SpatialComponent = (props) => new ImageNode(props);
ImageComponent.gestures = 'display-only';

// ---------------------------------------------------------------------------
// Ready-made components: well-known uses, built from the parts above, so the
// agent sends one component instead of composing the same tree every time
// ---------------------------------------------------------------------------

/** Props for a part a ready-made component builds from this catalog's own components. */
function partProps(parent: SpatialComponentProps, id: string, component: Record<string, unknown>): SpatialComponentProps {
  return { ...parent, component: { ...component, id } as A2UIComponent };
}

/** Lay parts out in a row, centred on `y`, with `gap` between them (metres). */
function layoutRow(parts: readonly SpatialNode[], y: number, gap: number): { width: number; height: number } {
  const widths = parts.map((p) => p.size?.width ?? 0.1);
  const width = widths.reduce((a, b) => a + b, 0) + gap * Math.max(0, parts.length - 1);
  let x = -width / 2;
  parts.forEach((part, i) => {
    if (part.entity) setLayoutPosition(part.entity, x + widths[i]! / 2, y, 0);
    x += widths[i]! + gap;
  });
  return { width, height: Math.max(0, ...parts.map((p) => p.size?.height ?? 0.05)) };
}

// Dialog: a question with answer buttons -------------------------------------

export interface ChoiceOption {
  label: string;
  value: string;
  variant?: string;
}

const YES_NO: ChoiceOption[] = [
  { label: 'Yes', value: 'yes', variant: 'positive' },
  { label: 'No', value: 'no', variant: 'negative' },
];

/** The answers a dialog offers: its own (2 to 4), or Yes and No. */
export function choiceOptions(value: unknown): ChoiceOption[] {
  if (!Array.isArray(value)) return YES_NO;
  const options = value
    .filter((o): o is ChoiceOption => !!o && typeof o.label === 'string' && typeof o.value === 'string')
    .slice(0, 4);
  return options.length >= 2 ? options : YES_NO;
}


/** Meta Horizon's Toggle: a switch on a panel. */
export const Toggle: SpatialComponent = (props) => new HorizonToggleNode(props);
Toggle.gestures = { near: ['poke'], far: ['pinch'] };
/** Meta Horizon's Slider: an amount on a panel. */
export const Slider: SpatialComponent = (props) => new SliderNode(props);
Slider.gestures = { near: ['poke'], far: ['pinch-drag'] };
/** Meta Horizon's ProgressBar: a number against its limit, shown only. */
export const ProgressBar: SpatialComponent = (props) => new ProgressBarNode(props);
ProgressBar.gestures = 'display-only';

/** Space between the title, the body and the buttons, and between buttons, metres. */
const CHOICE_GAP = 0.025;

class DialogNode implements SpatialNode {
  private props: SpatialComponentProps;
  private ctx!: SpatialMountContext;
  private _entity: Entity | undefined;
  private question: TextNode | undefined;
  private body: TextNode | undefined;
  private buttons: ButtonNode[] = [];
  private optionsKey = '';
  private untick: (() => void) | undefined;
  private _size = { width: 0.3, height: 0.12 };

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  get size(): { width: number; height: number } {
    return this._size;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this.ctx = ctx;
    this._entity = ctx.createEntity(new ThreeGroup(), parent);
    this.question = new TextNode(this.questionProps());
    this.question.mount(ctx, this._entity);
    this.syncBody();
    this.buildButtons();
    this.layout();
    // Text and buttons know their size only after their first layout: keep them arranged.
    this.untick = registerTicker(() => this.layout());
  }

  private questionProps(): SpatialComponentProps {
    return partProps(this.props, `${this.props.component.id}.title`, { component: 'Text', text: str(this.props.component['title']), variant: 'h5' });
  }

  /** The optional body line under the title: added, updated or removed as it comes and goes. */
  private syncBody(): void {
    const text = str(this.props.component['body']);
    const props = partProps(this.props, `${this.props.component.id}.body`, { component: 'Text', text, variant: 'body' });
    if (text && this.body) this.body.update(props);
    else if (text) {
      this.body = new TextNode(props);
      this.body.mount(this.ctx, this._entity!);
    } else if (this.body) {
      this.body.dispose();
      this.body = undefined;
    }
  }

  /**
   * Each answer is a Button. Picking it writes 'value' (when bound) and sends
   * the dialog's action with 'value' added.
   */
  private buttonProps(option: ChoiceOption, i: number): SpatialComponentProps {
    const event = (this.props.component['action'] as ServerActionShape | undefined)?.event;
    const parent = this.props;
    const props = partProps(parent, `${parent.component.id}.option${i}`, {
      component: 'Button',
      label: option.label,
      variant: option.variant ?? 'secondary',
      action: { event: { name: event?.name ?? '', context: { ...(event?.context ?? {}), value: option.value } } },
    });
    return {
      ...props,
      onAction: (name, context) => {
        const binding = parent.meta.getBinding('value');
        if (binding) parent.onDataChange(binding.path, option.value);
        parent.onAction(name, context);
      },
    };
  }

  private buildButtons(): void {
    for (const b of this.buttons) b.dispose();
    const options = choiceOptions(this.props.component['buttons']);
    this.optionsKey = JSON.stringify(options);
    this.buttons = options.map((o, i) => {
      const node = new ButtonNode(this.buttonProps(o, i));
      node.mount(this.ctx, this._entity!);
      // On the dialog: no backing of its own.
      node.fitWidth();
      return node;
    });
  }

  /** The title on top, the body under it, the answers in a row below, all centred. */
  private layout(): void {
    const q = this.question?.size ?? { width: 0, height: 0 };
    const b = this.body?.size ?? { width: 0, height: 0 };
    const bodyGap = this.body ? CHOICE_GAP / 2 : 0;
    const rowHeight = Math.max(0, ...this.buttons.map((n) => n.size.height));
    const height = q.height + bodyGap + b.height + CHOICE_GAP + rowHeight;
    const top = height / 2;
    if (this.question?.entity) setLayoutPosition(this.question.entity, 0, top - q.height / 2, 0);
    if (this.body?.entity) setLayoutPosition(this.body.entity, 0, top - q.height - bodyGap - b.height / 2, 0);
    const row = layoutRow(this.buttons, -height / 2 + rowHeight / 2, CHOICE_GAP);
    this._size = { width: Math.max(q.width, b.width, row.width), height };
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    this.question?.update(this.questionProps());
    this.syncBody();
    const options = choiceOptions(props.component['buttons']);
    if (JSON.stringify(options) !== this.optionsKey) this.buildButtons();
    else this.buttons.forEach((b, i) => b.update(this.buttonProps(options[i]!, i)));
  }

  dispose(): void {
    this.untick?.();
    this.question?.dispose();
    this.body?.dispose();
    for (const b of this.buttons) b.dispose();
    this.buttons = [];
    this._entity?.destroy();
    this._entity = undefined;
  }
}

export const Dialog: SpatialComponent = (props) => new DialogNode(props);
Dialog.gestures = { near: ['poke'], far: ['pinch'] };


export const xrCatalogComponents: Record<string, SpatialComponent> = {
  Column,
  Row,
  FluidGrid,
  List,
  Card,
  Piece,
  Slot,
  Socket,
  Button,
  PushButton,
  Toggle,
  Switch,
  Slider,
  ProgressBar,
  Dial,
  Dialog,
  Text: TextComponent,
  Image: ImageComponent,
};
