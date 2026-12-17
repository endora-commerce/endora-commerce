import { describe, expect, it } from 'vitest';
import type { AdminProductVisibilityPort, AdminProductVisibilityScope } from '@endora-commerce/contracts';
import { createCatalogAdminProductVisibility, SYSTEM_PRODUCT_SCOPE, withNoFixedPrice } from './admin-product-visibility.js';

/**
 * Spec 202 (T037, FR-036, Principle XVII) — `product_visibility_rules` absent from the composition:
 * the catalog's wiring never resolves its port. Every scope is the system's and no predicate is
 * asked for, so the lists answer exactly what a composition without the module answers (the
 * `Cache-Control: private, no-store` header is set by the routes whatever this says).
 */
describe('catalog admin product visibility — owner absent from the composition', () => {
  const unresolvable = (): AdminProductVisibilityPort => {
    throw new Error('adminProductVisibilityPort is not composed');
  };
  const visibility = createCatalogAdminProductVisibility({ isPresent: () => false, port: unresolvable });

  it('reads every administrator as the system, without resolving the port', async () => {
    expect(await visibility.scopeFor('00000000-0000-4000-8000-000000000001')).toBe(SYSTEM_PRODUCT_SCOPE);
  });

  it('asks no predicate and filters nothing for the system scope', async () => {
    expect(visibility.productPredicate(SYSTEM_PRODUCT_SCOPE, { productId: '"p"."id"' })).toEqual({ kind: 'none' });
    expect(visibility.variantPredicate(SYSTEM_PRODUCT_SCOPE, { variantId: '"v"."id"' })).toEqual({ kind: 'none' });
    const all = await visibility.filterVisible(SYSTEM_PRODUCT_SCOPE, { productIds: ['a'], variantIds: ['b'] });
    expect([...all.productIds, ...all.variantIds]).toEqual(['a', 'b']);
  });

  it('present and failing, the failure is not caught (TM-3 (4))', async () => {
    const failing = createCatalogAdminProductVisibility({ isPresent: () => true, port: unresolvable });
    await expect(failing.scopeFor('x')).rejects.toThrow(/not composed/);
  });
});

/**
 * Spec 202 T085a (FR-043, OQ-12, SC-003) — the "no fixed price" marker on the admin product list
 * page and detail: one port read per page, for a restricted caller only; every other caller gets
 * the very rows it would have got, with no key added.
 */
describe('catalog admin product visibility — the no-fixed-price marker (T085a)', () => {
  const A = '0e8a3b2c-1111-4222-8333-abcdefabcdef';
  const B = '0e8a3b2c-2222-4222-8333-abcdefabcdef';
  const RESTRICTED: AdminProductVisibilityScope = {
    kind: 'restricted',
    roleId: 'r',
    category: { id: 'c', name: 'W' },
    conditions: [{ currencyCode: 'EUR', threshold: 'gte_zero', generation: 1 }],
  };
  const rows = () => [
    { id: A, name: 'a' },
    { id: B, name: 'b' },
  ];

  it('restricted: one read for the page, and only the marked rows gain noFixedPrice: true', async () => {
    const asked: Array<readonly string[]> = [];
    const port = {
      noFixedPrice: async (_scope: AdminProductVisibilityScope, ids: readonly string[]) => {
        asked.push(ids);
        return new Set([B]);
      },
    } as unknown as AdminProductVisibilityPort;
    const visibility = createCatalogAdminProductVisibility({ isPresent: () => true, port: () => port });
    const page = rows();
    const marked = await withNoFixedPrice(visibility, RESTRICTED, page);
    expect(asked).toEqual([[A, B]]);
    expect(marked).toEqual([{ id: A, name: 'a' }, { id: B, name: 'b', noFixedPrice: true }]);
    expect(marked[0]).toBe(page[0]);
    expect(Object.keys(marked[1]!)).toEqual(['id', 'name', 'noFixedPrice']);
  });

  it('a scope that narrows nothing, no wiring, or an empty page: the same rows, no read, no key', async () => {
    const untouchable = (): AdminProductVisibilityPort => {
      throw new Error('the port was resolved');
    };
    const visibility = createCatalogAdminProductVisibility({ isPresent: () => true, port: untouchable });
    const page = rows();
    for (const scope of [SYSTEM_PRODUCT_SCOPE, { kind: 'unrestricted', roleId: 'r', reason: 'unmapped' } as const]) {
      const answered = await withNoFixedPrice(visibility, scope, page);
      expect(answered).toBe(page);
    }
    expect(await withNoFixedPrice(undefined, SYSTEM_PRODUCT_SCOPE, page)).toBe(page);
    expect(await withNoFixedPrice(visibility, RESTRICTED, [])).toEqual([]);
  });

  it('restricted with nothing marked: the same rows', async () => {
    const port = { noFixedPrice: async () => new Set<string>() } as unknown as AdminProductVisibilityPort;
    const visibility = createCatalogAdminProductVisibility({ isPresent: () => true, port: () => port });
    const page = rows();
    expect(await withNoFixedPrice(visibility, RESTRICTED, page)).toBe(page);
  });

  it('restricted without wiring is a composition fault — refused, never widened', async () => {
    await expect(withNoFixedPrice(undefined, RESTRICTED, rows())).rejects.toThrow(/composed without product visibility/);
  });
});
