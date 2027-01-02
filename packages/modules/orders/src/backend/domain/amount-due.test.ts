import { describe, expect, it } from 'vitest';
import type { OrderReturnRefund } from '@endora-commerce/contracts';
import { amountDueOf, secondPaymentOf } from './amount-due.js';

const lowered = (amount: string) =>
  ({ resolutionType: 'refund', amount, settlementState: 'issued', amountDueLowered: amount }) as OrderReturnRefund;
const paidOut = (amount: string, settlementState = 'issued') => ({ resolutionType: 'refund', amount, settlementState }) as OrderReturnRefund;
const paid = (amount: string, refundedAmount = '0.00', status = 'paid') => ({ amount, refundedAmount, status }) as never;
const of = (refunds: OrderReturnRefund[], payments: never[] = []) => amountDueOf({ total: '300.00', payments, refunds });

/** Issue #3757 — what is left to pay after returns that paid nothing out, and what was paid above it. */
describe('amountDueOf', () => {
  it('says nothing for an order no return lowered', () => {
    expect(of([])).toBeNull();
    expect(of([paidOut('100.00')], [paid('300.00')])).toBeNull();
  });

  it('adds up the returns, and never falls below nothing', () => {
    expect(of([lowered('100.10'), lowered('0.20')])).toEqual({ lowered: 100.3, due: 199.7 });
    expect(of([lowered('300.00')])).toEqual({ lowered: 300, due: 0 });
    expect(of([lowered('300.01')])).toEqual({ lowered: 300.01, due: 0 });
  });

  it('counts a captured payment only, and only what is above the amount left to pay', () => {
    expect(of([lowered('100.00')], [paid('300.00', '0.00', 'failed')])).toEqual({ lowered: 100, due: 200 });
    expect(of([lowered('100.00')], [paid('200.00')])).toEqual({ lowered: 100, due: 200 });
    expect(of([lowered('100.00')], [paid('250.00')])?.overpaid).toEqual({ paid: 250, owed: 50 });
    expect(of([lowered('100.00')], [paid('300.00')])?.overpaid).toEqual({ paid: 300, owed: 100 });
  });

  it('leaves out what was given back since', () => {
    expect(of([lowered('100.00')], [paid('300.00', '40.00', 'partially_refunded')])?.overpaid).toEqual({ paid: 300, owed: 60 });
    expect(of([lowered('100.00')], [paid('300.00', '100.00', 'partially_refunded')])?.overpaid).toBeUndefined();
  });

  it('does not take the refund of a later return for the money given back', () => {
    const payments = [paid('300.00', '50.00', 'partially_refunded')];
    expect(of([lowered('100.00'), paidOut('50.00')], payments)?.overpaid).toEqual({ paid: 300, owed: 100 });
    expect(of([lowered('100.00'), paidOut('50.00', 'failed')], payments)?.overpaid).toEqual({ paid: 300, owed: 50 });
  });

  it('counts all that a payment gave back when a person sends the money of a later return (#3765)', () => {
    const byHand = { ...paidOut('50.00'), payout: 'paid_out' as const };
    expect(of([lowered('100.00'), byHand], [paid('300.00', '100.00', 'partially_refunded')])?.overpaid).toBeUndefined();
    expect(of([lowered('100.00'), byHand], [paid('300.00', '60.00', 'partially_refunded')])?.overpaid).toEqual({ paid: 300, owed: 40 });
    // The provider reported it too: 50.00 of the 100.00 is that refund (#3819).
    const reported = { ...(paid('300.00', '100.00', 'partially_refunded') as object), reportedOfPaidByHand: '50.00' } as never;
    expect(of([lowered('100.00'), byHand], [reported])?.overpaid).toEqual({ paid: 300, owed: 50 });
    const waiting = { ...paidOut('50.00', 'pending_manual'), payout: 'due' as const };
    expect(of([lowered('100.00'), waiting], [paid('300.00')])?.overpaid).toEqual({ paid: 300, owed: 100 });
  });

  it('takes off what an operator recorded as given back, once (#3765)', () => {
    const returned = (payments: never[], ...amounts: number[]) =>
      amountDueOf({
        total: '300.00',
        payments,
        refunds: [lowered('100.00')],
        returns: amounts.map((amount, i) => ({ id: `r${i}`, amount, returnedOn: '2026-12-29' })),
      });
    expect(returned([paid('300.00')], 40)).toMatchObject({ overpaid: { owed: 60 }, overpaymentReturned: 40 });
    const all = returned([paid('300.00')], 40, 60);
    expect(all).toMatchObject({ overpaymentReturned: 100, overpaymentReturns: [{ amount: 40 }, { amount: 60 }] });
    expect(all?.overpaid).toBeUndefined();
    // The gateway reports the same money later: its refund counts, and the record only for the rest.
    expect(returned([paid('300.00', '30.00', 'partially_refunded')], 100)).toMatchObject({ overpaymentReturned: 70 });
    const covered = returned([paid('300.00', '100.00', 'partially_refunded')], 100);
    expect([covered?.overpaid, covered?.overpaymentReturned]).toEqual([undefined, undefined]);
    expect(covered?.overpaymentReturns).toHaveLength(1);
  });

  it('claims at most what the returns lowered, whatever else was paid twice', () => {
    expect(of([lowered('100.00')], [paid('300.00'), paid('300.00')])?.overpaid).toEqual({ paid: 600, owed: 100 });
  });
});

