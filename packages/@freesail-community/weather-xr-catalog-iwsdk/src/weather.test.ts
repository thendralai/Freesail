// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import {
  aqiBand,
  colorOrNull,
  conditionLabel,
  conditionLook,
  formatTemp,
  iconSize,
  knownCondition,
  minutesOfDay,
  percent,
  severityLook,
  sunProgress,
  tempUnit,
  textOn,
  uvBand,
  windArrowAngle,
} from './weather.js';

describe('weather: conditions', () => {
  it('knows the catalog\'s conditions however they are written, and shows others as given', () => {
    expect(knownCondition('Partly Cloudy')).toBe('partly-cloudy');
    expect(knownCondition('RAINY')).toBe('rainy');
    expect(knownCondition('drizzle')).toBeNull();
    expect(conditionLabel('partly-cloudy')).toBe('Partly cloudy');
    expect(conditionLabel('light drizzle')).toBe('Light drizzle');
  });

  it('gives each condition a card colour with readable text, and unknown ones a plain blue', () => {
    expect(conditionLook('snowy').text).toBe('#0f172a');
    expect(conditionLook('stormy').text).toBe('#ffffff');
    expect(conditionLook('drizzle').background).toBe('#3d8bd9');
  });
});

describe('weather: readings', () => {
  it('writes temperatures rounded, with the unit, or Unknown', () => {
    expect(formatTemp(21.6, 'C')).toBe('22°C');
    expect(formatTemp('70', '°F')).toBe('70°F');
    expect(formatTemp(-3.4, 'C', false)).toBe('-3°');
    expect(formatTemp(undefined)).toBe('Unknown');
    expect(tempUnit('f')).toBe('F');
    expect(tempUnit('kelvin')).toBe('C');
  });

  it('clamps percentages', () => {
    expect(percent(120)).toBe(100);
    expect(percent('-5')).toBe(0);
    expect(percent('abc')).toBeUndefined();
  });

  it('uses the 2D catalog\'s UV and air-quality bands', () => {
    expect(uvBand(2)).toEqual({ label: 'Low', color: '#4caf50' });
    expect(uvBand(6).label).toBe('High');
    expect(uvBand(11).label).toBe('Extreme');
    expect(aqiBand(42).label).toBe('Good');
    expect(aqiBand(120).label).toBe('Unhealthy for sensitive groups');
    expect(aqiBand(400).label).toBe('Hazardous');
  });

  it('styles alerts by severity, unknown as info', () => {
    expect(severityLook('Warning').severity).toBe('warning');
    expect(severityLook('nope').severity).toBe('info');
  });

  it('points the wind arrow as the 2D catalog does: N up, E right; nothing for an unknown direction', () => {
    expect(windArrowAngle('N')).toBeCloseTo(0);
    expect(windArrowAngle('e')).toBeCloseTo(-Math.PI / 2);
    expect(windArrowAngle('SW')).toBeCloseTo((-5 * Math.PI) / 4);
    expect(windArrowAngle('NNE')).toBeNull();
  });
});

describe('weather: the sun between sunrise and sunset', () => {
  it('reads times of day in the usual forms', () => {
    expect(minutesOfDay('6:32 AM')).toBe(6 * 60 + 32);
    expect(minutesOfDay('7:15pm')).toBe(19 * 60 + 15);
    expect(minutesOfDay('12:05 am')).toBe(5);
    expect(minutesOfDay('18:05')).toBe(18 * 60 + 5);
    expect(minutesOfDay('2026-11-12T07:15:00Z')).toBe(7 * 60 + 15);
    expect(minutesOfDay('noon')).toBeNull();
    expect(minutesOfDay('25:00')).toBeNull();
  });

  it('puts the sun on the arc by the time, and nowhere while it is down', () => {
    expect(sunProgress('6:00 AM', '6:00 PM', '12:00')).toBeCloseTo(0.5);
    expect(sunProgress('6:00 AM', '6:00 PM', '9:00 AM')).toBeCloseTo(0.25);
    expect(sunProgress('6:00 AM', '6:00 PM', '9:00 PM')).toBeNull();
    expect(sunProgress('6:00 AM', '6:00 PM', undefined)).toBeNull();
  });
});

describe('weather: colours and sizes', () => {
  const names = (n: string) => n === 'teal';
  it('takes a colour given as hex, rgb() or a CSS name; not a 2D theme token', () => {
    expect(colorOrNull('#1a2b3c', names)).toBe('#1a2b3c');
    expect(colorOrNull('rgb(10, 20, 30)', names)).toBe('rgb(10, 20, 30)');
    expect(colorOrNull('Teal', names)).toBe('teal');
    expect(colorOrNull('bgSurface', names)).toBeNull();
  });

  it('chooses dark text on light colours and white on dark ones', () => {
    expect(textOn('#ffffff')).toBe('#0f172a');
    expect(textOn('#123')).toBe('#ffffff');
  });

  it('sizes icons by the catalog\'s sizes', () => {
    expect(iconSize('sm')).toBeLessThan(iconSize('xl'));
    expect(iconSize('huge')).toBe(iconSize('md'));
  });
});
