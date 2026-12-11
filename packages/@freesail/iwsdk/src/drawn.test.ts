// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial } from '@iwsdk/core';
import { DROP_OUTLINE_NAME, drawsSomething } from './drawn.js';

const box = (visible = true) => new Mesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshBasicMaterial({ visible }));

describe('drawsSomething', () => {
  it('is false for an empty group, an invisible hit area, or only a drop outline', () => {
    const root = new Group();
    expect(drawsSomething(root)).toBe(false);
    root.add(box(false));
    expect(drawsSomething(root)).toBe(false);
    const outline = box();
    outline.name = DROP_OUTLINE_NAME;
    root.add(outline);
    expect(drawsSomething(root)).toBe(false);
  });

  it('is true once a visible mesh is drawn, and false again when it is hidden', () => {
    const root = new Group();
    const shown = box();
    root.add(new Group().add(shown));
    expect(drawsSomething(root)).toBe(true);
    shown.visible = false;
    expect(drawsSomething(root)).toBe(false);
  });
});
