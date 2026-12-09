import { describe, expect, it, vi } from 'vitest';
import { QuoteRequestItem } from '../entities/quote-request-item.entity.js';
import { RfqService } from './rfq-service.js';

/**
 * `specs/205-quote-conversion-line-consolidation/` FR-003, FR-018, research R-6 — how
 * `seedBasketFromApproved` uses `resolveConsolidateLinesOnConversion`, at the service seam:
 *
 * - a read that fails fails the conversion before the basket is touched (fail closed);
 * - no resolver composed reads as off;
 * - a resolver answering `true` merges, and is asked for the basket's channel.
 *
 * Service-free: the EntityManager answers the quote's lines, and `carts` is a spy. The composed
 * resolver (`settingFor` in `index.ts`) and its degrade path are `[PG]` in
 * `backend/test/integration/quote_requests/conversion-consolidation-channel.test.ts`.
 */

const PRODUCT = '00000000-0000-4000-8000-0000000205a1';
const CHANNEL = '00000000-0000-4000-8000-0000000205c1';
const OWNER = { customerAccountId: '00000000-0000-4000-8000-0000000205b1', organizationId: '00000000-0000-4000-8000-0000000205b2', salesChannelId: CHANNEL };
const RFQ = { id: '00000000-0000-4000-8000-0000000205d1', status: 'Approved', expiresAt: null } as never;

function line(id: string, quantity: number, createdAt: number): QuoteRequestItem {
  return Object.assign(new QuoteRequestItem(), {
    id,
    quoteRequestId: '00000000-0000-4000-8000-0000000205d1',
    productId: PRODUCT,
    variantId: null,
    quantity,
    agreedUnitPrice: '10.0000',
    lineCurrency: 'PLN',
    groupId: null,
    position: 0,
    createdAt: new Date(createdAt),
  });
}

function service(resolve?: (salesChannelId: string) => Promise<boolean>) {
  const lines = [line('00000000-0000-4000-8000-0000000205e1', 5, 1), line('00000000-0000-4000-8000-0000000205e2', 3, 2)];
  const em = {
    find: async (entity: unknown) => (entity === QuoteRequestItem ? lines : []),
  };
  const replaceItemsForCustomer = vi.fn(async (_owner: unknown, seed: readonly unknown[]) => ({
    cart: { id: 'cart-1' },
    items: seed,
  }));
  const rfqService = new RfqService({
    catalogProducts: { findByIds: async (ids: readonly string[]) => [...new Set(ids)].map((id) => ({ id, archivedAt: null })) },
    carts: { replaceItemsForCustomer },
    ...(resolve ? { resolveConsolidateLinesOnConversion: resolve } : {}),
  } as never);
  return { seed: () => rfqService.seedBasketFromApproved(em as never, RFQ, OWNER), replaceItemsForCustomer };
}

describe('205 — seedBasketFromApproved and the consolidation read', () => {
  it('a read that fails fails the conversion, and the basket is never touched (fail closed)', async () => {
    const failure = new Error('settings store unavailable');
    const { seed, replaceItemsForCustomer } = service(async () => {
      throw failure;
    });
    await expect(seed()).rejects.toBe(failure);
    expect(replaceItemsForCustomer).not.toHaveBeenCalled();
  });

  it('with no resolver composed it reads as off: one basket line per quote line', async () => {
    const { seed, replaceItemsForCustomer } = service();
    expect(await seed()).toEqual({ cartId: 'cart-1', itemCount: 2, quoteLineCount: 2, consolidateLines: false });
    expect(replaceItemsForCustomer.mock.calls[0]![1].map((l) => (l as { quantity: number }).quantity)).toEqual([5, 3]);
  });

  it('a resolver answering false keeps the lines apart', async () => {
    const { seed, replaceItemsForCustomer } = service(async () => false);
    expect(await seed()).toMatchObject({ itemCount: 2, consolidateLines: false });
    expect(replaceItemsForCustomer.mock.calls[0]![1]).toHaveLength(2);
  });

  it('a resolver answering true merges, and is asked for the basket’s channel', async () => {
    const resolve = vi.fn(async () => true);
    const { seed, replaceItemsForCustomer } = service(resolve);
    expect(await seed()).toEqual({ cartId: 'cart-1', itemCount: 1, quoteLineCount: 2, consolidateLines: true });
    expect(resolve).toHaveBeenCalledWith(CHANNEL);
    expect(replaceItemsForCustomer.mock.calls[0]![1]).toEqual([
      { productId: PRODUCT, quantity: 8, unitPrice: '10.0000', currency: 'PLN' },
    ]);
  });
});
