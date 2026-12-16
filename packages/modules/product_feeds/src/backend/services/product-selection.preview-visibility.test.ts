import { describe, expect, it, vi } from 'vitest';
import type {
  CatalogProductRecord,
  CatalogSellableProductQuery,
  ProductSelectionRule,
} from '@endora-commerce/contracts';
import type { ProductFeedVisibilityNarrower } from '../product-visibility-refusal.js';
import { ChannelUnavailableError, ProductSelectionService, type SelectionScope } from './product-selection.service.js';

/**
 * `specs/202-product-visibility-rules/` T151 (FR-106, D29, US5-34) — the selection preview counts and
 * samples only the products the acting administrator may see. The narrower drops hidden ids from each
 * membership page before the scan, so both the SQL count path (`countSellable`) and the walk path (a
 * stock criterion) see only visible products, and the sample comes from them. A run is never
 * narrowed: `iterateProductIds(scope)` asks no narrower, and neither preview path goes through it.
 */

const CHANNEL = 'channel-1';

/** `p-001` … `p-NNN`: ascending, so the keyset order is the natural one. */
const ids = (count: number) => Array.from({ length: count }, (_, i) => `p-${String(i + 1).padStart(4, '0')}`);

function record(id: string): CatalogProductRecord {
  return {
    id,
    sku: `SKU-${id}`,
    name: `Name ${id}`,
    type: 'simple',
    status: 'active',
    attributeValues: {},
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  } as unknown as CatalogProductRecord;
}

function build(members: string[]) {
  const membershipPages: number[] = [];
  const listSellable = vi.fn(async (query: CatalogSellableProductQuery) => {
    const sorted = [...query.productIds].sort();
    const after = query.afterId ? sorted.filter((id) => id > query.afterId!) : sorted;
    return after.slice(0, query.limit).map(record);
  });
  const countSellable = vi.fn(async (query: Omit<CatalogSellableProductQuery, 'afterId' | 'limit'>) => query.productIds.length);
  const findByIds = vi.fn(async (wanted: readonly string[]) => wanted.map(record));
  const service = new ProductSelectionService({
    membership: {
      listEntityIdsForChannel: async (_channelId, _type, page = 0, pageSize = 1_000) => {
        membershipPages.push(page);
        return { entityIds: members.slice(page * pageSize, (page + 1) * pageSize), total: members.length };
      },
    },
    catalog: {
      expandCategoryProductIds: async () => new Map(),
      listProductFieldKeys: async () => new Set<string>(),
    },
    productFilter: { listSellable, countSellable } as never,
    productReads: { findByIds } as never,
    resolveAvailability: async (productIds) => new Map(productIds.map((id) => [id, { inStock: true }])),
    resolvePrices: async () => new Map(),
  });
  return { service, listSellable, countSellable, findByIds, membershipPages };
}

/** A narrower that lets through the ids `keep` answers true for; one call per page is recorded. */
function narrowerKeeping(keep: (id: string) => boolean) {
  const calls: string[][] = [];
  const narrower: ProductFeedVisibilityNarrower = {
    visible: vi.fn(async (asked: { productIds?: readonly string[]; variantIds?: readonly string[] }) => {
      calls.push([...(asked.productIds ?? [])]);
      return { productIds: new Set((asked.productIds ?? []).filter(keep)), variantIds: new Set<string>() };
    }),
  };
  return { narrower, calls };
}

const ALL: ProductSelectionRule = { kind: 'all' };
const IN_STOCK: ProductSelectionRule = {
  kind: 'condition',
  field: { kind: 'builtin', key: 'stockState' },
  op: 'in',
  values: ['in_stock'],
} as ProductSelectionRule;

const scopeWith = (selectionRule: ProductSelectionRule): SelectionScope => ({ salesChannelId: CHANNEL, selectionRule, currencyCode: 'PLN' });

/** Even-numbered products are visible. */
const evenVisible = (id: string) => Number(id.slice(2)) % 2 === 0;

