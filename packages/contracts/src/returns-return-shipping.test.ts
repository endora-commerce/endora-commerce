import { describe, expect, it } from 'vitest';
import {
  RETURN_SHIPPING_COST_SETTINGS,
  guestCaseViewSchema,
  returnCaseDetailSchema,
  returnShippingCostSettingSchema,
  returnShippingSchema,
  withdrawalAvailabilitySchema,
} from './returns.js';

/**
 * Issues #3777 and #3896 — where the goods go back to and who pays for sending them: both optional
 * on every response that carries them, so an older producer still parses and a case with nothing
 * to say leaves the keys out.
 */
describe('how the goods travel back', () => {
  const address = { name: 'Returns desk', street: 'Magazynowa 1', postalCode: '00-001', city: 'Warszawa', countryCode: 'PL' };

  it('takes the address, the cost bearer, both or neither', () => {
    expect(returnShippingSchema.parse({})).toEqual({});
    expect(returnShippingSchema.parse({ address })).toEqual({ address });
    expect(returnShippingSchema.parse({ costBearer: 'shop' })).toEqual({ costBearer: 'shop' });
    expect(returnShippingSchema.parse({ address, costBearer: 'customer' })).toEqual({ address, costBearer: 'customer' });
    expect(returnShippingSchema.safeParse({ costBearer: 'unstated' }).success).toBe(false);
    expect(returnShippingSchema.safeParse({ address: { ...address, countryCode: 'pl' } }).success).toBe(false);
  });

  it('is optional on the case, on the guest view and on the withdrawal availability', () => {
    expect(returnCaseDetailSchema.shape.returnShipping.isOptional()).toBe(true);
    expect(guestCaseViewSchema.shape.returnShipping.isOptional()).toBe(true);
    expect(withdrawalAvailabilitySchema.shape.returnCostBearer.isOptional()).toBe(true);
    expect(withdrawalAvailabilitySchema.shape.returnCostBearer.safeParse('shop').success).toBe(true);
    expect(withdrawalAvailabilitySchema.shape.returnCostBearer.safeParse('unstated').success).toBe(false);
  });

  it('names the three values of the setting, nothing stated first', () => {
    expect(RETURN_SHIPPING_COST_SETTINGS).toEqual(['unstated', 'customer', 'shop']);
    expect(returnShippingCostSettingSchema.safeParse('unstated').success).toBe(true);
    expect(returnShippingCostSettingSchema.safeParse('nobody').success).toBe(false);
  });
});
