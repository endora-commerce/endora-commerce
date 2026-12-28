import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SEO_PRODUCT_DIRECTIVE_FIELDS, SEO_PRODUCT_META_FIELDS, updateProductRequestSchema } from '@endora-commerce/contracts';
import { PRODUCT_FIELDS_WITHOUT_ADDRESS, productChangeMayMoveAddress } from './url-address-sources.js';

/**
 * `specs/213-url-redirects/` T144 — the product changes that compile no redirects. The source names
 * the harmless fields; everything else compiles. A field added later compiles until somebody has
 * looked at it, and the two "classified" tests fail for it, so that somebody does.
 */

/** Names of `changedFields` that may change a product's address or who may see it. */
const MAY_MOVE = new Set([
  'status',
  'scopedStatus',
  'archivedAt',
  'publicationWindow',
  'window', // the publication window in a Command's hook data
  'visibility',
  'allowedOrganizationIds',
  'audience',
  'urlKeys',
  'salesChannels',
]);

/** Members of the update request that `changedFields` never names, or names otherwise. */
const NOT_NAMED = new Set([
  'version',
  'extensions',
  'publishFrom', // `publicationWindow`
  'publishUntil', // `publicationWindow`
  'assetIds', // create only
  'initialStock', // create only
  'downloadAssetId', // create only
  'downloadUrl', // create only
]);

const classified = (name: string): boolean => PRODUCT_FIELDS_WITHOUT_ADDRESS.has(name) || MAY_MOVE.has(name);

const backendDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const productSources = (readdirSync(backendDir, { recursive: true }) as string[])
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.includes('category'))
  .map((file) => readFileSync(join(backendDir, file), 'utf8'));

describe('productChangeMayMoveAddress (213 T144)', () => {
  const updated = (changedFields: unknown) => productChangeMayMoveAddress('product.updated.v1', { productId: 'p-1', changedFields });

  it('is false for a change of harmless fields only', () => {
    expect(updated(['description'])).toBe(false);
    expect(updated(['name', 'media', 'seo', 'seo:title'])).toBe(false);
  });

  it('is true as soon as one field may move the address or change who sees the product', () => {
    for (const field of MAY_MOVE) expect(updated(['description', field]), field).toBe(true);
  });

  it('is true for a field nobody has classified, and for a payload that names none', () => {
    expect(updated(['description', 'aFieldAddedLater'])).toBe(true);
    expect(updated(['seo', 'seo:aFieldAddedLater'])).toBe(true);
    for (const fields of [[], undefined, 'description', [1]]) expect(updated(fields)).toBe(true);
    expect(productChangeMayMoveAddress('product.updated.v1', null)).toBe(true);
  });

  it('is true for a product created, archived or deleted', () => {
    for (const event of ['product.created.v1', 'product.archived.v1', 'product.deleted.v1']) {
      expect(productChangeMayMoveAddress(event, { productId: 'p-1', changedFields: ['description'] })).toBe(true);
    }
  });

  it('has no field in both lists', () => {
    expect([...MAY_MOVE].filter((name) => PRODUCT_FIELDS_WITHOUT_ADDRESS.has(name))).toEqual([]);
  });

  it('has every field of the product update and every SEO field classified', () => {
    const fields = Object.keys(updateProductRequestSchema.shape).filter((name) => !NOT_NAMED.has(name));
    const seo = [...SEO_PRODUCT_META_FIELDS, ...SEO_PRODUCT_DIRECTIVE_FIELDS].map((name) => `seo:${name}`);
    expect(
      [...fields, ...seo].filter((name) => !classified(name)),
      'New product fields: may a change of them move the address or change who sees the product? No → PRODUCT_FIELDS_WITHOUT_ADDRESS; yes or unsure → MAY_MOVE here.',
    ).toEqual([]);
  });

  it('has every name the product writes announce classified', () => {
    const names = productSources.flatMap((text) => [
      ...[...text.matchAll(/changedFields\.push\('([^']+)'\)/g)].map((match) => match[1]!),
      ...[...text.matchAll(/changedFields(?:: | = )\[([^\]]*)\]/g)].flatMap((match) => [...match[1]!.matchAll(/'([^']+)'/g)].map((name) => name[1]!)),
    ]);
    expect(names).toEqual(expect.arrayContaining(['status', 'media', 'variants', 'publicationWindow']));
    expect([...new Set(names)].filter((name) => !classified(name))).toEqual([]);
  });
});
