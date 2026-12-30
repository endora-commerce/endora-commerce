import { describe, expect, it } from 'vitest';
import { decideRefundClaim, excessReported,
  refundStanding, refundableRemainder, reportedElsewhere,
  reportedOfPaidByHand,
} from './refund-claim.js';

/**
 * Issue #1630 — what a gateway refund may still ask of a payment, decided per
 * idempotency key before the gateway is called.
 *
 * The cap is `amount − max(refundedAmount, the payment's other issued and
 * pending refunds)`: `refundedAmount` is what the gateway has reported through
 * its webhook, and the other records are what this platform has asked for and
 * the webhook may not have reported yet. A key that already has a record is a
 * retry, and is answered from the record instead of being capped again.
 */
const payment = { amount: '300.00', refundedAmount: '0.00' };

describe('refundableRemainder', () => {
  it('is the payment amount less what the gateway reported refunded', () => {
    expect(refundableRemainder({ amount: '300.00', refundedAmount: '120.50' }, [])).toBe('179.50');
  });

  it('counts the issued and pending refunds of other keys when they exceed what the gateway reported', () => {
    expect(
      refundableRemainder({ amount: '300.00', refundedAmount: '50.00' }, [
        { amount: '100.00', state: 'issued', result: null },
        { amount: '60.00', state: 'pending', result: null },
      ]),
    ).toBe('140.00');
  });

  it('takes what the gateway reported when it exceeds the recorded refunds (a refund made outside a return)', () => {
    expect(
      refundableRemainder({ amount: '300.00', refundedAmount: '250.00' }, [{ amount: '100.00', state: 'issued', result: null }]),
    ).toBe('50.00');
  });

  it('does not count a refund confirmed as not made or a pending_manual refund of another key', () => {
    expect(
      refundableRemainder(payment, [
        { amount: '100.00', state: 'failed', result: { state: 'failed', nothingMoved: true } },
        { amount: '100.00', state: 'pending_manual', result: null },
      ]),
    ).toBe('300.00');
  });

  // Issue #3419 — an older version stored a timeout as failed too.
  it('counts a failure nothing confirms, and no refund twice that the gateway reported since', () => {
    const old = [{ amount: '100.00', state: 'failed' as const, result: { state: 'failed' as const } }];
    expect(refundableRemainder(payment, old)).toBe('200.00');
    expect(refundableRemainder({ ...payment, refundedAmount: '100.00' }, old)).toBe('200.00');
    expect(decideRefundClaim({ requested: 250, payment, record: null, others: old })).toEqual({ kind: 'exceeds', maximum: '200.00', heldByUnconfirmed: true });
    expect(decideRefundClaim({ requested: 301, payment, record: null, others: old })).toEqual({ kind: 'exceeds', maximum: '200.00', heldByUnconfirmed: false });
  });

  it('is never below zero', () => {
    expect(refundableRemainder({ amount: '100.00', refundedAmount: '130.00' }, [])).toBe('0.00');
  });
});

