import { describe, expect, it } from 'vitest';
import { createStockSettlementNotice, STOCK_SETTLEMENT_NOTICE_HREF } from './stock-settlement-notice.js';

/**
 * Issue #3898, part 3 — the notice beside `orders.stock.consume_on_sent` that leads to the stock
 * settlement screen: said while the switch is on, `inventory` is there, some order sent before the
 * 0.118.0 upgrade exists and no settlement has finished.
 */
describe('the stock settlement notice on orders.stock.consume_on_sent', () => {
  const input = (value: unknown) => ({ code: 'orders.stock.consume_on_sent', ownerModuleId: 'orders', value, language: 'en' });
  const asked: string[] = [];
  const notice = (facts: Partial<{ inventory: boolean; sentBefore: boolean; finished: boolean; everyCustomer: boolean }>) =>
    createStockSettlementNotice({
      isPresent: (moduleId) => moduleId !== 'inventory' || (facts.inventory ?? true),
      seesEveryCustomer: () => facts.everyCustomer ?? true,
      sentBeforeUpgrade: async () => {
        asked.push('sentBefore');
        return facts.sentBefore ?? true;
      },
      settled: async () => {
        asked.push('finished');
        return facts.finished ?? false;
      },
    });

  it('answers the switch alone, for orders', () => {
    const provider = notice({});
    expect(provider.contributorModuleId).toBe('orders');
    expect(provider.codes).toEqual(['orders.stock.consume_on_sent']);
  });

  it('links to the screen while orders sent before the upgrade wait for a settlement', async () => {
    expect(await notice({}).notice(input(true))).toEqual({
      code: 'settle_sent_before_upgrade',
      message: expect.stringContaining('0.118.0'),
      href: STOCK_SETTLEMENT_NOTICE_HREF,
    });
    expect(STOCK_SETTLEMENT_NOTICE_HREF).toBe('/orders/stock-settlement');
  });

  it('says nothing while the switch is off, inventory is off, nothing was sent before, or a settlement finished', async () => {
    expect(await notice({}).notice(input(false))).toBeNull();
    expect(await notice({ inventory: false }).notice(input(true))).toBeNull();
    expect(await notice({ sentBefore: false }).notice(input(true))).toBeNull();
    expect(await notice({ finished: true }).notice(input(true))).toBeNull();
  });

  it('says nothing to an administrator who sees only some customers: the screen would refuse them', async () => {
    asked.length = 0;
    expect(await notice({ everyCustomer: false }).notice(input(true))).toBeNull();
    expect(asked).toEqual([]);
  });

  it('asks whether a settlement finished before it reads the orders, and stops there once one has', async () => {
    asked.length = 0;
    await notice({ finished: true }).notice(input(true));
    expect(asked).toEqual(['finished']);
  });
});
