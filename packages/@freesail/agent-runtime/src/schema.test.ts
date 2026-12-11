// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Thendral AI Ltd.
import { describe, it, expect } from 'vitest';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { jsonSchemaToZod } from './schema.js';

/** The create_surface input schema as the gateway publishes it (zod .nullish() and z.union). */
const createSurface = {
  type: 'object',
  properties: {
    surfaceId: { type: 'string' },
    catalogId: { type: 'string' },
    spatial: {
      anyOf: [
        {
          type: 'object',
          properties: {
            anchor: {
              anyOf: [
                { anyOf: [{ type: 'string' }, { type: 'object', properties: { beside: { type: 'string' } }, required: ['beside'] }] },
                { type: 'null' },
              ],
            },
            role: { anyOf: [{ type: 'string', enum: ['primary', 'tool', 'reference'] }, { type: 'null' }] },
          },
          additionalProperties: true,
        },
        { type: 'null' },
      ],
      description: 'Spatial (headset) clients only.',
    },
  },
  required: ['surfaceId', 'catalogId'],
};

describe('jsonSchemaToZod unions', () => {
  const schema = jsonSchemaToZod(createSurface);

  it('keeps the structure of an optional, nullable object so models can see it', () => {
    const json = JSON.stringify(zodToJsonSchema(schema));
    expect(json).toContain('"anchor"');
    expect(json).toContain('"primary"');
    expect(json).toContain('"beside"');
    expect(json).toContain('Spatial (headset) clients only.');
  });

  it('accepts the shapes the gateway accepts', () => {
    expect(schema.parse({ surfaceId: 'cards', catalogId: 'c', spatial: { anchor: 'table', role: 'primary' } }).spatial)
      .toEqual({ anchor: 'table', role: 'primary' });
    expect(schema.parse({ surfaceId: 'w', catalogId: 'c', spatial: { anchor: { beside: 'cards' } } }).spatial)
      .toEqual({ anchor: { beside: 'cards' } });
    expect(schema.parse({ surfaceId: 'm', catalogId: 'c' }).spatial).toBeUndefined();
  });

  it('rejects a wrong role instead of passing it through as unknown', () => {
    expect(() => schema.parse({ surfaceId: 'x', catalogId: 'c', spatial: { role: 'hero' } })).toThrow();
  });
});
