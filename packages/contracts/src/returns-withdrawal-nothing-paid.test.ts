import { describe, expect, it } from 'vitest';
import { withdrawalAvailabilitySchema } from './returns.js';

/**
 * Issue #905 — the withdrawal form says that money comes back only when the shop received some: the
 * availability says when no payment is recorded for the order, so nothing is owed yet.
 */
describe('the withdrawal availability of an order nothing was paid for', () => {
  const availability = {
    available: true,
    periodStartsAt: null,
    periodEndsAt: null,
    shopPeriodEndsAt: null,
    availableUntil: null,
    timeZone: 'Europe/Warsaw',
    prefill: { consumerName: 'Ewa Nowak', confirmationEmail: 'ewa@example.com', orderNumber: 'ORD-1' },
    refundDetails: 'account',
    lines: [],
  };

  it('says that nothing was paid, and stays without the field otherwise', () => {
    expect(withdrawalAvailabilitySchema.parse({ ...availability, nothingPaid: true }).nothingPaid).toBe(true);
    expect(withdrawalAvailabilitySchema.parse({ ...availability, nothingPaid: false }).nothingPaid).toBe(false);
    expect(withdrawalAvailabilitySchema.parse(availability)).not.toHaveProperty('nothingPaid');
    expect(withdrawalAvailabilitySchema.safeParse({ ...availability, nothingPaid: 'yes' }).success).toBe(false);
  });
});
