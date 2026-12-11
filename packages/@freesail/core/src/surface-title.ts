// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
/**
 * @fileoverview What to call a surface in a list (Minimized, the recycle
 * bin, a headset's chest): shared by every renderer.
 */

import type { SerializedSurface } from './surface.js';

/** Longest title shown in a list, characters. */
const TITLE_LENGTH = 40;

/**
 * What to call a surface in a list: the first title or text it shows (a
 * card's or dialog's title, or a Text, depth first from its root, the way it
 * reads), else its id made readable ("dinner_vote" is "Dinner vote").
 */
export function surfaceTitle(surface: Pick<SerializedSurface, 'id' | 'rootId' | 'components' | 'dataModel'>): string {
  const byId = new Map(surface.components.map((c) => [c.id as string, c as unknown as Record<string, unknown>]));
  const seen = new Set<string>();
  const words = (value: unknown): string | null => {
    if (typeof value === 'string') return value;
    const path = (value as { path?: unknown } | null)?.path;
    if (typeof path !== 'string') return null;
    let at: unknown = surface.dataModel;
    for (const key of path.split('/').filter(Boolean)) at = (at as Record<string, unknown> | null)?.[key];
    return typeof at === 'string' || typeof at === 'number' ? String(at) : null;
  };
  const visit = (id: string): string | null => {
    if (seen.has(id)) return null;
    seen.add(id);
    const c = byId.get(id);
    if (!c) return null;
    const own = words(c['title']) ?? (c['component'] === 'Text' ? words(c['text']) : null);
    if (own && own.trim()) return own;
    const child = c['child'];
    const children = Array.isArray(c['children']) ? c['children'] : [];
    for (const next of [...(typeof child === 'string' ? [child] : []), ...children]) {
      if (typeof next !== 'string') continue;
      const found = visit(next);
      if (found) return found;
    }
    return null;
  };
  const found = surface.rootId ? visit(surface.rootId) : null;
  const text = (found ?? surface.id.replace(/[_-]+/g, ' ')).replace(/\s+/g, ' ').trim();
  const title = text.charAt(0).toUpperCase() + text.slice(1);
  return title.length > TITLE_LENGTH ? `${title.slice(0, TITLE_LENGTH - 1)}…` : title || 'Untitled';
}
