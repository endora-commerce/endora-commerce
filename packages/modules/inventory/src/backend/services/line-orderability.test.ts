import { describe, expect, it, vi } from 'vitest';
import { LineOrderabilityService } from './line-orderability.js';

/** The rules themselves are held against the placement in `backend/test/integration/inventory/line-orderability.test.ts`. */
describe('LineOrderabilityService without a warehouse to order from', () => {
  it('calls every tracked line sold out, and never reads the stock of all warehouses instead', async () => {
    const execute = vi.fn(async () => []);
    const service = new LineOrderabilityService(
      () => ({ execute }) as never,
      { findByIds: async () => [{ id: 'tracked', manageStock: true }, { id: 'untracked', manageStock: false }] as never },
      { listChannelWarehouses: async () => [] },
      { get: async () => Promise.reject(new Error('no value')) } as never,
    );
    const shortages = await service.shortagesFor({
      salesChannelId: 'channel-1',
      organizationId: 'org-1',
      lines: [
        { key: 'a', productId: 'tracked', quantity: 1 },
        { key: 'b', productId: 'untracked', quantity: 1 },
      ],
    });
    expect([...shortages]).toEqual([['a', { soldOut: true, orderableQuantity: null }]]);
    expect(execute).toHaveBeenCalledWith(expect.stringContaining('sl.warehouse_id in'), ['["tracked"]', '[]']);
  });
});
