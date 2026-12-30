import { describe, expect, it } from 'vitest';
import type { OrderReturnRefund } from '@endora-commerce/contracts';
import { amountDueOf } from './amount-due.js';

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
