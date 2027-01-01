import { describe, expect, it } from 'vitest';
import { differenceDueAt, differenceShareOf, reimbursementAlert, reimbursementDueAt, reimbursementState, type ReimbursementFacts } from './reimbursement-deadline.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-11-18T12:00:00Z');
const inDays = (days: number) => new Date(NOW.getTime() + days * DAY);

const facts = (over: Partial<ReimbursementFacts> = {}): ReimbursementFacts => ({
  consumerWithdrawal: true,
  reimbursementDueAt: inDays(10),
  goodsReceivedAt: inDays(-1),
  payoutPending: false,
  closed: false,
  ...over,
});
const stateOf = (over?: Partial<ReimbursementFacts>) => reimbursementState(facts(over), NOW);

describe('the deadline to reimburse a withdrawal (#905)', () => {
  it('ends with the 14th day after the withdrawal was received, moved off a weekend', () => {
    // Received on Wednesday 4 November; the 14th day after is Wednesday 18 November.
    expect(reimbursementDueAt(new Date('2026-11-04T10:00:00Z'), 'Europe/Warsaw').toISOString()).toBe('2026-11-18T22:59:59.999Z');
    // Received on Saturday 7 November; the 14th day after is a Saturday, so it is Monday 23 November.
    expect(reimbursementDueAt(new Date('2026-11-07T10:00:00Z'), 'Europe/Warsaw').toISOString()).toBe('2026-11-23T22:59:59.999Z');
  });

  it('applies to a consumer withdrawal with a due date that nobody took out of it', () => {
    expect(stateOf({ consumerWithdrawal: false })).toBeNull();
    expect(stateOf({ consumerWithdrawal: null })).toBeNull();
    expect(stateOf({ reimbursementDueAt: null })).toBeNull();
    expect(stateOf({ reimbursementExcludedAt: NOW })).toBeNull();
  });

  it('waits for the goods or the proof of sending, also past the due date', () => {
    expect(stateOf({ goodsReceivedAt: null })).toBe('awaiting_goods');
    expect(stateOf({ goodsReceivedAt: null, reimbursementDueAt: inDays(-1) })).toBe('awaiting_goods');
    expect(stateOf({ goodsReceivedAt: null, returnProofAt: NOW })).toBe('on_track');
  });

  it('waits for nothing when the consumer withdrew before the order was completed', () => {
    const early = { goodsReceivedAt: null, goodsNotExpected: true };
    expect(stateOf(early)).toBe('on_track');
    expect(stateOf({ ...early, reimbursementDueAt: inDays(2) })).toBe('due_soon');
    expect(stateOf({ ...early, reimbursementDueAt: inDays(-1) })).toBe('overdue');
  });

  it('is none while nothing is owed, and leaves a settled or closed case as it is', () => {
    expect(stateOf({ nothingOwed: true })).toBeNull();
    expect(stateOf({ nothingOwed: true, goodsReceivedAt: null, reimbursementDueAt: inDays(-1) })).toBeNull();
    expect(stateOf({ nothingOwed: true, resolutionType: 'refund' })).toBe(stateOf({ resolutionType: 'refund' }));
  });

  it('warns three days before the due date, and says when it passed', () => {
    expect(stateOf({ reimbursementDueAt: new Date(inDays(3).getTime() + 1) })).toBe('on_track');
    expect(stateOf({ reimbursementDueAt: inDays(3) })).toBe('due_soon');
    expect(stateOf({ reimbursementDueAt: NOW })).toBe('due_soon');
    expect(stateOf({ reimbursementDueAt: new Date(NOW.getTime() - 1) })).toBe('overdue');
  });

  it('is met by the settlement, or by the payout when a person sends the money, also on a closed case', () => {
    for (const closed of [false, true]) {
      expect(stateOf({ resolutionType: 'refund', closed })).toBe('reimbursed');
      expect(stateOf({ resolutionType: 'refund', payoutPending: true, closed })).toBe('payout_pending');
      expect(stateOf({ resolutionType: 'replacement', closed })).toBe('reimbursed');
    }
  });

  it('keeps a settlement that was not finished apart, whatever the gateway did', () => {
    expect(stateOf({ settlementDecidedAt: NOW, reimbursementDueAt: inDays(-1) })).toBe('settlement_unfinished');
  });

  it('ends when the case is closed without a settlement', () => {
    expect(stateOf({ closed: true })).toBeNull();
  });

  it('says that it is due soon and that it has passed, and nothing while the refund may wait', () => {
    const alert = (state: Parameters<typeof reimbursementAlert>[0], pastDue: boolean) => reimbursementAlert(state, { pastDue, goodsAskable: false });
    expect(alert('due_soon', false)).toBe('due_soon');
    for (const state of ['overdue', 'payout_pending', 'settlement_unfinished'] as const) expect(alert(state, true)).toBe('overdue');
    for (const state of ['on_track', 'payout_pending', 'settlement_unfinished', 'awaiting_goods', 'reimbursed', null] as const) {
      expect(alert(state, false)).toBeNull();
    }
    expect(alert('awaiting_goods', true)).toBeNull();
  });

  it('asks whether goods come back only while they are awaited', () => {
    for (const pastDue of [false, true]) {
      expect(reimbursementAlert('awaiting_goods', { pastDue, goodsAskable: true })).toBe('goods_unknown');
      expect(reimbursementAlert('on_track', { pastDue: false, goodsAskable: true })).toBeNull();
    }
  });
});

