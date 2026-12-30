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

  it('claims at most what the returns lowered, whatever else was paid twice', () => {
    expect(of([lowered('100.00')], [paid('300.00'), paid('300.00')])?.overpaid).toEqual({ paid: 600, owed: 100 });
  });
});
