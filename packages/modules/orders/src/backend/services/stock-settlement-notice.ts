import type { SettingNoticeProvider } from '@endora-commerce/contracts';

/** Where the notice leads: the stock settlement screen (issue #3898, part 3). */
export const STOCK_SETTLEMENT_NOTICE_HREF = '/orders/stock-settlement';

const CONSUME_ON_SENT = 'orders.stock.consume_on_sent';

export interface StockSettlementNoticeDeps {
  readonly isPresent: (moduleId: string) => boolean;
  /** Whether the reading administrator sees every customer: the screen refuses anybody else. */
  readonly seesEveryCustomer: () => boolean;
  /** Whether an order in a sent status was placed before the 0.118.0 upgrade. */
  readonly sentBeforeUpgrade: () => Promise<boolean>;
  /** Whether a stock settlement has finished. */
  readonly settled: () => Promise<boolean>;
}

/**
 * Says beside `orders.stock.consume_on_sent`, while it is on, that orders sent before the 0.118.0
 * upgrade may still hold their pieces as reserved, and links to the screen that settles them. Said
 * only while `inventory` is there, to an administrator who sees every customer, while no settlement
 * has finished and such an order exists. The settlements are asked first: once one has finished,
 * the screen every shop opens never reads the orders for it.
 */
export function createStockSettlementNotice(deps: StockSettlementNoticeDeps): SettingNoticeProvider {
  return {
    contributorModuleId: 'orders',
    codes: [CONSUME_ON_SENT],
    async notice(input) {
      if (input.value !== true || !deps.isPresent('inventory') || !deps.seesEveryCustomer()) return null;
      if ((await deps.settled()) || !(await deps.sentBeforeUpgrade())) return null;
      return {
        code: 'settle_sent_before_upgrade',
        message: 'Orders sent before the 0.118.0 upgrade may still hold their pieces as reserved. Settle them.',
        href: STOCK_SETTLEMENT_NOTICE_HREF,
      };
    },
  };
}
