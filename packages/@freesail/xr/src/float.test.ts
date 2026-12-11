// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { FLOAT_SHARE, floatPairs, floatSplit, floatWidth } from './float.js';

describe('words flowing round a picture', () => {
  it('a picture followed by words floats; floats take turns, left then right', () => {
    expect(floatPairs(['picture', 'text', 'text', 'picture', 'text'])).toEqual([
      { picture: 0, text: 1, side: 'left' },
      { picture: 3, text: 4, side: 'right' },
    ]);
  });

  it('a picture with no words after it, or after another picture, stands alone', () => {
    expect(floatPairs(['text', 'picture'])).toEqual([]);
    expect(floatPairs(['picture', 'other', 'text'])).toEqual([]);
    expect(floatPairs(['picture', 'picture', 'text'])).toEqual([{ picture: 1, text: 2, side: 'left' }]);
  });

  it('a floating picture is no wider than its share of the column', () => {
    expect(floatWidth(0.15, 0.18)).toBeCloseTo(0.18 * FLOAT_SHARE, 6);
    expect(floatWidth(0.04, 0.18)).toBe(0.04);
  });

  it('splits the paragraph at the first line under the picture', () => {
    // Lines of 0.02 m beside a 0.05 m picture: three lines beside (the third's top is above its bottom).
    expect(floatSplit([0, 30, 61, 90, 120], 0.02, 0.05)).toBe(90);
    // Exactly two lines tall: two beside.
    expect(floatSplit([0, 30, 61, 90], 0.02, 0.04)).toBe(61);
  });

  it('no split when it all fits beside the picture', () => {
    expect(floatSplit([0, 30], 0.02, 0.05)).toBeNull();
    expect(floatSplit([], 0.02, 0.05)).toBeNull();
    expect(floatSplit([0, 30], 0, 0.05)).toBeNull();
  });
});
