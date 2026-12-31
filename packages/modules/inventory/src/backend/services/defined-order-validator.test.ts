import { describe, expect, it } from 'vitest';
import type { SettingWriteValidationInput } from '@endora-commerce/contracts';
import { createDefinedOrderValidator } from './defined-order-validator.js';

const STRATEGY = 'inventory.fulfilment_strategy';
const ORDER = 'inventory.fulfilment_strategy_warehouse_order';

/** Issue #3920 — `stored` holds what is in force platform-wide (`all`) and on the channel `ch`. */
function save(code: string, proposedValue: unknown, scope: 'all' | 'ch', stored: Record<string, unknown>) {
  const validator = createDefinedOrderValidator({
    get: async (read, channelId, schema) => schema.parse(stored[`${read}@${channelId ?? 'all'}`]),
  });
  return validator.validate({
    code,
    ownerModuleId: 'inventory',
    proposedValue,
    projection: [],
    targetedChannelIds: scope === 'all' ? [] : ['ch'],
  } satisfies SettingWriteValidationInput);
}
const refused = { statusCode: 422, code: 'FULFILMENT_WAREHOUSE_ORDER_REQUIRED' };

describe('defined_order and its list of warehouses in the settings (#3920)', () => {
  it.each(['all', 'ch'] as const)('refuses the strategy without a list, and an empty list with the strategy: %s', async (scope) => {
    await expect(save(STRATEGY, 'defined_order', scope, { [`${ORDER}@${scope}`]: [] })).rejects.toMatchObject(refused);
    await expect(save(STRATEGY, 'defined_order', scope, { [`${ORDER}@${scope}`]: { not: 'a list' } })).rejects.toMatchObject(refused);
    await expect(save(ORDER, [], scope, { [`${STRATEGY}@${scope}`]: 'defined_order' })).rejects.toMatchObject(refused);
  });

  it('takes the strategy with a list, another strategy, and an empty list with another strategy', async () => {
    await save(STRATEGY, 'defined_order', 'ch', { [`${ORDER}@ch`]: ['w-1'], [`${ORDER}@all`]: [] });
    await save(STRATEGY, 'any', 'all', {});
    await save(ORDER, [], 'all', { [`${STRATEGY}@all`]: 'any' });
    await save(ORDER, ['w-1'], 'all', {});
    await save(ORDER, [], 'all', { [`${STRATEGY}@all`]: 'unknown' });
  });
});
