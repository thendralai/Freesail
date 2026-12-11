// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview XR catalog functions
 *
 * The standard catalog's functions that suit a headset, with the same names
 * and behaviour, so agents use them the same way on spatial surfaces:
 * formatting, counting and adding up, comparing, and showing or hiding.
 * One is the XR catalog's own and stands on its own: moveComponent.
 * Left out: text-input validation (words come by voice) and openUrl (it would
 * leave the immersive session).
 * `formatString` is MANDATORY — the system prompt relies on it.
 */

import { setComponentState, type FunctionImplementation } from '@freesail/core';
import { moveRequest } from '@freesail/xr';

export const formatString: FunctionImplementation = (format: string, ...args: unknown[]) => {
  // ${...} interpolation is pre-processed by the evaluator before this function is called.
  // This handles positional {0}, {1} placeholders for any additionally-passed arguments.
  if (args.length > 0) {
    return format.replace(/\{(\d+)\}/g, (_match, index) => {
      const val = args[parseInt(index, 10)];
      if (val === undefined || val === null) return '';
      return typeof val === 'object' ? JSON.stringify(val) : String(val);
    });
  }
  return format;
};

export const formatNumber: FunctionImplementation = (
  value: unknown,
  fractionDigits: number = 0,
  useGrouping: boolean = true
) => {
  const num = Number(value);
  if (isNaN(num)) return '';
  return new Intl.NumberFormat(undefined, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
    useGrouping,
  }).format(num);
};

export const formatDate: FunctionImplementation = (value: unknown, pattern: string) => {
  // Accept numbers and numeric strings as Unix timestamps (milliseconds)
  const raw = typeof value === 'number' ? value : String(value);
  const date = typeof raw === 'number' || /^\d+$/.test(raw) ? new Date(Number(raw)) : new Date(raw as string);
  if (isNaN(date.getTime())) return '';

  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const pad = (n: number, len: number = 2) => n.toString().padStart(len, '0');
  const h12 = (h: number) => h % 12 || 12;

  // Single-pass: match runs of the same format letter, then dispatch.
  // This avoids chained .replace() where substituted text gets re-matched.
  return pattern.replace(/([yMdEHhmsaS])\1*/g, (token) => {
    const ch = token[0];
    const len = token.length;
    switch (ch) {
      case 'y': return len <= 2 ? pad(date.getFullYear() % 100) : date.getFullYear().toString();
      case 'M': return len >= 4 ? (months[date.getMonth()] ?? '') : len === 3 ? (months[date.getMonth()] ?? '').slice(0, 3) : len === 2 ? pad(date.getMonth() + 1) : (date.getMonth() + 1).toString();
      case 'd': return len >= 2 ? pad(date.getDate()) : date.getDate().toString();
      case 'E': return len >= 4 ? (days[date.getDay()] ?? '') : (days[date.getDay()] ?? '').slice(0, 3);
      case 'H': return len >= 2 ? pad(date.getHours()) : date.getHours().toString();
      case 'h': return len >= 2 ? pad(h12(date.getHours())) : h12(date.getHours()).toString();
      case 'm': return len >= 2 ? pad(date.getMinutes()) : date.getMinutes().toString();
      case 's': return len >= 2 ? pad(date.getSeconds()) : date.getSeconds().toString();
      case 'S': return pad(date.getMilliseconds(), 3).slice(0, len);
      case 'a': return date.getHours() < 12 ? 'AM' : 'PM';
      default: return token;
    }
  });
};

export const pluralize: FunctionImplementation = (
  count: unknown,
  forms: { zero?: string; one?: string; two?: string; few?: string; many?: string; other: string }
) => {
  const n = Number(count);
  if (isNaN(n)) return forms.other;
  if (n === 0 && forms.zero) return forms.zero;
  if (n === 1 && forms.one) return forms.one;
  return forms.other;
};

export const getLength: FunctionImplementation = (value: unknown) => {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) return value.length;
  return String(value).length;
};

/**
 * Adds up a list: its numbers, or one numeric field of each item (e.g. the
 * effort of each task on a day). Anything that is not a number counts as 0.
 */
export const sum: FunctionImplementation = (values: unknown, field?: unknown) => {
  const items = Array.isArray(values) ? values : values && typeof values === 'object' ? Object.values(values as object) : [];
  let total = 0;
  for (const item of items) {
    const v = typeof field === 'string' && field && item && typeof item === 'object' ? (item as Record<string, unknown>)[field] : item;
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    if (Number.isFinite(n)) total += n;
  }
  return total;
};

function toComparable(v: unknown): number {
  if (typeof v === 'string') {
    const n = Number(v);
    if (!isNaN(n)) return n;
    const ts = Date.parse(v);
    if (!isNaN(ts)) return ts;
  }
  return Number(v);
}

export const gt:  FunctionImplementation = (a: unknown, b: unknown) => toComparable(a) >  toComparable(b);
export const gte: FunctionImplementation = (a: unknown, b: unknown) => toComparable(a) >= toComparable(b);
export const lt:  FunctionImplementation = (a: unknown, b: unknown) => toComparable(a) <  toComparable(b);
export const lte: FunctionImplementation = (a: unknown, b: unknown) => toComparable(a) <= toComparable(b);

export const now: FunctionImplementation = () => new Date().toISOString();

export const and: FunctionImplementation = (...args: unknown[]) => args.every((arg) => !!arg);
export const or: FunctionImplementation = (...args: unknown[]) => args.some((arg) => !!arg);

export const isEmpty: FunctionImplementation = (value: unknown) => {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value as object).length === 0;
  return false;
};

export const eq: FunctionImplementation = (a: unknown, b: unknown) => a === b;
export const neq: FunctionImplementation = (a: unknown, b: unknown) => a !== b;

/**
 * Stands on its own (the agent calls it with invoke_catalog_function): names
 * a move; the host makes it under the rules of a move by hand.
 */
export const moveComponent: FunctionImplementation = (component: unknown, item: unknown, to: unknown, toSurfaceId: unknown, index: unknown) =>
  moveRequest({ component, item, to, toSurfaceId, index });

export const show: FunctionImplementation = (componentId: unknown) => {
  if (typeof componentId !== 'string') return undefined;
  return {
    ...setComponentState(componentId, 'visible', true),
    action: { name: 'component_visibility_changed', context: { componentId, visible: true } },
  };
};

export const hide: FunctionImplementation = (componentId: unknown) => {
  if (typeof componentId !== 'string') return undefined;
  return {
    ...setComponentState(componentId, 'visible', false),
    action: { name: 'component_visibility_changed', context: { componentId, visible: false } },
  };
};

export const xrCatalogFunctions: Record<string, FunctionImplementation> = {
  formatString,
  formatNumber,
  formatDate,
  pluralize,
  now,
  getLength,
  sum,
  gt,
  gte,
  lt,
  lte,
  and,
  or,
  isEmpty,
  eq,
  neq,
  moveComponent,
  show,
  hide,
};
