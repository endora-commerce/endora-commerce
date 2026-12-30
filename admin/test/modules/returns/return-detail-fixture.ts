import { waitFor } from '@testing-library/react';
import { expect } from 'vitest';

/**
 * The case detail the `ReturnDetail` tests of `specs/180-off-platform-complaints/`
 * render, with the phase-A fields (`reference`, `authorizedAt`, `authorizedBy`).
 */
export const CASE_180 = {
  id: 'r1',
  rmaNumber: null as string | null,
  reference: '#3F9A21C0',
  kind: 'complaint',
  orderId: '00000000-0000-4000-8000-000000000001',
  statusCode: 'new',
  statusLabel: 'New',
  totalRefundAmount: 0,
  currency: 'PLN',
  submittedAt: '2026-11-01T10:00:00Z',
  salesChannelId: '00000000-0000-4000-8000-000000000001',
  customerAccountId: '00000000-0000-4000-8000-000000000002',
  organizationId: '00000000-0000-4000-8000-000000000003',
  returnDeliveryMethodId: null,
  appliedReturnCost: 0,
  returnCostBearer: 'customer',
  freeReturnEligible: false,
  resolutionType: null,
  rejectionReason: null,
  consumerWithdrawal: false,
  alternativeResolutionConsent: null,
  items: [],
  comments: [] as Array<Record<string, unknown>>,
  correctiveInvoice: null,
  authorizedAt: null as string | null,
  authorizedBy: null as { adminUserId: string | null; name: string | null } | null,
};

interface PreviewedBody {
  resolutionType: 'refund' | 'credit';
  lines: Array<{ approvedRefundAmount: number; deductionReason?: string }>;
  refundPaymentMethodId?: string;
  paymentNotRecorded?: string;
  deliveryRefundAmount?: number;
  surchargeRefundAmount?: number;
}

/**
 * The server's answer to `POST …/settlement/preview` (issue #3859), for a page test that is not about
 * the sum. The order is paid, or `owed` this much on a credit limit, or waiting for its payment; a
 * missing payment method is named only for one that is owed.
 */
export function previewAnswer(body: unknown, order: { owed?: number; unpaid?: boolean } = {}) {
  const b = body as PreviewedBody;
  const cents = (amount: number): number => Math.round(amount * 100);
  const goods = b.lines.reduce((sum, line) => sum + cents(line.approvedRefundAmount), 0);
  const [delivery, surcharge] = [cents(b.deliveryRefundAmount ?? 0), cents(b.surchargeRefundAmount ?? 0)];
  const total = goods + delivery + surcharge;
  const lowersAmountDue = b.paymentNotRecorded === 'amount_due_lowered';
  const debtLowered = Math.min(total, cents(order.owed ?? 0));
  const rest = lowersAmountDue ? 0 : total - debtLowered;
  const paidOut = b.resolutionType === 'refund' ? rest : 0;
  return {
    currency: 'PLN',
    resolutionType: b.resolutionType,
    total: total / 100,
    goods: goods / 100,
    delivery: delivery / 100,
    surcharge: surcharge / 100,
    withheld: 0,
    debtLowered: debtLowered / 100,
    amountDueLowered: lowersAmountDue ? total / 100 : 0,
    credited: b.resolutionType === 'credit' ? rest / 100 : 0,
    paidOut: paidOut / 100,
    paidOutBy: paidOut > 0 ? 'hand' : null,
    missing: [
      ...(order.unpaid && !b.paymentNotRecorded ? [{ code: 'payment_not_recorded' }] : []),
      ...(order.owed !== undefined && paidOut > 0 && !b.refundPaymentMethodId ? [{ code: 'payment_method' }] : []),
    ],
  };
}

/** Whether a mocked `post` was asked for the sum, which a test of the settlement itself does not count. */
export const asksForSum = (path: unknown): boolean => String(path).endsWith('/settlement/preview');

/** Waits until the sum of the form as it is now is on the page: nothing is settled before that. */
export const summed = (): Promise<void> =>
  waitFor(() => expect(document.querySelector('section[aria-busy="true"]')).toBeNull());
