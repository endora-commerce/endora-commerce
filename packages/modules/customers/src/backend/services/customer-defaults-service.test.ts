import { describe, expect, it, vi } from 'vitest';
import type { DefaultPreferencePort } from '@endora-commerce/contracts';
import { CustomerDefaultsService } from './customer-defaults-service.js';

/**
 * Issue #2536 — `defaultPreferencePort.upsert` takes the actor and the input
 * and nothing else: the write is a Command, and the Command Bus names the actor
 * and the request details of its audit entry from the request.
 */
const ACCOUNT = '00000000-0000-4000-8000-000000002536';
const ORGANIZATION = '00000000-0000-4000-8000-0000000025a0';
const PAYMENT = '00000000-0000-4000-8000-0000000025b1';

function harness() {
  const upsert = vi.fn<DefaultPreferencePort['upsert']>(async () => ({}) as never);
  const service = new CustomerDefaultsService(
    {
      upsert,
      resolveForCustomer: async () => ({ paymentMethodId: PAYMENT, deliveryMethodId: null }) as never,
    },
    { findDefault: async () => null },
  );
  return { service, upsert };
}

describe('the customer’s own checkout defaults (#2536)', () => {
  it('writes the customer-scoped default as the customer, passing the port no audit context', async () => {
    const { service, upsert } = harness();

    const updated = await service.setForCustomer(ACCOUNT, ORGANIZATION, { paymentMethodId: PAYMENT });

    expect(upsert.mock.calls).toEqual([
      [
        { kind: 'customer', customerAccountId: ACCOUNT },
        { scope: 'customer', scopeId: ACCOUNT, defaultPaymentMethodId: PAYMENT },
      ],
    ]);
    expect(updated.paymentMethodId).toBe(PAYMENT);
  });

  it('writes nothing when the request names no default', async () => {
    const { service, upsert } = harness();

    await service.setForCustomer(ACCOUNT, ORGANIZATION, {});

    expect(upsert).not.toHaveBeenCalled();
  });
});
