// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview Weather XR catalog: what the components show, worked out
 * without three.js (and tested so): conditions and their colours, how
 * temperatures and readings are written, the UV and air-quality bands, alert
 * styles, wind directions and where the sun is between sunrise and sunset.
 * The bands, labels and colours are the Weather Catalog's (React), so a
 * reading looks the same in 2D and in a headset.
 */

/** The conditions the catalog knows; anything else is shown as written. */
export const CONDITIONS = ['sunny', 'cloudy', 'partly-cloudy', 'rainy', 'stormy', 'snowy', 'foggy', 'windy'] as const;
export type Condition = (typeof CONDITIONS)[number];

/** A condition the catalog knows ('Partly Cloudy' and 'partly-cloudy' alike), or null. */
export function knownCondition(value: unknown): Condition | null {
  const normalized = String(value ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  return (CONDITIONS as readonly string[]).includes(normalized) ? (normalized as Condition) : null;
}

/** How a condition is written: 'partly-cloudy' as 'Partly cloudy'; an unknown one as given. */
export function conditionLabel(value: unknown): string {
  const known = knownCondition(value);
  const text = known ? known.replace('-', ' ') : String(value ?? '').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A weather card's colour for each condition (the middle of the 2D card's
 * gradient, as panels in a headset are one colour), and the text on it.
 */
const CONDITION_LOOK: Record<Condition, { background: string; text: string }> = {
  sunny: { background: '#f28a1e', text: '#ffffff' },
  cloudy: { background: '#6f7f8f', text: '#ffffff' },
  'partly-cloudy': { background: '#8a9bf3', text: '#ffffff' },
  rainy: { background: '#6c63b8', text: '#ffffff' },
  stormy: { background: '#2e2e33', text: '#ffffff' },
  snowy: { background: '#e9edf3', text: '#0f172a' },
  foggy: { background: '#c9c4bd', text: '#0f172a' },
  windy: { background: '#a9cdfb', text: '#0f172a' },
};
const UNKNOWN_LOOK = { background: '#3d8bd9', text: '#ffffff' };

export function conditionLook(value: unknown): { background: string; text: string } {
  const known = knownCondition(value);
  return known ? CONDITION_LOOK[known] : UNKNOWN_LOOK;
}

/** A number from a prop (a number or a numeric string), or undefined. */
export function num(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = typeof value === 'number' ? value : parseFloat(String(value));
  return Number.isFinite(n) ? n : undefined;
}

/** The unit as shown: 'C' or 'F' ('°F' is taken too); C unless F. */
export function tempUnit(value: unknown): 'C' | 'F' {
  return String(value ?? 'C').replace('°', '').trim().toUpperCase() === 'F' ? 'F' : 'C';
}

/** '21°C' (rounded), or 'Unknown' with no value. `withUnit` false: '21°'. */
export function formatTemp(value: unknown, unit: unknown = 'C', withUnit = true): string {
  const n = num(value);
  if (n === undefined) return 'Unknown';
  return `${Math.round(n)}°${withUnit ? tempUnit(unit) : ''}`;
}

/** A percentage clamped to 0..100 and rounded, or undefined. */
export function percent(value: unknown): number | undefined {
  const n = num(value);
  return n === undefined ? undefined : Math.round(Math.max(0, Math.min(100, n)));
}

export interface Band {
  label: string;
  color: string;
}

/** The UV band for an index: Low (0-2) to Extreme (11+). */
export function uvBand(value: unknown): Band {
  const uv = num(value) ?? 0;
  if (uv <= 2) return { label: 'Low', color: '#4caf50' };
  if (uv <= 5) return { label: 'Moderate', color: '#ffeb3b' };
  if (uv <= 7) return { label: 'High', color: '#ff9800' };
  if (uv <= 10) return { label: 'Very High', color: '#f44336' };
  return { label: 'Extreme', color: '#9c27b0' };
}

/** The air-quality band for an AQI: Good (0-50) to Hazardous (301+). */
export function aqiBand(value: unknown): Band {
  const aqi = num(value) ?? 0;
  if (aqi <= 50) return { label: 'Good', color: '#4caf50' };
  if (aqi <= 100) return { label: 'Moderate', color: '#ffeb3b' };
  if (aqi <= 150) return { label: 'Unhealthy for sensitive groups', color: '#ff9800' };
  if (aqi <= 200) return { label: 'Unhealthy', color: '#f44336' };
  if (aqi <= 300) return { label: 'Very Unhealthy', color: '#9c27b0' };
  return { label: 'Hazardous', color: '#7e0023' };
}

export type Severity = 'info' | 'advisory' | 'watch' | 'warning';

/** An alert's look: its background, its accent (the edge and the badge), and the badge's mark. */
export function severityLook(value: unknown): { severity: Severity; background: string; accent: string; mark: string } {
  const s = String(value ?? 'info').toLowerCase();
  if (s === 'warning') return { severity: 'warning', background: '#fdecea', accent: '#d93025', mark: '!' };
  if (s === 'watch') return { severity: 'watch', background: '#fff8e1', accent: '#f29900', mark: '!' };
  if (s === 'advisory') return { severity: 'advisory', background: '#fef4e0', accent: '#f29900', mark: '!' };
  return { severity: 'info', background: '#e8f0fe', accent: '#1a73e8', mark: 'i' };
}

const DIRECTIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/**
 * The angle a wind arrow points, radians anticlockwise from straight up (as
 * the 2D catalog's arrows: N up, E right), for a cardinal direction; null for
 * anything else (then no arrow is drawn).
 */
export function windArrowAngle(direction: unknown): number | null {
  const i = (DIRECTIONS as readonly string[]).indexOf(String(direction ?? '').trim().toUpperCase());
  return i < 0 ? null : -(i * Math.PI) / 4;
}

/**
 * Minutes after midnight for a time of day: '6:32 AM', '7:15pm', '18:05',
 * '06:32:10', or an ISO date-time ('2026-11-12T07:15:00', its clock as
 * written). Null when it can't be read.
 */
export function minutesOfDay(value: unknown): number | null {
  const text = String(value ?? '').trim();
  const iso = /T(\d{1,2}):(\d{2})/.exec(text);
  if (iso) return Number(iso[1]) * 60 + Number(iso[2]);
  const m = /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap])\.?m?\.?$/i.exec(text) ?? /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(text);
  if (!m) return null;
  let hours = Number(m[1]);
  const minutes = m[2] ? Number(m[2]) : 0;
  const half = m[3]?.toLowerCase();
  if (minutes > 59 || hours > 23 || (half && (hours < 1 || hours > 12))) return null;
  if (half === 'p' && hours < 12) hours += 12;
  if (half === 'a' && hours === 12) hours = 0;
  return hours * 60 + minutes;
}

