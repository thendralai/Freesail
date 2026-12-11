// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview A weather condition as a small 3D model: a sun with its rays,
 * clouds, falling rain or snow, a storm's lightning, drifting fog, streaks of
 * wind (and a thermometer for a condition the catalog doesn't know). Built
 * from simple solids, shared between icons, in a unit box (about 1 across)
 * that the caller scales. Animated, it moves gently: rays turn, rain and snow
 * fall, lightning flashes, fog and wind drift. Never fast, never flashing
 * often (comfort).
 */

import {
  CapsuleGeometry,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Shape,
  SphereGeometry,
  type BufferGeometry,
  type Material,
} from '@iwsdk/core';
import { knownCondition, type Condition } from '../weather.js';

/** Shared geometry and materials: made once, never disposed (they are small and reused by every icon). */
let shared: ReturnType<typeof makeShared> | null = null;

function makeShared() {
  const glow = (color: string, emissive: number) => new MeshStandardMaterial({ color, emissive: color, emissiveIntensity: emissive, roughness: 0.6 });
  const bolt = new Shape();
  bolt.moveTo(0.04, 0.16);
  bolt.lineTo(-0.07, -0.01);
  bolt.lineTo(0.0, -0.01);
  bolt.lineTo(-0.05, -0.17);
  bolt.lineTo(0.08, 0.03);
  bolt.lineTo(0.01, 0.03);
  bolt.closePath();
  return {
    geometry: {
      sun: new SphereGeometry(0.26, 24, 16),
      ray: new CapsuleGeometry(0.03, 0.1, 4, 8),
      puff: new SphereGeometry(1, 20, 14),
      cloudBase: new CapsuleGeometry(0.13, 0.36, 6, 14).rotateZ(Math.PI / 2),
      drop: new CapsuleGeometry(0.025, 0.07, 4, 8),
      flake: new SphereGeometry(0.035, 10, 8),
      bolt: new ExtrudeGeometry(bolt, { depth: 0.03, bevelEnabled: false }),
      band: new CapsuleGeometry(0.045, 1, 4, 10).rotateZ(Math.PI / 2),
      tube: new CapsuleGeometry(0.06, 0.5, 4, 10),
      bulb: new SphereGeometry(0.12, 16, 12),
    } satisfies Record<string, BufferGeometry>,
    material: {
      sun: glow('#ffc83d', 0.7),
      cloud: glow('#f4f6f9', 0.25),
      grey: glow('#a7afb9', 0.2),
      dark: glow('#5c6370', 0.15),
      rain: glow('#4a90e2', 0.35),
      snow: glow('#ffffff', 0.5),
      bolt: glow('#ffd23f', 0.9),
      fog: new MeshStandardMaterial({ color: '#c3c8cf', emissive: '#c3c8cf', emissiveIntensity: 0.2, transparent: true, opacity: 0.8 }),
      wind: glow('#b7d3f2', 0.3),
      glass: glow('#f2f2f2', 0.3),
      mercury: glow('#e74c3c', 0.5),
    } satisfies Record<string, Material>,
  };
}

function parts() {
  shared ??= makeShared();
  return shared;
}

/** One moving part and how it moves (t: seconds since the icon was made). */
type Motion = (t: number) => void;

export class WeatherIcon3D {
  readonly object = new Group();
  private condition: Condition | null | undefined = undefined;
  private motions: Motion[] = [];
  private clock = 0;

  constructor() {
    this.object.name = 'weather:icon';
  }

  /** Show `condition` (any value: unknown ones show a thermometer). Rebuilt only when it changes. */
  setCondition(value: unknown): void {
    const condition = knownCondition(value);
    if (condition === this.condition) return;
    this.condition = condition;
    this.object.clear();
    this.motions = [];
    this.build(condition);
  }

  /** Its size across, metres. */
  setSize(metres: number): void {
    this.object.scale.setScalar(metres);
  }

  /** Move the parts on by `dt` seconds (only when animated). */
  tick(dt: number): void {
    this.clock += dt;
    for (const m of this.motions) m(this.clock);
  }

  private add(geometry: BufferGeometry, material: Material, x: number, y: number, z = 0, s = 1, parent: Group = this.object): Mesh {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.scale.setScalar(s);
    parent.add(mesh);
    return mesh;
  }

  private sun(x: number, y: number, z: number, s: number): void {
    const { geometry: g, material: m } = parts();
    const group = new Group();
    group.position.set(x, y, z);
    group.scale.setScalar(s);
    this.object.add(group);
    this.add(g.sun, m.sun, 0, 0, 0, 1, group);
    const rays = new Group();
    group.add(rays);
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const ray = this.add(g.ray, m.sun, Math.sin(a) * 0.4, Math.cos(a) * 0.4, 0, 1, rays);
      ray.rotation.z = -a;
    }
    this.motions.push((t) => { rays.rotation.z = -t * 0.35; });
  }

  private cloud(material: Material, x: number, y: number, z: number, s: number): void {
    const { geometry: g } = parts();
    const group = new Group();
    group.position.set(x, y, z);
    group.scale.setScalar(s);
    this.object.add(group);
    this.add(g.puff, material, -0.17, 0, 0, 0.17, group);
    this.add(g.puff, material, 0.03, 0.09, 0, 0.23, group);
    this.add(g.puff, material, 0.2, 0, 0, 0.16, group);
    this.add(g.cloudBase, material, 0.01, -0.06, 0, 1, group);
  }

  /** Things falling from y0 to y1, staggered, in a loop of `period` seconds; `sway` moves them side to side. */
  private falling(geometry: BufferGeometry, material: Material, xs: number[], y0: number, y1: number, period: number, sway = 0): void {
    xs.forEach((x, i) => {
      const mesh = this.add(geometry, material, x, y0 + ((y1 - y0) * i) / xs.length, 0.02);
      const offset = i / xs.length;
      this.motions.push((t) => {
        const f = (t / period + offset) % 1;
        mesh.position.y = y0 + (y1 - y0) * f;
        if (sway) mesh.position.x = x + Math.sin((t + i) * 2) * sway;
      });
    });
  }

  private build(condition: Condition | null): void {
    const { geometry: g, material: m } = parts();
    switch (condition) {
      case 'sunny':
        this.sun(0, 0, 0, 1);
        break;
      case 'cloudy':
        this.cloud(m.grey, 0.1, 0.1, -0.05, 0.85);
        this.cloud(m.cloud, -0.05, -0.05, 0.05, 1.1);
        break;
      case 'partly-cloudy':
        this.sun(0.15, 0.15, -0.08, 0.75);
        this.cloud(m.cloud, -0.06, -0.1, 0.06, 1);
        break;
      case 'rainy':
        this.cloud(m.grey, 0, 0.14, 0, 1.05);
        this.falling(g.drop, m.rain, [-0.2, -0.07, 0.07, 0.2], -0.1, -0.45, 1.1);
        break;
      case 'stormy': {
        this.cloud(m.dark, 0, 0.16, 0, 1.1);
        const bolt = this.add(g.bolt, m.bolt, 0, -0.22, 0.03, 1.2);
        // A flash now and then: on for a moment every few seconds (never strobing).
        this.motions.push((t) => { bolt.visible = t % 3.2 < 2.6 || (t % 3.2 > 2.75 && t % 3.2 < 2.9); });
        this.falling(g.drop, m.rain, [-0.22, 0.2], -0.1, -0.42, 1.2);
        break;
      }
      case 'snowy':
        this.cloud(m.cloud, 0, 0.14, 0, 1.05);
        this.falling(g.flake, m.snow, [-0.2, -0.06, 0.08, 0.2], -0.1, -0.45, 3, 0.03);
        break;
      case 'foggy':
        [0.16, 0, -0.16].forEach((y, i) => {
          const band = this.add(g.band, m.fog, 0, y, 0);
          band.scale.set(0.55 - i * 0.08, 1, 1);
          this.motions.push((t) => { band.position.x = Math.sin(t * 0.5 + i * 1.7) * 0.06; });
        });
        break;
      case 'windy':
        [0.14, 0, -0.14].forEach((y, i) => {
          const streak = this.add(g.band, m.wind, 0, y, 0);
          streak.scale.set([0.5, 0.7, 0.4][i]!, 0.6, 0.6);
          this.motions.push((t) => { streak.position.x = Math.sin(t * 0.9 + i * 2.1) * 0.1; });
        });
        break;
      default:
        // A thermometer: a glass tube with a red bulb.
        this.add(g.tube, m.glass, 0, 0.08, 0);
        this.add(g.bulb, m.mercury, 0, -0.27, 0);
        break;
    }
  }
}
