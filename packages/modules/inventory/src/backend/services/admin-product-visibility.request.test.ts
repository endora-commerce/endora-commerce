import { describe, expect, it } from 'vitest';
import type { AdminProductVisibilityScope } from '@endora-commerce/contracts';
import { NO_PRODUCT_PREDICATE, requestProductPredicate, type InventoryProductVisibility } from './admin-product-visibility.js';

/**
 * Spec 202 (TM-3) — the inventory admin routes' product predicate per request. Visibility wired
 * without the caller's identity is a composition fault, refused as `catalog` refuses it: it must
 * never widen an administrator to the system's scope.
 */
const ADMIN_ID = '00000000-0000-4000-8000-0000000000a1';
const SCOPE = { kind: 'no_category', roleId: '00000000-0000-4000-8000-0000000000b1' } as unknown as AdminProductVisibilityScope;
const visibility: InventoryProductVisibility = {
  scopeFor: async (adminUserId) => {
    expect(adminUserId).toBe(ADMIN_ID);
    return SCOPE;
  },
  productPredicate: (scope) => (scope === SCOPE ? { kind: 'deny' } : { kind: 'none' }) as never,
  productHidden: async () => true,
};
const request = { adminUserId: ADMIN_ID };

describe('requestProductPredicate', () => {
  it('without the visibility wiring narrows nothing', async () => {
    expect(await requestProductPredicate<typeof request>({})(request, '"p"."id"')).toBe(NO_PRODUCT_PREDICATE);
  });

  it('resolves the caller’s scope and answers its predicate', async () => {
    const of = requestProductPredicate<typeof request>({ productVisibility: visibility, resolveAdminUserId: (r) => r.adminUserId });
    expect(await of(request, '"p"."id"')).toEqual({ kind: 'deny' });
  });

  it('refuses visibility wired without resolveAdminUserId rather than widening to the system', async () => {
    await expect(requestProductPredicate<typeof request>({ productVisibility: visibility })(request, '"p"."id"')).rejects.toThrow(
      'inventory: product visibility is wired but resolveAdminUserId is not; refusing to resolve an admin scope.',
    );
  });
});