/**
 * How far through the day the sun is, 0 at sunrise to 1 at sunset, for a
 * sun on the arc; null when any time can't be read or the sun is down.
 */
export function sunProgress(sunrise: unknown, sunset: unknown, current: unknown): number | null {
  const rise = minutesOfDay(sunrise);
  const set = minutesOfDay(sunset);
  const now = minutesOfDay(current);
  if (rise === null || set === null || now === null || set <= rise) return null;
  if (now < rise || now > set) return null;
  return (now - rise) / (set - rise);
}

/**
 * A colour a component was given (hex, rgb() or a CSS colour name), or null
 * when it isn't one: semantic names from 2D themes ('bgSurface') fall back to
 * the component's own colour. `isName` says whether a word is a CSS colour.
 */
export function colorOrNull(value: unknown, isName: (name: string) => boolean): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) return v;
  if (/^rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*(,\s*[\d.]+\s*)?\)$/i.test(v)) return v;
  return isName(v.toLowerCase()) ? v.toLowerCase() : null;
}

/** Dark text on a light colour, white on a dark one. */
export function textOn(hex: string): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex);
  if (!m) return '#ffffff';
  const h = m[1]!.length === 3 ? m[1]!.split('').map((c) => c + c).join('') : m[1]!;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return luminance > 0.45 ? '#0f172a' : '#ffffff';
}

/** An icon's size, metres at the reference distance, for the catalog's sizes (sm, md, lg, xl). */
export function iconSize(value: unknown, fallback: 'sm' | 'md' | 'lg' | 'xl' = 'md'): number {
  const sizes = { sm: 0.03, md: 0.045, lg: 0.065, xl: 0.09 } as const;
  const key = String(value ?? fallback).toLowerCase();
  return key in sizes ? sizes[key as keyof typeof sizes] : sizes[fallback];
}
