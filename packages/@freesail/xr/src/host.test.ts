// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd., except the helm (moving a surface by its grab bar with a ship's wheel),
// which is Copyright (c) 2026 Shanmugam Sudalaimuthu
/**
 * XRHost with a fake platform and a fake transport: the rules every XR
 * renderer gets for free, tested once, with no headset or three.js.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { INVOKE_FUNCTION_RESPONSE, setComponentState, type SerializedSurface, type ThreadSupport, type A2UITransport, type CatalogId, type ComponentId, type DownstreamMessage, type Surface, type SurfaceId } from '@freesail/core';
import { NOTICE_LINGER, NOTICE_SETTLE } from './put-away.js';
import { moveRequest } from './invoke.js';
import type { InstanceInfo } from './render-tree.js';
import { MAX_BEHIND,
  XRHost,
  ASSISTANT_SURFACE,
  CHAT_SURFACE,
  NOTICE_SURFACE,
  type SurfaceContent,
  type SurfaceHandleView,
  type SurfaceView,
  type SurfaceViewOptions,
  type ViewerPose,
  type XRHostOptions,
  type XRPlatform,
} from './host.js';
import type { HandleState } from './surface-handle.js';
import { sightFloor } from './placement.js';
import { PlainCarry, CARRY_START } from './plain-carry.js';
import type { VoiceChannel } from '@freesail/voice';
/** How long a handler may keep its affordance up after a let-go (the helm's lingers up to 2 s): letGoOf waits this out. */
const AFTER_LET_GO = 2;
import { AIR_LEAN_DROP, FLAT_DROP, SLANT, SNAP_WALL_DISTANCE, tiltOf, type Tilt } from './handling.js';
import type { CapturedPhoto, PhotoCamera, PhotoMark } from './photo.js';
import { FLAT_MAX_DEPTH, overlapsOnSurface, surfacesConflict, TABLE_NEAREST, type SceneSurface, type SurfacePose } from './placement.js';
import type { Vec3 } from './math.js';
import { DEVICE_PROFILES, type GrantedFeatures } from './profiles.js';
import { clearGestures, emitGesture } from './gesture-events.js';
import { shiftForNewOrigin, shiftPoint } from './shift.js';

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

interface Sent { surfaceId: string; name: string; source: string; context: Record<string, unknown> }

class FakeTransport {
  sessionId = 'session-1';
  sent: Sent[] = [];
  private handlers = new Map<string, Array<(...args: unknown[]) => void>>();
  setEnvironmentProvider(): void {}
  on(event: string, fn: (...args: unknown[]) => void): () => void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]);
    return () => {};
  }
  emit(event: string, ...args: unknown[]): void {
    for (const fn of this.handlers.get(event) ?? []) fn(...args);
  }
  connects = 0;
  disconnects: boolean[] = [];
  connect(): void { this.connects++; }
  disconnect(clearSession = false): void { this.disconnects.push(clearSession); }
  registerSurface(): void {}
  async registerCatalogs(): Promise<void> {}
  errors: Array<{ surfaceId: string; code: string; message: string }> = [];
  async sendError(surfaceId: string, code: string, message: string): Promise<void> {
    this.errors.push({ surfaceId, code, message });
  }
  async sendAction(surfaceId: string, name: string, source: string, context: Record<string, unknown>): Promise<void> {
    this.sent.push({ surfaceId, name, source, context });
  }
  named(name: string): Sent[] {
    return this.sent.filter((s) => s.name === name);
  }
}

class FakeHandle implements SurfaceHandleView {
  held: Vec3 | null = null;
  state: HandleState = 'idle';
  at: Vec3 | null = null;
  visible = false;
  heldAt(): Vec3 | null { return this.held; }
  hover = false;
  hovered(): boolean { return this.hover; }
  upright = false;
  place(position: Vec3, _yaw: number, _scale: number, visible: boolean, upright = false): void { this.at = position; this.visible = visible; this.upright = upright; }
  setState(state: HandleState): void { this.state = state; }
  helm: { centre: Vec3; spin: number; visible: boolean; angle: number; facing: number; scale: number } | null = null;
  placeHelm(centre: Vec3, spin: number, scale: number, visible: boolean, angle = 0, facing = 0, locked = false, strain = 0, gather = 0): void { this.helm = { centre, spin, visible, angle, facing, scale }; this.locked = locked; this.strain = strain; this.gather = gather; }
  pitch: number | null = null;
  heldPitch(): number | null { return this.pitch; }
  pitch2: number | null = null;
  secondPitch(): number | null { return this.pitch2; }
  hub = false;
  hubPressed(): boolean { const pressed = this.hub; this.hub = false; return pressed; }
  cues: string[] = [];
  cue(sound: 'lock' | 'unlock' | 'creak' | 'break'): void { this.cues.push(sound); }
  second: Vec3 | null = null;
  secondHand(): Vec3 | null { return this.second; }
  broken = 0;
  breakHelm(): void { this.broken++; }
  saved = 0;
  saveHelm(): void { this.saved++; }
  gather = 0;
  strain = 0;
  locked = false;
}

class FakeView implements SurfaceView {
  pose: SurfacePose | null = null;
  scale = 0;
  renders = 0;
  disposed = false;
  info: SurfaceContent | undefined = { size: { width: 0.4, height: 0.3 } };
  readonly rootKey = 'root';
  readonly handle?: FakeHandle;
  constructor(readonly options: SurfaceViewOptions) {
    if (options.carriable) this.handle = new FakeHandle();
  }
  render(): void { this.renders++; }
  content(): SurfaceContent | undefined { return this.info; }
  resolved(key: string) { return { component: 'Board', props: { key }, scopeData: undefined }; }
  setPose(pose: SurfacePose, scale: number): void { this.pose = pose; this.scale = scale; }
  infos: Record<string, InstanceInfo> = {};
  instance(key: string): InstanceInfo | undefined { return this.infos[key]; }
  keyOf(ref: { componentId?: string; path?: string }): string | undefined {
    const keys = Object.entries(this.infos).filter(([, i]) => (ref.path !== undefined ? i.path === ref.path : i.componentId === ref.componentId)).map(([k]) => k);
    return keys.length === 1 ? keys[0] : undefined;
  }
  dispose(): void { this.disposed = true; }
  textTurn = 0;
  turnText(angle: number): void { this.textTurn = angle; }
}

class FakeCamera implements PhotoCamera {
  readonly fovDeg = 80;
  state: PhotoCamera['state'] = 'off';
  marks: Array<PhotoMark | null> = [];
  enable(): void { this.state = 'on'; }
  disable(): void { this.state = 'off'; }
  capture(markFor?: (aspect: number) => PhotoMark | null): CapturedPhoto | null {
    if (this.state !== 'on') return null;
    this.marks.push(markFor?.(4 / 3) ?? null);
    return { mimeType: 'image/jpeg', data: `PHOTO${this.marks.length}`, width: 1024, height: 768, takenAt: Date.now() };
  }
}

/** A table in front of the user, 0.75 m high, from 0.4 to 1.2 m away. */
const TABLE: SceneSurface = {
  id: 'table-1', kind: 'table', shape: 'horizontal', y: 0.75,
  footprint: [{ x: -0.6, z: -0.4 }, { x: 0.6, z: -0.4 }, { x: 0.6, z: -1.2 }, { x: -0.6, z: -1.2 }],
};

const VIEWER: ViewerPose = { head: { x: 0, y: 1.2, z: 0 }, forward: { x: 0, y: 0, z: -1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } };

/**
 * The hand has let go (`held` is null): the helm lingers (HELM_LINGER) to be
 * taken again; past that it lets go of the surface.
 */
function letGoOf(handle: { held: Vec3 | null }): void {
  handle.held = null;
  host.frame(1 / 60);
  // As long as the longer linger (after the bar's pinch), so the helm is gone either way.
  for (let t = 0; t <= AFTER_LET_GO + 0.1; t += 0.05) host.frame(0.05);
}

/**
 * Pinch a surface's grab bar (the hand at the bar) and carry it by the helm
 * until its centre is at `to` (world), the hand still pinching: lifted past the
 * give to start carrying, then steered (the surface keeps to the line from the
 * eyes through the wheel's centre, so the hand is moved by the miss, scaled).
 */
function carryTo(view: { handle?: { at: Vec3 | null; held: Vec3 | null }; pose: SurfacePose | null }, to: Vec3, frame: () => void): void {
  const h = view.handle!;
  const from = { ...h.at! };
  h.held = { ...from };
  frame();
  let hand = { ...from, y: from.y + 0.05 };
  h.held = { ...hand };
  frame();
  for (let i = 0; i < 80; i++) {
    const at = view.pose!.position;
    const miss = { x: to.x - at.x, y: to.y - at.y, z: to.z - at.z };
    if (Math.hypot(miss.x, miss.y, miss.z) < 0.002) break;
    hand = { x: hand.x + miss.x * 0.3, y: hand.y + miss.y * 0.3, z: hand.z + miss.z * 0.3 };
    h.held = { ...hand };
    frame();
  }
}
/** Where the user is now: VIEWER unless a test turns them. */
let viewerNow: ViewerPose = VIEWER;
/** The user turns around and steps back. */
function makeViewerTurn(): void {
  viewerNow = { head: { x: 0.5, y: 1.2, z: 1 }, forward: { x: 0, y: 0, z: 1 }, orientation: { x: 0, y: 1, z: 0, w: 0 } };
}

let transport: FakeTransport;
let camera: FakeCamera;
let views: Map<string, FakeView>;
let shown: Vec3[];
let host: XRHost;

function makeHost(options: Partial<XRHostOptions> = {}, overrides: Partial<XRPlatform> = {}): XRHost {
  const platform: XRPlatform = {
    start: () => {},
    stop: () => {},
    viewer: () => viewerNow,
    features: () => null,
    room: () => ({ surfaces: [TABLE], objects: [] }),
    createSurfaceView: (surface: Surface, opts: SurfaceViewOptions) => {
      const view = new FakeView(opts);
      views.set(surface.id as string, view);
      return view;
    },
    camera,
    showPoint: (at) => shown.push(at),
    ...overrides,
  };
  host = new XRHost({ catalogs: [], voice: false, tabChannel: null, createTransport: () => transport as unknown as A2UITransport, ...options }, platform);
  host.start();
  return host;
}

function agentSends(message: Record<string, unknown>): void {
  transport.emit('message', message as unknown as DownstreamMessage);
}

function createSurface(surfaceId: string, spatial: Record<string, unknown>): void {
  agentSends({ createSurface: { surfaceId, catalogId: 'test-catalog', spatial } });
}

beforeEach(() => {
  viewerNow = VIEWER;
  transport = new FakeTransport();
  camera = new FakeCamera();
  views = new Map();
  shown = [];
});

