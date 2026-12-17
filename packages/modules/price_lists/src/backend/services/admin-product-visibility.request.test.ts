import { describe, expect, it } from 'vitest';
import type { AdminProductVisibilityScope } from '@endora-commerce/contracts';
import { requestProductScope, SYSTEM_PRODUCT_SCOPE, type PriceBookProductVisibility } from './admin-product-visibility.js';

/**
 * Spec 202 (TM-3) — the price book routes' product scope per request. Visibility wired without the
 * caller's identity is a composition fault, refused as `catalog` refuses it: it must never widen an
 * administrator to the system's scope.
 */
const ADMIN_ID = '00000000-0000-4000-8000-0000000000a1';
const SCOPE = { kind: 'no_category', roleId: '00000000-0000-4000-8000-0000000000b1' } as unknown as AdminProductVisibilityScope;
const visibility = {
  scopeFor: async (adminUserId: string) => {
    expect(adminUserId).toBe(ADMIN_ID);
    return SCOPE;
  },
} as unknown as PriceBookProductVisibility;
const request = { adminUserId: ADMIN_ID };

describe('requestProductScope', () => {
  it('without the visibility wiring is the system scope', async () => {
    expect(await requestProductScope<typeof request>({})(request)).toBe(SYSTEM_PRODUCT_SCOPE);
  });

  it('resolves the caller’s scope', async () => {
    expect(await requestProductScope<typeof request>({ productVisibility: visibility, resolveAdminUserId: (r) => r.adminUserId })(request)).toBe(SCOPE);
  });

  it('refuses visibility wired without resolveAdminUserId rather than widening to the system', async () => {
    await expect(requestProductScope<typeof request>({ productVisibility: visibility })(request)).rejects.toThrow(
      'price_lists: product visibility is wired but resolveAdminUserId is not; refusing to resolve an admin scope.',
    );
  });
});