describe('the deadline for a difference a late payment left owed (#3887)', () => {
  // Settled with nothing paid out (#3757): `reimbursed`, until a payment of the full total arrives.
  const lowered = { resolutionType: 'refund', closed: true, reimbursementDueAt: inDays(-30) };

  it('runs again from the day the payment was received, judged as an unsettled withdrawal', () => {
    expect(stateOf(lowered)).toBe('reimbursed');
    expect(stateOf({ ...lowered, differenceDueAt: inDays(10) })).toBe('on_track');
    expect(stateOf({ ...lowered, differenceDueAt: inDays(2) })).toBe('due_soon');
    expect(stateOf({ ...lowered, differenceDueAt: inDays(-1) })).toBe('overdue');
    expect(stateOf({ ...lowered, differenceDueAt: null })).toBe('reimbursed');
  });

  it('waits for the goods on top, as any withdrawal does', () => {
    expect(stateOf({ ...lowered, goodsReceivedAt: null, differenceDueAt: inDays(-1) })).toBe('awaiting_goods');
    expect(stateOf({ ...lowered, goodsReceivedAt: null, goodsNotExpected: true, differenceDueAt: inDays(-1) })).toBe('overdue');
  });

  it('leaves a case outside the deadline outside it', () => {
    expect(stateOf({ ...lowered, consumerWithdrawal: false, differenceDueAt: inDays(1) })).toBeNull();
    expect(stateOf({ ...lowered, reimbursementExcludedAt: NOW, differenceDueAt: inDays(1) })).toBeNull();
  });

  it('counts the 14 days as every withdrawal does', () => {
    const paidAt = new Date('2026-11-04T10:00:00Z');
    expect(differenceDueAt(paidAt, 'Europe/Warsaw').toISOString()).toBe(reimbursementDueAt(paidAt, 'Europe/Warsaw').toISOString());
  });
});

describe('the share of a difference that falls to a case (#3887)', () => {
  const cases = [
    { returnCaseId: 'a', lowered: 100 },
    { returnCaseId: 'b', lowered: 50 },
  ];

  it('gives each case what it lowered, the earliest first, and the rest of what is owed to the next', () => {
    expect(differenceShareOf(150, cases, 'a')).toBe(100);
    expect(differenceShareOf(150, cases, 'b')).toBe(50);
    expect(differenceShareOf(120, cases, 'a')).toBe(100);
    expect(differenceShareOf(120, cases, 'b')).toBe(20);
    expect(differenceShareOf(60, cases, 'a')).toBe(60);
    expect(differenceShareOf(60, cases, 'b')).toBe(0);
  });

  it('gives nothing to a case that lowered nothing, and rounds to the grosz', () => {
    expect(differenceShareOf(150, cases, 'c')).toBe(0);
    expect(differenceShareOf(100.1, [{ returnCaseId: 'a', lowered: 33.33 }, { returnCaseId: 'b', lowered: 66.67 }], 'b')).toBe(66.67);
    expect(differenceShareOf(0.3, [{ returnCaseId: 'a', lowered: 0.1 }, { returnCaseId: 'b', lowered: 0.2 }], 'b')).toBe(0.2);
  });
});
