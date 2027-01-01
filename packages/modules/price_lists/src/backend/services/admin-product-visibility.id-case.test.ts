import { describe, expect, it } from 'vitest';
import type { AdminProductVisibilityPort, AdminProductVisibilityScope } from '@endora-commerce/contracts';
import { createPriceBookProductVisibility } from './admin-product-visibility.js';

/**
 * Spec 202 — the port answers with the database's (lower-case) ids; the database reads a UUID in
 * either case, so a product named in upper case is the same product and is not read as hidden.
 */
const VISIBLE = '0e8a3b2c-1111-4222-8333-abcdefabcdef';
const HIDDEN = '0e8a3b2c-2222-4222-8333-abcdefabcdef';
const RESTRICTED: AdminProductVisibilityScope = {
  kind: 'restricted',
  roleId: '00000000-0000-4000-8000-0000000000a1',
  category: { id: '00000000-0000-4000-8000-0000000000c1', name: 'Bolts' },
  conditions: [{ currencyCode: 'EUR', threshold: { kind: 'any_price' } as never, generation: 1 }],
};
const port = {
  async filterVisible(_scope: AdminProductVisibilityScope, ids: { productIds?: readonly string[]; variantIds?: readonly string[] }) {
    const lower = (xs?: readonly string[]) => new Set((xs ?? []).map((id) => id.toLowerCase()));
    return { productIds: new Set([...lower(ids.productIds)].filter((id) => id === VISIBLE)), variantIds: lower(ids.variantIds) };
  },
} as unknown as AdminProductVisibilityPort;
const visibility = createPriceBookProductVisibility({ isPresent: () => true, port: () => port });

describe('createPriceBookProductVisibility — a product id in either case', () => {
  it('an upper-case visible id is not hidden', async () => {
    expect(await visibility.productHidden(RESTRICTED, VISIBLE.toUpperCase())).toBe(false);
  });

  it('an upper-case hidden id is hidden', async () => {
    expect(await visibility.productHidden(RESTRICTED, HIDDEN.toUpperCase())).toBe(true);
  });
});
