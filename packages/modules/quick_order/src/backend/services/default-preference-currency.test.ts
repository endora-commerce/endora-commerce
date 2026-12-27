import { describe, expect, it } from 'vitest';
import { DefaultPreferenceService, type DefaultPreferenceCollaborators } from './default-preference-service.js';

describe('quick-order delivery default currency eligibility', () => {
  it('drops a delivery default whose currency differs from the sales channel default', async () => {
    const defaults = {
      defaultPaymentMethodId: 'payment-1',
      defaultDeliveryMethodId: 'delivery-pln',
      defaultBillingAddressId: 'billing-1',
      defaultShippingAddressId: 'shipping-1',
    };
    const service = new DefaultPreferenceService(
      () => ({ findOne: async () => defaults }) as never,
      { run: async () => undefined } as never,
      {
        customerAccounts: { findById: async () => ({ organizationId: 'org-1' }) },
        paymentMethods: {
          findById: async () => ({ status: 'active', additionalPrice: 0, currency: null }),
          isAvailableInChannel: async () => true,
        },
        deliveryMethods: {
          findById: async () => ({ status: 'active', currency: 'PLN' }),
          isAvailableInChannel: async () => true,
        },
        addresses: { findById: async () => ({ id: 'address-1' }) },
        restriction: { allowedIdsFor: async () => null },
        salesChannels: {
          getById: async () => ({ id: 'channel-1', defaultCurrency: 'EUR' }),
          getSystemDefault: async () => ({ id: 'channel-1', defaultCurrency: 'EUR' }),
        },
      } as unknown as DefaultPreferenceCollaborators,
    );

    const resolved = await service.resolveForCustomer('customer-1', 'channel-1');

    expect(resolved).toMatchObject({
      paymentMethodId: 'payment-1',
      deliveryMethodId: null,
      billingAddressId: 'billing-1',
      shippingAddressId: 'shipping-1',
      source: { delivery: null },
    });
  });
});
