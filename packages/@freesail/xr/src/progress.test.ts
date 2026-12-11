// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { formatProgressNumber, progressOf } from './progress.js';

describe('progress bars', () => {
  it('fills by the value against its limit, and says it in words', () => {
    expect(progressOf(3, 6)).toEqual({ percent: 50, over: false, readout: '3 of 6' });
    expect(progressOf(6, 6)).toEqual({ percent: 100, over: false, readout: '6 of 6' });
  });

  it('is full and over when the value passes its limit (a day with too much in it)', () => {
    expect(progressOf(7.5, 6)).toEqual({ percent: 100, over: true, readout: '7.5 of 6' });
  });

  it('mends what makes no sense: no value is empty, no limit is 100', () => {
    expect(progressOf(undefined, 8).percent).toBe(0);
    expect(progressOf(-2, 8).percent).toBe(0);
    expect(progressOf(40)).toEqual({ percent: 40, over: false, readout: '40 of 100' });
    expect(progressOf(5, 0).readout).toBe('5 of 100');
  });

  it('writes numbers plainly', () => {
    expect(formatProgressNumber(2.5)).toBe('2.5');
    expect(formatProgressNumber(1 / 3)).toBe('0.33');
    expect(formatProgressNumber(4)).toBe('4');
  });
});
