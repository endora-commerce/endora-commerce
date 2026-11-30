import { describe, expect, it } from 'vitest';
import { createProductRequestSchema, updateProductRequestSchema } from './catalog.js';

/**
 * `specs/193-admin-form-extensions/` FR-013, FR-127 — the admin product create and update
 * bodies carry the slot fields' values as `extensions`, per module id, at most eight modules.
 * Additive: a body without it parses as before.
 */
describe('extensions on the admin product bodies (193 FR-127)', () => {
  const create = {
    sku: 'EXT-1',
    type: 'simple',
    name: 'Drill',
    description: null,
    categoryIds: [],
    attributeValues: {},
    visibility: 'public',
  } as const;

  it('accepts a module-keyed object on create and on update, and keeps it', () => {
    const extensions = { acme_pim: { erpName: 'DR-1' } };
    expect(createProductRequestSchema.parse({ ...create, extensions }).extensions).toEqual(extensions);
    expect(updateProductRequestSchema.parse({ extensions }).extensions).toEqual(extensions);
    expect(updateProductRequestSchema.parse({ extensions: {} }).extensions).toEqual({});
  });

  it('parses a body without it as before', () => {
    expect(createProductRequestSchema.parse(create)).not.toHaveProperty('extensions');
    expect(updateProductRequestSchema.parse({ name: 'Drill' })).toEqual({ name: 'Drill' });
  });

  it('refuses more than eight modules, a key that is not a module id, and an array', () => {
    const nine = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`acme_${index}`, {}]));
    for (const extensions of [nine, { 'Not-A-Module': {} }, ['acme_pim']]) {
      expect(updateProductRequestSchema.safeParse({ extensions }).success, JSON.stringify(extensions)).toBe(false);
      expect(createProductRequestSchema.safeParse({ ...create, extensions }).success, JSON.stringify(extensions)).toBe(false);
    }
  });
});