afterEach(() => {
  host?.stop();
  clearGestures();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------

describe('XRHost', () => {
  it('creates the assistant and conversation surfaces, which the user cannot carry away', () => {
    makeHost({ assistant: { spatial: { anchor: 'user', orientation: 'vertical' } } });
    expect(views.get(ASSISTANT_SURFACE)?.options.carriable).toBe(false);
    expect(views.get(CHAT_SURFACE)?.options.carriable).toBe(false);
  });

  it('places a surface the agent anchors to the table on that table, flat, and names the table in the environment', () => {
    makeHost();
    createSurface('cards', { anchor: 'table' });
    host.frame(1 / 60);
    const view = views.get('cards')!;
    expect(view.renders).toBe(1);
    expect(view.pose?.presentation).toBe('flat');
    expect(view.pose!.position.y).toBeCloseTo(0.75, 1);
    expect(view.scale).toBeGreaterThan(0);
    expect(host.environment().anchorTargets).toContainEqual({ id: 'table-1', kind: 'table' });
  });

  describe('when the headset\'s coordinates move (waking from sleep)', () => {
    /** Run frames until the room has been read again. */
    const readRoom = () => { for (let i = 0; i < 6; i++) host.frame(0.1); };
    // The table's frame, as a platform tracks it.
    const framed: SceneSurface = { ...TABLE, frame: { origin: { x: 0, y: 0.75, z: -0.8 }, yaw: 0 } };
    // The same table after the origin moved: everything turned a quarter and moved.
    const turn = shiftForNewOrigin({ x: 1, y: 0, z: 2 }, Math.PI / 2);
    const moved: SceneSurface = {
      ...framed,
      shape: 'horizontal',
      y: 0.75,
      footprint: TABLE.shape === 'horizontal' ? TABLE.footprint.map((p) => { const q = shiftPoint({ x: p.x, y: 0.75, z: p.z }, turn); return { x: q.x, z: q.z }; }) : [],
      frame: { origin: shiftPoint(framed.frame!.origin, turn), yaw: turn.yaw },
    };

    it('keeps cards on the same spot of the table, and a point on it, when the room reads at new coordinates', () => {
      vi.useFakeTimers();
      let room = { surfaces: [framed], objects: [] };
      makeHost({}, { room: () => room });
      createSurface('cards', { anchor: 'table' });
      host.frame(1 / 60);
      host.pointAt(VIEWER.head, { x: 0, y: -0.45, z: -0.9 });
      vi.advanceTimersByTime(200);
      createSurface('label', { anchor: 'point-1', orientation: 'vertical' });
      host.frame(1 / 60);
      const before = views.get('cards')!.pose!;
      const label = views.get('label')!.pose!;
      room = { surfaces: [moved], objects: [] };
      readRoom();
      const after = views.get('cards')!.pose!;
      const expected = shiftPoint(before.position, turn);
      expect(after.position.x).toBeCloseTo(expected.x, 5);
      expect(after.position.z).toBeCloseTo(expected.z, 5);
      expect(after.yaw).toBeCloseTo(before.yaw + turn.yaw, 5);
      // The point was on the table, so what stands beside it moved the same way.
      const labelExpected = shiftPoint(label.position, turn);
      expect(views.get('label')!.pose!.position.x).toBeCloseTo(labelExpected.x, 5);
      expect(views.get('label')!.pose!.position.z).toBeCloseTo(labelExpected.z, 5);
      vi.useRealTimers();
    });

    it('ignores a moment with no room at all, and believes the room again when it comes back', () => {
      let room: { surfaces: SceneSurface[]; objects: [] } = { surfaces: [framed], objects: [] };
      makeHost({}, { room: () => room });
      createSurface('cards', { anchor: 'table' });
      host.frame(1 / 60);
      const before = { ...views.get('cards')!.pose!.position };
      room = { surfaces: [], objects: [] };
      readRoom();
      readRoom();
      expect(views.get('cards')!.pose!.position).toEqual(before);
      expect(host.environment().anchorTargets).toContainEqual({ id: 'table-1', kind: 'table' });
    });

    it('with the new origin from the platform, moves everything at once, and the room read afterwards adds nothing', () => {
      let room = { surfaces: [framed], objects: [] };
      makeHost({}, { room: () => room });
      createSurface('cards', { anchor: 'table' });
      host.frame(1 / 60);
      const before = views.get('cards')!.pose!;
      host.originMoved({ position: { x: 1, y: 0, z: 2 }, yaw: Math.PI / 2 });
      room = { surfaces: [moved], objects: [] };
      host.frame(1 / 60);
      readRoom();
      const after = views.get('cards')!.pose!;
      const expected = shiftPoint(before.position, turn);
      expect(after.position.x).toBeCloseTo(expected.x, 5);
      expect(after.position.z).toBeCloseTo(expected.z, 5);
    });
  });

  it('a card beside a point stays there however many points come after, and never follows the user', () => {
    vi.useFakeTimers();
    let room: { surfaces: SceneSurface[]; objects: [] } = { surfaces: [TABLE], objects: [] };
    makeHost({}, { room: () => room });
    host.frame(1 / 60);
    host.pointAt(VIEWER.head, { x: 0, y: -0.45, z: -0.9 });
    vi.advanceTimersByTime(200);
    createSurface('mugcard', { anchor: 'point-1', orientation: 'vertical' });
    host.frame(1 / 60);
    const at = { ...views.get('mugcard')!.pose!.position };
    for (let i = 0; i < 8; i++) {
      host.pointAt(VIEWER.head, { x: 0.1 * i - 0.3, y: -0.45, z: -0.9 });
      vi.advanceTimersByTime(200);
    }
    // The room changes (a plane listed anew), and the user turns around.
    room = { surfaces: [{ ...TABLE, id: 'table-2' }], objects: [] };
    for (let i = 0; i < 6; i++) host.frame(0.1);
    makeViewerTurn();
    for (let i = 0; i < 6; i++) host.frame(0.1);
    expect(views.get('mugcard')!.pose!.position).toEqual(at);
    expect(transport.named('__spatial_placement_fallback')).toEqual([]);
    vi.useRealTimers();
  });

  it('a card on a table that the headset loses stays where it was in the room', () => {
    let room: { surfaces: SceneSurface[]; objects: [] } = { surfaces: [TABLE], objects: [] };
    makeHost({}, { room: () => room });
    createSurface('cards', { anchor: 'table' });
    host.frame(1 / 60);
    const at = { ...views.get('cards')!.pose!.position };
    const wall: SceneSurface = { id: 'wall-1', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.5, z: -3 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 2, bottomY: 0, topY: 3 };
    room = { surfaces: [wall], objects: [] };
    for (let i = 0; i < 6; i++) host.frame(0.1);
    makeViewerTurn();
    for (let i = 0; i < 6; i++) host.frame(0.1);
    expect(views.get('cards')!.pose!.position).toEqual(at);
  });

  it('the same room listed in another order is not a change', () => {
    const wall: SceneSurface = { id: 'wall-1', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.5, z: -3 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 2, bottomY: 0, topY: 3 };
    let room: { surfaces: SceneSurface[]; objects: [] } = { surfaces: [TABLE, wall], objects: [] };
    makeHost({}, { room: () => room });
    transport.emit('stateChange', 'connected');
    for (let i = 0; i < 40; i++) host.frame(0.1);
    const reported = transport.named('__spatial_targets_changed').length;
    room = { surfaces: [wall, TABLE], objects: [] };
    for (let i = 0; i < 40; i++) host.frame(0.1);
    expect(transport.named('__spatial_targets_changed')).toHaveLength(reported);
  });

  describe('moving components', () => {
    const info = (componentId: string, type: string, parentKey: string | null, extra: Partial<InstanceInfo> & { accepts?: string[] } = {}): InstanceInfo => {
      const { accepts = [], ...rest } = extra;
      return { componentId, type, parentKey, props: {}, takes: (t) => accepts.includes(t.type), movable: false, room: Infinity, ...rest };
    };
    const tree = (surfaceId: string) => [...host.surfaceManager.getSurface(surfaceId)!.components.values()];
    const data = (surfaceId: string) => host.surfaceManager.getSurface(surfaceId)!.dataModel;

    function twoSurfaces(cardsScope: string, weekScope: string) {
      makeHost();
      transport.emit('stateChange', 'connected');
      createSurface('cards', { anchor: 'table' });
      createSurface('week', { anchor: 'wall' });
      agentSends({ updateComponents: { surfaceId: 'cards', components: [
        { id: 'root', component: 'Row', children: ['fruit', 'mum'] },
        { id: 'fruit', component: 'Card', moveScope: cardsScope, title: { path: '/fruit/title' }, detail: { path: '/shared/note' }, children: ['pic'] },
        { id: 'pic', component: 'Image', url: { path: '/fruit/picture' } },
        { id: 'mum', component: 'Card', title: 'Call mum', detail: { path: '/shared/note' } },
      ] } });
      agentSends({ updateDataModel: { surfaceId: 'cards', path: '/', value: { fruit: { title: 'Have some fruit', picture: 'p.png' }, shared: { note: 'tonight' } } } });
      agentSends({ updateComponents: { surfaceId: 'week', components: [
        { id: 'root', component: 'Row', children: ['sat'] },
        { id: 'sat', component: 'Card', acceptScope: weekScope, title: 'Sat 31', children: [] },
      ] } });
      const cards = views.get('cards')!;
      cards.infos = { root: info('root', 'Row', null, { accepts: ['Card'] }), fruit: info('fruit', 'Card', 'root', { movable: true, accepts: ['Card'] }) };
      views.get('week')!.infos = { sat: info('sat', 'Card', 'root', { movable: true, accepts: ['Card'] }) };
    }

    it('moves a card across surfaces with its components and the data only it uses; shared data is copied', () => {
      twoSurfaces('global', 'global');
      const move = host.moveComponent('cards', 'fruit', { surfaceId: 'week', key: 'sat' }, 0);
      expect(move).toEqual({ from: { surfaceId: 'cards', parent: 'root' }, to: { surfaceId: 'week', parent: 'sat', index: 0 } });
      // The parent says what it holds.
      expect(tree('week').find((c) => c.id === 'sat')).toMatchObject({ children: ['fruit'] });
      expect(tree('week').map((c) => c.id).sort()).toEqual(['fruit', 'pic', 'root', 'sat']);
      expect(tree('cards').find((c) => c.id === 'root')).toMatchObject({ children: ['mum'] });
      expect(tree('cards').map((c) => c.id).sort()).toEqual(['mum', 'root']);
      // Its data went with it and left null behind; the shared note was copied and kept.
      expect(data('week')).toMatchObject({ fruit: { title: 'Have some fruit', picture: 'p.png' }, shared: { note: 'tonight' } });
      expect(data('cards')).toMatchObject({ fruit: { title: null, picture: null }, shared: { note: 'tonight' } });
    });

    it('can say whether a move would be allowed without making it (for outlines while carrying)', () => {
      twoSurfaces('global', 'global');
      expect(host.canMoveComponent('cards', 'fruit', { surfaceId: 'week', key: 'sat' })).toBe(true);
      expect(tree('cards').find((c) => c.id === 'root')).toMatchObject({ children: ['fruit', 'mum'] });
      expect(tree('week').find((c) => c.id === 'sat')).toMatchObject({ children: [] });
      twoSurfaces('local', 'global');
      expect(host.canMoveComponent('cards', 'fruit', { surfaceId: 'week', key: 'sat' })).toBe(false);
    });

    it('refuses a move across surfaces unless both sides allow it, and changes nothing', () => {
      twoSurfaces('global', 'local');
      expect(host.moveComponent('cards', 'fruit', { surfaceId: 'week', key: 'sat' }, 0)).toBe('scope');
      expect(tree('cards').find((c) => c.id === 'root')).toMatchObject({ children: ['fruit', 'mum'] });
      expect(tree('week').find((c) => c.id === 'sat')).toMatchObject({ children: [] });
    });

    it('moves a list item into another list rendered with the same template, at the drop position', () => {
      makeHost();
      transport.emit('stateChange', 'connected');
      createSurface('board', { anchor: 'wall' });
      agentSends({ updateComponents: { surfaceId: 'board', components: [
        { id: 'root', component: 'Row', children: ['todo', 'done'] },
        { id: 'todo', component: 'Column', children: { componentId: 'task', path: '/todo' } },
        { id: 'done', component: 'Column', children: { componentId: 'task', path: '/done' } },
        { id: 'task', component: 'Card', title: { path: 'title' } },
      ] } });
      agentSends({ updateDataModel: { surfaceId: 'board', path: '/', value: { todo: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }], done: [{ id: 'c', title: 'C' }] } } });
      views.get('board')!.infos = {
        'task#b': info('task', 'Card', 'todo', { movable: true, path: '/todo/1' }),
        todo: info('todo', 'Column', 'root', { accepts: ['Card'] }),
        done: info('done', 'Column', 'root', { accepts: ['Card'] }),
      };
      const move = host.moveComponent('board', 'task#b', { surfaceId: 'board', key: 'done' }, 0);
      expect(move).toEqual({ from: { surfaceId: 'board', parent: 'todo' }, to: { surfaceId: 'board', parent: 'done', index: 0 } });
      expect(data('board')).toMatchObject({ todo: [{ id: 'a' }], done: [{ id: 'b' }, { id: 'c' }] });
    });

    it('moves a list item to another surface\'s list, drawn there by that surface\'s own template', () => {
      makeHost();
      transport.emit('stateChange', 'connected');
      createSurface('cards', { anchor: 'table' });
      createSurface('week', { anchor: 'wall' });
      agentSends({ updateComponents: { surfaceId: 'cards', components: [
        { id: 'root', component: 'FluidGrid', children: { componentId: 'compact', path: '/tasks' } },
        { id: 'compact', component: 'Card', moveScope: 'global', title: { path: 'title' } },
      ] } });
      agentSends({ updateDataModel: { surfaceId: 'cards', path: '/tasks', value: [{ id: 'bike', title: 'Fix the bike', detail: 'Pump the tyres' }] } });
      agentSends({ updateComponents: { surfaceId: 'week', components: [
        { id: 'root', component: 'Row', children: ['sun'] },
        { id: 'sun', component: 'Card', title: 'Sun 1', acceptScope: 'global', children: { componentId: 'detailed', path: '/days/sun' } },
        { id: 'detailed', component: 'Card', title: { path: 'title' }, detail: { path: 'detail' } },
      ] } });
      agentSends({ updateDataModel: { surfaceId: 'week', path: '/days', value: { sun: [] } } });
      views.get('cards')!.infos = { root: info('root', 'FluidGrid', null, { accepts: ['Card'] }), 'compact#bike': info('compact', 'Card', 'root', { movable: true, path: '/tasks/0' }) };
      views.get('week')!.infos = { sun: info('sun', 'Card', 'root', { movable: true, accepts: ['Card'] }) };
      const move = host.moveComponent('cards', 'compact#bike', { surfaceId: 'week', key: 'sun' }, 0);
      expect(move).toEqual({ from: { surfaceId: 'cards', parent: 'root' }, to: { surfaceId: 'week', parent: 'sun', index: 0 } });
      expect(data('cards')).toMatchObject({ tasks: [] });
      expect(data('week')).toMatchObject({ days: { sun: [{ id: 'bike', title: 'Fix the bike', detail: 'Pump the tyres' }] } });
    });
  });

  describe('catalog functions: the same run for a control and for the agent', () => {
    const info = (componentId: string, type: string, parentKey: string | null, extra: Partial<InstanceInfo> & { accepts?: string[] } = {}): InstanceInfo => {
      const { accepts = [], ...rest } = extra;
      return { componentId, type, parentKey, props: {}, takes: (t) => accepts.includes(t.type), movable: false, room: Infinity, ...rest };
    };
    const data = (surfaceId: string) => host.surfaceManager.getSurface(surfaceId)!.dataModel;
    /** The catalog's functions, as a registry holds them. */
    const functions = {
      getFunction: (_catalog: string, name: string) => ({
        moveComponent: (component: unknown, item: unknown, to: unknown, toSurfaceId: unknown, index: unknown) => moveRequest({ component, item, to, toSurfaceId, index }),
        hide: (componentId: unknown) => ({ ...setComponentState(componentId as string, 'visible', false), action: { name: 'component_visibility_changed', context: { componentId, visible: false } } }),
        twice: (n: unknown) => Number(n) * 2,
      } as Record<string, (...args: unknown[]) => unknown>)[name] ?? null,
      getParamNames: (_catalog: string, name: string) => ({ moveComponent: ['component', 'item', 'to', 'toSurfaceId', 'index'], hide: ['componentId'], twice: ['n'] } as Record<string, string[]>)[name],
    };

    function board() {
      makeHost({}, { functions } as Partial<XRPlatform>);
      transport.emit('stateChange', 'connected');
      createSurface('cards', { anchor: 'table' });
      createSurface('week', { anchor: 'wall' });
      agentSends({ updateComponents: { surfaceId: 'cards', components: [
        { id: 'root', component: 'FluidGrid', children: { componentId: 'compact', path: '/tasks' } },
        { id: 'compact', component: 'Card', moveScope: 'global', title: { path: 'title' } },
      ] } });
      agentSends({ updateDataModel: { surfaceId: 'cards', path: '/tasks', value: [{ id: 'bike', title: 'Fix the bike' }] } });
      agentSends({ updateComponents: { surfaceId: 'week', components: [
        { id: 'root', component: 'Row', children: ['sun'] },
        { id: 'sun', component: 'Card', title: 'Sun 1', acceptScope: 'global', children: { componentId: 'detailed', path: '/days/sun' } },
        { id: 'detailed', component: 'Card', title: { path: 'title' } },
      ] } });
      agentSends({ updateDataModel: { surfaceId: 'week', path: '/days', value: { sun: [] } } });
      views.get('cards')!.infos = { root: info('root', 'FluidGrid', null, { accepts: ['Card'] }), 'compact#bike': info('compact', 'Card', 'root', { movable: true, path: '/tasks/0' }) };
      views.get('week')!.infos = { sun: info('sun', 'Card', 'root', { movable: true, accepts: ['Card'] }) };
    }
    const invoke = (requestId: string, surfaceId: string, call: string, args: Record<string, unknown>) =>
      agentSends({ invokeFunction: { requestId, surfaceId, call, args } });
    const answers = () => transport.named(INVOKE_FUNCTION_RESPONSE).map((a) => a.context);

    it('moves a list item to another surface for the agent, under the rules of a move by hand, and answers with the move', () => {
      board();
      invoke('r1', 'cards', 'moveComponent', { item: '/tasks/0', to: 'sun', toSurfaceId: 'week' });
      expect(answers()).toEqual([{ requestId: 'r1', ok: true, value: { from: { surfaceId: 'cards', parent: 'root' }, to: { surfaceId: 'week', parent: 'sun', index: 0 } } }]);
      expect(data('cards')).toMatchObject({ tasks: [] });
      expect(data('week')).toMatchObject({ days: { sun: [{ id: 'bike', title: 'Fix the bike' }] } });
    });

    it('answers with the rule that refused a move, or what it could not find, and changes nothing', () => {
      board();
      views.get('week')!.infos = { sun: info('sun', 'Card', 'root', { movable: true, accepts: ['Piece'] }) };
      invoke('r1', 'cards', 'moveComponent', { item: '/tasks/0', to: 'sun', toSurfaceId: 'week' });
      invoke('r2', 'cards', 'moveComponent', { item: '/tasks/7', to: 'sun', toSurfaceId: 'week' });
      invoke('r3', 'cards', 'moveComponent', { item: '/tasks/0', to: 'mon', toSurfaceId: 'week' });
      invoke('r4', 'cards', 'noSuchThing', {});
      expect(answers().map((a) => [a['requestId'], a['error']])).toEqual([['r1', 'not-accepted'], ['r2', 'unknown-component'], ['r3', 'unknown-slot'], ['r4', 'unknown-function']]);
      expect(data('cards')).toMatchObject({ tasks: [{ id: 'bike' }] });
    });

    it('returns a plain function\'s value', () => {
      board();
      invoke('r1', 'cards', 'twice', { n: 21 });
      expect(answers()).toEqual([{ requestId: 'r1', ok: true, value: 42 }]);
    });

    it('applies a function\'s data write the same way for a control and for the agent; only a control\'s action is sent', () => {
      board();
      views.get('cards')!.options.runFunction({ call: 'hide', args: { componentId: 'compact' } } as never, 'hideButton' as never, undefined);
      expect(data('cards')['__componentState']).toEqual({ compact: { visible: false } });
      expect(transport.named('component_visibility_changed')).toHaveLength(1);
      host.surfaceManager.updateDataModel('cards' as never, '/__componentState', {});
      invoke('r1', 'cards', 'hide', { componentId: 'compact' });
      expect(data('cards')['__componentState']).toEqual({ compact: { visible: false } });
      expect(transport.named('component_visibility_changed')).toHaveLength(1);
      expect(answers()).toEqual([{ requestId: 'r1', ok: true, value: null }]);
    });
  });

  it('places a missing anchor in front of the user and tells the agent once, without a pose', () => {
    makeHost();
    transport.emit('stateChange', 'connected');
    createSurface('week', { anchor: 'wall' });
    host.frame(1 / 60);
    host.frame(1 / 60);
    const fallbacks = transport.named('__spatial_placement_fallback');
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]!.context).toMatchObject({ surfaceId: 'week', requested: 'wall', placedOn: 'user' });
    expect(JSON.stringify(fallbacks[0]!.context)).not.toMatch(/position|"x"|"y"|"z"/);
  });

  it('set down in front of the user for want of a table, it stays put as they turn away, and moves to a table once one is found', () => {
    let room: { surfaces: SceneSurface[]; objects: [] } = { surfaces: [], objects: [] };
    makeHost({}, { room: () => room });
    transport.emit('stateChange', 'connected');
    createSurface('cards', { anchor: 'table' });
    for (let i = 0; i < 6; i++) host.frame(0.1);
    const at = { ...views.get('cards')!.pose!.position };
    makeViewerTurn();
    for (let i = 0; i < 40; i++) host.frame(0.1);
    expect(views.get('cards')!.pose!.position).toEqual(at);
    // A table now behind them is no place for it, and the room changing does not move it.
    room = { surfaces: [TABLE], objects: [] };
    for (let i = 0; i < 40; i++) host.frame(0.1);
    expect(views.get('cards')!.pose!.position).toEqual(at);
    // A table in front of them takes it.
    const ahead = { ...TABLE, id: 'table-2', footprint: (TABLE as { footprint: { x: number; z: number }[] }).footprint.map((p) => ({ x: p.x + 0.5, z: 1 - p.z })) };
    room = { surfaces: [TABLE, ahead], objects: [] };
    for (let i = 0; i < 80; i++) host.frame(0.1);
    expect(views.get('cards')!.pose!.position.y).toBeCloseTo((TABLE as { y: number }).y, 1);
    expect(views.get('cards')!.pose!.position.z).toBeGreaterThan(1);
  });

  it('set down in front of the user because its wall was beside them, it moves onto the wall once they look its way', () => {
    // A window to the left, beyond 60 degrees of where they face now.
    const window: SceneSurface = { id: 'window-1', kind: 'other', label: 'window', shape: 'vertical', center: { x: -2, y: 1.25, z: -0.6 }, normal: { x: 1, y: 0, z: 0 }, halfWidth: 0.5, bottomY: 0.5, topY: 2 };
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [window], objects: [] }) });
    transport.emit('stateChange', 'connected');
    createSurface('weather', { anchor: 'window-1' });
    for (let i = 0; i < 10; i++) host.frame(0.1);
    expect(transport.named('__spatial_placement_fallback')).toHaveLength(1);
    expect(views.get('weather')!.pose!.position.x).toBeGreaterThan(-1.5);
    // They look to the left: it goes onto the window.
    viewerNow = { ...VIEWER, forward: { x: -0.8, y: 0, z: -0.6 } };
    for (let i = 0; i < 30; i++) host.frame(0.1);
    expect(views.get('weather')!.pose!.position.x).toBeCloseTo(-2, 0);
    viewerNow = VIEWER;
  });

  it('puts surfaces on a real room\'s narrow wall segment, drawn smaller to fit, rather than turning them away', () => {
    // A wall segment 1.76 m wide, 2.7 m ahead (as a Quest reads a room).
    const wall: SceneSurface = { id: 'wall-5', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.14, z: -2.7 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 0.88, bottomY: 0, topY: 2.28 };
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [wall], objects: [] }) });
    transport.emit('stateChange', 'connected');
    createSurface('weather', { anchor: 'wall' });
    views.get('weather')!.info = { size: { width: 0.7, height: 0.45 } };
    for (let i = 0; i < 40; i++) host.frame(0.1);
    const weather = views.get('weather')!;
    // On the wall, all of it, not set down in front of the user.
    expect(weather.pose!.position.z).toBeCloseTo(-2.7, 1);
    expect(0.7 * weather.scale).toBeLessThanOrEqual(1.76 + 1e-6);
    expect(transport.named('__spatial_placement_fallback')).toEqual([]);
  });

  it('a surface on a wall that grows once its content comes is placed again, all of it still on the wall', () => {
    const wall: SceneSurface = { id: 'wall-1', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.4, z: -2.7 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 1.7, bottomY: 0.3, topY: 2.4 };
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [wall], objects: [] }) });
    transport.emit('stateChange', 'connected');
    createSurface('journal', { anchor: 'wall' });
    views.get('journal')!.info = { size: { width: 0.2, height: 0.2 } };
    for (let i = 0; i < 20; i++) host.frame(0.1);
    // Put towards one end while it was small (as if the middle had been taken then).
    const j = views.get('journal')!;
    expect(j.pose!.position.z).toBeCloseTo(-2.7, 1);
    // Its days come in: much wider.
    j.info = { size: { width: 0.75, height: 0.36 } };
    for (let i = 0; i < 40; i++) host.frame(0.1);
    const half = (0.75 * j.scale) / 2;
    expect(Math.abs(j.pose!.position.x) + half).toBeLessThanOrEqual(1.7 + 0.02);
  });

  it('a surface the user put near the end of a wall that grows is slid along just enough to stay on the wall', () => {
    const wall: SceneSurface = { id: 'wall-1', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.4, z: -2.7 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 1.7, bottomY: 0.3, topY: 2.4 };
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [wall], objects: [] }) });
    transport.emit('stateChange', 'connected');
    createSurface('journal', { anchor: 'wall' });
    const j = views.get('journal')!;
    j.info = { size: { width: 0.2, height: 0.2 } };
    for (let i = 0; i < 20; i++) host.frame(0.1);
    // The user puts it near the right end (as a drop would leave it).
    const inner = (host as unknown as { hosts: Map<string, { userPlaced: boolean; target: { position: { x: number; y: number; z: number } } }> }).hosts.get('journal')!;
    inner.userPlaced = true;
    inner.target = { ...inner.target, position: { ...inner.target.position, x: 1.4 } };
    for (let i = 0; i < 60; i++) host.frame(0.1);
    expect(j.pose!.position.x).toBeCloseTo(1.4, 1);
    // It grows: slid left, within the wall's end, and no further.
    j.info = { size: { width: 0.75, height: 0.36 } };
    for (let i = 0; i < 80; i++) host.frame(0.1);
    const half = (0.75 * j.scale) / 2;
    expect(j.pose!.position.x + half).toBeLessThanOrEqual(1.7 + 0.02);
    expect(j.pose!.position.x + half).toBeGreaterThan(1.7 - 0.05);
    expect(j.pose!.position.z).toBeCloseTo(-2.7, 1);
  });

  it('a surface\'s grab bar stays in sight, not behind the table: on the wall beyond it, and carried low behind it', () => {
    const wall: SceneSurface = { id: 'wall-1', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.4, z: -2.0 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 1.7, bottomY: 0, topY: 2.4 };
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [wall, TABLE], objects: [] }) });
    createSurface('notes', { anchor: 'wall' });
    const v = views.get('notes')!;
    v.info = { size: { width: 0.4, height: 0.3 } };
    for (let i = 0; i < 40; i++) host.frame(0.1);
    const room = [wall, TABLE];
    const seen = () => v.handle!.at!.y >= sightFloor(v.handle!.at!, VIEWER, room) - 1e-3;
    expect(v.pose!.position.z).toBeCloseTo(-2.0, 1);
    expect(seen()).toBe(true);
    // Carried down behind the table: it stops where its bar can still be seen.
    carryTo(v, { x: 0, y: 0.2, z: -1.6 }, () => host.frame(1 / 60));
    expect(seen()).toBe(true);
  });

  it('on a wall, a surface turned by the helm\'s rim keeps its turn and is drawn clear of the wall, never half into it', () => {
    const wall: SceneSurface = { id: 'wall-1', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.4, z: -2.0 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 1.7, bottomY: 0, topY: 2.4 };
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [wall], objects: [] }) });
    createSurface('recipe', { anchor: 'wall' });
    const v = views.get('recipe')!;
    v.info = { size: { width: 0.4, height: 0.5 } };
    for (let i = 0; i < 40; i++) host.frame(0.1);
    const yaw = v.pose!.yaw;
    (host as unknown as { hosts: Map<string, { userYaw: number }> }).hosts.get('recipe')!.userYaw = 0.6;
    host.frame(0.1);
    expect(v.pose!.yaw).toBeCloseTo(yaw + 0.6);
    // Turned, its nearer-the-wall end would be 0.4 / 2 * sin(0.6) behind its middle: its middle is out by that much.
    const halfReach = (0.4 * v.scale / 2) * Math.sin(0.6);
    expect(v.pose!.position.z - halfReach).toBeGreaterThanOrEqual(-2.0 - 0.02);
  });

  it('a surface that grows on a wall with others on it is drawn no smaller than its least size there (20 Nov 2026: the journal at under half)', () => {
    // The quiet room's far wall and table.
    const wall: SceneSurface = { id: 'wall-1', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.35, z: -2.79 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 1.7, bottomY: 0.3, topY: 2.4 };
    const table: SceneSurface = { id: 'table-1', kind: 'table', shape: 'horizontal', y: 0.73, footprint: [{ x: -0.4, z: -0.355 }, { x: 0.4, z: -0.355 }, { x: 0.4, z: -1.155 }, { x: -0.4, z: -1.155 }] };
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [table, wall], objects: [] }) });
    createSurface('weather', { anchor: 'wall' });
    views.get('weather')!.info = { size: { width: 0.3, height: 0.3 } };
    for (let i = 0; i < 40; i++) host.frame(0.1);
    createSurface('journal', { anchor: 'wall' });
    const j = views.get('journal')!;
    j.info = { size: { width: 0.3, height: 0.15 } };
    for (let i = 0; i < 40; i++) host.frame(0.1);
    const usual = j.scale;
    // Filled in: far wider.
    j.info = { size: { width: 0.75, height: 0.45 } };
    for (let i = 0; i < 80; i++) host.frame(0.1);
    // On the wall no smaller than its least size there; or, with no room even at that, in front
    // of the user at the size for there (never the wall's size at arm's length).
    if (j.pose!.position.z < -2.5) expect(j.scale).toBeGreaterThanOrEqual(usual * 0.6 - 0.05);
    else expect(j.scale * 0.75).toBeLessThan(1.2);
  });

  it('the agent moves a surface to another anchor (updateSurface anchor), even one the user put somewhere by hand', () => {
    const wall: SceneSurface = { id: 'wall-1', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.4, z: -2.7 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 1.7, bottomY: 0.3, topY: 2.4 };
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [wall, TABLE], objects: [] }) });
    transport.emit('stateChange', 'connected');
    createSurface('recipe', { anchor: 'table' });
    const r = views.get('recipe')!;
    r.info = { size: { width: 0.2, height: 0.25 } };
    for (let i = 0; i < 20; i++) host.frame(0.1);
    // The user left it somewhere out of the way (as a drop would leave it).
    const inner = (host as unknown as { hosts: Map<string, { userPlaced: boolean; target: { position: { x: number; y: number; z: number } } }> }).hosts.get('recipe')!;
    inner.userPlaced = true;
    inner.target = { ...inner.target, position: { x: 0.2, y: 0.2, z: -0.9 } };
    for (let i = 0; i < 40; i++) host.frame(0.1);
    expect(r.pose!.position.y).toBeLessThan(0.5);
    // Asked to the table it is still anchored to: placed there again, out of where the user left it.
    agentSends({ updateSurface: { surfaceId: 'recipe', anchor: 'table' } });
    for (let i = 0; i < 80; i++) host.frame(0.1);
    expect(r.pose!.position.y).toBeGreaterThan(0.7);
    agentSends({ updateSurface: { surfaceId: 'recipe', anchor: 'wall-1' } });
    for (let i = 0; i < 80; i++) host.frame(0.1);
    expect(host.surfaceManager.getSurface('recipe' as SurfaceId)!.spatial).toEqual({ anchor: 'wall-1' });
    expect(r.pose!.position.z).toBeCloseTo(-2.7, 1);
    expect(r.pose!.presentation).toBe('upright');
    // And back to the table.
    agentSends({ updateSurface: { surfaceId: 'recipe', anchor: 'table' } });
    for (let i = 0; i < 80; i++) host.frame(0.1);
    expect(r.pose!.position.y).toBeGreaterThan(0.7);
    expect(r.pose!.position.z).toBeGreaterThan(-1.3);
  });

  it('a hand grabs at the fingertips by default; the choice is kept, and one saved before it existed gets the default', () => {
    makeHost({ storage: { local: null, session: null } });
    expect(host.preferences.grabAtFingertips).toBe(true);
    host.preferencesControl.set({ ...host.preferences, grabAtFingertips: false });
    expect(host.preferences.grabAtFingertips).toBe(false);
    host.preferencesControl.set({ moveOnRoomScan: true, steadySolids: true } as never);
    expect(host.preferences.grabAtFingertips).toBe(true);
  });

  it('a surface holding solid things keeps one size wherever it is (a preference, on by default); others are sized for their distance', () => {
    const wall: SceneSurface = { id: 'wall-1', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.5, z: -2.6 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 2, bottomY: 0, topY: 3 };
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [wall], objects: [] }) });
    expect(host.preferences.steadySolids).toBe(true);
    createSurface('playground', { anchor: 'wall' });
    createSurface('notes', { anchor: 'wall' });
    views.get('playground')!.info = { size: { width: 0.4, height: 0.3 }, solid: true };
    for (let i = 0; i < 40; i++) host.frame(0.1);
    const playground = views.get('playground')!;
    // On a far wall: the panel is drawn bigger to read the same; the one with solid things keeps its size.
    expect(playground.scale).toBeCloseTo(1, 3);
    expect(views.get('notes')!.scale).toBeGreaterThan(1.3);
    // The user sits back: it still doesn't change.
    viewerNow = { ...VIEWER, head: { x: 0, y: 1.2, z: 0.8 } };
    for (let i = 0; i < 60; i++) host.frame(0.1);
    expect(playground.scale).toBeCloseTo(1, 3);
    // Turned off: it is sized for its distance at once, like the others.
    host.preferencesControl.set({ ...host.preferences, steadySolids: false });
    for (let i = 0; i < 40; i++) host.frame(0.1);
    expect(playground.scale).toBeGreaterThan(1.3);
  });

  it('leaves a surface where it was set down when the user chose not to move things on a room scan, and keeps that choice', () => {
    let room: { surfaces: SceneSurface[]; objects: [] } = { surfaces: [], objects: [] };
    const store = new Map<string, string>();
    const local = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
    makeHost({ storage: { local, session: null } }, { room: () => room });
    expect(host.preferences.moveOnRoomScan).toBe(true);
    host.preferencesControl.set({ ...host.preferences, moveOnRoomScan: false });
    transport.emit('stateChange', 'connected');
    createSurface('cards', { anchor: 'table' });
    for (let i = 0; i < 6; i++) host.frame(0.1);
    const at = { ...views.get('cards')!.pose!.position };
    room = { surfaces: [TABLE], objects: [] };
    for (let i = 0; i < 80; i++) host.frame(0.1);
    expect(views.get('cards')!.pose!.position).toEqual(at);
    // Kept in this browser: the next host starts with it.
    makeHost({ storage: { local, session: null } });
    expect(host.preferences.moveOnRoomScan).toBe(false);
  });

  it('resizes what is on a wall once the user settles somewhere new, never while they move, and leaves the table alone', () => {
    const wall: SceneSurface = { id: 'wall-1', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.5, z: -1.6 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 2, bottomY: 0, topY: 3 };
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [TABLE, wall], objects: [] }) });
    transport.emit('stateChange', 'connected');
    createSurface('week', { anchor: 'wall' });
    createSurface('cards', { anchor: 'table' });
    for (let i = 0; i < 60; i++) host.frame(0.1);
    const week = views.get('week')!;
    const cards = views.get('cards')!;
    const before = { week: week.scale, cards: cards.scale, at: { ...week.pose!.position } };
    // The user walks back across the room: while they move, nothing changes size.
    for (let i = 1; i <= 10; i++) {
      viewerNow = { ...VIEWER, head: { x: 0, y: 1.2, z: i * 0.1 } };
      host.frame(0.1);
    }
    expect(week.scale).toBeCloseTo(before.week, 5);
    // They stop: after a moment the week grows to read the same from there, and stays where it was.
    for (let i = 0; i < 60; i++) host.frame(0.1);
    expect(week.scale).toBeGreaterThan(before.week * 1.2);
    // Where it was along the wall; lifted only as far as clears the table between, grown as it is.
    expect(week.pose!.position.x).toBeCloseTo(before.at.x, 6);
    expect(week.pose!.position.z).toBeCloseTo(before.at.z, 6);
    expect(week.pose!.position.y).toBeGreaterThanOrEqual(before.at.y);
    expect(week.pose!.position.y).toBeLessThan(before.at.y + 0.2);
    expect(cards.scale).toBeCloseTo(before.cards, 5);
    // Leaning a little in the seat is not a new viewpoint.
    const settled = week.scale;
    viewerNow = { ...VIEWER, head: { x: 0.1, y: 1.25, z: 0.9 } };
    for (let i = 0; i < 60; i++) host.frame(0.1);
    expect(week.scale).toBeCloseTo(settled, 5);
    viewerNow = VIEWER;
  });

  it('even so, the birdhouse waits a moment for the floor, appears on it, and later scans leave things where they are', () => {
    const floor: SceneSurface = { id: 'floor-1', kind: 'floor', shape: 'horizontal', y: 0, footprint: [{ x: -3, z: 3 }, { x: 3, z: 3 }, { x: 3, z: -3 }, { x: -3, z: -3 }] };
    let room: { surfaces: SceneSurface[]; objects: [] } = { surfaces: [], objects: [] };
    const inRoom = { input: ['hands'] } as unknown as GrantedFeatures;
    makeHost({ storage: { local: null, session: null } }, { room: () => room, features: () => inRoom });
    host.preferencesControl.set({ ...host.preferences, moveOnRoomScan: false });
    transport.emit('stateChange', 'connected');
    createSurface('perch', { anchor: 'floor', orientation: 'vertical' });
    views.get('perch')!.info = { size: { width: 0.4, height: 0.3 }, origin: 'base' }; // a birdhouse, built up from its base
    // The headset has not sent the room yet: nothing is set down in front of the user.
    for (let i = 0; i < 20; i++) host.frame(0.1);
    expect(views.get('perch')!.pose).toBeNull();
    // The room arrives: it appears straight on the floor.
    room = { surfaces: [floor], objects: [] };
    host.frame(0.5);
    expect(views.get('perch')!.pose!.position.y).toBeCloseTo(0, 1);

    // Long after entering, a scan finding a table leaves a set-down card where it is.
    createSurface('cards', { anchor: 'table' });
    for (let i = 0; i < 300; i++) host.frame(0.1);
    const at = { ...views.get('cards')!.pose!.position };
    room = { surfaces: [floor, TABLE], objects: [] };
    for (let i = 0; i < 80; i++) host.frame(0.1);
    expect(views.get('cards')!.pose!.position).toEqual(at);
  });

  it('things standing in the room (a birdhouse, a chest) keep their spot as surfaces and other things come; those make room', () => {
    const floor: SceneSurface = { id: 'floor-1', kind: 'floor', shape: 'horizontal', y: 0, footprint: [{ x: -3, z: 3 }, { x: 3, z: 3 }, { x: 3, z: -3 }, { x: -3, z: -3 }] };
    const inRoom = { input: ['hands'] } as unknown as GrantedFeatures;
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [floor, TABLE], objects: [] }), features: () => inRoom });
    transport.emit('stateChange', 'connected');
    const standing = (id: string) => {
      createSurface(id, { anchor: 'floor', orientation: 'vertical' });
      views.get(id)!.info = { size: { width: 0.4, height: 0.5 }, origin: 'base', sizing: 'physical' };
    };
    standing('__perch');
    standing('__chest');
    for (let i = 0; i < 60; i++) host.frame(0.1);
    const perch = { ...views.get('__perch')!.pose!.position };
    const chest = { ...views.get('__chest')!.pose!.position };
    // Surfaces arrive, one big and tall on the floor beside the user, and another thing to stand there.
    createSurface('recipe', { anchor: 'floor', orientation: 'vertical' });
    views.get('recipe')!.info = { size: { width: 0.6, height: 1.2 } };
    createSurface('cards', { anchor: 'table' });
    standing('__basket');
    for (let i = 0; i < 120; i++) host.frame(0.1);
    expect(views.get('__perch')!.pose!.position).toEqual(perch);
    expect(views.get('__chest')!.pose!.position).toEqual(chest);
    expect(views.get('__basket')!.pose).toBeTruthy();
  });

  it('when the room is late, sets things down in front, then they appear on their surface rather than slide across to it', () => {
    const floor: SceneSurface = { id: 'floor-1', kind: 'floor', shape: 'horizontal', y: 0, footprint: [{ x: -3, z: 3 }, { x: 3, z: 3 }, { x: 3, z: -3 }, { x: -3, z: -3 }] };
    let room: { surfaces: SceneSurface[]; objects: [] } = { surfaces: [], objects: [] };
    const inRoom = { input: ['hands'] } as unknown as GrantedFeatures;
    makeHost({ storage: { local: null, session: null } }, { room: () => room, features: () => inRoom });
    transport.emit('stateChange', 'connected');
    createSurface('perch', { anchor: 'floor', orientation: 'vertical' });
    views.get('perch')!.info = { size: { width: 0.4, height: 0.3 }, origin: 'base' }; // a birdhouse, built up from its base
    for (let i = 0; i < 50; i++) host.frame(0.1);
    expect(views.get('perch')!.pose!.position.y).toBeGreaterThan(0.3); // in front, after waiting
    room = { surfaces: [floor], objects: [] };
    // One room reading later it is on the floor, not part way there.
    for (let i = 0; i < 6; i++) host.frame(0.1);
    expect(views.get('perch')!.pose!.position.y).toBeCloseTo(0, 1);
  });

  it('marks a target behind the user unavailable if the user lets the agent know where they are, else leaves it out', () => {
    const behind: SceneSurface = { ...TABLE, id: 'table-2', footprint: (TABLE as { footprint: { x: number; z: number }[] }).footprint.map((p) => ({ x: p.x, z: -p.z })) };
    makeHost({ storage: { local: null, session: null } }, { room: () => ({ surfaces: [TABLE, behind], objects: [] }) });
    transport.emit('stateChange', 'connected');
    host.frame(0.1);
    host.setSpatialPermissions({ ...host.spatialPermissions, position: true });
    expect(host.environment().anchorTargets).toContainEqual({ id: 'table-2', kind: 'table', available: false });
    host.setSpatialPermissions({ ...host.spatialPermissions, position: false });
    expect(host.environment().anchorTargets).toContainEqual({ id: 'table-1', kind: 'table' });
    expect(JSON.stringify(host.environment())).not.toContain('table-2');
    expect(JSON.stringify(host.environment())).not.toContain('available');
  });

  it('puts surfaces made one after another on a wall in order, centre, right, left, none pushing another aside', () => {
    makeHost();
    transport.emit('stateChange', 'connected');
    createSurface('journal', { anchor: 'wall', primary: true });
    host.frame(0.1);
    createSurface('weather', { anchor: 'wall' });
    host.frame(0.1);
    const weatherFirst = { ...views.get('weather')!.pose!.position };
    createSurface('photos', { anchor: 'wall' });
    for (let i = 0; i < 20; i++) host.frame(0.1);
    const x = (id: string) => views.get(id)!.pose!.position.x;
    expect(x('weather')).toBeGreaterThan(x('journal'));
    expect(x('photos')).toBeLessThan(x('journal'));
    // The second kept the spot it took when it came.
    expect(views.get('weather')!.pose!.position.x).toBeCloseTo(weatherFirst.x, 2);
  });

  it('keeps a surface placed beside another on the side it took, as the user turns', () => {
    makeHost();
    transport.emit('stateChange', 'connected');
    createSurface('cards', { anchor: 'table' });
    createSurface('notes', { anchor: { beside: 'cards' } });
    for (let i = 0; i < 6; i++) host.frame(0.1);
    const cards = views.get('cards')!.pose!.position;
    expect(views.get('notes')!.pose!.position.x).toBeGreaterThan(cards.x);
    // Both sides of the cards are now behind the user: it stays beside them, on the right.
    makeViewerTurn();
    for (let i = 0; i < 20; i++) host.frame(0.1);
    const notes = views.get('notes')!.pose!.position;
    expect(notes.x).toBeGreaterThan(cards.x);
    expect(notes.z).toBeCloseTo(cards.z, 1);
  });

  it('a pinch at the room becomes a point with a photo of that moment, carried by the next turn, not sent alone', async () => {
    vi.useFakeTimers();
    makeHost({ spatialPermissions: { room: true, position: true, gaze: false, view: true } });
    host.frame(1 / 60); // the room is read
    // Pointing down at the far side of the table, inside the camera's view.
    host.pointAt(VIEWER.head, { x: 0, y: -0.45, z: -0.9 });
    // The photo is taken at the pinch; the point is taken a moment later, if the pinch wasn't for the UI.
    expect(camera.marks).toHaveLength(1);
    expect(shown).toHaveLength(0);
    vi.advanceTimersByTime(200);
    expect(shown).toHaveLength(1);
    // Ahead and below: the ring is in the lower half of the photo.
    expect(camera.marks[0]!.v).toBeGreaterThan(0.5);
    expect(host.environment().anchorTargets).toContainEqual({ id: 'point-1', kind: 'point' });
    // Nothing reached the agent: a point alone is not a request.
    expect(transport.sent.filter((a) => !a.name.startsWith('__'))).toEqual([]);
    // It travels with the user's next turn, once.
    expect(host.environment().pointed).toEqual([{ id: 'point-1', on: 'table-1', secondsAgo: 0 }]);
    await host.sendUserTurn('what is this?', { via: 'text', language: 'en-GB' });
    expect(host.environment().pointed).toBeUndefined();

    // If the words need it, the agent asks for the photo.
    agentSends({ getSpatialModel: { requestId: 'r1', include: ['view'], focus: 'point-1' } });
    const [answer] = transport.named('__get_spatial_model_response');
    expect(answer!.context['image']).toEqual({ mimeType: 'image/jpeg', data: 'PHOTO1' });
    vi.useRealTimers();
  });

  it('a pinch that pressed, grabbed or tapped something, or pointed away from where the user looks, is not a point', () => {
    vi.useFakeTimers();
    makeHost();
    host.frame(1 / 60);
    // Pinching the surface to talk: the press arrives a frame later.
    host.pointAt(VIEWER.head, { x: 0, y: -0.45, z: -0.9 });
    emitGesture({ kind: 'press', target: { surfaceId: '__assistant', componentId: 'root', key: 'root', component: 'Assistant' } });
    vi.advanceTimersByTime(200);
    // Pinching towards themselves (the system menu), behind their gaze.
    host.pointAt(VIEWER.head, { x: 0, y: 0.3, z: 1 });
    vi.advanceTimersByTime(200);
    expect(shown).toEqual([]);
    expect(host.environment().pointed).toBeUndefined();
    vi.useRealTimers();
  });

  it('names what a point landed on as the device does (a couch, a desk), only if the user shares the room', async () => {
    vi.useFakeTimers();
    const couch = { label: 'couch', center: { x: 1.2, y: 0.4, z: -2 }, size: { width: 1.6, height: 0.8, depth: 0.9 } };
    makeHost({}, { room: () => ({ surfaces: [{ ...TABLE, label: 'desk' }], objects: [couch] }) });
    host.frame(1 / 60);
    host.pointAt(VIEWER.head, { x: 0, y: -0.45, z: -0.9 });
    vi.advanceTimersByTime(200);
    host.pointAt(VIEWER.head, { x: 1.2, y: -0.8, z: -2 });
    vi.advanceTimersByTime(200);
    expect(host.environment().pointed).toEqual([
      { id: 'point-1', on: 'table-1', label: 'desk', secondsAgo: 0 },
      { id: 'point-2', label: 'couch', secondsAgo: 0 },
    ]);
    // Without the room, the agent still gets the points, but not what the room's things are called.
    host.setSpatialPermissions({ ...host.spatialPermissions, room: false });
    expect(host.environment().pointed).toEqual([
      { id: 'point-1', on: 'table-1', secondsAgo: 0 },
      { id: 'point-2', secondsAgo: 0 },
    ]);
    vi.useRealTimers();
  });

  it('keeps only the latest point\'s photo', () => {
    vi.useFakeTimers();
    makeHost({ spatialPermissions: { room: true, position: true, gaze: false, view: true } });
    host.frame(1 / 60);
    host.pointAt(VIEWER.head, { x: 0, y: -0.45, z: -0.9 });
    vi.advanceTimersByTime(200);
    host.pointAt(VIEWER.head, { x: 0.2, y: -0.45, z: -0.9 });
    vi.advanceTimersByTime(200);
    agentSends({ getSpatialModel: { requestId: 'old', include: ['view'], focus: 'point-1' } });
    agentSends({ getSpatialModel: { requestId: 'new', include: ['view'], focus: 'point-2' } });
    const [old, latest] = transport.named('__get_spatial_model_response');
    expect(old!.context['image']).toBeUndefined();
    expect(latest!.context['image']).toEqual({ mimeType: 'image/jpeg', data: 'PHOTO2' });
    // Both points still travel with the next turn, oldest first.
    expect(host.environment().pointed?.map((p) => p.id)).toEqual(['point-1', 'point-2']);
    vi.useRealTimers();
  });

  it('answers get_spatial_model only as far as the user allows: no photo by default', () => {
    makeHost();
    host.frame(1 / 60);
    agentSends({ getSpatialModel: { requestId: 'r1', include: ['room', 'view'] } });
    const [answer] = transport.named('__get_spatial_model_response');
    expect(answer!.context['requestId']).toBe('r1');
    expect(answer!.context['image']).toBeUndefined();
    expect(camera.state).toBe('off');
    const model = answer!.context['model'] as { allowed: Record<string, boolean> };
    expect(model.allowed['view']).toBe(false);
    expect(model.allowed['room']).toBe(true);
  });

  it('takes a photo only when asked for by name, even when photos are allowed', () => {
    makeHost({ spatialPermissions: { room: true, position: true, gaze: false, view: true } });
    host.frame(1 / 60);
    agentSends({ getSpatialModel: { requestId: 'all' } });
    agentSends({ getSpatialModel: { requestId: 'room', include: ['room'] } });
    const answers = transport.named('__get_spatial_model_response');
    expect(answers.map((a) => a.context['image'])).toEqual([undefined, undefined]);
    expect(camera.marks).toHaveLength(0);
    // A focus that is not a point says so, rather than "no photo of that point".
    agentSends({ getSpatialModel: { requestId: 'table', include: ['view'], focus: 'table-1' } });
    const view = (transport.named('__get_spatial_model_response')[2]!.context['model'] as { view: { unavailable: string } }).view;
    expect(view.unavailable).toMatch(/not a point/);
  });

  it('turning photos off stops the camera and forgets the photos of points', () => {
    vi.useFakeTimers();
    makeHost({ spatialPermissions: { room: true, position: true, gaze: false, view: true } });
    expect(camera.state).toBe('on');
    host.pointAt(VIEWER.head, { x: 0, y: -0.45, z: -0.9 });
    vi.advanceTimersByTime(200);
    vi.useRealTimers();
    host.setSpatialPermissions({ ...host.spatialPermissions, view: false });
    expect(camera.state).toBe('off');
    host.setSpatialPermissions({ ...host.spatialPermissions, view: true });
    agentSends({ getSpatialModel: { requestId: 'r2', include: ['view'], focus: 'point-1' } });
    expect(transport.named('__get_spatial_model_response')[0]!.context['image']).toBeUndefined();
  });

  it('carried down towards the floor, an upright surface stops with its bottom edge 45 cm above it', () => {
    makeHost();
    createSurface('plan', { anchor: 'user' });
    views.get('plan')!.info = { size: { width: 0.4, height: 0.3 } };
    for (let i = 0; i < 20; i++) host.frame(0.1);
    const view = views.get('plan')!;
    // Beside the table and in view (hidden by it, it would come up into view instead).
    carryTo(view, { x: 1.8, y: -0.5, z: -0.9 }, () => host.frame(1 / 60));
    const bottom = view.pose!.position.y - (0.3 * view.scale) / 2;
    expect(bottom).toBeGreaterThanOrEqual(0.45 - 1e-6);
    expect(bottom).toBeLessThan(0.5);
  });

  it('moving the helm away from the user pushes the surface away, towards them brings it nearer, in proportion (16 Nov 2026)', () => {
    makeHost();
    createSurface('plan', { anchor: 'user' });
    for (let i = 0; i < 20; i++) host.frame(0.1);
    const view = views.get('plan')!;
    const h = view.handle!;
    const away = () => Math.hypot(view.pose!.position.x - VIEWER.head.x, view.pose!.position.z - VIEWER.head.z);
    const from = { ...h.at! };
    h.held = { ...from };
    host.frame(1 / 60);
    const d0 = away();
    // Away from the user, slowly (a quick move would be a throw): past the rim's slack, then on.
    for (let i = 1; i <= 12; i++) { h.held = { ...from, z: from.z - 0.02 * i }; host.frame(0.1); }
    const pushed = away();
    expect(pushed).toBeGreaterThan(d0 + 0.1);
    // Back towards them: nearer again.
    for (let i = 1; i <= 12; i++) { h.held = { ...from, z: from.z - 0.24 + 0.03 * i }; host.frame(0.1); }
    expect(away()).toBeLessThan(pushed - 0.1);
  });

  it('moving the helm down carries the surface down', () => {
    makeHost();
    createSurface('plan', { anchor: 'user' });
    for (let i = 0; i < 20; i++) host.frame(0.1);
    const view = views.get('plan')!;
    const y0 = view.pose!.position.y;
    const h = view.handle!;
    const from = { ...h.at! };
    h.held = { ...from };
    host.frame(1 / 60);
    // Slowly (a quick move down would be a throw).
    for (let i = 1; i <= 10; i++) {
      h.held = { ...from, y: from.y - 0.04 * i };
      host.frame(0.1);
    }
    // Down, along the line from the eyes through the wheel (riding over the table, its bar in sight).
    expect(view.pose!.position.y).toBeLessThan(y0 - 0.07);
    letGoOf(h);
    expect(transport.named('__spatial_surface_moved')).toHaveLength(1);
  });

  it('stands a tool on its table, its bottom on the tabletop rather than half through it, with its bar above', () => {
    makeHost();
    createSurface('calc', { anchor: 'table', orientation: 'vertical' });
    views.get('calc')!.info = { size: { width: 0.3, height: 0.4 } };
    for (let i = 0; i < 20; i++) host.frame(0.1);
    const v = views.get('calc')!;
    expect(v.pose!.presentation).toBe('standing');
    const half = (0.4 * v.scale) / 2;
    // Its bottom edge rests on the tabletop (a hair above it), not below.
    expect(v.pose!.position.y - half).toBeGreaterThanOrEqual(TABLE.y);
    expect(v.pose!.position.y - half).toBeLessThan(TABLE.y + 0.02);
    expect(v.handle!.at!.y).toBeGreaterThan(v.pose!.position.y + half);
  });

  it('moves a surface aside when one placed before it on the table grows into it, and leaves the first where it is', () => {
    makeHost();
    createSurface('cards', { anchor: 'table' });
    createSurface('playground', { anchor: 'table' });
    const cards = views.get('cards')!;
    const playground = views.get('playground')!;
    // Made empty (the components come a moment later): small.
    cards.info = { size: { width: 0.15, height: 0.1 } };
    playground.info = { size: { width: 0.15, height: 0.1 } };
    for (let i = 0; i < 20; i++) host.frame(0.1);
    const cardsAt = { ...cards.pose!.position };
    // Their content arrives: both grow.
    cards.info = { size: { width: 0.5, height: 0.35 } };
    playground.info = { size: { width: 0.4, height: 0.3 } };
    for (let i = 0; i < 80; i++) host.frame(0.1);
    expect(cards.pose!.position).toEqual(cardsAt);
    const footprint = (v: FakeView) => ({ pose: v.pose!, width: v.info!.size!.width * v.scale, depth: v.info!.size!.height * v.scale });
    const c = footprint(cards);
    const p = footprint(playground);
    expect(overlapsOnSurface(p.pose, p.width, c, p.depth)).toBe(false);
    // Settled: nothing moves while nothing changes.
    const playgroundAt = { ...playground.pose!.position };
    for (let i = 0; i < 30; i++) host.frame(0.1);
    expect(playground.pose!.position).toEqual(playgroundAt);
  });

  describe('no surface overlaps another', () => {
    const wall: SceneSurface = { id: 'wall-1', kind: 'wall', shape: 'vertical', center: { x: 0, y: 1.5, z: -1.6 }, normal: { x: 0, y: 0, z: 1 }, halfWidth: 2, bottomY: 0, topY: 3 };
    const all = () => [...views.entries()].filter(([id]) => !id.startsWith('__') && views.get(id)!.pose)
      .map(([id, v]) => {
        const depth = v.info!.size!.height * v.scale;
        // The view draws a standing surface lifted by half its height; the rule takes its base.
        const pose = v.pose!.presentation === 'standing' ? { ...v.pose!, position: { ...v.pose!.position, y: v.pose!.position.y - depth / 2 } } : v.pose!;
        return { id, pose, width: v.info!.size!.width * v.scale, depth };
      });
    const clashes = () => {
      const s = all();
      const found: string[] = [];
      for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) {
        // Judged as drawn: a standing surface's content is above its base.
        if (surfacesConflict(s[i]!, s[j]!, VIEWER.head)) found.push(`${s[i]!.id}/${s[j]!.id}`);
      }
      return found;
    };

    it('keeps one primary surface an anchor: a newer one takes over, and the older is no longer primary', () => {
      makeHost({}, { room: () => ({ surfaces: [TABLE, wall], objects: [] }) });
      createSurface('cards', { anchor: 'table', primary: true });
      createSurface('week', { anchor: 'wall', primary: true });
      for (let i = 0; i < 20; i++) host.frame(0.1);
      // Named by its kind or by its id, it is the same table.
      createSurface('lab', { anchor: 'table-1', primary: true });
      for (let i = 0; i < 20; i++) host.frame(0.1);
      const spatial = (id: string) => host.surfaceManager.getSurface(id as SurfaceId)!.spatial;
      expect(spatial('lab')).toEqual({ anchor: 'table-1', primary: true });
      expect(spatial('cards')).toEqual({ anchor: 'table' });
      // Another anchor keeps its own.
      expect(spatial('week')).toEqual({ anchor: 'wall', primary: true });
      expect(clashes()).toEqual([]);
      // The agent is told which is primary there now, and which no longer is.
      expect(transport.named('__spatial_primary_changed').map((a) => a.context)).toEqual([{ surfaceId: 'lab', previous: 'cards' }]);

      // The agent can hand it back, or take it away, with updateSurface.
      agentSends({ updateSurface: { surfaceId: 'cards', primary: true } });
      for (let i = 0; i < 20; i++) host.frame(0.1);
      expect(spatial('cards')).toEqual({ anchor: 'table', primary: true });
      expect(spatial('lab')).toEqual({ anchor: 'table-1' });
      expect(transport.named('__spatial_primary_changed').at(-1)!.context).toEqual({ surfaceId: 'cards', previous: 'lab' });
      agentSends({ updateSurface: { surfaceId: 'cards', primary: false } });
      host.frame(0.1);
      expect(spatial('cards')).toEqual({ anchor: 'table' });
      expect(clashes()).toEqual([]);
    });

    it('where the agent names no primary, the first surface made on an anchor leads: it takes the spot straight ahead', () => {
      makeHost();
      createSurface('first', { anchor: 'user' });
      createSurface('second', { anchor: 'user' });
      for (let i = 0; i < 20; i++) host.frame(0.1);
      expect(views.get('first')!.pose!.position.x).toBeCloseTo(0);
      expect(Math.abs(views.get('second')!.pose!.position.x)).toBeGreaterThan(0.3);
      // Nothing is rewritten, and nothing is announced: the agent named none.
      expect(host.surfaceManager.getSurface('first' as SurfaceId)!.spatial).toEqual({ anchor: 'user' });
      expect(transport.named('__spatial_primary_changed')).toEqual([]);
      // Naming one takes over.
      agentSends({ updateSurface: { surfaceId: 'second', primary: true } });
      for (let i = 0; i < 40; i++) host.frame(0.1);
      expect(views.get('second')!.pose!.position.x).toBeCloseTo(0);
      expect(clashes()).toEqual([]);
    });

    it('lays a surface along the real shape of a thing, where the headset can feel it', () => {
      const couch: SceneSurface = { id: 'couch-1', kind: 'other', label: 'couch', shape: 'horizontal', y: 0.45, contour: true, footprint: TABLE.footprint };
      // The couch's back cushion slopes: what a ray at it finds there.
      const feel = vi.fn((_id: string, at: { x: number; z: number }) => ({ point: { x: at.x, y: 0.6, z: at.z }, normal: { x: 0, y: 1, z: 1 } }));
      makeHost({}, { room: () => ({ surfaces: [couch], objects: [] }), tangentAt: feel });
      createSurface('note', { anchor: 'couch-1' });
      createSurface('upright', { anchor: 'couch-1', orientation: 'vertical' });
      for (let i = 0; i < 20; i++) host.frame(0.1);
      expect(feel).toHaveBeenCalledWith('couch-1', expect.anything(), expect.anything());
      const note = views.get('note')!.pose!;
      expect(note.presentation).toBe('upright');
      expect(note.pitch).toBeCloseTo(Math.PI / 4);
      expect(note.position.y).toBeCloseTo(0.6, 1);
      // Asked for upright, it is left as asked.
      expect(views.get('upright')!.pose!.presentation).toBe('standing');
    });

    const select = (view: FakeView) => {
      view.handle!.held = { ...view.handle!.at! };
      host.frame(0.05);
      view.handle!.held = null;
      host.frame(0.05);
    };

    it('lying down, it is raised by how far its things reach behind its face, so none sinks into the table', () => {
      makeHost({}, { room: () => ({ surfaces: [TABLE], objects: [] }) });
      createSurface('game', { anchor: 'table' });
      for (let i = 0; i < 20; i++) host.frame(0.1);
      const game = views.get('game')!;
      expect(game.pose!.presentation).toBe('flat');
      const lying = game.pose!.position.y;
      // A marble 3 cm across, centred on its face: half of it behind.
      game.info = { ...game.info!, behind: 0.015 };
      host.frame(0.1);
      expect(game.pose!.position.y).toBeCloseTo(lying + 0.015 * game.scale, 4);
      // Beyond reason (something else), it is raised no more than MAX_BEHIND.
      game.info = { ...game.info!, behind: 5 };
      host.frame(0.1);
      expect(game.pose!.position.y).toBeCloseTo(lying + MAX_BEHIND * game.scale, 4);
    });

    it('turned in the air it leans back below the eyes, then lies face up lower still; on a wall it leans out, then makes a shelf', () => {
      makeHost({}, { room: () => ({ surfaces: [wall], objects: [] }) });
      createSurface('plan', { anchor: 'user' });
      createSurface('week', { anchor: 'wall' });
      for (let i = 0; i < 20; i++) host.frame(0.1);
      const plan = views.get('plan')!;
      const tiltsOf = (id: string) => { expect(host.turn(id as SurfaceId)).toBe(true); for (let i = 0; i < 40; i++) host.frame(0.1); return views.get(id)!.pose!; };
      let p = tiltsOf('plan');
      expect(p.presentation).toBe('upright');
      expect(p.pitch).toBeCloseTo(SLANT);
      expect(p.position.y).toBeLessThanOrEqual(VIEWER.head.y - AIR_LEAN_DROP + 1e-6);
      p = tiltsOf('plan');
      expect(p.pitch).toBeCloseTo(Math.PI / 2);
      expect(p.position.y).toBeLessThanOrEqual(VIEWER.head.y - FLAT_DROP + 1e-6);
      p = tiltsOf('plan');
      expect(p.pitch ?? 0).toBe(0);
      expect(plan.pose!.presentation).toBe('upright');
      const week = views.get('week')!;
      const onWall = { ...week.pose!.position };
      // Leaning out from the wall: its top edge at the wall, the rest towards the user.
      let w = tiltsOf('week');
      expect(w.pitch).toBeCloseTo(SLANT);
      expect(w.position.z).toBeGreaterThan(onWall.z);
      expect(w.position.y).toBeLessThan(onWall.y);
      w = tiltsOf('week');
      expect(w.presentation).toBe('flat');
      expect(w.position.z).toBeGreaterThan(onWall.z);
      w = tiltsOf('week');
      expect(w.presentation).toBe('upright');
      expect(w.pitch ?? 0).toBe(0);
      expect(w.position.z).toBeCloseTo(onWall.z, 2);
    });

    it('puts the grab bar where it is plainly the surface\'s own: below, else at the side nearer the middle of the view, else the other side, else above', () => {
      makeHost({}, { room: () => ({ surfaces: [wall], objects: [] }) });
      createSurface('tall', { anchor: 'wall' });
      views.get('tall')!.info = { size: { width: 0.4, height: 0.9 } };
      for (let i = 0; i < 40; i++) host.frame(0.1);
      const tall = views.get('tall')!;
      const bar = tall.handle!;
      // Alone, tall as it is: below it.
      expect(bar.upright).toBe(false);
      expect(bar.at!.y).toBeLessThan(tall.pose!.position.y - 0.4 * tall.scale);
      // Something put by hand just below it: the bar goes to its side, half way up, towards the middle of the view.
      const inner = (host as unknown as { hosts: Map<string, { userPlaced: boolean; target: SurfacePose | null }> }).hosts;
      // It stays where it is (as if put there by hand), so only its bar answers to what comes beside it.
      inner.get('tall')!.userPlaced = true;
      const under = (id: string, dx: number, dy: number) => {
        createSurface(id, { anchor: 'wall' });
        views.get(id)!.info = { size: { width: 0.4, height: 0.2 } };
        host.frame(0.1);
        const h = inner.get(id)!;
        h.userPlaced = true;
        h.target = { ...tall.pose!, position: { ...tall.pose!.position, x: tall.pose!.position.x + dx * tall.scale, y: tall.pose!.position.y + dy * tall.scale } };
        for (let i = 0; i < 60; i++) host.frame(0.1);
      };
      under('below', 0, -0.58);
      expect(bar.upright).toBe(true);
      expect(bar.at!.y).toBeCloseTo(tall.pose!.position.y, 2);
      const off = bar.at!.x - tall.pose!.position.x;
      expect(Math.abs(off)).toBeGreaterThan(0.2 * tall.scale);
      const near = tall.pose!.position.x > 0.05 ? -1 : 1;
      expect(Math.sign(off)).toBe(near);
      // And beside it there, and on its other side: above it.
      under('nearside', near * 0.43, 0);
      expect(Math.sign(bar.at!.x - tall.pose!.position.x)).toBe(-near);
      under('farside', -near * 0.43, 0);
      expect(bar.upright).toBe(false);
      expect(bar.at!.y).toBeGreaterThan(tall.pose!.position.y + 0.4 * tall.scale);
    });

    it('stands things on the floor either side of where the user faced on arriving, however they are looking when they are placed', () => {
      const floor: SceneSurface = { id: 'floor-1', kind: 'floor', shape: 'horizontal', y: 0, footprint: [{ x: -3, z: 3 }, { x: 3, z: 3 }, { x: 3, z: -3 }, { x: -3, z: -3 }] };
      const inRoom = { input: ['hands'] } as unknown as GrantedFeatures;
      makeHost({}, { room: () => ({ surfaces: [floor], objects: [] }), features: () => inRoom });
      host.frame(0.1);
      // They turn round before the chest is set down.
      viewerNow = { ...VIEWER, forward: { x: 0, y: 0, z: 1 } };
      host.setClientSurface('__chest' as SurfaceId, 'c' as CatalogId, [], { anchor: 'floor' });
      views.get('__chest')!.info = { size: { width: 0.5, height: 0.3 }, origin: 'base', sizing: 'physical' };
      for (let i = 0; i < 20; i++) host.frame(0.1);
      const at = views.get('__chest')!.pose!.position;
      // In front of where they faced (-z), within 60 degrees either side: never behind.
      expect(at.z).toBeLessThan(VIEWER.head.z);
      expect(Math.abs(Math.atan2(at.x - VIEWER.head.x, -(at.z - VIEWER.head.z)) * 180 / Math.PI)).toBeLessThanOrEqual(60 + 1e-6);
      viewerNow = VIEWER;
    });

    it('the app\'s own thing on the floor, made carriable, is moved by its grab bar and lands standing on the floor; the agent hears nothing', () => {
      const floor: SceneSurface = { id: 'floor-1', kind: 'floor', shape: 'horizontal', y: 0, footprint: [{ x: -3, z: 3 }, { x: 3, z: 3 }, { x: 3, z: -3 }, { x: -3, z: -3 }] };
      const inRoom = { input: ['hands'] } as unknown as GrantedFeatures;
      makeHost({}, { room: () => ({ surfaces: [floor], objects: [] }), features: () => inRoom });
      transport.emit('stateChange', 'connected');
      host.frame(0.1);
      host.setClientSurface('__chest' as SurfaceId, 'c' as CatalogId, [], { anchor: 'floor' }, { carriable: true });
      const view = views.get('__chest')!;
      view.info = { size: { width: 0.5, height: 0.3 }, origin: 'base', sizing: 'physical' };
      for (let i = 0; i < 20; i++) host.frame(0.1);
      expect(view.options.carriable).toBe(true);
      const before = { ...view.pose!.position };
      // Carried further off and up into the air, then let go.
      carryTo(view, { x: before.x * 1.4, y: 0.8, z: before.z * 1.4 }, () => host.frame(1 / 60));
      letGoOf(view.handle!);
      for (let i = 0; i < 60; i++) host.frame(0.1);
      expect(view.pose!.position.y).toBeCloseTo(0, 3);
      expect(view.pose!.presentation).toBe('standing');
      expect(Math.hypot(view.pose!.position.x - before.x, view.pose!.position.z - before.z)).toBeGreaterThan(0.1);
      expect(transport.named('__spatial_surface_moved')).toHaveLength(0);
      // Both hands on its helm do nothing: it is neither saved nor deleted.
      const h = view.handle!;
      const grip = { ...h.at! };
      h.held = { ...grip };
      host.frame(1 / 60);
      h.second = { x: grip.x - 0.16, y: grip.y, z: grip.z };
      host.frame(1 / 60);
      h.second = { x: grip.x - 0.6, y: grip.y, z: grip.z };
      host.frame(1 / 60);
      host.frame(1 / 60);
      expect(h.broken).toBe(0);
      expect(host.surfaceManager.getSurface('__chest' as SurfaceId)).toBeDefined();
    });

    it('a surface carried to a boundary wall and let go stays wholly in front of it; the wall is never a target', () => {
      // A side wall 1 m to the user's left, known only as a limit.
      const side: SceneSurface = { id: 'side', kind: 'other', shape: 'vertical', center: { x: -1, y: 1.3, z: -1 }, normal: { x: 1, y: 0, z: 0 }, halfWidth: 3, bottomY: 0, topY: 2.6 };
      makeHost({ boundaries: [side as never] });
      transport.emit('stateChange', 'connected');
      createSurface('plan', { anchor: 'user' });
      for (let i = 0; i < 20; i++) host.frame(0.1);
      const view = views.get('plan')!;
      carryTo(view, { x: -1.05, y: 1.2, z: -0.6 }, () => host.frame(1 / 60));
      letGoOf(view.handle!);
      for (let i = 0; i < 40; i++) host.frame(0.1);
      // Its nearest edge to the wall is in front of it (the surface is 0.4 wide, turned to face the user).
      const half = (0.4 * view.scale) / 2;
      const yaw = view.pose!.yaw;
      const edges = [-1, 1].map((k) => view.pose!.position.x + k * half * Math.cos(yaw));
      expect(Math.min(...edges)).toBeGreaterThanOrEqual(-1 - 1e-3);
      expect(transport.named('__spatial_surface_moved')[0]!.context['target']).not.toBe('side');
    });

    it('the app\'s own surface handles its own actions: they never go to the agent; it can be removed', () => {
      makeHost();
      transport.emit('stateChange', 'connected');
      const got: Array<[string, Record<string, unknown>]> = [];
      host.setClientSurface('__list' as SurfaceId, 'c' as CatalogId, [], { anchor: 'user' }, { onAction: (name, context) => got.push([name, context]) });
      views.get('__list')!.options.dispatch('takeOut', 'row' as ComponentId, { surfaceId: 'plan' });
      expect(got).toEqual([['takeOut', { surfaceId: 'plan' }]]);
      expect(transport.named('takeOut')).toHaveLength(0);
      expect(views.get('__list')!.options.carriable).toBe(false);
      host.removeClientSurface('__list' as SurfaceId);
      expect(host.surfaceManager.getSurface('__list' as SurfaceId)).toBeUndefined();
    });

    it('a surface lying on a table that grows too tall to use lying down stands up', () => {
      makeHost({}, { room: () => ({ surfaces: [TABLE], objects: [] }) });
      createSurface('panel', { anchor: 'table' });
      views.get('panel')!.info = { size: { width: 0.5, height: 0.3 } };
      for (let i = 0; i < 20; i++) host.frame(0.1);
      expect(views.get('panel')!.pose!.presentation).toBe('flat');
      // More rows arrive.
      views.get('panel')!.info = { size: { width: 0.6, height: FLAT_MAX_DEPTH + 0.2 } };
      for (let i = 0; i < 20; i++) host.frame(0.1);
      expect(views.get('panel')!.pose!.presentation).toBe('standing');
    });

    it('on a wall, the second steps along it from the first', () => {
      makeHost({}, { room: () => ({ surfaces: [wall], objects: [] }) });
      createSurface('week', { anchor: 'wall' });
      createSurface('notes', { anchor: 'wall' });
      views.get('week')!.info = { size: { width: 0.6, height: 0.4 } };
      views.get('notes')!.info = { size: { width: 0.4, height: 0.3 } };
      for (let i = 0; i < 80; i++) host.frame(0.1);
      expect(clashes()).toEqual([]);
    });

    it('in front of the user, on the table and on the wall together: none covers another', () => {
      makeHost({}, { room: () => ({ surfaces: [TABLE, wall], objects: [] }) });
      createSurface('cards', { anchor: 'table' });
      createSurface('calc', { anchor: 'table', orientation: 'vertical' });
      createSurface('week', { anchor: 'wall' });
      createSurface('note', { anchor: 'user' });
      views.get('cards')!.info = { size: { width: 0.5, height: 0.35 } };
      views.get('calc')!.info = { size: { width: 0.3, height: 0.4 } };
      views.get('week')!.info = { size: { width: 0.8, height: 0.5 } };
      views.get('note')!.info = { size: { width: 0.35, height: 0.25 } };
      for (let i = 0; i < 80; i++) host.frame(0.1);
      expect(clashes()).toEqual([]);
    });

    it('dropped onto a surface the user had also put there by hand, the one let go last keeps its spot and the other makes room', () => {
      makeHost();
      createSurface('cards', { anchor: 'table' });
      createSurface('plan', { anchor: 'user' });
      views.get('cards')!.info = { size: { width: 0.4, height: 0.3 } };
      views.get('plan')!.info = { size: { width: 0.4, height: 0.3 } };
      for (let i = 0; i < 20; i++) host.frame(0.1);
      // The cards were put where they are by hand.
      (host as unknown as { hosts: Map<string, { userPlaced: boolean }> }).hosts.get('cards')!.userPlaced = true;
      const cardsAt = { ...views.get('cards')!.pose!.position };
      const plan = views.get('plan')!;
      carryTo(plan, { ...cardsAt, y: cardsAt.y + 0.2 }, () => host.frame(1 / 60));
      plan.handle!.held = null;
      for (let i = 0; i < 80; i++) host.frame(0.1);
      expect(Math.hypot(plan.pose!.position.x - cardsAt.x, plan.pose!.position.z - cardsAt.z)).toBeLessThan(0.05);
      expect(Math.hypot(views.get('cards')!.pose!.position.x - cardsAt.x, views.get('cards')!.pose!.position.z - cardsAt.z)).toBeGreaterThan(0.2);
      expect(clashes()).toEqual([]);
    });

    it('a surface the user drops onto another keeps its spot, and the other makes room', () => {
      makeHost();
      createSurface('cards', { anchor: 'table' });
      createSurface('plan', { anchor: 'user' });
      views.get('cards')!.info = { size: { width: 0.4, height: 0.3 } };
      views.get('plan')!.info = { size: { width: 0.4, height: 0.3 } };
      for (let i = 0; i < 20; i++) host.frame(0.1);
      const cardsAt = { ...views.get('cards')!.pose!.position };
      // Carry the plan by its helm and let go right where the cards are.
      const plan = views.get('plan')!;
      // Upright, just over the table there (it can't be carried into or under it).
      carryTo(plan, { ...cardsAt, y: cardsAt.y + 0.2 }, () => host.frame(1 / 60));
      plan.handle!.held = null;
      for (let i = 0; i < 80; i++) host.frame(0.1);
      // The plan is where it was let go, on the table where the cards were; the cards moved.
      expect(Math.hypot(plan.pose!.position.x - cardsAt.x, plan.pose!.position.z - cardsAt.z)).toBeLessThan(0.05);
      expect(Math.hypot(views.get('cards')!.pose!.position.x - cardsAt.x, views.get('cards')!.pose!.position.z - cardsAt.z)).toBeGreaterThan(0.2);
      expect(clashes()).toEqual([]);
    });

    it('nothing moves because the user leans or turns', () => {
      makeHost({}, { room: () => ({ surfaces: [TABLE, wall], objects: [] }) });
      createSurface('cards', { anchor: 'table' });
      createSurface('week', { anchor: 'wall' });
      views.get('cards')!.info = { size: { width: 0.5, height: 0.35 } };
      views.get('week')!.info = { size: { width: 0.8, height: 0.5 } };
      for (let i = 0; i < 40; i++) host.frame(0.1);
      const before = [...views.values()].map((v) => v.pose && { ...v.pose.position });
      viewerNow = { ...VIEWER, head: { x: 0.25, y: 1.1, z: -0.1 }, forward: { x: 0.5, y: 0, z: -0.85 } };
      for (let i = 0; i < 40; i++) host.frame(0.1);
      expect([...views.values()].map((v) => v.pose && { ...v.pose.position })).toEqual(before);
      viewerNow = VIEWER;
    });
  });

  it('hides the grab bar of a surface with nothing drawn (an empty transparent Slot), and shows it again when something is', () => {
    makeHost();
    createSurface('cards', { anchor: 'user' });
    host.frame(1 / 60);
    const view = views.get('cards')!;
    expect(view.handle!.visible).toBe(true);
    // Every card moved away: the Slot is still there to drop on, but nothing of it is drawn.
    view.info = { size: { width: 0.24, height: 0.12 }, drawn: false };
    host.frame(1 / 60);
    expect(view.handle!.visible).toBe(false);
    view.info = { size: { width: 0.4, height: 0.3 }, drawn: true };
    host.frame(1 / 60);
    expect(view.handle!.visible).toBe(true);
  });

  it('removes a surface\'s view when the agent deletes it', () => {
    makeHost();
    createSurface('cards', { anchor: 'table' });
    agentSends({ deleteSurface: { surfaceId: 'cards' } });
    expect(views.get('cards')!.disposed).toBe(true);
    expect(transport.named('surface_deleted')).toHaveLength(0);
  });

  it('uses the device the platform reports, and gives the agent its traits rather than guessing', () => {
    const features: GrantedFeatures = { passthrough: true, eyeGaze: true, depthSensing: false, handTracking: true, controllers: false };
    makeHost({}, { features: () => features, profile: () => DEVICE_PROFILES['meta-vr-glasses'] });
    host.frame(1 / 60);
    expect(host.environment().device).toMatchObject({ profile: 'meta-vr-glasses', traits: ['passthrough', 'narrow-view'] });
    host.stop();
    // A platform that doesn't say: generic, whatever the features suggest.
    makeHost({}, { features: () => features });
    host.frame(1 / 60);
    expect(host.environment().device).toMatchObject({ profile: 'generic', traits: ['passthrough'] });
  });

  it('keeps the user\'s permissions in the store it is given, and nowhere with none', () => {
    const data = new Map<string, string>();
    const local = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
    makeHost({ storage: { local, session: null } });
    host.setSpatialPermissions({ room: false, position: true, gaze: true, view: false });
    host.stop();
    makeHost({ storage: { local, session: null } });
    expect(host.spatialPermissions).toEqual({ room: false, position: true, gaze: true, view: false });
    host.stop();
    makeHost({ storage: { local: null, session: null } });
    expect(host.spatialPermissions.room).toBe(true);
  });
});

