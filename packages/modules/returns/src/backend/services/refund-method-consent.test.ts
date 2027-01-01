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

describe('RefundMethodConsent — a credit limit as the refund method of a consumer withdrawal (#905)', () => {
  const LIMIT = { id: 'limit', kind: 'credit_limit' };
  const TRANSFER = { id: 'transfer', kind: 'bank_transfer' };
  const consent = new RefundMethodConsent({
    isPresent: () => true,
    routes: { findByOrderId: vi.fn(async () => 'bank_transfer' as const) },
    methods: {
      findById: vi.fn(async (id: string) => [LIMIT, TRANSFER].find((m) => m.id === id) ?? null),
      listAll: vi.fn(async () => [LIMIT, TRANSFER]),
    } as never,
  });
  const withdrawal = { consumerWithdrawal: true, refundMethodConsentAt: new Date(), orderId: 'order' } as never;
  const order = (paymentMethodKind: string, paymentMethodId = 'own') => ({ paymentMethodId, paymentMethodKind }) as OrderReturnContext;

  it('refuses it when the order was not paid by a credit limit, also with the consent, and also when nothing pays out', async () => {
    for (const paysOut of [true, false]) {
      await expect(consent.assertAllowed(withdrawal, order('bank_transfer'), 'limit', paysOut)).rejects.toMatchObject({
        statusCode: 422,
        code: 'RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE',
      });
    }
  });

  it('takes it when the order was paid by a credit limit', async () => {
    await expect(consent.assertAllowed(withdrawal, order('credit_limit'), 'limit', true)).resolves.toBeUndefined();
  });

  it('takes it on a case that is no consumer withdrawal', async () => {
    const commercial = { consumerWithdrawal: false, refundMethodConsentAt: null, orderId: 'order' } as never;
    await expect(consent.assertAllowed(commercial, order('bank_transfer'), 'limit', true)).resolves.toBeUndefined();
  });

  it('leaves the other methods to the consent', async () => {
    await expect(consent.assertAllowed(withdrawal, order('bank_transfer'), 'transfer', true)).resolves.toBeUndefined();
  });
});
