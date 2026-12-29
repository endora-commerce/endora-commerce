import { describe, expect, it } from 'vitest';
import { ERASED_REFUND_ACCOUNT_DAYS, erasedRefundAccountKeptUntil, keepsRefundAccountOnErasure, refundMayStillBeOwed } from './erased-refund-account.js';

/**
 * Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
 * until 30 days after payout). The number stays only on a consumer's withdrawal that can still end in
 * a transfer; everywhere else it goes with the rest of the customer's data.
 */
describe('keepsRefundAccountOnErasure', () => {
  const NOW = new Date('2026-12-29T12:00:00.000Z');
  const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
  const open = { consumerWithdrawal: true, resolutionType: null, closedAt: null };
  const settled = { consumerWithdrawal: true, resolutionType: 'refund' as const, closedAt: daysAgo(40) };
  const payout = (paidOutAt: Date | null) => ({ payoutDue: true, paidOutAt });

  it('keeps the number of a withdrawal that is not settled yet', () => {
    expect(keepsRefundAccountOnErasure(open, null, NOW)).toBe(true);
  });

  it('keeps it while a person still has to send the refund, and for 30 days after they did', () => {
    expect(keepsRefundAccountOnErasure(settled, payout(null), NOW)).toBe(true);
    expect(keepsRefundAccountOnErasure(settled, payout(daysAgo(29)), NOW)).toBe(true);
    expect(keepsRefundAccountOnErasure({ ...settled, closedAt: null }, payout(daysAgo(29)), NOW)).toBe(true);
  });

  it('counts the 30 days from the payout alone, not from the later closing', () => {
    expect(keepsRefundAccountOnErasure({ ...settled, closedAt: daysAgo(1) }, payout(daysAgo(31)), NOW)).toBe(false);
    expect(keepsRefundAccountOnErasure({ ...settled, closedAt: null }, payout(daysAgo(31)), NOW)).toBe(false);
  });

  it('clears it where nothing is left to transfer', () => {
    // Settled another way: the gateway sent it, or a credit limit took it.
    expect(keepsRefundAccountOnErasure(settled, { payoutDue: false, paidOutAt: null }, NOW)).toBe(false);
    // Settled with no refund at all.
    expect(keepsRefundAccountOnErasure({ ...settled, resolutionType: 'replacement' }, null, NOW)).toBe(false);
    // Ended without a refund.
    expect(keepsRefundAccountOnErasure({ ...open, closedAt: daysAgo(1) }, null, NOW)).toBe(false);
    // Not a consumer's withdrawal.
    expect(keepsRefundAccountOnErasure({ ...open, consumerWithdrawal: false }, null, NOW)).toBe(false);
    expect(keepsRefundAccountOnErasure({ ...settled, consumerWithdrawal: null }, payout(null), NOW)).toBe(false);
  });
});

/**
 * Issue #905 — a case where nothing is owed (no payment was recorded for the order, so the refund only
 * lowered what is to be paid) has no transfer to make: its number goes at once. If money arrives later,
 * the shop asks the customer.
 */
describe('keepsRefundAccountOnErasure, when nothing is owed', () => {
  it('keys on a transfer still owed: a settled refund with nothing to pay out keeps no number', () => {
    const NOW = new Date('2026-12-29T12:00:00.000Z');
    const settled = { consumerWithdrawal: true, resolutionType: 'refund' as const, closedAt: null };
    expect(keepsRefundAccountOnErasure(settled, { payoutDue: false, paidOutAt: null }, NOW)).toBe(false);
  });

  it('keeps no number on a withdrawal not settled yet that is marked as owing nothing', () => {
    const NOW = new Date('2026-12-29T12:00:00.000Z');
    const open = { consumerWithdrawal: true, resolutionType: null, closedAt: null };
    expect(keepsRefundAccountOnErasure({ ...open, nothingOwed: true }, null, NOW)).toBe(false);
    expect(keepsRefundAccountOnErasure({ ...open, nothingOwed: false }, null, NOW)).toBe(true);
  });
});

/** Issue #905 — while a refund is owed or can still be, a number is taken; the clearing keeps it then too. */
describe('refundMayStillBeOwed', () => {
  const open = { consumerWithdrawal: true, resolutionType: null, closedAt: null };
  const settled = { consumerWithdrawal: true, resolutionType: 'refund' as const, closedAt: new Date('2026-12-20T10:00:00.000Z') };

  it('holds on an open withdrawal, unless it is marked as owing nothing', () => {
    expect(refundMayStillBeOwed(open, null)).toBe(true);
    expect(refundMayStillBeOwed({ ...open, nothingOwed: true }, null)).toBe(false);
  });

  it('holds on a settled refund a person still has to send, and on nothing else', () => {
    expect(refundMayStillBeOwed(settled, { payoutDue: true, paidOutAt: null })).toBe(true);
    expect(refundMayStillBeOwed(settled, { payoutDue: true, paidOutAt: new Date('2026-12-21T10:00:00.000Z') })).toBe(false);
    expect(refundMayStillBeOwed(settled, { payoutDue: false, paidOutAt: null })).toBe(false);
    expect(refundMayStillBeOwed(settled, null)).toBe(false);
    expect(refundMayStillBeOwed({ ...open, consumerWithdrawal: false }, null)).toBe(false);
  });
});

describe('erasedRefundAccountKeptUntil', () => {
  it('is 30 days after the payout, and unknown until it is made', () => {
    expect(ERASED_REFUND_ACCOUNT_DAYS).toBe(30);
    expect(erasedRefundAccountKeptUntil({ payoutDue: true, paidOutAt: new Date('2026-12-01T10:00:00.000Z') })).toEqual(
      new Date('2026-12-31T10:00:00.000Z'),
    );
    expect(erasedRefundAccountKeptUntil({ payoutDue: true, paidOutAt: null })).toBeNull();
    expect(erasedRefundAccountKeptUntil(null)).toBeNull();
  });
});
