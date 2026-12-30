import { describe, expect, it } from 'vitest';
import { StorefrontApiError } from '../../lib/api/client';
import { resolveShoppingListProducts } from '../../lib/account/shopping-list-products';

/**
 * Review of #3409 — a shopping-list line says "Product no longer available" only when the catalog
 * answers that the product is not there (404). A timeout or a server error is not that answer: the
 * page fails as any other failed read does, rather than telling the buyer a false thing.
 */
describe('resolveShoppingListProducts', () => {
  const bolt = { name: 'Bolt', sku: 'BOLT-1', slug: 'bolt', variants: [{ id: 'v1', sku: 'BOLT-1-M8', values: { finish: 'zinc' } }, { id: 'v2', sku: 'BOLT-1-M9' }],
    variantAxes: [{ key: 'finish', label: 'Finish', valueType: 'select', options: [{ value: 'zinc', label: 'Zinc' }] }] };

  it('resolves each product once, names its variants, and reads a 404 as no longer available', async () => {
    const asked: string[] = [];
    const got = await resolveShoppingListProducts(['p1', 'gone', 'p1'], async (id) => {
      asked.push(id);
      if (id === 'gone') throw new StorefrontApiError(404, 'NOT_FOUND', 'Not found');
      return bolt;
    }, 'en-US');
    expect(asked).toEqual(['p1', 'gone']);
    expect(got.get('p1')).toEqual({
      name: 'Bolt',
      sku: 'BOLT-1',
      slug: 'bolt',
      variants: [
        { id: 'v1', sku: 'BOLT-1-M8', name: 'Finish: Zinc' },
        { id: 'v2', sku: 'BOLT-1-M9', name: null },
      ],
    });
    expect(got.get('gone')).toBeNull();
  });

  it.each([
    ['a server error', new StorefrontApiError(500, 'INTERNAL', 'Boom')],
    ['a timeout', new Error('The read timed out')],
  ])('lets %s through', async (_name, failure) => {
    await expect(
      resolveShoppingListProducts(['p1'], async () => {
        throw failure;
      }, 'en-US'),
    ).rejects.toBe(failure);
  });
});
