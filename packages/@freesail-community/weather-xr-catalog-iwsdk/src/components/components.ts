// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Weather XR catalog components (IWSDK implementation)
 *
 * The Weather Catalog's components for headsets, with the same names and
 * properties as in 2D, so an agent builds a weather view the same way for a
 * page and for a room. Panels are drawn with Meta's Horizon Kit
 * (@pmndrs/uikit-horizon), built in code and updated with setProperties();
 * the condition icons are small 3D models (see icon3d.ts), turning and
 * falling gently on a weather card and when `animated`. Containers and text
 * come from the Freesail XR catalog (Row, Column, Card, Text).
 *
 * Everything is laid out as seen from the reference distance (1 m); the
 * headset scales each surface for where it really is. All of it only shows:
 * nothing here is pressed or moved.
 */

import { Group, Mesh, MeshStandardMaterial, RingGeometry, Shape, ShapeGeometry, SphereGeometry, UIKitDocument, PlaneGeometry, type Entity } from '@iwsdk/core';
import { Container, Text } from '@pmndrs/uikit';
import { Panel, ProgressBar as HorizonProgressBar } from '@pmndrs/uikit-horizon';
import { textSize, type TextRole } from '@freesail/xr';
import { CARD_CONTENT_SCALE } from '@freesail/xr-catalog-iwsdk';
import { registerTicker, setLayoutPosition, type SpatialComponent, type SpatialComponentProps, type SpatialMountContext, type SpatialNode } from '@freesail/iwsdk';
import { includedComponents } from '../includes/generated-includes.js';
import { WeatherIcon3D } from './icon3d.js';
import {
  aqiBand,
  conditionLabel,
  formatTemp,
  iconSize,
  num,
  percent,
  severityLook,
  sunProgress,
  uvBand,
  windArrowAngle,
  type Band,
} from '../weather.js';

// ---------------------------------------------------------------------------
// Shared helpers (the XR catalog's density, so text sizes match its Text)
// ---------------------------------------------------------------------------

/** Layout units per dmm, as in the XR catalog. */
const UNITS_PER_DMM = 1.6;
const font = (role: TextRole, times = 1): number => Math.round(textSize(role) * UNITS_PER_DMM * times);
/**
 * Everything is drawn at a card's scale (17 Nov 2026): its words the sizes of
 * an A4 card's, and its forecast panel about as wide as one (it was 40%
 * bigger, its words larger than a card's beside it).
 */
const WEATHER_SCALE = CARD_CONTENT_SCALE;
/** Metres at the reference distance for layout units. */
const metres = (units: number): number => (units / UNITS_PER_DMM / 1000) * WEATHER_SCALE;
/** Layout units for metres at the reference distance. */
const units = (m: number): number => (m * 1000 * UNITS_PER_DMM) / WEATHER_SCALE;

/**
 * Every weather component looks the same (17 Nov 2026): one light grey
 * backing, all its words one dark grey, read clearly from across a room;
 * colour only in its pictures (the icons, bands and bars).
 */
const BACKING = '#e8e8e8';
const INK = '#2b2b2b';
const DARK = INK;
const MUTED = INK;
const PAD = 20;
/** How far in front of its panel a 3D part stands, metres. */
const IN_FRONT = 0.012;

const str = (value: unknown, fallback = ''): string => (value === undefined || value === null ? fallback : String(value));

/**
 * A panel's document at the catalog's density, with a group beside it for
 * 3D parts laid over the panel (its origin is the panel's middle).
 */
function panelGroup(doc: UIKitDocument): { group: Group; overlay: Group } {
  const scaler = new Group();
  scaler.scale.setScalar(metres(100));
  scaler.add(doc);
  const overlay = new Group();
  const group = new Group();
  group.add(scaler, overlay);
  return { group, overlay };
}

/**
 * A weather component drawn as one panel, with 3D parts over it. Subclasses
 * build the panel (`build`), fill it from the props (`show`) and place their
 * 3D parts once the panel's size is known (`arrange`, each frame: text is
 * measured a moment after it is set).
 */
abstract class WeatherPanel implements SpatialNode {
  protected props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private doc: UIKitDocument | undefined;
  protected root!: Container;
  protected overlay!: Group;
  private untick: (() => void) | undefined;

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  /** The panel's size, metres. */
  get size(): { width: number; height: number } {
    const measured = this.root?.size.peek();
    return measured ? { width: metres(measured[0]), height: metres(measured[1]) } : this.estimate();
  }

