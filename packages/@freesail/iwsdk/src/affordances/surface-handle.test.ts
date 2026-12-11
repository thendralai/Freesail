// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { createSurfaceHandle } from './surface-handle.js';

describe('surface grab bar', () => {
  it('shows hover and held states', () => {
    const h = createSurfaceHandle();
    const mat = h.object.material as { opacity: number; color: { getHex(): number } };
    const idle = mat.opacity;
    h.setState('hover');
    expect(mat.opacity).toBeGreaterThan(idle);
    h.setState('held');
    expect(mat.color.getHex()).toBe(0x3383e6);
    h.dispose();
  });
});
