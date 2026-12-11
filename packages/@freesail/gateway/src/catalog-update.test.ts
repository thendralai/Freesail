// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { SessionManager } from './session.js';
import { generateComponentDetails, validateComponent, type Catalog } from './converter.js';

function catalog(withBack: boolean): Catalog {
  const props: Record<string, unknown> = { component: { const: 'Note' }, title: { type: 'string' } };
  if (withBack) props['back'] = { type: 'string', description: 'Text on the back of the card.' };
  return {
    catalogId: 'https://example.com/catalogs/cards-v1.json',
    title: 'Cards',
    components: {
      Note: { type: 'object', description: 'A card.', properties: props, required: ['component'], unevaluatedProperties: false },
    },
  } as unknown as Catalog;
}

describe('a catalog updated under the same id', () => {
  it('is validated and described with its new schema, not the cached old one', () => {
    const sessions = new SessionManager();
    sessions.registerCatalogs('s1', [catalog(false)]);
    const old = sessions.getCatalogs()[0]!;
    expect(validateComponent(old, 'Note', { component: 'Note', title: 'Call mum', back: 'Sunday' }).valid).toBe(false);

    // The client was rebuilt with a new field and registers again (no gateway restart).
    sessions.registerCatalogs('s2', [catalog(true)]);
    const updated = sessions.getCatalogs()[0]!;
    expect(validateComponent(updated, 'Note', { component: 'Note', title: 'Call mum', back: 'Sunday' }).valid).toBe(true);
    expect(generateComponentDetails(updated, ['Note'])).toContain('back');
  });

  it('keeps its caches when the same content is registered again', () => {
    const sessions = new SessionManager();
    sessions.registerCatalogs('s1', [catalog(true)]);
    sessions.registerCatalogs('s2', [catalog(true)]);
    expect(validateComponent(sessions.getCatalogs()[0]!, 'Note', { component: 'Note', title: 'x', back: 'y' }).valid).toBe(true);
  });
});