describe('decideRefundClaim', () => {
  it('claims a first refund within the remainder', () => {
    expect(decideRefundClaim({ requested: 100, payment, record: null, others: [] })).toEqual({ kind: 'claim' });
  });

  it('claims a refund of exactly the remainder', () => {
    expect(
      decideRefundClaim({
        requested: 100,
        payment: { amount: '300.00', refundedAmount: '200.00' },
        record: null,
        others: [],
      }),
    ).toEqual({ kind: 'claim' });
  });

  it('refuses a first refund above the remainder and states the maximum', () => {
    expect(
      decideRefundClaim({
        requested: 100.01,
        payment: { amount: '300.00', refundedAmount: '200.00' },
        record: null,
        others: [],
      }),
    ).toEqual({ kind: 'exceeds', maximum: '100.00', heldByUnconfirmed: false });
  });

  it('refuses against the refunds other keys have issued or claimed', () => {
    expect(
      decideRefundClaim({
        requested: 150,
        payment,
        record: null,
        others: [
          { amount: '100.00', state: 'issued', result: null },
          { amount: '100.00', state: 'pending', result: null },
        ],
      }),
    ).toEqual({ kind: 'exceeds', maximum: '100.00', heldByUnconfirmed: true });
  });

  it('replays an issued refund of the same amount, uncapped, with its stored result', () => {
    const result = { state: 'issued' as const, externalReference: 're_1' };
    expect(
      decideRefundClaim({
        requested: 100,
        // The webhook has reported this very refund: the remainder is 0.
        payment: { amount: '100.00', refundedAmount: '100.00' },
        record: { amount: '100.00', state: 'issued', result },
        others: [],
      }),
    ).toEqual({ kind: 'replay', result });
  });

  it('replays a pending_manual refund of the same amount', () => {
    const result = { state: 'pending_manual' as const, failureReason: 'manual' };
    expect(
      decideRefundClaim({ requested: '100.00', payment, record: { amount: '100.00', state: 'pending_manual', result }, others: [] }),
    ).toEqual({ kind: 'replay', result });
  });

  it('compares the amount exactly, not by its spelling', () => {
    const result = { state: 'issued' as const };
    expect(
      decideRefundClaim({ requested: 100, payment, record: { amount: '100.00', state: 'issued', result }, others: [] }),
    ).toEqual({ kind: 'replay', result });
  });

  it('refuses the same key with a different amount when the refund was issued', () => {
    expect(
      decideRefundClaim({
        requested: 90,
        payment,
        record: { amount: '100.00', state: 'issued', result: { state: 'issued' } },
        others: [],
      }),
    ).toEqual({ kind: 'amount_changed', recorded: '100.00' });
  });

  it('refuses the same key with a different amount while the refund is pending', () => {
    expect(
      decideRefundClaim({ requested: 90, payment, record: { amount: '100.00', state: 'pending', result: null }, others: [] }),
    ).toEqual({ kind: 'amount_changed', recorded: '100.00' });
  });

  it('resumes a pending refund of the same amount without capping it', () => {
    expect(
      decideRefundClaim({
        requested: 100,
        payment: { amount: '100.00', refundedAmount: '100.00' },
        record: { amount: '100.00', state: 'pending', result: null },
        others: [],
      }),
    ).toEqual({ kind: 'resume' });
  });

  it('caps a failed refund again, whatever amount it is retried with', () => {
    const failed = { amount: '100.00', state: 'failed' as const, result: { state: 'failed' as const } };
    expect(decideRefundClaim({ requested: 80, payment, record: failed, others: [] })).toEqual({ kind: 'claim' });
    expect(
      decideRefundClaim({
        requested: 100,
        payment: { amount: '300.00', refundedAmount: '250.00' },
        record: failed,
        others: [],
      }),
    ).toEqual({ kind: 'exceeds', maximum: '50.00', heldByUnconfirmed: false });
  });

  it('claims without a cap when there is no paid payment, and still recognises the key (#2903)', () => {
    const ask = { requested: '500.00', payment: null, others: [] };
    expect(decideRefundClaim({ ...ask, record: null })).toEqual({ kind: 'claim' });
    expect(decideRefundClaim({ ...ask, record: { amount: '500.00', state: 'pending', result: null } })).toEqual({ kind: 'resume' });
    expect(decideRefundClaim({ ...ask, record: { amount: '500.00', state: 'issued', result: { state: 'issued' } } })).toEqual({
      kind: 'replay',
      result: { state: 'issued' },
    });
  });
});

