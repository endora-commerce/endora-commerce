import { describe, expect, it } from 'vitest';
import { refundAccountViewSchema, refundAccountsKeptSchema } from './returns.js';

/**
 * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
 * until 30 days after payout) — what the case page and the dialog that deletes a customer read of it.
 */
describe('the refund account number of an erased account', () => {
  const view = { accountNumberMasked: 'PL •••• 2874', accountNumberRejected: false, consent: null };

  it('says until when the case keeps it, or that the payout is still to come', () => {
    expect(refundAccountViewSchema.parse({ ...view, keptAfterErasure: { until: '2026-12-31T10:00:00.000Z' } }).keptAfterErasure).toEqual({
      until: '2026-12-31T10:00:00.000Z',
    });
    expect(refundAccountViewSchema.parse({ ...view, keptAfterErasure: { until: null } }).keptAfterErasure).toEqual({ until: null });
    expect(refundAccountViewSchema.parse(view).keptAfterErasure).toBeUndefined();
    expect(refundAccountViewSchema.safeParse({ ...view, keptAfterErasure: { until: 'soon' } }).success).toBe(false);
  });

  it('counts the cases whose number an erasure of the account would keep now', () => {
    expect(refundAccountsKeptSchema.parse({ count: 2 })).toEqual({ count: 2 });
    expect(refundAccountsKeptSchema.safeParse({ count: -1 }).success).toBe(false);
  });
});
