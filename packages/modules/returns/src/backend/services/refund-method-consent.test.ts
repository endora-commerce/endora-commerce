import { describe, expect, it, vi } from 'vitest';
import type { OrderReturnContext, PaymentRefundRoute } from '@endora-commerce/contracts';
import { RefundMethodConsent } from './refund-method-consent.js';

describe('RefundMethodConsent — who sends the money of a refund (#3859)', () => {
  it.each([
    ['a gateway that gives money back', 'same_means', 'gateway', 'gateway'],
    ['a gateway without refunds', 'other_means', 'gateway', 'hand'],
    ['a bank transfer', 'bank_transfer', 'bank_transfer', 'hand'],
    ['a credit limit', 'same_means', 'credit_limit', 'hand'],
  ] as const)('%s', async (_label, route: PaymentRefundRoute, paymentMethodKind, by) => {
    const consent = new RefundMethodConsent({
      isPresent: () => true,
      routes: { findByOrderId: vi.fn(async () => route) },
      methods: {} as never,
    });
    expect(await consent.paidOutBy('order', { paymentMethodKind } as OrderReturnContext)).toBe(by);
  });
});