/** Issue #2903 — the provider's webhook moves the payment's refunded total and names no refund. */
describe('refundStanding', () => {
  const lost = { amount: '100.00', state: 'pending', result: null, reportedElsewhere: '0.00' } as const;
  const other = (state: 'issued' | 'pending' | 'failed' | 'pending_manual', nothingMoved?: true) => ({
    amount: '50.00',
    state,
    result: state === 'pending' ? null : { state, ...(nothingMoved ? { nothingMoved } : {}) },
  });
  const standing = (refundedAmount: string | null, others: ReturnType<typeof other>[] = [], record: object = {}) =>
    refundStanding({ record: { ...lost, ...record }, refundedAmount, others });

  it.each([
    ['nothing reported', '0.00', [], 'pending', '0.00'],
    ['reported in full', '100.00', [], 'issued', '100.00'],
    ['reported in part', '40.00', [], 'pending', '40.00'],
    ['reported, and explained by an issued refund', '50.00', [other('issued')], 'pending', '0.00'],
    ['reported beside an issued refund, whose own report may be late', '150.00', [other('issued')], 'pending', '100.00'],
    ['reported, and it may be another unconfirmed one', '100.00', [other('pending')], 'pending', '100.00'],
    ['reported, and it may be an old failure nothing confirms', '100.00', [other('failed')], 'pending', '100.00'],
    ['reported with all the unconfirmed ones', '150.00', [other('pending')], 'pending', '150.00'],
    ['reported beside a refund confirmed as not made', '100.00', [other('failed', true)], 'pending', '100.00'],
    ['no paid payment to report on', null, [], 'pending', '0.00'],
  ] as const)('%s', (_name, refunded, others, state, reported) => {
    expect(standing(refunded, [...others])).toEqual({ state, reported });
  });

  it('counts out what was reported before this refund was asked for', () => {
    expect(reportedElsewhere('120.00', [other('issued')])).toBe('70.00');
    expect(reportedElsewhere('20.00', [other('issued')])).toBe('0.00');
    expect(standing('100.00', [], { reportedElsewhere: '100.00' })).toEqual({ state: 'pending', reported: '0.00' });
    expect(standing('200.00', [], { reportedElsewhere: '100.00' })).toEqual({ state: 'pending', reported: '100.00' });
  });

  it('never takes a record that did not keep that for made', () => {
    expect(standing('100.00', [], { reportedElsewhere: null })).toEqual({ state: 'pending', reported: '100.00' });
  });

  // Issue #3342 — what is reported after an operator stated that it was not made.
  it.each([
    ['nothing since', '40.00', [], 'failed', '0.00'],
    ['some of it since', '60.00', [], 'pending', '20.00'],
    ['all of it since, and never made by itself', '140.00', [], 'pending', '100.00'],
    ['explained by a refund issued since', '90.00', [other('issued')], 'failed', '0.00'],
    ['beside a refund issued since', '100.00', [other('issued')], 'pending', '10.00'],
    ['no paid payment to report on', null, [], 'failed', '0.00'],
  ] as const)('after a statement: %s', (_name, refunded, others, state, reported) => {
    const stated = { ...other('failed', true), amount: '100.00', reportedWhenStated: '40.00' };
    expect(standing(refunded, [...others], stated)).toEqual({ state, reported, ...(state === 'pending' ? { reportedAfterStatement: true } : {}) });
  });

  it('leaves an answer that is final as it is', () => {
    expect(standing('100.00', [], other('failed', true))).toEqual({ state: 'failed', reported: '0.00' });
    expect(standing('0.00', [], other('issued'))).toEqual({ state: 'issued', reported: '0.00' });
  });
});

/** Issue #3342 — more reported on the payment than the platform accounts for. */
describe('excessReported', () => {
  const made = { amount: '100.00', state: 'issued', result: null, reportedElsewhere: '0.00' } as const;
  const other = (state: 'issued' | 'pending' | 'pending_manual' | 'failed', nothingMoved?: true) => ({
    amount: '50.00',
    state,
    result: nothingMoved ? { state: 'failed' as const, nothingMoved } : null,
  });

  it.each([
    ['its own report', '100.00', made, [], null],
    ['a second payment', '200.00', made, [], '100.00'],
    ['another refund, made, unconfirmed or paid by hand', '250.00', made, [other('issued'), other('pending'), other('pending_manual')], null],
    ['another one that was not made', '150.00', made, [other('failed', true)], '100.00'],
    ['what was reported before', '150.00', { ...made, reportedElsewhere: '50.00' }, [], null],
    ['a record that did not keep that', '200.00', { ...made, reportedElsewhere: null }, [], null],
    ['a refund nothing confirms', '200.00', { ...made, state: 'pending' as const }, [], null],
    ['no paid payment', null, made, [], null],
  ])('%s', (_name, refundedAmount, record, others, accounted) => {
    expect(excessReported({ record, refundedAmount, others })).toEqual(accounted === null ? null : { refunded: refundedAmount, accounted });
  });
});

describe('reportedOfPaidByHand (#3819)', () => {
  const byHand = (amount: string, reportedElsewhere: string | null = '0.00') => ({
    amount,
    state: 'issued' as const,
    result: { state: 'issued' as const, providerDetails: { statedByOperator: true, paidByHand: true } },
    reportedElsewhere,
  });
  const gateway = (amount: string) => ({ amount, state: 'issued' as const, result: { state: 'issued' as const }, reportedElsewhere: '0.00' });

  it.each([
    ['nothing reported', '0.00', [byHand('30.00')], '0.00'],
    ['the same money reported', '30.00', [byHand('30.00')], '30.00'],
    ['no more than was paid by hand', '50.00', [byHand('30.00')], '30.00'],
    ["the gateway's own refund", '20.00', [byHand('30.00'), gateway('20.00')], '0.00'],
    ['both', '50.00', [byHand('30.00'), gateway('20.00')], '30.00'],
    ['what was reported before it', '20.00', [byHand('30.00', '20.00')], '0.00'],
    ['two by hand', '40.00', [byHand('30.00'), byHand('10.00')], '40.00'],
    ['none by hand', '20.00', [gateway('20.00')], '0.00'],
  ])('%s', (_name, refunded, records, expected) => {
    expect(reportedOfPaidByHand(refunded, records)).toBe(expected);
  });
});
