import { describe, expect, it } from 'vitest';
import { paidByHandTooOf, refundedBesideTheMark } from './paid-by-hand-too.js';

const payment = (status: string, refundedAmount = '0.00', receivedAfter: string | null = 'paid_by_hand', id = 'p1') =>
  ({ id, status, amount: '300.00', refundedAmount, ...(receivedAfter ? { receivedAfter } : {}) }) as never;
const refund = (amount: string, more: object = {}) => ({ resolutionType: 'refund', amount, settlementState: 'issued', ...more }) as never;
const said = (payments: never[], more: { paymentStatus?: string; refunds?: never[]; returns?: { id: string; paymentId: string; returnedOn: string }[] } = {}) =>
  paidByHandTooOf({ paymentStatus: more.paymentStatus ?? 'paid', payments, refunds: more.refunds ?? [], returns: more.returns ?? [] });

/** Issue #3952 — marked as paid by hand, then paid through the gateway. */
describe('paidByHandTooOf', () => {
  it('says nothing of an order whose payments no mark preceded', () => {
    expect(said([payment('paid', '0.00', null)])).toBeNull();
    expect(said([payment('paid', '0.00', 'cancellation')])).toBeNull();
    expect(said([])).toBeNull();
  });

  it('names the money of the gateway alone, also while a part of it went back', () => {
    expect(said([payment('paid')])).toEqual({ paid: 300, state: 'open' });
    expect(said([payment('partially_refunded', '100.00')])).toEqual({ paid: 300, state: 'open' });
  });

  it('is settled by a record of that payment, and by no other', () => {
    const row = { id: 'r1', returnedOn: '2027-01-01' };
    expect(said([payment('paid')], { returns: [{ ...row, paymentId: 'p1' }] })).toEqual({ paid: 300, state: 'returned', returns: [row] });
    expect(said([payment('paid')], { returns: [{ ...row, paymentId: 'p0' }] })).toEqual({ paid: 300, state: 'open' });
  });

  it('says why the order is refunded, and nothing once it is paid again', () => {
    expect(said([payment('refunded', '300.00')], { paymentStatus: 'refunded' })).toEqual({ paid: 300, state: 'refunded' });
    expect(said([payment('refunded', '300.00')])).toBeNull();
  });
});

describe('refundedBesideTheMark', () => {
  it('holds only when every payment refunded in full arrived on a marked order', () => {
    expect(refundedBesideTheMark([payment('refunded', '300.00')], [])).toBe(true);
    expect(refundedBesideTheMark([payment('refunded', '300.00'), payment('refunded', '300.00', null, 'p2')], [])).toBe(false);
    expect(refundedBesideTheMark([payment('partially_refunded', '100.00')], [])).toBe(false);
    expect(refundedBesideTheMark([], [])).toBe(false);
  });

  it('leaves a refund that a return case made alone', () => {
    expect(refundedBesideTheMark([payment('refunded', '300.00')], [refund('300.00')])).toBe(false);
    expect(refundedBesideTheMark([payment('refunded', '300.00')], [refund('100.00')])).toBe(true);
    expect(refundedBesideTheMark([payment('refunded', '300.00')], [refund('300.00', { settlementState: 'failed' })])).toBe(true);
    expect(refundedBesideTheMark([payment('refunded', '300.00')], [refund('300.00', { payout: 'paid_out' })])).toBe(true);
  });
});
