import { describe, expect, it, vi } from 'vitest';
import type { CatalogProductReadPort, ProductAudience } from '@endora-commerce/contracts';

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/platform/kernel')>()),
  currentSalesChannel: () => null,
}));

const { CatalogPortLookup } = await import('./catalog-lookup.js');

/**
 * Issue #3410 — the lookup asks `catalog` exactly unless the pipeline asks it to ignore letter
 * case, and a case-insensitive candidate passes the same audience and channel filters as an
 * exact one, so a candidate the buyer may not acquire is never counted.
 */
const BUYER: ProductAudience = { organizationId: 'org-x', authenticated: true };
const rec = (id: string, sku: string) =>
  ({ id, sku, status: 'active', deletedAt: null, type: 'simple', minOrderQuantity: null, visibility: 'public', allowedOrganizationIds: [] }) as never;

function lookup(available: string[]) {
  const findBySkus = vi.fn(async () => [rec('p-on', 'DEMO-X'), rec('p-off', 'demo-x')]);
  const findVariantsBySkus = vi.fn(async () => [{ id: 'v-1', sku: 'DEMO-X-RED', parentProductId: 'p-on' }]);
  const findByIds = vi.fn(async () => [rec('p-on', 'DEMO-X')]);
  const catalogProducts = { findBySkus, findVariantsBySkus, findByIds } as unknown as CatalogProductReadPort;
  const filterAvailable = vi.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => available.includes(id))));
  const subject = new CatalogPortLookup(catalogProducts, { filterAvailable, effectiveOrderRules: vi.fn() });
  return { subject, findBySkus, findVariantsBySkus, filterAvailable };
}

describe('CatalogPortLookup — SKU letter case (issue #3410)', () => {
  it('asks catalog exactly by default, as before', async () => {
    const { subject, findBySkus, findVariantsBySkus } = lookup(['p-on']);
    await subject.findProductsBySku(['DEMO-X'], BUYER, 'ch-1');
    await subject.findVariantsBySku(['DEMO-X-RED'], BUYER, 'ch-1');
    expect(findBySkus.mock.calls).toEqual([[['DEMO-X']]]);
    expect(findVariantsBySkus.mock.calls).toEqual([[['DEMO-X-RED']]]);
  });

  it('asks catalog ignoring letter case when told to, and filters the candidates as any match', async () => {
    const { subject, findBySkus, findVariantsBySkus, filterAvailable } = lookup(['p-on']);
    const products = await subject.findProductsBySku(['Demo-X'], BUYER, 'ch-1', { matchCase: 'insensitive' });
    const variants = await subject.findVariantsBySku(['demo-x-red'], BUYER, 'ch-1', { matchCase: 'insensitive' });
    expect(findBySkus.mock.calls).toEqual([[['Demo-X'], { matchCase: 'insensitive' }]]);
    expect(findVariantsBySkus.mock.calls).toEqual([[['demo-x-red'], { matchCase: 'insensitive' }]]);
    // `p-off` is not available on the channel: never a candidate.
    expect(products.map((p) => p.id)).toEqual(['p-on']);
    expect(variants.map((v) => v.id)).toEqual(['v-1']);
    expect(filterAvailable).toHaveBeenCalledWith(['p-on', 'p-off'], { channelId: 'ch-1', languageCode: null, audience: BUYER });
  });
});

describe('CatalogPortLookup — a deleted variant (issue #3410)', () => {
  it('carries its product’s deletion, so the pipeline can tell a deleted exact match from a live one', async () => {
    const deletedAt = new Date('2026-12-01T10:00:00.000Z');
    const findVariantsBySkus = vi.fn(async () => [
      { id: 'v-gone', sku: 'shirt-red', parentProductId: 'p-gone' },
      { id: 'v-live', sku: 'SHIRT-RED', parentProductId: 'p-live' },
    ]);
    const findByIds = vi.fn(async () => [{ ...(rec('p-gone', 'SHIRT') as object), deletedAt }, rec('p-live', 'SHIRT-2')]);
    const catalogProducts = { findVariantsBySkus, findByIds } as unknown as CatalogProductReadPort;
    const subject = new CatalogPortLookup(catalogProducts, { filterAvailable: vi.fn(), effectiveOrderRules: vi.fn() });

    const variants = await subject.findVariantsBySku(['shirt-red'], 'unrestricted');
    expect(variants.map((v) => [v.id, v.deletedAt])).toEqual([
      ['v-gone', deletedAt],
      ['v-live', undefined],
    ]);
    expect(variants[1]).not.toHaveProperty('deletedAt');
  });
});

describe('CatalogPortLookup — the requested SKUs a candidate matched (issue #3410)', () => {
  it('passes on matchedSkus from an insensitive answer, and adds nothing to an exact one', async () => {
    const findBySkus = vi.fn(async (_skus: readonly string[], options?: { matchCase?: string }) =>
      options?.matchCase === 'insensitive'
        ? [{ ...(rec('p-1', 'DEMO-İ') as object), matchedSkus: ['demo-i'] }]
        : [rec('p-1', 'DEMO-İ')],
    );
    const findVariantsBySkus = vi.fn(async (_skus: readonly string[], options?: { matchCase?: string }) =>
      options?.matchCase === 'insensitive'
        ? [{ id: 'v-1', sku: 'SHIRT-İ', parentProductId: 'p-1', matchedSkus: ['shirt-i'] }]
        : [{ id: 'v-1', sku: 'SHIRT-İ', parentProductId: 'p-1' }],
    );
    const findByIds = vi.fn(async () => [rec('p-1', 'DEMO-İ')]);
    const catalogProducts = { findBySkus, findVariantsBySkus, findByIds } as unknown as CatalogProductReadPort;
    const subject = new CatalogPortLookup(catalogProducts, { filterAvailable: vi.fn(), effectiveOrderRules: vi.fn() });

    const [product] = await subject.findProductsBySku(['demo-i'], 'unrestricted', undefined, { matchCase: 'insensitive' });
    const [variant] = await subject.findVariantsBySku(['shirt-i'], 'unrestricted', undefined, { matchCase: 'insensitive' });
    expect(product?.matchedSkus).toEqual(['demo-i']);
    expect(variant?.matchedSkus).toEqual(['shirt-i']);
    const [exactProduct] = await subject.findProductsBySku(['DEMO-İ'], 'unrestricted');
    const [exactVariant] = await subject.findVariantsBySku(['SHIRT-İ'], 'unrestricted');
    expect(exactProduct).not.toHaveProperty('matchedSkus');
    expect(exactVariant).not.toHaveProperty('matchedSkus');
  });
});
