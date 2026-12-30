import { describe, expect, it } from 'vitest';
import { refundIsRecorded, refundMarkOf, type RefundMarkInput } from './refund-mark.js';

/** Issue #2904 — the figures an operator reads before marking an order refunded. */
const base: RefundMarkInput = {
  order: { currency: 'PLN', total: '100.00', status: 'shipment_sent', paymentStatus: 'paid', paymentKind: 'bank_transfer' },
  lines: [
    { id: 'parcel', quantity: 1 },
    { id: 'other', quantity: 2 },
  ],
  payments: [],
  refunds: [],
  returned: [],
};
const mark = (over: Partial<Omit<RefundMarkInput, 'order'>> & { order?: Partial<RefundMarkInput['order']> }) =>
  refundMarkOf({ ...base, ...over, order: { ...base.order, ...over.order } });

describe('refundMarkOf (issue #2904)', () => {
  it("says what the mark adds and what was kept, on the issue's order", () => {
    expect(
      mark({
        refunds: [{ resolutionType: 'refund', amount: '50.00', settlementState: 'issued', damages: '10.00' }],
        returned: [{ orderItemId: 'parcel', quantity: 1, discount: '0.00', retained: '0.00', deliveryRefused: true }],
      }),
    ).toEqual({
      currency: 'PLN',
      received: '100.00',
      refunded: '50.00',
      keptDamages: '10.00',
      keptFees: '0.00',
      markAdds: '50.00',
      goodsKept: true,
      withdrawable: false,
    });
  });

  it.each(['bank_transfer', 'gateway'])('counts a return that lowered the amount to pay as less received, on an order of %s (#3757)', (paymentKind) => {
    const refunds = [{ resolutionType: 'refund', amount: '30.00', settlementState: 'issued', amountDueLowered: '30.00' }] as const;
    expect(mark({ order: { paymentKind }, refunds })).toMatchObject({ received: '70.00', refunded: '0.00', markAdds: '70.00' });
    // A captured payment is what was captured, so what was paid above the amount due shows.
    const payments = [{ status: 'paid', amount: '100.00', refundedAmount: '0.00' }] as const;
    expect(mark({ order: { paymentKind }, refunds, payments })).toMatchObject({ received: '100.00', refunded: '0.00', markAdds: '100.00' });
  });

  it('counts what a return took off a debt on a credit limit as less received (#3764)', () => {
    const refunds = [{ resolutionType: 'refund', amount: '30.00', settlementState: 'issued', creditDebtLowered: '20.00' }] as const;
    expect(mark({ order: { paymentKind: 'credit_limit' }, refunds })).toMatchObject({ received: '80.00', refunded: '10.00', markAdds: '70.00' });
  });

  it('counts what an operator gave back of a payment above the lowered amount (#3765)', () => {
    const refunds = [{ resolutionType: 'refund', amount: '30.00', settlementState: 'issued', amountDueLowered: '30.00' }] as const;
    const payments = [{ status: 'paid', amount: '100.00', refundedAmount: '0.00' }] as const;
    expect(mark({ refunds, payments, overpaymentReturned: 30 })).toMatchObject({ received: '100.00', refunded: '30.00', markAdds: '70.00' });
  });

  it('counts a refund that a person sends once it is confirmed, and once when the provider reports it too (#3819)', () => {
    const payment = (refundedAmount: string, reportedOfPaidByHand?: string) =>
      [{ status: 'paid' as const, amount: '100.00', refundedAmount, ...(reportedOfPaidByHand ? { reportedOfPaidByHand } : {}) }];
    const refund = (payout: 'due' | 'paid_out') => [{ resolutionType: 'refund' as const, amount: '30.00', settlementState: 'pending_manual' as const, payout }];
    const order = { paymentKind: 'gateway' };
    expect(mark({ order, payments: payment('0.00'), refunds: refund('due') })).toMatchObject({ refunded: '0.00', markAdds: '100.00' });
    expect(mark({ order, payments: payment('0.00'), refunds: refund('paid_out') })).toMatchObject({ refunded: '30.00', markAdds: '70.00' });
    expect(mark({ order, payments: payment('40.00', '30.00'), refunds: refund('paid_out') }).refunded).toBe('40.00');
    // The confirmation was taken back: the provider's report still says that the money went.
    expect(mark({ order, payments: payment('30.00', '30.00'), refunds: refund('due') }).refunded).toBe('30.00');
    // A bank transfer is recorded as issued by the settlement, and sent later.
    const transfer = (payout: 'due' | 'paid_out') => [{ ...refund(payout)[0]!, settlementState: 'issued' as const }];
    expect(mark({ refunds: transfer('due') }).refunded).toBe('0.00');
    expect(mark({ refunds: transfer('paid_out') }).refunded).toBe('30.00');
  });

  it('adds fees over the returned lines', () => {
    const row = { orderItemId: 'other', quantity: 1, discount: '0.00' };
    expect(mark({ returned: [{ ...row, retained: '5.10' }, { ...row, retained: '0.20', deliveryRefused: true }, row] }).keptFees).toBe('5.30');
  });

  it('counts a gateway refund once: on its payment, not on its return as well', () => {
    const refunds = [{ resolutionType: 'refund', amount: '30.00', settlementState: 'issued' }] as const;
    const payments = [{ status: 'partially_refunded', amount: '100.00', refundedAmount: '30.00' }] as const;
    expect(mark({ order: { paymentKind: 'gateway' }, refunds, payments })).toMatchObject({ refunded: '30.00', markAdds: '70.00' });
  });

  it('counts no transfer still waiting for a person, and no failed one, nor what a failed one withheld', () => {
    expect(
      mark({
        refunds: [
          { resolutionType: 'refund', amount: '30.00', settlementState: 'pending_manual', damages: '1.00' },
          { resolutionType: 'refund', amount: '20.00', settlementState: 'failed', damages: '2.00' },
        ],
      }),
    ).toMatchObject({ refunded: '0.00', markAdds: '100.00', keptDamages: '1.00' });
  });

  it('counts what was captured over what the order came to, and nothing for an attempt that failed', () => {
    const payments = [
      { status: 'paid', amount: '99.99', refundedAmount: '0' },
      { status: 'failed', amount: '100.00', refundedAmount: '0' },
    ] as const;
    expect(mark({ payments }).received).toBe('99.99');
    expect(mark({ order: { paymentStatus: 'awaiting_payment' } }).received).toBe('0.00');
  });

  it('never adds less than nothing', () => {
    expect(mark({ refunds: [{ resolutionType: 'credit', amount: '120.00', settlementState: 'issued' }] }).markAdds).toBe('0.00');
  });

  it.each([
    ['processing', [], false],
    ['shipment_sent', [], true],
    ['completed', [], true],
    ['completed', [['parcel', 1], ['other', 1], ['other', 1]], false],
    ['on_hold', [['parcel', 1]], true],
  ] as const)('%s, returned %j: goods kept %s', (status, returned, kept) => {
    const rows = returned.map(([orderItemId, quantity]) => ({ orderItemId, quantity, discount: '0.00' }));
    expect(mark({ order: { status }, returned: rows }).goodsKept).toBe(kept);
  });

  it('can be withdrawn only from a refunded order no payment record explains', () => {
    const order = { paymentStatus: 'refunded' };
    const refunded = [{ status: 'refunded', amount: '100.00', refundedAmount: '100.00' }] as const;
    const partly = [{ status: 'partially_refunded', amount: '100.00', refundedAmount: '30.00' }] as const;
    expect(mark({ order }).withdrawable).toBe(true);
    expect(mark({ order, payments: partly }).withdrawable).toBe(true);
    expect(mark({ order, payments: refunded }).withdrawable).toBe(false);
    expect(mark({}).withdrawable).toBe(false);
    expect(refundIsRecorded(refunded)).toBe(true);
  });
});
