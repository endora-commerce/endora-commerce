import { describe, expect, it, vi } from 'vitest';
import { CartLineStock } from './cart-line-stock.js';

const LINE = { key: 'line-1', productId: 'product-1', variantId: null, quantity: 2 };

function rig(present: boolean) {
  const shortagesFor = vi.fn(async () => new Map([['line-1', { soldOut: true, orderableQuantity: null }]]));
  const findById = vi.fn(async () => ({ fulfilmentStrategy: 'any', fulfilmentStrategyWarehouseOrder: ['w-1'] }));
  const stock = new CartLineStock({
    isPresent: () => present,
    orderability: { shortagesFor },
    organizations: { findById } as never,
  });
  return { stock, shortagesFor, findById };
}

describe('CartLineStock', () => {
  it('asks inventory with the buyer organization of the basket, as the placement does', async () => {
    const { stock, shortagesFor } = rig(true);
    const answer = await stock.shortagesFor({ salesChannelId: 'channel-1', organizationId: 'org-1' }, [LINE]);
    expect(answer.get('line-1')).toEqual({ soldOut: true, orderableQuantity: null });
    expect(shortagesFor).toHaveBeenCalledWith({
      salesChannelId: 'channel-1',
      organizationId: 'org-1',
      organization: { strategy: 'any', warehouseOrder: ['w-1'] },
      lines: [LINE],
    });
  });

  it('says nothing and asks nobody while inventory is off', async () => {
    const { stock, shortagesFor, findById } = rig(false);
    expect((await stock.shortagesFor({ salesChannelId: 'channel-1', organizationId: 'org-1' }, [LINE])).size).toBe(0);
    expect(shortagesFor).not.toHaveBeenCalled();
    expect(findById).not.toHaveBeenCalled();
  });

  it('asks for a guest without an organization', async () => {
    const { stock, shortagesFor, findById } = rig(true);
    await stock.shortagesFor({ salesChannelId: 'channel-1', organizationId: null }, [LINE]);
    expect(findById).not.toHaveBeenCalled();
    expect(shortagesFor).toHaveBeenCalledWith(expect.objectContaining({ organizationId: null, organization: { strategy: null, warehouseOrder: null } }));
  });
});
