import { describe, expect, it, vi } from 'vitest';
import type { PaymentRefundRoute } from '@endora-commerce/contracts';
import { refundDetailsAsked } from './refund-details-asked.js';

// Issue #905 — an account number and a consent are asked for only where the refund needs them, and
// nothing about the refund takes the form away.
describe('refundDetailsAsked', () => {
  const asked = (findByOrderId: () => Promise<PaymentRefundRoute>, present = true) => {
    const log = { warn: vi.fn() };
    return { log, ask: refundDetailsAsked({ isPresent: () => present, routes: { findByOrderId }, log }) };
  };

  it.each([
    ['same_means', 'none'],
    ['bank_transfer', 'account'],
    ['other_means', 'account_and_consent'],
    ['a_route_of_a_later_release', 'account_and_consent'],
  ])('asks for the route %s: %s', async (route, expected) => {
    expect(await asked(async () => route as PaymentRefundRoute).ask('o1')).toBe(expected);
  });

  it('asks for both while payments is off, and does not call it', async () => {
    const read = vi.fn(async (): Promise<PaymentRefundRoute> => 'same_means');
    expect(await asked(read, false).ask('o1')).toBe('account_and_consent');
    expect(read).not.toHaveBeenCalled();
  });

  it('asks for both when the read fails, and logs it', async () => {
    const { ask, log } = asked(async () => {
      throw new Error('down');
    });
    expect(await ask('o1')).toBe('account_and_consent');
    expect(log.warn).toHaveBeenCalledOnce();
  });
});