describe('XRHost and threads: coming back to the surface you left', () => {
  const memoryStore = () => {
    const store = new Map<string, string>();
    return { store, local: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } } };
  };
  const threaded = (local: ReturnType<typeof memoryStore>['local']): Partial<XRHostOptions> => ({
    catalogs: [{ namespace: 'test-catalog' }],
    transportOptions: { thread: { id: 'thread-abc123' } },
    storage: { local, session: null },
  });

  it('one live tab per thread: opened in another tab, this one stops quietly; Use here takes it back from what the thread kept', () => {
    vi.useFakeTimers();
    const { store, local } = memoryStore();
    let listener: ((e: { data: unknown }) => void) | null = null;
    const posted: unknown[] = [];
    const channel = {
      postMessage: (m: unknown) => posted.push(m),
      addEventListener: (_t: 'message', l: (e: { data: unknown }) => void) => { listener = l; },
      removeEventListener: () => { listener = null; },
      close: () => {},
    };
    const told: boolean[] = [];
    makeHost({ ...threaded(local), tabChannel: channel, onThreadElsewhere: (e) => told.push(e) });
    expect(posted).toEqual([expect.objectContaining({ type: 'claim', thread: 'thread-abc123' })]);
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    createSurface('cards', { anchor: 'table' });
    vi.advanceTimersByTime(400);
    host.frame(1 / 60);
    expect(views.get('cards')).toBeDefined();

    // Another tab opens the thread.
    listener!({ data: { type: 'claim', thread: 'thread-abc123', tab: 'other-tab' } });
    expect(told).toEqual([true]);
    expect(host.threadElsewhere).toBe(true);
    expect(transport.disconnects).toEqual([true]);
    expect(host.surfaceManager.getSurface('cards' as never)).toBeUndefined();
    expect(views.get('cards')!.disposed).toBe(true);
    vi.advanceTimersByTime(400);
    // Nothing told to the agent, and the thread's surfaces are as the other tab keeps them.
    expect(transport.named('surface_deleted')).toEqual([]);
    expect(store.get('freesail_thread_surfaces_thread-abc123')).toContain('cards');

    // Use here: a new session, from what the thread kept.
    const connects = transport.connects;
    host.useThreadHere();
    expect(told).toEqual([true, false]);
    expect(posted.length).toBe(2);
    expect(transport.connects).toBe(connects + 1);
    transport.sessionId = 'session-2';
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-2', {});
    expect(host.surfaceManager.getSurface('cards' as never)).toBeDefined();
    expect(transport.named('__surfaces_restored').at(-1)!.context).toEqual({ surfaces: ['cards'] });
    vi.useRealTimers();
  });

  it('continues a thread through the app\'s own ThreadSupport: its keeper saves and brings back, its tab guard is claimed', () => {
    vi.useFakeTimers();
    const kept = new Map<string, SerializedSurface[]>();
    const calls: string[] = [];
    const support: ThreadSupport = {
      keeper: ({ threadId }) => ({
        bringBack: (manager) => {
          calls.push(`back ${threadId}`);
          const surfaces = kept.get(threadId) ?? [];
          if (surfaces.length) manager.restore(surfaces);
          return { surfaces: surfaces.map((x) => x.id), hidden: [], notes: [] };
        },
        save: (snapshot) => { calls.push('save'); kept.set(threadId, snapshot.filter((x) => !x.id.startsWith('__'))); },
      }),
      tab: (threadId) => ({ claim: () => calls.push(`claim ${threadId}`), dispose: () => calls.push('dispose') }),
    };
    const { store, local } = memoryStore();
    makeHost({ ...threaded(local), threadSupport: support });
    expect(calls).toContain('claim thread-abc123');
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    createSurface('cards', { anchor: 'table' });
    vi.advanceTimersByTime(400);
    expect(kept.get('thread-abc123')!.map((x) => x.id)).toEqual(['cards']);
    // Nothing in the browser's own keeping.
    expect([...store.keys()].filter((k) => k.startsWith('freesail_thread_'))).toEqual([]);
    host.stop();
    expect(calls).toContain('dispose');
    // A new session of the thread: brought back by the app's keeper.
    makeHost({ ...threaded(local), threadSupport: support });
    transport.sessionId = 'session-2';
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-2', {});
    expect(calls).toContain('back thread-abc123');
    expect(host.surfaceManager.getSurface('cards' as never)).toBeDefined();
    expect(transport.named('__surfaces_restored').at(-1)!.context).toEqual({ surfaces: ['cards'] });
    vi.useRealTimers();
  });

  it('with no ThreadSupport (null), nothing is kept between sessions and every tab carries on', () => {
    vi.useFakeTimers();
    const { store, local } = memoryStore();
    const posted: unknown[] = [];
    const channel = { postMessage: (m: unknown) => posted.push(m), addEventListener: () => {}, removeEventListener: () => {}, close: () => {} };
    makeHost({ ...threaded(local), threadSupport: null, tabChannel: channel });
    expect(posted).toEqual([]);
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    createSurface('cards', { anchor: 'table' });
    vi.advanceTimersByTime(400);
    expect(host.surfaceManager.getSurface('cards' as never)).toBeDefined();
    expect([...store.keys()].filter((k) => k.startsWith('freesail_thread_'))).toEqual([]);
    host.stop();
    makeHost({ ...threaded(local), threadSupport: null });
    transport.sessionId = 'session-2';
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-2', {});
    expect(host.surfaceManager.getSurface('cards' as never)).toBeUndefined();
    expect(transport.named('__surfaces_restored')).toEqual([]);
    vi.useRealTimers();
  });

  it('tells the app each time the surface is saved, so it can keep it with the thread too', () => {
    vi.useFakeTimers();
    const { local } = memoryStore();
    const saved: Array<{ thread: string; ids: string[] }> = [];
    makeHost({ ...threaded(local), onSurfacesSaved: (thread, surfaces) => saved.push({ thread, ids: surfaces.map((x) => x.id) }) });
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    createSurface('cards', { anchor: 'table' });
    vi.advanceTimersByTime(400);
    expect(saved.at(-1)).toEqual({ thread: 'thread-abc123', ids: ['cards'] });
    // Not when the connection goes (that clears the scene, not the surface).
    const before = saved.length;
    transport.emit('stateChange', 'disconnected');
    vi.advanceTimersByTime(400);
    expect(saved.length).toBe(before);
    vi.useRealTimers();
  });

  it('keeps the agent\'s surfaces under the thread, and brings them back in a new session', () => {
    vi.useFakeTimers();
    const { store, local } = memoryStore();
    makeHost(threaded(local));
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    createSurface('cards', { anchor: 'table' });
    agentSends({ updateDataModel: { surfaceId: 'cards', path: '/tasks', value: [{ id: 'boiler', title: 'Message the landlord' }] } });
    vi.advanceTimersByTime(400);
    const kept = JSON.parse(store.get('freesail_thread_surfaces_thread-abc123')!) as Array<{ id: string; dataModel: unknown }>;
    expect(kept.map((s) => s.id)).toEqual(['cards']);

    // The headset was away: the connection went (which clears the scene), and later a new session.
    transport.emit('stateChange', 'disconnected');
    vi.advanceTimersByTime(400);
    expect(store.get('freesail_thread_surfaces_thread-abc123')).toContain('boiler');
    host.stop();
    transport = new FakeTransport();
    transport.sessionId = 'session-2';
    views = new Map();
    makeHost(threaded(local));
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-2', { invalidated: true, previousSessionId: 'session-1' });
    host.frame(1 / 60);
    expect(views.get('cards')).toBeDefined();
    expect(views.get('cards')!.pose!.position.y).toBeCloseTo(0.75, 1);
    expect(transport.named('__surfaces_restored')[0]!.context).toEqual({ surfaces: ['cards'] });
  });

  it('forgets a surface the agent deleted, and brings back nothing for a catalog it no longer draws', () => {
    vi.useFakeTimers();
    const { store, local } = memoryStore();
    makeHost(threaded(local));
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    createSurface('cards', { anchor: 'table' });
    createSurface('week', { anchor: 'wall' });
    agentSends({ deleteSurface: { surfaceId: 'week' } });
    vi.advanceTimersByTime(400);
    expect((JSON.parse(store.get('freesail_thread_surfaces_thread-abc123')!) as Array<{ id: string }>).map((s) => s.id)).toEqual(['cards']);

    host.stop();
    transport = new FakeTransport();
    views = new Map();
    makeHost({ ...threaded(local), catalogs: [{ namespace: 'another-catalog' }] });
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-2', {});
    expect(views.get('cards')).toBeUndefined();
    expect(transport.named('__surfaces_restored')).toEqual([]);
  });

  it('tells the agent once per session when the user enters the room', () => {
    let features: GrantedFeatures | null = null;
    makeHost({}, { features: () => features });
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    host.frame(1 / 60);
    expect(transport.named('__spatial_entered')).toEqual([]);
    features = { hitTest: false, planes: false, meshes: false, anchors: false, depth: false, camera: false, handTracking: true, input: ['hands'] } as unknown as GrantedFeatures;
    host.frame(1 / 60);
    host.frame(1 / 60);
    expect(transport.named('__spatial_entered')).toHaveLength(1);
    expect(transport.named('__spatial_entered')[0]!.context).toEqual({});
    // Out and back in, in the same session: no second welcome.
    features = null;
    host.frame(1 / 60);
    features = { input: ['hands'] } as unknown as GrantedFeatures;
    host.frame(1 / 60);
    expect(transport.named('__spatial_entered')).toHaveLength(1);
  });

  it('tells the agent when the user steps out of the room and comes back, in the same session', () => {
    let features: GrantedFeatures | null = null;
    makeHost({}, { features: () => features });
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    host.frame(1 / 60);
    // Not yet arrived: going nowhere says nothing.
    features = null;
    host.frame(1 / 60);
    expect(transport.named('__spatial_left')).toEqual([]);
    features = { input: ['hands'] } as unknown as GrantedFeatures;
    host.frame(1 / 60);
    expect(transport.named('__spatial_returned')).toEqual([]);
    // Out to the page, and back.
    features = null;
    host.frame(1 / 60);
    host.frame(1 / 60);
    expect(transport.named('__spatial_left')).toHaveLength(1);
    expect(transport.named('__spatial_left')[0]!.context).toEqual({});
    features = { input: ['hands'] } as unknown as GrantedFeatures;
    host.frame(1 / 60);
    host.frame(1 / 60);
    expect(transport.named('__spatial_returned')).toHaveLength(1);
    expect(transport.named('__spatial_entered')).toHaveLength(1);
  });

  it('says the user entered only once the gateway knows the catalogs and what came back', async () => {
    const features = { input: ['hands'] } as unknown as GrantedFeatures;
    makeHost({ catalogs: [{ namespace: 'test-catalog', schema: { catalogId: 'test-catalog' } }] }, { features: () => features });
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    host.frame(1 / 60);
    expect(transport.named('__spatial_entered')).toEqual([]);
    await Promise.resolve();
    await Promise.resolve();
    host.frame(1 / 60);
    expect(transport.named('__spatial_entered')).toHaveLength(1);
  });

  it('lets the app adjust a surface coming back, and tells the agent what it changed', () => {
    vi.useFakeTimers();
    const { local } = memoryStore();
    makeHost(threaded(local));
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    createSurface('cards', { anchor: 'table' });
    agentSends({ updateDataModel: { surfaceId: 'cards', path: '/tasks', value: [{ id: 'old' }] } });
    vi.advanceTimersByTime(400);
    host.stop();
    transport = new FakeTransport();
    views = new Map();
    makeHost({
      ...threaded(local),
      onSurfacesRestore: (surfaces) => ({
        surfaces: surfaces.map((x) => ({ ...x, dataModel: { tasks: [{ id: 'new' }] } })),
        notes: ['Moved one task to today.'],
      }),
    });
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-2', {});
    expect(host.surfaceManager.getSurface('cards')!.dataModel).toEqual({ tasks: [{ id: 'new' }] });
    expect(transport.named('__surfaces_restored')[0]!.context).toEqual({ surfaces: ['cards'], notes: ['Moved one task to today.'] });
  });
});

