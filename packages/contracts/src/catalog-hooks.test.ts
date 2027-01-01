import { describe, expect, expectTypeOf, it } from 'vitest';
import { toHookableActionDeclaration, type HookableActionRef } from './command-hooks.js';
import { CATALOG_HOOKABLE_ACTIONS, productStatusChanges, type ProductStatusFacts } from './catalog-hooks.js';
import { PRODUCT_HOOKABLE_ACTIONS } from './product-hooks.js';

/** Spec 202 T049 — the catalog writes that can move a product's status, declared hookable. */
describe('CATALOG_HOOKABLE_ACTIONS (spec 202, T049)', () => {
  it('declares the six status writers for beforeCommit; the three PRODUCT_HOOKABLE_ACTIONS share also offer afterCommit', () => {
    expect(Object.values(CATALOG_HOOKABLE_ACTIONS).map(toHookableActionDeclaration)).toEqual([
      { action: 'product.update', objectType: 'product', phases: ['beforeCommit', 'afterCommit'] },
      { action: 'product.restore', objectType: 'product', phases: ['beforeCommit'] },
      { action: 'product.bulk_update.undo', objectType: 'bulk_operation', phases: ['beforeCommit'] },
      { action: 'product.scopes.update', objectType: 'product', phases: ['beforeCommit'] },
      { action: 'product.scoped_values.save', objectType: 'product', phases: ['beforeCommit', 'afterCommit'] },
      { action: 'product.scoped_values.import', objectType: 'product', phases: ['beforeCommit', 'afterCommit'] },
    ]);
  });

  it('shares an action with PRODUCT_HOOKABLE_ACTIONS only as the very same ref, never a second declaration', () => {
    expect(CATALOG_HOOKABLE_ACTIONS.productUpdate).toBe(PRODUCT_HOOKABLE_ACTIONS.update);
    expect(CATALOG_HOOKABLE_ACTIONS.productScopedValuesSave).toBe(PRODUCT_HOOKABLE_ACTIONS.scopedValuesSave);
    expect(CATALOG_HOOKABLE_ACTIONS.productScopedValuesImport).toBe(PRODUCT_HOOKABLE_ACTIONS.scopedValuesImport);
    const product = new Set(Object.values(PRODUCT_HOOKABLE_ACTIONS).map((ref) => ref.action));
    const shared = Object.values(CATALOG_HOOKABLE_ACTIONS).filter((ref) => product.has(ref.action));
    expect(shared.map((ref) => ref.action)).toEqual(['product.update', 'product.scoped_values.save', 'product.scoped_values.import']);
  });

  it('the hook data of a shared ref is both shapes at once', () => {
    type Data = NonNullable<(typeof CATALOG_HOOKABLE_ACTIONS.productUpdate)['__types']>['data'];
    expectTypeOf<Data>().toHaveProperty('products');
    expectTypeOf<Data>().toHaveProperty('product');
  });
});

/**
 * The contract surface keys a hookable action's entries (`hookable:<action>#data`, `#outbox`, …) by
 * its action id, so two declarations of one id would publish whichever file the derivation read
 * last (review of #2388). Every ref the package exports, alone or in an object of refs, is one
 * object per action id.
 */
describe('hookable action refs across @endora-commerce/contracts', () => {
  it('declares each action id once', async () => {
    const isRef = (value: unknown): value is HookableActionRef =>
      typeof value === 'object' && value !== null && typeof (value as { action?: unknown }).action === 'string' &&
      typeof (value as { objectType?: unknown }).objectType === 'string' && Array.isArray((value as { phases?: unknown }).phases);
    const byAction = new Map<string, Set<HookableActionRef>>();
    const add = (ref: HookableActionRef) => byAction.set(ref.action, (byAction.get(ref.action) ?? new Set()).add(ref));
    for (const value of Object.values(await import('./index.js'))) {
      if (isRef(value)) add(value);
      else if (typeof value === 'object' && value !== null) for (const inner of Object.values(value)) if (isRef(inner)) add(inner);
    }
    expect(byAction.get('product.update')?.size).toBe(1);
    expect([...byAction].filter(([, refs]) => refs.size > 1).map(([action]) => action)).toEqual([]);
  });
});

describe('productStatusChanges', () => {
  const P = '00000000-0000-4000-8000-000000000001';
  const CH = '00000000-0000-4000-8000-0000000000c1';
  const facts = (over: Partial<ProductStatusFacts> = {}): ProductStatusFacts => ({
    productId: P,
    status: 'inactive',
    archived: false,
    deleted: false,
    channelStatuses: [],
    ...over,
  });

  it('carries the global before and after, and only the channel cells that moved', () => {
    const before = [facts({ channelStatuses: [{ salesChannelId: CH, languageCode: null, status: 'inactive' }] })];
    const after = [
      facts({
        status: 'active',
        channelStatuses: [
          { salesChannelId: CH, languageCode: null, status: null },
          { salesChannelId: CH, languageCode: 'pl', status: 'active' },
        ],
      }),
    ];
    expect(productStatusChanges(before, after)).toEqual({
      products: [
        {
          productId: P,
          before: { status: 'inactive', archived: false, deleted: false },
          after: { status: 'active', archived: false, deleted: false },
          channelStatuses: [
            { salesChannelId: CH, languageCode: null, before: 'inactive', after: null },
            { salesChannelId: CH, languageCode: 'pl', before: null, after: 'active' },
          ],
        },
      ],
    });
  });

  it('a product that moved nothing is still reported with its state, and an unknown one is null', () => {
    const same = [facts({ status: 'active' })];
    expect(productStatusChanges(same, same).products[0]).toMatchObject({ before: { status: 'active' }, channelStatuses: [] });
    expect(productStatusChanges([], same).products[0]!.before).toBeNull();
  });
});