  protected abstract estimate(): { width: number; height: number };
  protected abstract build(): Container;
  protected abstract show(): void;
  /** Place 3D parts over the panel, `w` by `h` metres; `dt` seconds since the last frame. */
  protected arrange(_w: number, _h: number, _dt: number): void {}

  protected get c(): Record<string, unknown> {
    return this.props.component;
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this.root = this.build();
    this.doc = new UIKitDocument(this.root);
    const { group, overlay } = panelGroup(this.doc);
    this.overlay = overlay;
    this._entity = ctx.createEntity(group, parent);
    this.show();
    this.untick = registerTicker(({ dt }) => {
      const s = this.size;
      this.arrange(s.width, s.height, dt);
    });
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    this.show();
  }

  dispose(): void {
    this.untick?.();
    this.doc?.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

/** A light Horizon panel to hold readings (readable on any wall or table, and over passthrough). */
function readingPanel(width: number): Panel {
  return new Panel({ flexDirection: 'column', width, paddingX: PAD, paddingY: 16, gap: 8, borderRadius: 18, backgroundColor: BACKING });
}

// ---------------------------------------------------------------------------
// WeatherIcon: a condition as a small 3D model
// ---------------------------------------------------------------------------

class WeatherIconNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private readonly icon = new WeatherIcon3D();
  private untick: (() => void) | undefined;

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  get size(): { width: number; height: number } {
    // A quarter larger than in 2D: a room is seen from further off.
    const s = iconSize(this.props.component['size'], 'md') * 1.25;
    return { width: s, height: s };
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this._entity = ctx.createEntity(this.icon.object, parent);
    this.show();
  }

  private show(): void {
    const c = this.props.component;
    this.icon.setCondition(c['condition']);
    this.icon.setSize(this.size.width);
    const animated = c['animated'] === true || c['animated'] === 'true';
    if (animated && !this.untick) this.untick = registerTicker(({ dt }) => this.icon.tick(dt));
    if (!animated && this.untick) {
      this.untick();
      this.untick = undefined;
    }
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    this.show();
  }

  dispose(): void {
    this.untick?.();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

export const WeatherIcon: SpatialComponent = (props) => new WeatherIconNode(props);
WeatherIcon.gestures = 'display-only';

// ---------------------------------------------------------------------------
// WeatherCard: the place, the condition, the temperature and the details
// ---------------------------------------------------------------------------

const CARD_WIDTH = 360;
const CARD_PAD = 24;
/** The icon's place in the card's top right, layout units. */
const CARD_ICON = 130;

/** The room for the place's name, beside the icon, layout units. */
const CARD_NAME_ROOM = CARD_WIDTH - 2 * CARD_PAD - CARD_ICON - 12;

/**
 * A type size that lets `text` fit `room` (layout units) on its longest word,
 * from `largest` down to `smallest` (a long single word, such as a place's
 * name, can't wrap: it ran under the icon). Bold text is about 0.6 of its
 * size wide per character.
 */
export function fittedSize(text: string, room: number, largest: number, smallest: number): number {
  const longest = Math.max(1, ...text.split(/\s+/).map((w) => w.length));
  return Math.max(smallest, Math.min(largest, Math.floor(room / (longest * 0.6))));
}

class WeatherCardNode extends WeatherPanel {
  private location!: Text;
  private condition!: Text;
  private temperature!: Text;
  /** Feels like, humidity, wind: each shown only when given. */
  private details: Text[] = [];
  private readonly icon = new WeatherIcon3D();

  protected estimate() {
    return { width: metres(CARD_WIDTH), height: metres(300) };
  }

  protected build(): Container {
    this.location = new Text({ text: '', fontSize: font('h4'), fontWeight: 'bold' });
    this.condition = new Text({ text: '', fontSize: font('body'), opacity: 0.85 });
    const names = new Container({ flexDirection: 'column', flexGrow: 1, flexShrink: 1, gap: 4 });
    names.add(this.location, this.condition);
    const top = new Container({ flexDirection: 'row', alignItems: 'flex-start', gap: 12 });
    top.add(names, new Container({ width: CARD_ICON, height: CARD_ICON, flexShrink: 0 }));
    this.temperature = new Text({ text: '', fontSize: font('h1', 1.5), fontWeight: 'bold' });
    const details = new Container({ flexDirection: 'row', flexWrap: 'wrap', gap: 16 });
    this.details = [0, 1, 2].map(() => new Text({ text: '', fontSize: font('caption'), opacity: 0.9 }));
    details.add(...this.details);
    const card = new Container({ flexDirection: 'column', width: CARD_WIDTH, padding: CARD_PAD, gap: 8, borderRadius: 24, backgroundColor: BACKING });
    card.add(top, this.temperature, details);
    this.icon.setSize(metres(CARD_ICON));
    return card;
  }

  protected show(): void {
    const c = this.c;
    // The weather catalog's one look (its `background` is for 2D; a headset's weather all looks alike).
    const text = INK;
    const place = str(c['location'], 'Unknown');
    this.location.setProperties({ text: place, color: text, fontSize: fittedSize(place, CARD_NAME_ROOM, font('h4'), font('body')) });
    this.condition.setProperties({ text: conditionLabel(c['condition']), color: text });
    this.temperature.setProperties({ text: formatTemp(c['temperature'], c['unit']), color: text });
    // The details given, as the 2D card shows them.
    const lines: string[] = [];
    if (num(c['feelsLike']) !== undefined) lines.push(`Feels like ${formatTemp(c['feelsLike'], c['unit'], false)}`);
    if (percent(c['humidity']) !== undefined) lines.push(`Humidity ${percent(c['humidity'])}%`);
    if (num(c['windSpeed']) !== undefined) lines.push(`Wind ${num(c['windSpeed'])} ${str(c['windUnit'], 'km/h')}`);
    this.details.forEach((detail, i) => detail.setProperties({ text: lines[i] ?? '', color: text, display: lines[i] ? 'flex' : 'none' }));
    this.icon.setCondition(c['condition']);
    if (!this.icon.object.parent) this.overlay.add(this.icon.object);
  }

  protected override arrange(w: number, h: number, dt: number): void {
    // In the top right, where the card leaves room for it; gently moving.
    this.icon.object.position.set(w / 2 - metres(CARD_PAD + CARD_ICON / 2), h / 2 - metres(CARD_PAD + CARD_ICON / 2), IN_FRONT);
    this.icon.tick(dt);
  }
}

export const WeatherCard: SpatialComponent = (props) => new WeatherCardNode(props);
WeatherCard.gestures = 'display-only';

// ---------------------------------------------------------------------------
// ForecastRow: one day of a forecast
// ---------------------------------------------------------------------------

const ROW_WIDTH = 440;
const ROW_PAD_X = 14;
const ROW_DAY = 96;
const ROW_GAP = 12;
const ROW_ICON = 60;

class ForecastRowNode extends WeatherPanel {
  private day!: Text;
  private rain!: Text;
  private low!: Text;
  private high!: Text;
  private readonly icon = new WeatherIcon3D();
  /** Inside a ForecastPanel: no backing of its own (the panel is the backing). */
  private inPanel = false;

  protected estimate() {
    return { width: metres(ROW_WIDTH), height: metres(ROW_ICON + 16) };
  }

  nestedIn(parentType: string | null): void {
    const inPanel = parentType === 'ForecastPanel';
    if (inPanel === this.inPanel) return;
    this.inPanel = inPanel;
    this.root?.setProperties({ backgroundColor: inPanel ? undefined : BACKING });
  }

  protected build(): Container {
    this.day = new Text({ text: '', fontSize: font('body'), fontWeight: 'bold', color: DARK, width: ROW_DAY, flexShrink: 0 });
    const iconBox = new Container({ width: ROW_ICON, height: ROW_ICON, flexShrink: 0 });
    this.rain = new Text({ text: '', fontSize: font('caption'), color: INK, width: 56, flexShrink: 0 });
    this.low = new Text({ text: '', fontSize: font('caption'), color: MUTED, width: 46, flexShrink: 0 });
    // The day's range, cool to warm.
    // It takes the room the rest leaves (the row's width is fixed), so the high always fits after it.
    const bar = new Container({ flexDirection: 'row', flexGrow: 1, flexShrink: 1, minWidth: 24, height: 6, borderRadius: 3 });
    bar.add(new Container({ flexGrow: 1, height: 6, backgroundColor: '#74b9ff' }), new Container({ flexGrow: 1, height: 6, backgroundColor: '#e17055' }));
    this.high = new Text({ text: '', fontSize: font('body'), fontWeight: 'bold', color: DARK, flexShrink: 0 });
    const row = new Container({ flexDirection: 'row', alignItems: 'center', width: ROW_WIDTH, paddingX: ROW_PAD_X, paddingY: 8, gap: ROW_GAP, borderRadius: 16, backgroundColor: BACKING });
    row.add(this.day, iconBox, this.rain, this.low, bar, this.high);
    this.icon.setSize(metres(ROW_ICON));
    return row;
  }

  protected show(): void {
    const c = this.c;
    this.day.setProperties({ text: str(c['day']) });
    const rain = percent(c['precipitation']);
    this.rain.setProperties({ text: rain !== undefined && rain > 0 ? `${rain}%` : '' });
    this.low.setProperties({ text: formatTemp(c['low'] ?? 0, c['unit'], false) });
    this.high.setProperties({ text: formatTemp(c['high'] ?? 0, c['unit']) });
    this.icon.setCondition(c['condition']);
    if (!this.icon.object.parent) this.overlay.add(this.icon.object);
  }

  protected override arrange(w: number): void {
    // Its place after the day's name; still (a list of moving icons is too much).
    this.icon.object.position.set(-w / 2 + metres(ROW_PAD_X + ROW_DAY + ROW_GAP + ROW_ICON / 2), 0, IN_FRONT);
  }
}

export const ForecastRow: SpatialComponent = (props) => new ForecastRowNode(props);
ForecastRow.gestures = 'display-only';

// ---------------------------------------------------------------------------
// ForecastPanel: a titled panel holding ForecastRows
// ---------------------------------------------------------------------------

const FORECAST_PAD = 18;
const FORECAST_GAP = 6;

/**
 * A Horizon panel with a title, holding its rows one under another. The
 * panel grows to hold them (its room for them follows their sizes as they
 * settle).
 */
class ForecastPanelNode implements SpatialNode {
  private props: SpatialComponentProps;
  private _entity: Entity | undefined;
  private doc: UIKitDocument | undefined;
  private panel!: Panel;
  private title!: Text;
  private rowSpace!: Container;
  private children: SpatialNode[] = [];
  private untick: (() => void) | undefined;

  constructor(props: SpatialComponentProps) {
    this.props = props;
  }

  get entity(): Entity | undefined {
    return this._entity;
  }

  get size(): { width: number; height: number } {
    const measured = this.panel?.size.peek();
    return measured ? { width: metres(measured[0]), height: metres(measured[1]) } : { width: metres(ROW_WIDTH + 2 * FORECAST_PAD), height: metres(120) };
  }

  mount(ctx: SpatialMountContext, parent: Entity): void {
    this.title = new Text({ text: '', fontSize: font('h5'), fontWeight: 'bold', color: DARK });
    this.rowSpace = new Container({ width: ROW_WIDTH, height: 0 });
    this.panel = new Panel({ flexDirection: 'column', padding: FORECAST_PAD, gap: 10, borderRadius: 22, backgroundColor: BACKING });
    this.panel.add(this.title, this.rowSpace);
    this.doc = new UIKitDocument(this.panel);
    // Drawn before its rows: uikit's panels and words write no depth, so three.js orders them by
    // distance, and as the head moved the panel was drawn over its lower rows' words (as the Card's sheet).
    this.doc.renderOrder = -1;
    const { group } = panelGroup(this.doc);
    this._entity = ctx.createEntity(group, parent);
    this.show();
    this.untick = registerTicker(() => this.layout());
  }

  private show(): void {
    this.title.setProperties({ text: str(this.props.component['title'], 'Forecast') });
  }

  update(props: SpatialComponentProps): void {
    this.props = props;
    this.show();
  }

  layoutChildren(children: readonly SpatialNode[]): void {
    this.children = [...children];
    this.layout();
  }

  private layout(): void {
    const sizes = this.children.map((child) => child.size ?? { width: metres(ROW_WIDTH), height: metres(ROW_ICON + 16) });
    const total = sizes.reduce((sum, s) => sum + s.height, 0) + FORECAST_GAP / 1000 * Math.max(0, sizes.length - 1);
    const roomUnits = Math.ceil(units(total));
    const widest = Math.max(ROW_WIDTH, ...sizes.map((s) => Math.ceil(units(s.width))));
    this.rowSpace.setProperties({ height: roomUnits, width: widest });
    // The rows from just under the title, down: the room's top is the panel's top less its padding and the title.
    const { height } = this.size;
    const titleHeight = metres(this.title.size.peek()?.[1] ?? font('h5') * 1.4);
    let y = height / 2 - metres(FORECAST_PAD) - titleHeight - metres(10);
    this.children.forEach((child, i) => {
      const h = sizes[i]!.height;
      if (child.entity) setLayoutPosition(child.entity, 0, y - h / 2, 0.004);
      y -= h + FORECAST_GAP / 1000;
    });
  }

  dispose(): void {
    this.untick?.();
    this.doc?.dispose();
    this._entity?.destroy();
    this._entity = undefined;
  }
}

export const ForecastPanel: SpatialComponent = (props) => new ForecastPanelNode(props);
ForecastPanel.gestures = 'display-only';

// ---------------------------------------------------------------------------
// TemperatureDisplay: a temperature in large type
// ---------------------------------------------------------------------------

const TEMPERATURE_SIZES: Record<string, [TextRole, number]> = { sm: ['h4', 1], md: ['h2', 1], lg: ['h1', 1.2], xl: ['h1', 1.8] };

class TemperatureDisplayNode extends WeatherPanel {
  private text!: Text;

  protected estimate() {
    return { width: metres(160), height: metres(font('h1', 1.2) * 1.6) };
  }

  protected build(): Container {
    this.text = new Text({ text: '', fontWeight: 'bold', color: DARK });
    const panel = new Panel({ paddingX: 18, paddingY: 8, borderRadius: 16, backgroundColor: BACKING });
    panel.add(this.text);
    return panel;
  }

  protected show(): void {
    const c = this.c;
    const [role, times] = TEMPERATURE_SIZES[str(c['size'], 'lg').toLowerCase()] ?? TEMPERATURE_SIZES['lg']!;
    this.text.setProperties({ text: formatTemp(c['value'], c['unit']), fontSize: font(role, times), color: INK });
  }
}

export const TemperatureDisplay: SpatialComponent = (props) => new TemperatureDisplayNode(props);
TemperatureDisplay.gestures = 'display-only';

// ---------------------------------------------------------------------------
// WindIndicator: speed, direction (an arrow) and gusts
// ---------------------------------------------------------------------------

const WIND_ICON = 80;
let arrowGeometry: ShapeGeometry | null = null;
const arrowMaterial = new MeshStandardMaterial({ color: '#3d7bd9', emissive: '#3d7bd9', emissiveIntensity: 0.4 });

/** A flat arrow pointing up, about 1 long, made once. */
function arrowShape(): ShapeGeometry {
  if (arrowGeometry) return arrowGeometry;
  const s = new Shape();
  s.moveTo(0, 0.5);
  s.lineTo(0.32, 0.08);
  s.lineTo(0.11, 0.08);
  s.lineTo(0.11, -0.5);
  s.lineTo(-0.11, -0.5);
  s.lineTo(-0.11, 0.08);
  s.lineTo(-0.32, 0.08);
  s.closePath();
  arrowGeometry = new ShapeGeometry(s);
  return arrowGeometry;
}

class WindIndicatorNode extends WeatherPanel {
  private speed!: Text;
  private gusts!: Text;
  private readonly arrow = new Mesh(arrowShape(), arrowMaterial);
  private readonly windIcon = new WeatherIcon3D();

  protected estimate() {
    return { width: metres(300), height: metres(WIND_ICON + 32) };
  }

  protected build(): Container {
    this.speed = new Text({ text: '', fontSize: font('body'), fontWeight: 'bold', color: DARK });
    this.gusts = new Text({ text: '', fontSize: font('caption'), color: MUTED });
    const words = new Container({ flexDirection: 'column', gap: 4 });
    words.add(this.speed, this.gusts);
    const panel = new Panel({ flexDirection: 'row', alignItems: 'center', paddingX: PAD, paddingY: 16, gap: 14, borderRadius: 18, backgroundColor: BACKING });
    panel.add(new Container({ width: WIND_ICON, height: WIND_ICON, flexShrink: 0 }), words);
    this.arrow.scale.setScalar(metres(WIND_ICON) * 0.8);
    this.windIcon.setCondition('windy');
    this.windIcon.setSize(metres(WIND_ICON));
    return panel;
  }

  protected show(): void {
    const c = this.c;
    const unit = str(c['unit'], 'km/h');
    const direction = c['direction'] ? str(c['direction']).toUpperCase() : '';
    this.speed.setProperties({ text: `${num(c['speed']) ?? 0} ${unit}${direction ? `  ${direction}` : ''}` });
    const gusts = num(c['gustSpeed']);
    this.gusts.setProperties({ text: gusts !== undefined ? `Gusts up to ${gusts} ${unit}` : '' });
    // An arrow for a known direction (N up, as in 2D); wind streaks otherwise.
    const angle = windArrowAngle(direction);
    this.overlay.remove(this.arrow, this.windIcon.object);
    if (angle !== null) {
      this.arrow.rotation.z = angle;
      this.overlay.add(this.arrow);
    } else {
      this.overlay.add(this.windIcon.object);
    }
  }

  protected override arrange(w: number, _h: number, dt: number): void {
    const x = -w / 2 + metres(PAD + WIND_ICON / 2);
    this.arrow.position.set(x, 0, IN_FRONT / 2);
    this.windIcon.object.position.set(x, 0, IN_FRONT);
    this.windIcon.tick(dt);
  }
}

export const WindIndicator: SpatialComponent = (props) => new WindIndicatorNode(props);
WindIndicator.gestures = 'display-only';

// ---------------------------------------------------------------------------
// HumidityGauge: Meta Horizon's progress bar under the reading
// ---------------------------------------------------------------------------

const GAUGE_WIDTH = 300;

class HumidityGaugeNode extends WeatherPanel {
  private label!: Text;
  private value!: Text;
  private bar!: HorizonProgressBar;

  protected estimate() {
    return { width: metres(GAUGE_WIDTH + 2 * PAD), height: metres(90) };
  }

  protected build(): Container {
    this.label = new Text({ text: '', fontSize: font('caption'), color: MUTED, flexGrow: 1 });
    this.value = new Text({ text: '', fontSize: font('body'), fontWeight: 'bold', color: DARK });
    const top = new Container({ flexDirection: 'row', alignItems: 'center', width: GAUGE_WIDTH });
    top.add(this.label, this.value);
    this.bar = new HorizonProgressBar({ value: 0, width: GAUGE_WIDTH });
    const panel = readingPanel(GAUGE_WIDTH + 2 * PAD);
    panel.add(top, this.bar);
    return panel;
  }

  protected show(): void {
    const value = percent(this.c['value']) ?? 0;
    this.label.setProperties({ text: str(this.c['label'], 'Humidity') });
    this.value.setProperties({ text: `${value}%` });
    this.bar.setProperties({ value });
  }
}

export const HumidityGauge: SpatialComponent = (props) => new HumidityGaugeNode(props);
HumidityGauge.gestures = 'display-only';

// ---------------------------------------------------------------------------
// UVIndex and AirQuality: a reading, its band, and the scale it sits on
// ---------------------------------------------------------------------------

/**
 * A reading in its band: the label, a dot in the band's colour, the value
 * and the band's name, and under them the scale's bands with this one lit.
 */
abstract class BandedReading extends WeatherPanel {
  private label!: Text;
  private dot!: Container;
  private value!: Text;
  private bandName!: Text;
  private note!: Text;
  private segments: Container[] = [];

  protected abstract readonly scale: readonly Band[];
  protected abstract band(value: unknown): Band;
  protected abstract defaultLabel: string;
  protected noteText(): string {
    return '';
  }

  protected estimate() {
    return { width: metres(GAUGE_WIDTH + 2 * PAD), height: metres(120) };
  }

  protected build(): Container {
    this.label = new Text({ text: '', fontSize: font('caption'), color: MUTED });
    this.dot = new Container({ width: 22, height: 22, borderRadius: 11, flexShrink: 0 });
    this.value = new Text({ text: '', fontSize: font('h3'), fontWeight: 'bold', color: DARK });
    this.bandName = new Text({ text: '', fontSize: font('caption'), color: MUTED, flexShrink: 1 });
    const reading = new Container({ flexDirection: 'row', alignItems: 'center', gap: 12, width: GAUGE_WIDTH });
    reading.add(this.dot, this.value, this.bandName);
    const scale = new Container({ flexDirection: 'row', gap: 4, width: GAUGE_WIDTH });
    this.segments = this.scale.map((b) => new Container({ flexGrow: 1, height: 8, borderRadius: 4, backgroundColor: b.color }));
    scale.add(...this.segments);
    this.note = new Text({ text: '', fontSize: font('caption'), color: MUTED });
    const panel = readingPanel(GAUGE_WIDTH + 2 * PAD);
    panel.add(this.label, reading, scale, this.note);
    return panel;
  }

  protected show(): void {
    const band = this.band(this.c['value']);
    this.label.setProperties({ text: str(this.c['label'], this.defaultLabel) });
    this.dot.setProperties({ backgroundColor: band.color });
    this.value.setProperties({ text: str(num(this.c['value']) ?? 0) });
    this.bandName.setProperties({ text: band.label });
    this.segments.forEach((s, i) => s.setProperties({ opacity: this.scale[i]!.label === band.label ? 1 : 0.25 }));
    const note = this.noteText();
    this.note.setProperties({ text: note, display: note ? 'flex' : 'none' });
  }
}

const UV_SCALE = [0, 3, 6, 8, 11].map(uvBand);
const AQI_SCALE = [0, 51, 101, 151, 201, 301].map(aqiBand);

class UVIndexNode extends BandedReading {
  protected readonly scale = UV_SCALE;
  protected readonly defaultLabel = 'UV Index';
  protected band(value: unknown): Band {
    return uvBand(value);
  }
}

class AirQualityNode extends BandedReading {
  protected readonly scale = AQI_SCALE;
  protected readonly defaultLabel = 'Air Quality';
  protected band(value: unknown): Band {
    return aqiBand(value);
  }
  protected override noteText(): string {
    const pollutant = str(this.c['pollutant']);
    return pollutant ? `Main pollutant: ${pollutant}` : '';
  }
}

export const UVIndex: SpatialComponent = (props) => new UVIndexNode(props);
UVIndex.gestures = 'display-only';
export const AirQuality: SpatialComponent = (props) => new AirQualityNode(props);
AirQuality.gestures = 'display-only';

// ---------------------------------------------------------------------------
// WeatherAlert: a warning or advisory, coloured by severity
// ---------------------------------------------------------------------------

const ALERT_WIDTH = 420;

class WeatherAlertNode extends WeatherPanel {
  private edge!: Container;
  private badge!: Container;
  private mark!: Text;
  private title!: Text;
  private message!: Text;
  private expires!: Text;

  protected estimate() {
    return { width: metres(ALERT_WIDTH), height: metres(110) };
  }

  protected build(): Container {
    this.edge = new Container({ width: 8, alignSelf: 'stretch', borderRadius: 4, flexShrink: 0 });
    this.mark = new Text({ text: '!', fontSize: font('caption'), fontWeight: 'bold', color: '#ffffff' });
    this.badge = new Container({ width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', flexShrink: 0 });
    this.badge.add(this.mark);
    this.title = new Text({ text: '', fontSize: font('body'), fontWeight: 'bold', color: DARK, flexShrink: 1 });
    const heading = new Container({ flexDirection: 'row', alignItems: 'center', gap: 10 });
    heading.add(this.badge, this.title);
    this.message = new Text({ text: '', fontSize: font('caption'), color: INK });
    this.expires = new Text({ text: '', fontSize: font('caption'), color: MUTED });
    const words = new Container({ flexDirection: 'column', gap: 6, flexGrow: 1, flexShrink: 1 });
    words.add(heading, this.message, this.expires);
    const panel = new Container({ flexDirection: 'row', width: ALERT_WIDTH, padding: 16, gap: 14, borderRadius: 18, backgroundColor: BACKING });
    panel.add(this.edge, words);
    return panel;
  }

  protected show(): void {
    const c = this.c;
    const look = severityLook(c['severity']);
    this.edge.setProperties({ backgroundColor: look.accent });
    this.badge.setProperties({ backgroundColor: look.accent });
    this.mark.setProperties({ text: look.mark });
    this.title.setProperties({ text: str(c['title'], 'Alert') });
    const message = str(c['message']);
    this.message.setProperties({ text: message, display: message ? 'flex' : 'none' });
    const expires = str(c['expires']);
    this.expires.setProperties({ text: expires ? `Expires: ${expires}` : '', display: expires ? 'flex' : 'none' });
  }
}

export const WeatherAlert: SpatialComponent = (props) => new WeatherAlertNode(props);
WeatherAlert.gestures = 'display-only';

// ---------------------------------------------------------------------------
// SunriseSunset: the day's arc, the sun on it now, and the two times
// ---------------------------------------------------------------------------

const SUN_WIDTH = 340;
/** The arc's room under the label, layout units. */
const ARC_HEIGHT = 96;
const arcMaterial = new MeshStandardMaterial({ color: '#f29900', emissive: '#f29900', emissiveIntensity: 0.4 });
const horizonMaterial = new MeshStandardMaterial({ color: '#c8c3ba', emissive: '#c8c3ba', emissiveIntensity: 0.2 });
const sunMaterial = new MeshStandardMaterial({ color: '#ffc83d', emissive: '#ffb300', emissiveIntensity: 0.8 });

class SunriseSunsetNode extends WeatherPanel {
  private label!: Text;
  private rise!: Text;
  private set!: Text;
  private arc!: Mesh;
  private horizon!: Mesh;
  private sun!: Mesh;
  private radius = 0;

  protected estimate() {
    return { width: metres(SUN_WIDTH + 2 * PAD), height: metres(ARC_HEIGHT + 110) };
  }

  protected build(): Container {
    this.label = new Text({ text: 'Sunrise & Sunset', fontSize: font('caption'), color: MUTED });
    const time = (title: string) => {
      const value = new Text({ text: '', fontSize: font('body'), fontWeight: 'bold', color: DARK });
      const column = new Container({ flexDirection: 'column', alignItems: 'center', gap: 2 });
      column.add(new Text({ text: title, fontSize: font('caption'), color: MUTED }), value);
      return { column, value };
    };
    const rise = time('Sunrise');
    const set = time('Sunset');
    this.rise = rise.value;
    this.set = set.value;
    const times = new Container({ flexDirection: 'row', justifyContent: 'space-between', width: SUN_WIDTH });
    times.add(rise.column, set.column);
    const panel = readingPanel(SUN_WIDTH + 2 * PAD);
    panel.add(this.label, new Container({ width: SUN_WIDTH, height: ARC_HEIGHT }), times);
    // The arc: half a ring standing on the horizon, sized to the room left for it.
    this.radius = metres(Math.min(ARC_HEIGHT - 8, SUN_WIDTH / 2 - 30));
    this.arc = new Mesh(new RingGeometry(this.radius - 0.0012, this.radius + 0.0012, 48, 1, 0, Math.PI), arcMaterial);
    this.horizon = new Mesh(new PlaneGeometry(this.radius * 2.3, 0.0015), horizonMaterial);
    this.sun = new Mesh(new SphereGeometry(0.0075, 16, 12), sunMaterial);
    return panel;
  }

  protected show(): void {
    const c = this.c;
    this.rise.setProperties({ text: str(c['sunrise'], '--:--') });
    this.set.setProperties({ text: str(c['sunset'], '--:--') });
    if (!this.arc.parent) this.overlay.add(this.arc, this.horizon, this.sun);
  }

  protected override arrange(_w: number, h: number): void {
    // The arc's room is under the label: its bottom is the horizon.
    const labelHeight = metres(this.label.size.peek()?.[1] ?? font('caption') * 1.4);
    const base = h / 2 - metres(16) - labelHeight - metres(8) - metres(ARC_HEIGHT) + metres(4);
    this.arc.position.set(0, base, IN_FRONT / 3);
    this.horizon.position.set(0, base, IN_FRONT / 3);
    // The sun where it is now (left at sunrise, right at sunset); none while it is down or the time is unknown.
    const progress = sunProgress(this.c['sunrise'], this.c['sunset'], this.c['currentTime']);
    this.sun.visible = progress !== null;
    if (progress !== null) {
      const a = Math.PI * (1 - progress);
      this.sun.position.set(Math.cos(a) * this.radius, base + Math.sin(a) * this.radius, IN_FRONT / 2);
    }
  }
}

export const SunriseSunset: SpatialComponent = (props) => new SunriseSunsetNode(props);
SunriseSunset.gestures = 'display-only';

// ---------------------------------------------------------------------------

export const weatherXrCatalogComponents: Record<string, SpatialComponent> = {
  ...includedComponents,
  WeatherCard,
  ForecastRow,
  ForecastPanel,
  TemperatureDisplay,
  WeatherIcon,
  WindIndicator,
  HumidityGauge,
  UVIndex,
  WeatherAlert,
  SunriseSunset,
  AirQuality,
};
