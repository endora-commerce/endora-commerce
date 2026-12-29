import { describe, expect, it, vi } from 'vitest';
import type { CatalogProductReadPort } from '@endora-commerce/contracts';
import { CartPricingRecompute, type RecomputeLineRequest } from './cart-pricing-recompute.js';
import type { CachedCartLinePrice, CachedCartRecompute, CartRecomputeCache } from './cart-recompute-cache.js';
import type { CartLinePricing } from './cart-line-pricing.js';

/**
 * Issue #943 — a cache hit answers every line from the cached prices in the order the lines were
 * asked, a line the cache lacks as no price; and it finds each line once, not by scanning the
 * cached lines for every line, so a basket of 1,000 lines does not cost a million comparisons.
 */

const CTX = { cartId: 'cart-1', organizationId: 'org-1', salesChannelId: 'channel-1' };

function line(n: number): RecomputeLineRequest {
  return { cartItemId: `item-${n}`, productId: `product-${n}`, quantity: 1 };
}

function cachedLine(n: number, amount: number | null = n, refusal: CachedCartLinePrice['refusal'] = null): CachedCartLinePrice {
  return { cartItemId: `item-${n}`, unitPrice: { amount, currency: 'PLN' }, refusal, resolvedAt: '2026-12-28T00:00:00.000Z' };
}

function recomputeWith(cached: CachedCartRecompute) {
  const contextFor = vi.fn(async () => {
    throw new Error('a cache hit resolves nothing');
  });
  const cache = { get: vi.fn(async () => cached), put: vi.fn() } as unknown as CartRecomputeCache;
  const linePricing = { contextFor } as unknown as CartLinePricing;
  const catalog = { findByIds: vi.fn() } as unknown as CatalogProductReadPort;
  return { service: new CartPricingRecompute(() => ({}) as never, linePricing, cache, catalog), contextFor };
}

/** Counts every read of a cached line's `cartItemId`. */
function counted(lines: CachedCartLinePrice[]): { lines: CachedCartLinePrice[]; reads: () => number } {
  let reads = 0;
  return {
    lines: lines.map((entry) => {
      const { cartItemId, ...rest } = entry;
      return Object.defineProperty({ ...rest }, 'cartItemId', {
        enumerable: true,
        get: () => {
          reads += 1;
          return cartItemId;
        },
      }) as CachedCartLinePrice;
    }),
    reads: () => reads,
  };
}

describe('CartPricingRecompute — a cache hit (issue #943)', () => {
  it('answers each line from the cache, in the order asked, refusals and missing prices included', async () => {
    const { service, contextFor } = recomputeWith({
      cartId: 'cart-1',
      lines: [cachedLine(3, null, 'unpriced'), cachedLine(1), cachedLine(2, 7.5)],
      resolvedAt: '2026-12-28T00:00:00.000Z',
    });
    const out = await service.recompute(CTX, [line(1), line(2), line(3)]);
    expect(out).toEqual([
      { cartItemId: 'item-1', amount: 1, currency: 'PLN', refusal: null },
      { cartItemId: 'item-2', amount: 7.5, currency: 'PLN', refusal: null },
      { cartItemId: 'item-3', amount: null, currency: 'PLN', refusal: 'unpriced' },
    ]);
    expect(contextFor).not.toHaveBeenCalled();
  });

  it('a line cached twice answers its first entry, as it did', async () => {
    const { service } = recomputeWith({
      cartId: 'cart-1',
      lines: [cachedLine(1, 4), cachedLine(1, 9)],
      resolvedAt: '2026-12-28T00:00:00.000Z',
    });
    expect(await service.recompute(CTX, [line(1)])).toEqual([{ cartItemId: 'item-1', amount: 4, currency: 'PLN', refusal: null }]);
  });

  it('reads each cached line a bounded number of times at 1,000 lines', async () => {
    const n = 1000;
    const cache = counted(Array.from({ length: n }, (_, i) => cachedLine(n - 1 - i)));
    const { service } = recomputeWith({ cartId: 'cart-1', lines: cache.lines, resolvedAt: '2026-12-28T00:00:00.000Z' });
    const out = await service.recompute(CTX, Array.from({ length: n }, (_, i) => line(i)));
    expect(out.map((entry) => entry.amount)).toEqual(Array.from({ length: n }, (_, i) => i));
    // Once to learn every line is cached, once to index them: linear, not n × n / 2.
    expect(cache.reads()).toBeLessThanOrEqual(3 * n);
  });
});