describe('XRHost: putting surfaces away in the chest and the trash', () => {
  const memoryStore = () => {
    const store = new Map<string, string>();
    return { store, local: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } } };
  };
  const threaded = (local: ReturnType<typeof memoryStore>['local']): Partial<XRHostOptions> => ({
    catalogs: [{ namespace: 'test-catalog' }],
    transportOptions: { thread: { id: 'thread-abc123' } },
    storage: { local, session: null },
  });
  /** A chest on the floor to the user's left: anything let go within 30 cm across of it, and up to 70 cm above it, goes in (as Harbour's). */
  const CHEST_AT: Vec3 = { x: -1.1, y: 0.3, z: -0.4 };
  /** Just above the chest: as low as a carried upright surface may come (it stays clear of the floor). */
  const OVER_CHEST: Vec3 = { ...CHEST_AT, y: CHEST_AT.y + 0.55 };
  const chest = (lit: boolean[]) => ({
    kind: 'chest' as const,
    contains: (p: Vec3) => Math.hypot(p.x - CHEST_AT.x, p.z - CHEST_AT.z) < 0.3 && p.y >= CHEST_AT.y && p.y <= CHEST_AT.y + 0.7,
    highlight: (on: boolean) => { lit.push(on); },
  });
  const start = (local: ReturnType<typeof memoryStore>['local'], sessionId = 'session-1') => {
    transport.sessionId = sessionId;
    makeHost(threaded(local));
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', sessionId, {});
  };

  /** Run the frame loop for a while (frames are clamped to 0.1 s). */
  const run = (seconds: number) => { for (let t = 0; t < seconds; t += 0.1) host.frame(0.1); };
  const notices = () => host.surfaceManager.getSurface(NOTICE_SURFACE)?.dataModel['notices'];

  it('a surface the app adds for the agent waits until the agent is ready, then is an ordinary surface, and the agent is told', async () => {
    const { local } = memoryStore();
    transport.sessionId = 'session-1';
    makeHost(threaded(local));
    host.addSurface('welcome' as SurfaceId, 'c' as CatalogId, [{ id: 'root', component: 'Text', text: 'Welcome' } as never], { anchor: 'user' });
    // Not before the agent is ready.
    expect(host.surfaceManager.getSurface('welcome' as SurfaceId)).toBeUndefined();
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    await new Promise((r) => setTimeout(r, 0));
    expect(host.surfaceManager.getSurface('welcome' as SurfaceId)).toBeDefined();
    expect(transport.named('__spatial_surface_added').map((a) => a.context)).toEqual([{ surfaceId: 'welcome', title: 'Welcome', by: 'app' }]);
    host.frame(0.1);
    // An ordinary surface: the user can carry it.
    expect(views.get('welcome')!.options.carriable).toBe(true);
    // Added again (it is there): nothing new.
    host.addSurface('welcome' as SurfaceId, 'c' as CatalogId, [], { anchor: 'user' });
    expect(transport.named('__spatial_surface_added')).toHaveLength(1);
  });

  it('sets a surface the app adds with a tilt down turned so (welcome cards slanted on the table), and the agent is not told of a turn', async () => {
    const { local } = memoryStore();
    start(local);
    await new Promise((r) => setTimeout(r, 0));
    host.addSurface('welcome' as SurfaceId, 'c' as CatalogId, [{ id: 'root', component: 'Text', text: 'Welcome' } as never], { anchor: 'table' }, { tilt: 'slanted' });
    await new Promise((r) => setTimeout(r, 0));
    run(2);
    expect(tiltOf(views.get('welcome')!.pose!)).toBe('slanted');
    expect(transport.named('__spatial_surface_turned')).toEqual([]);
    // Its grab bar is above the table it leans on, not inside it.
    expect(views.get('welcome')!.handle!.at!.y).toBeGreaterThan((TABLE as { y: number }).y);
  });

  it('a surface the app asks to go behind stands behind the app\'s other board on the table, whichever is measured first', async () => {
    const { local } = memoryStore();
    start(local);
    await new Promise((r) => setTimeout(r, 0));
    host.addSurface('welcome' as SurfaceId, 'c' as CatalogId, [{ id: 'root', component: 'Text', text: 'Welcome' } as never], { anchor: 'table', primary: true, orientation: 'vertical' }, { behind: true });
    host.addSurface('game' as SurfaceId, 'c' as CatalogId, [{ id: 'root', component: 'Text', text: 'Game' } as never], { anchor: 'table', orientation: 'horizontal' });
    await new Promise((r) => setTimeout(r, 0));
    run(3);
    const cards = views.get('welcome')!.pose!;
    const game = views.get('game')!.pose!;
    // Further from the user (who faces -z) than the game.
    expect(cards.position.z).toBeLessThan(game.position.z);
  });

  it('a surface the app asks to go behind stands behind the table\'s primary (the welcome cards behind the game)', async () => {
    const { local } = memoryStore();
    start(local);
    await new Promise((r) => setTimeout(r, 0));
    host.addSurface('welcome' as SurfaceId, 'c' as CatalogId, [{ id: 'root', component: 'Text', text: 'Welcome' } as never], { anchor: 'table', orientation: 'vertical' }, { behind: true });
    host.addSurface('game' as SurfaceId, 'c' as CatalogId, [{ id: 'root', component: 'Text', text: 'Game' } as never], { anchor: 'table', primary: true, orientation: 'horizontal' });
    // The primary keeps the middle.
    await new Promise((r) => setTimeout(r, 0));
    run(3);
    const cards = views.get('welcome')!.pose!;
    const game = views.get('game')!.pose!;
    // Further from the user (who faces -z) than the game.
    expect(cards.position.z).toBeLessThan(game.position.z);
    expect(Math.abs(game.position.x)).toBeLessThan(0.05);
    expect(Math.abs(cards.position.x - game.position.x)).toBeLessThan(0.05);
  });

  it('hides a surface let go over the chest: it leaves the room, stays live, and the agent is told', () => {
    const { local } = memoryStore();
    start(local);
    const lit: boolean[] = [];
    let received = 0;
    host.addPutAwayPlace({ ...chest(lit), received: () => received++ });
    let changes = 0;
    host.onChestChange(() => changes++);
    createSurface('week', { anchor: 'user' });
    agentSends({ updateComponents: { surfaceId: 'week', components: [{ id: 'root', component: 'Text', text: 'This week' }] } });
    host.frame(1 / 60);
    const view = views.get('week')!;

    carryTo(view, { ...OVER_CHEST }, () => host.frame(1 / 60));
    expect(lit).toEqual([true]);
    view.handle!.held = null;
    letGoOf(view.handle!);

    expect(lit).toEqual([true, false]);
    // The chest shows it took it in (it opens, a heart rises), once.
    expect(received).toBe(1);
    expect(view.disposed).toBe(true);
    expect(host.surfaceManager.isHidden('week' as SurfaceId)).toBe(true);
    expect(host.chestList()).toEqual([{ surfaceId: 'week', title: 'This week', at: expect.any(Number), changed: false }]);
    expect(changes).toBeGreaterThan(0);
    expect(transport.named('surface_hidden').map((a) => a.context)).toEqual([{ surfaceId: 'week', by: 'user' }]);
    expect(transport.named('surface_deleted')).toEqual([]);
    expect(transport.named('__spatial_surface_moved')).toEqual([]);
  });

  it('keeps a hidden surface hidden when the agent changes it, and shows one notice by the chest instead', () => {
    const { local } = memoryStore();
    start(local);
    const noticeAt: Vec3 = { x: -0.8, y: 0.8, z: -0.5 };
    host.addPutAwayPlace({ ...chest([]), noticeAt: () => noticeAt });
    createSurface('week', { anchor: 'wall' });
    agentSends({ updateDataModel: { surfaceId: 'week', path: '/days', value: ['Mon'] } });
    expect(host.putAway('week' as SurfaceId, 'chest')).toBe(true);

    // Reads are answered as usual.
    agentSends({ getDataModel: { surfaceId: 'week' } });
    expect(transport.named('__get_data_model_response')[0]!.context).toEqual({ current_data_model: { days: ['Mon'] } });

    // Changed in parts: it stays hidden, marked in the chest, and one notice comes once it settles.
    agentSends({ updateDataModel: { surfaceId: 'week', path: '/days', value: ['Mon', 'Tue'] } });
    agentSends({ updateComponents: { surfaceId: 'week', components: [{ id: 'root', component: 'Text', text: 'Week' }] } });
    expect(host.surfaceManager.getSurface('week')!.dataModel).toEqual({ days: ['Mon', 'Tue'] });
    expect(host.surfaceManager.isHidden('week' as SurfaceId)).toBe(true);
    expect(views.get('week')!.disposed).toBe(true);
    expect(host.chestList()[0]!.changed).toBe(true);
    expect(notices()).toBeUndefined();
    run(NOTICE_SETTLE + 0.2);
    expect(notices()).toEqual([{ surfaceId: 'week', title: 'Week', kind: 'changed' }]);
    // By the chest, where the surface is.
    const at = views.get(NOTICE_SURFACE)!.pose!.position;
    expect(Math.hypot(at.x - noticeAt.x, at.z - noticeAt.z)).toBeLessThan(0.6);

    // Show brings the surface out, as it is now, and takes the notice down; nothing of it goes to the agent.
    views.get(NOTICE_SURFACE)!.options.dispatch('show', 'root' as ComponentId, { surfaceId: 'week' });
    expect(host.surfaceManager.isHidden('week' as SurfaceId)).toBe(false);
    host.frame(1 / 60);
    expect(views.get('week')!.disposed).toBe(false);
    expect(host.surfaceManager.getSurface(NOTICE_SURFACE)).toBeUndefined();
    expect(host.chestList()).toEqual([]);
    expect(transport.named('surface_shown').map((a) => a.context)).toEqual([{ surfaceId: 'week', by: 'user' }]);
    expect(transport.named('show')).toEqual([]);
    expect(transport.errors).toEqual([]);
  });

  it('takes a notice down after a while, or when dismissed, and keeps the mark in the chest', () => {
    const { local } = memoryStore();
    start(local);
    createSurface('a', { anchor: 'wall' });
    createSurface('b', { anchor: 'wall' });
    host.putAway('a' as SurfaceId, 'chest');
    host.putAway('b' as SurfaceId, 'chest');
    agentSends({ updateDataModel: { surfaceId: 'a', path: '/x', value: 1 } });
    agentSends({ updateDataModel: { surfaceId: 'b', path: '/x', value: 1 } });
    run(NOTICE_SETTLE + 0.2);
    expect((notices() as unknown[]).length).toBe(2);
    views.get(NOTICE_SURFACE)!.options.dispatch('dismiss', 'root' as ComponentId, { surfaceId: 'a' });
    expect(notices()).toEqual([{ surfaceId: 'b', title: 'B', kind: 'changed' }]);
    run(NOTICE_LINGER);
    expect(host.surfaceManager.getSurface(NOTICE_SURFACE)).toBeUndefined();
    expect(host.chestList().map((i) => i.changed)).toEqual([true, true]);
    expect(host.surfaceManager.isHidden('a' as SurfaceId)).toBe(true);
  });

  it('tells the user when the agent deletes a surface they hid', () => {
    const { local } = memoryStore();
    start(local);
    createSurface('week', { anchor: 'wall' });
    agentSends({ updateComponents: { surfaceId: 'week', components: [{ id: 'root', component: 'Text', text: 'This week' }] } });
    host.putAway('week' as SurfaceId, 'chest');
    agentSends({ deleteSurface: { surfaceId: 'week' } });
    expect(host.surfaceManager.getSurface('week')).toBeUndefined();
    expect(host.chestList()).toEqual([]);
    run(NOTICE_SETTLE + 0.2);
    expect(notices()).toEqual([{ surfaceId: 'week', title: 'This week', kind: 'deleted' }]);
    expect(transport.named('surface_deleted')).toEqual([]);
  });

  it('keeps the chest with the surface from session to session, until the user takes a surface out', () => {
    vi.useFakeTimers();
    const { local } = memoryStore();
    start(local);
    createSurface('week', { anchor: 'wall' });
    createSurface('cards', { anchor: 'table' });
    host.putAway('week' as SurfaceId, 'chest');
    vi.advanceTimersByTime(400);

    host.stop();
    transport = new FakeTransport();
    views = new Map();
    start(local, 'session-2');
    expect(host.chestList().map((i) => i.surfaceId)).toEqual(['week']);
    expect(host.surfaceManager.isHidden('week' as SurfaceId)).toBe(true);
    expect(views.has('week')).toBe(false);
    expect(transport.named('__surfaces_restored')[0]!.context).toEqual({ surfaces: ['cards'], hidden: ['week'] });

    expect(host.takeOut('week' as SurfaceId)).toBe(true);
    expect(views.has('week')).toBe(true);
    expect(transport.named('surface_shown')[0]!.context).toEqual({ surfaceId: 'week', by: 'user' });
    expect(host.takeOut('week' as SurfaceId)).toBe(false);
  });

  it('puts a surface away and brings it back when the agent asks (the user asked it), without echoing it back', () => {
    // The headset says it can put surfaces away, so the gateway offers the agent update_surface's `hidden`.
    let capabilities: unknown;
    makeHost({ createTransport: (o) => { capabilities = o.capabilities; return transport as unknown as A2UITransport; } });
    expect(capabilities).toMatchObject({ hiddenSurfaces: true });
    // It declares its renderer, so the agent gets the prompt for a headset ('xr' when the platform names none).
    expect(capabilities).toMatchObject({ renderer: { name: 'xr', kind: 'spatial' } });
    host.stop();
    transport = new FakeTransport();
    const { local } = memoryStore();
    start(local);
    createSurface('week', { anchor: 'wall' });
    host.frame(1 / 60);
    agentSends({ updateSurface: { surfaceId: 'week', hidden: true } });
    expect(host.surfaceManager.isHidden('week' as SurfaceId)).toBe(true);
    expect(views.get('week')!.disposed).toBe(true);
    expect(host.chestList().map((i) => i.surfaceId)).toEqual(['week']);
    agentSends({ updateSurface: { surfaceId: 'week', hidden: false } });
    expect(host.surfaceManager.isHidden('week' as SurfaceId)).toBe(false);
    host.frame(1 / 60);
    expect(views.get('week')!.disposed).toBe(false);
    expect(transport.named('surface_hidden')).toEqual([]);
    expect(transport.named('surface_shown')).toEqual([]);
    run(NOTICE_SETTLE + 0.2);
    expect(host.surfaceManager.getSurface(NOTICE_SURFACE)).toBeUndefined();

    agentSends({ updateSurface: { surfaceId: 'nope', hidden: true } });
    agentSends({ updateSurface: { surfaceId: '__assistant', hidden: true } });
    expect(transport.errors.map((e) => e.code)).toEqual(['SURFACE_NOT_FOUND']);
  });

  it('deletes a surface thrown in the trash at once, and refuses the agent\'s changes to it', () => {
    const { local } = memoryStore();
    start(local);
    createSurface('note', { anchor: 'table' });
    expect(host.putAway('note' as SurfaceId, 'trash')).toBe(true);
    expect(host.surfaceManager.getSurface('note')).toBeUndefined();
    expect(host.chestList()).toEqual([]);
    // The agent is told at once, as when any client deletes a surface.
    expect(transport.named('surface_deleted').map((a) => a.context)).toEqual([{ surfaceId: 'note', reason: 'client' }]);
    expect(transport.named('__spatial_surface_trashed')).toEqual([]);

    agentSends({ updateDataModel: { surfaceId: 'note', path: '/text', value: 'x' } });
    expect(transport.errors.map((e) => e.code)).toEqual(['SURFACE_DELETED']);
    expect(host.surfaceManager.getSurface('note')).toBeUndefined();
    // A new surface may take its id.
    createSurface('note', { anchor: 'table' });
    expect(host.surfaceManager.getSurface('note')).toBeDefined();
  });

  it('never puts away the headset\'s own surfaces', () => {
    makeHost({ assistant: { spatial: { anchor: 'user', orientation: 'vertical' } } });
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    expect(host.putAway('__assistant' as SurfaceId, 'chest')).toBe(false);
    expect(host.putAway('__assistant' as SurfaceId, 'trash')).toBe(false);
  });
});