describe('selection preview — narrowed by the acting administrator’s visibility (spec 202 FR-106)', () => {
  it('SQL count path: countSellable receives only visible ids, and the count is theirs', async () => {
    const members = ids(10);
    const { service, countSellable } = build(members);
    const { narrower } = narrowerKeeping(evenVisible);
    await expect(service.countProductIds(scopeWith(ALL), narrower)).resolves.toBe(5);
    expect(countSellable).toHaveBeenCalledTimes(1);
    expect([...countSellable.mock.calls[0]![0].productIds].sort()).toEqual(members.filter(evenVisible));
  });

  it('walk path (a stock criterion): only visible products are counted, and the scan sees no hidden id', async () => {
    const members = ids(10);
    const { service, listSellable, countSellable } = build(members);
    const { narrower } = narrowerKeeping(evenVisible);
    await expect(service.countProductIds(scopeWith(IN_STOCK), narrower)).resolves.toBe(5);
    expect(countSellable).not.toHaveBeenCalled();
    for (const [query] of listSellable.mock.calls) {
      expect(query.productIds.every(evenVisible)).toBe(true);
    }
  });

  it('the sample holds only visible products', async () => {
    const members = ids(30);
    const { service, findByIds } = build(members);
    const { narrower } = narrowerKeeping(evenVisible);
    const sample = await service.sampleProducts(scopeWith(ALL), 10, narrower);
    expect(sample.map((s) => s.id)).toEqual(members.filter(evenVisible).slice(0, 10));
    expect(findByIds.mock.calls.flatMap(([asked]) => [...asked]).every(evenVisible)).toBe(true);
  });

  it('the sample on the walk path holds only visible products', async () => {
    const members = ids(12);
    const { service } = build(members);
    const { narrower } = narrowerKeeping(evenVisible);
    const sample = await service.sampleProducts(scopeWith(IN_STOCK), 10, narrower);
    expect(sample.map((s) => s.id)).toEqual(members.filter(evenVisible));
  });

  it('a narrower hiding every member ⇒ 0 and an empty sample, on both paths (US5-34)', async () => {
    const members = ids(7);
    for (const rule of [ALL, IN_STOCK]) {
      const { service, countSellable, listSellable, findByIds } = build(members);
      const { narrower } = narrowerKeeping(() => false);
      await expect(service.countProductIds(scopeWith(rule), narrower)).resolves.toBe(0);
      await expect(service.sampleProducts(scopeWith(rule), 10, narrower)).resolves.toEqual([]);
      expect(countSellable).not.toHaveBeenCalled();
      expect(listSellable).not.toHaveBeenCalled();
      expect(findByIds).not.toHaveBeenCalled();
    }
  });

  it('the narrower is asked once per membership page (≤ 1 000 ids), never per product', async () => {
    const members = ids(2_500);
    const { service, membershipPages } = build(members);
    const { narrower, calls } = narrowerKeeping(evenVisible);
    await expect(service.countProductIds(scopeWith(ALL), narrower)).resolves.toBe(1_250);
    expect(membershipPages).toEqual([0, 1, 2]);
    expect(calls.map((c) => c.length)).toEqual([1_000, 1_000, 500]);
  });

  it('a membership page the narrower hides entirely does not end the read early', async () => {
    // The first page is all hidden; the visible ids are on the second and third.
    const members = ids(2_500);
    const { service } = build(members);
    const { narrower } = narrowerKeeping((id) => Number(id.slice(2)) > 1_000);
    await expect(service.countProductIds(scopeWith(ALL), narrower)).resolves.toBe(1_500);
  });

  it('a narrower that rejects ⇒ its own error, not a channel-unavailable answer (TM-22: not caught)', async () => {
    const failure = new Error('scope read failed');
    const { service } = build(ids(3));
    const narrower: ProductFeedVisibilityNarrower = { visible: async () => Promise.reject(failure) };
    await expect(service.countProductIds(scopeWith(ALL), narrower)).rejects.toBe(failure);
    await expect(service.sampleProducts(scopeWith(ALL), 10, narrower)).rejects.toBe(failure);
    const error = await service.countProductIds(scopeWith(ALL), narrower).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(ChannelUnavailableError);
  });

  it('null ⇒ the ports receive exactly today’s arguments (pin)', async () => {
    const members = ids(10);
    const { service, countSellable, listSellable } = build(members);
    await expect(service.countProductIds(scopeWith(ALL), null)).resolves.toBe(10);
    expect(countSellable.mock.calls[0]![0]).toEqual({
      productIds: members,
      filter: expect.anything(),
      scope: { channelId: CHANNEL, languageTag: null },
    });
    const sample = await service.sampleProducts(scopeWith(ALL), 3, null);
    expect(sample.map((s) => s.id)).toEqual(members.slice(0, 3));
    expect(listSellable.mock.calls[0]![0].productIds).toEqual(members);
  });

  it('the run’s entry, iterateProductIds(scope), is never narrowed (FR-087)', async () => {
    const members = ids(10);
    const { service } = build(members);
    const seen: string[] = [];
    for await (const page of service.iterateProductIds(scopeWith(ALL))) seen.push(...page);
    expect(seen).toEqual(members);
  });

  it('neither preview path goes through the public iterateProductIds (regression pin)', async () => {
    const { service } = build(ids(10));
    const spy = vi.spyOn(service, 'iterateProductIds');
    const { narrower } = narrowerKeeping(evenVisible);
    await service.countProductIds(scopeWith(IN_STOCK), narrower);
    await service.sampleProducts(scopeWith(ALL), 5, narrower);
    await service.sampleProducts(scopeWith(IN_STOCK), 5, narrower);
    await service.countProductIds(scopeWith(IN_STOCK), null);
    expect(spy).not.toHaveBeenCalled();
  });
});