/** Issue #3807 — the rest of what two payments brought, which no return explains. */
describe('secondPaymentOf', () => {
  const second = (payments: never[], input: { refunds?: OrderReturnRefund[]; returns?: number[]; paymentStatus?: string } = {}) =>
    secondPaymentOf({
      total: '300.00',
      paymentStatus: input.paymentStatus ?? 'paid',
      payments,
      refunds: input.refunds ?? [],
      returns: (input.returns ?? []).map((amount, i) => ({ id: `r${i}`, amount, returnedOn: '2026-12-29' })),
    });
  const twice = [paid('300.00'), paid('300.00')];

  it('says nothing of an order one payment paid, whatever a return lowered', () => {
    expect(second([])).toBeNull();
    expect(second([paid('300.00'), paid('300.00', '0.00', 'failed')])).toBeNull();
    expect(second([paid('300.00')], { refunds: [lowered('100.00')] })).toBeNull();
    expect(second([paid('100.00'), paid('200.00')])).toBeNull();
  });

  it('names what came in, what was to pay, and what is owed', () => {
    expect(second(twice)).toEqual({ paid: 600, due: 300, owed: 300 });
    expect(second([paid('300.00'), paid('200.10')])).toEqual({ paid: 500.1, due: 300, owed: 200.1 });
  });

  it('goes away once a payment gave the money back, not for the refund of a return', () => {
    expect(second([paid('300.00'), paid('300.00', '300.00', 'refunded')])).toBeNull();
    expect(second([paid('300.00'), paid('300.00', '100.00', 'partially_refunded')])?.owed).toBe(200);
    expect(second([paid('300.00', '50.00', 'partially_refunded'), paid('300.00')], { refunds: [paidOut('50.00')] })?.owed).toBe(300);
  });

  it('tells the refund of a return from the return of a double payment', () => {
    const wholeReturn = { refunds: [paidOut('300.00')] };
    // The goods went back and their money with them: the second payment is still owed.
    expect(second([paid('300.00', '300.00', 'refunded'), paid('300.00')], wholeReturn)?.owed).toBe(300);
    // Both went back.
    expect(second([paid('300.00', '300.00', 'refunded'), paid('300.00', '300.00', 'refunded')], wholeReturn)).toBeNull();
    // A return of 50.00 and the double payment, given back through one payment: nothing is owed.
    expect(second([paid('300.00', '300.00', 'refunded'), paid('300.00', '50.00', 'partially_refunded')], { refunds: [paidOut('50.00')] })).toBeNull();
    // One payment and a return: never a double payment.
    expect(second([paid('300.00', '50.00', 'partially_refunded')], { refunds: [paidOut('50.00')] })).toBeNull();
  });

  it('goes away once the return is recorded by hand, and counts the money once', () => {
    expect(second(twice, { returns: [120] })).toMatchObject({ owed: 180, returnedOutside: 120 });
    const all = second(twice, { returns: [120, 180] });
    expect(all).toMatchObject({ returnedOutside: 300, returns: [{ amount: 120 }, { amount: 180 }] });
    expect(all?.owed).toBeUndefined();
    const reported = second([paid('300.00'), paid('300.00', '300.00', 'refunded')], { returns: [300] });
    expect([reported?.owed, reported?.returnedOutside]).toEqual([undefined, undefined]);
    expect(reported?.returns).toHaveLength(1);
  });

  it('leaves to the return what the return lowered, and a record covers that first', () => {
    const refunds = [lowered('100.00')];
    const both = (returns: number[]) => [
      amountDueOf({ total: '300.00', payments: twice, refunds, returns: returns.map((amount, i) => ({ id: `r${i}`, amount, returnedOn: '2026-12-29' })) })?.overpaid?.owed,
      second(twice, { refunds, returns })?.owed,
    ];
    expect(second(twice, { refunds })).toEqual({ paid: 600, due: 200, owed: 300 });
    expect(both([])).toEqual([100, 300]);
    expect(both([150])).toEqual([undefined, 250]);
    expect(both([400])).toEqual([undefined, undefined]);
  });

  it('owes the whole of what arrived after the cancellation, and counts it once beside a return', () => {
    const late = { ...(paid('300.00') as object), receivedAfter: 'cancellation' } as never;
    expect(second([late], { paymentStatus: 'paid' })).toEqual({ paid: 300, due: 0, owed: 300, receivedAfter: 'cancellation' });
    // The one paid before the cancellation is not this sentence's.
    expect(second([paid('300.00'), late], { paymentStatus: 'paid' })?.owed).toBe(300);
  });

  it('owes nothing on an order marked as refunded, but what arrived after the refund', () => {
    expect(second(twice, { paymentStatus: 'refunded' })).toBeNull();
    const late = (refundedAmount = '0.00', status = 'paid') => ({ ...(paid('300.00', refundedAmount, status) as object), receivedAfter: 'refund' }) as never;
    const first = paid('300.00', '300.00', 'refunded');
    expect(second([first, late()], { paymentStatus: 'refunded' })).toEqual({ paid: 300, due: 0, owed: 300, receivedAfter: 'refund' });
    // Marked as refunded by hand, with no other payment.
    expect(second([late()], { paymentStatus: 'refunded' })?.owed).toBe(300);
    expect(second([first, late('100.00', 'partially_refunded')], { paymentStatus: 'refunded' })?.owed).toBe(200);
    expect(second([first, late('300.00', 'refunded')], { paymentStatus: 'refunded' })).toBeNull();
    // Given back by hand: only what was recorded since counts.
    const byHand = (returnedSince: string) =>
      secondPaymentOf({ total: '300.00', paymentStatus: 'refunded', payments: [first, late()], refunds: [], returns: [{ id: 'r', amount: 300, returnedOn: '2026-12-29' }], returnedSince });
    expect(byHand('0.00')?.owed).toBe(300);
    expect(byHand('300.00')).toMatchObject({ returnedOutside: 300 });
    expect(byHand('300.00')?.owed).toBeUndefined();
  });
});