describe('XRHost with a plain carry (the grab bar without the helm)', () => {
  const makePlain = () => makeHost({ surfaceHandler: new PlainCarry() });
  const run = (seconds: number) => { for (let t = 0; t < seconds; t += 0.1) host.frame(0.1); };

  it('carries a surface by its bar and sets it down on the table, telling the agent where, with no wheel drawn and the bar in sight', () => {
    makePlain();
    createSurface('plan', { anchor: 'user' });
    host.frame(1 / 60);
    const view = views.get('plan')!;
    carryTo(view, { x: 0, y: 0.95, z: -0.8 }, () => host.frame(1 / 60));
    expect(view.pose!.position.z).toBeCloseTo(-0.8, 1);
    // Carried: the bar stays, drawn held; no helm.
    expect(view.handle!.state).toBe('held');
    expect(view.handle!.visible).toBe(true);
    expect(view.handle!.helm).toBeNull();
    // Let go: it lands on the table at once (nothing lingers).
    view.handle!.held = null;
    host.frame(1 / 60);
    expect(transport.named('__spatial_surface_moved').map((m) => m.context)).toEqual([{ surfaceId: 'plan', target: 'table-1', kind: 'table' }]);
    run(1);
    expect(view.handle!.state).toBe('idle');
    expect(view.handle!.helm).toBeNull();
  });

  it('a pinch on the bar that barely moves carries nothing, and letting go sends nothing', () => {
    makePlain();
    createSurface('plan', { anchor: 'table' });
    run(2);
    const view = views.get('plan')!;
    const before = { ...view.pose!.position };
    const h = view.handle!;
    h.held = { ...h.at! };
    host.frame(1 / 60);
    h.held = { ...h.at!, x: h.at!.x + CARRY_START / 2 };
    host.frame(1 / 60);
    expect(h.state).toBe('held');
    h.held = null;
    run(1);
    expect(view.pose!.position.x).toBeCloseTo(before.x, 6);
    expect(view.pose!.position.z).toBeCloseTo(before.z, 6);
    expect(transport.named('__spatial_surface_moved')).toEqual([]);
  });

  it('never spins, tilts, saves or breaks: the hub, the hand\'s tilt and a second hand do nothing', () => {
    makePlain();
    createSurface('plan', { anchor: 'table' });
    run(2);
    const view = views.get('plan')!;
    const tilt = tiltOf(view.pose!);
    const yaw = view.pose!.yaw;
    const h = view.handle!;
    h.held = { ...h.at! };
    h.pitch = Math.PI / 2;
    h.hub = true;
    host.frame(1 / 60);
    // The other hand pulled far apart, as to break a helm.
    h.second = { ...h.at!, x: h.at!.x + 0.5 };
    for (let i = 0; i < 10; i++) host.frame(1 / 60);
    h.held = null;
    h.second = null;
    run(1);
    expect(tiltOf(view.pose!)).toBe(tilt);
    expect(view.pose!.yaw).toBeCloseTo(yaw, 6);
    expect(h.cues).toEqual([]);
    expect(h.broken + h.saved).toBe(0);
    expect(view.disposed).toBe(false);
    expect(transport.named('__spatial_surface_turned')).toEqual([]);
  });

  it('a surface let go over the chest goes in', () => {
    makePlain();
    const CHEST_AT: Vec3 = { x: -1.1, y: 0.3, z: -0.4 };
    host.addPutAwayPlace({
      kind: 'chest',
      contains: (p: Vec3) => Math.hypot(p.x - CHEST_AT.x, p.z - CHEST_AT.z) < 0.3 && p.y >= CHEST_AT.y && p.y <= CHEST_AT.y + 0.7,
    });
    createSurface('week', { anchor: 'user' });
    agentSends({ updateComponents: { surfaceId: 'week', components: [{ id: 'root', component: 'Text', text: 'This week' }] } });
    host.frame(1 / 60);
    const view = views.get('week')!;
    carryTo(view, { ...CHEST_AT, y: CHEST_AT.y + 0.55 }, () => host.frame(1 / 60));
    view.handle!.held = null;
    host.frame(1 / 60);
    expect(view.disposed).toBe(true);
    expect(host.surfaceManager.isHidden('week' as SurfaceId)).toBe(true);
    expect(transport.named('__spatial_surface_moved')).toEqual([]);
  });
});

describe('XRHost with a voice channel of the app\'s own', () => {
  it('makes the channel with the environment to send with each spoken turn, connects it for the session, and lets it go on stop', () => {
    const calls: string[] = [];
    let environment: (() => unknown) | null = null;
    const channel: VoiceChannel = {
      available: true,
      listen: () => () => {},
      hush: () => {},
      connect: (sessionId) => { calls.push(`connect ${sessionId}`); },
      disconnect: () => { calls.push('disconnect'); },
      start: () => {},
      stop: () => {},
      cancel: () => {},
    };
    makeHost({ voice: { channel: (options) => { environment = options.environment; return channel; }, input: false, output: false } });
    expect(environment).not.toBeNull();
    expect(environment!()).toMatchObject({ device: expect.anything() });
    transport.emit('stateChange', 'connected');
    transport.emit('sessionStart', 'session-1', {});
    expect(calls).toEqual(['connect session-1']);
    host.stop();
    expect(calls).toContain('disconnect');
  });
});
