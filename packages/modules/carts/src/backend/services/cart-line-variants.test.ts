import { describe, expect, it, vi } from 'vitest';
import type { CatalogProductRecord } from '@endora-commerce/contracts';
import { assertCartNamesVariants } from './cart-line-variants.js';

/** Issue #3558 — a basket is sent for approval on the same terms as it is placed. */
const SHIRT = { id: 'shirt', sku: 'SHIRT', type: 'configurable' } as CatalogProductRecord;
const reads = { listVariantsByProductIds: vi.fn(async () => [{ id: 'red', parentProductId: 'shirt', sku: 'RED' }]) } as never;
const check = (line: { variantId?: string; quoteRequestId?: string }) =>
  assertCartNamesVariants(reads, [{ id: 'line', productId: 'shirt', ...line }], [SHIRT]);

describe('assertCartNamesVariants', () => {
  it('refuses a line without its variant', async () => {
    await expect(check({})).rejects.toMatchObject({ statusCode: 422, code: 'PRODUCT_VARIANT_REQUIRED' });
  });

  it('a line of a quote waits for the seller, as placement says', async () => {
    await expect(check({ quoteRequestId: 'quote-1' })).rejects.toMatchObject({
      statusCode: 409,
      code: 'QUOTE_AWAITING_SELLER',
      details: { quoteRequestId: 'quote-1' },
    });
  });

  it('takes a line that names a variant of its product, of a quote or not', async () => {
    await expect(check({ variantId: 'red' })).resolves.toBeUndefined();
    await expect(check({ variantId: 'red', quoteRequestId: 'quote-1' })).resolves.toBeUndefined();
  });
});
