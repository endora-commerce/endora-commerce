import {
  definedOrderWithoutWarehouses,
  ERROR_CODES,
  fulfilmentStrategySchema,
  type SettingWriteValidator,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { z } from 'zod';
import { INVENTORY_SETTING_CODES } from '../../manifest.js';

const { FULFILMENT_STRATEGY, FULFILMENT_STRATEGY_WAREHOUSE_ORDER } = INVENTORY_SETTING_CODES;

/**
 * Issue #3920 — the strategy `defined_order` and its list of warehouses are two settings, so each is judged
 * with the value the other has where the write lands: platform-wide, or on each channel it names. What is
 * no list of warehouses counts as an empty one, as it does for an order.
 */
export function createDefinedOrderValidator(settings: Pick<SettingsReadPort, 'get'>): SettingWriteValidator {
  const orderOf = (value: unknown): string[] => z.array(z.string()).catch([]).parse(value);
  return {
    contributorModuleId: 'inventory',
    codes: [FULFILMENT_STRATEGY, FULFILMENT_STRATEGY_WAREHOUSE_ORDER],
    validate: async ({ code, proposedValue, targetedChannelIds }): Promise<void> => {
      const writesStrategy = code === FULFILMENT_STRATEGY;
      if (writesStrategy ? proposedValue !== 'defined_order' : orderOf(proposedValue).length > 0) return;
      for (const channelId of targetedChannelIds.length > 0 ? targetedChannelIds : [null]) {
        const strategy = writesStrategy
          ? proposedValue
          : await settings.get(FULFILMENT_STRATEGY, channelId, fulfilmentStrategySchema.nullable().catch(null));
        const order = writesStrategy ? orderOf(await settings.get(FULFILMENT_STRATEGY_WAREHOUSE_ORDER, channelId, z.unknown())) : [];
        if (definedOrderWithoutWarehouses(strategy as string | null, order)) {
          throw new HttpError(
            422,
            ERROR_CODES.FULFILMENT_WAREHOUSE_ORDER_REQUIRED,
            'The strategy defined_order needs at least one warehouse in its list.',
          );
        }
      }
    },
  };
}
