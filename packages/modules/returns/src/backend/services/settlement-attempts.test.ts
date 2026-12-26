import { describe, expect, it, vi } from 'vitest';
import { SettlementAttempts, type SettlementAttemptsDeps } from './settlement-attempts.js';

const correction = { invoiceId: 'inv', number: 'KOR/1', total: '50.00', lines: [] };

function attempts(over: { refund?: unknown; credit?: unknown; correction?: unknown; owed?: unknown; present?: boolean; off?: string[]; absent?: string[] } = {}) {
  const deps = {
    isPresent: (moduleId: string) => (over.present ?? true) && !over.absent?.includes(moduleId),
    isOff: (moduleId: string) => over.off?.includes(moduleId) ?? false,
    refundRecords: { findByIdempotencyKey: vi.fn(async () => over.refund ?? null) },
    creditTopups: { findForReturnCase: vi.fn(async () => over.credit ?? null), owedForOrder: vi.fn(async () => over.owed ?? null) },
    issuedCorrections: { findByIdempotencyKey: vi.fn(async () => over.correction ?? null) },
  };
  return { deps, service: new SettlementAttempts(deps as unknown as SettlementAttemptsDeps) };
}
const credit = (amount: string, resolution = 'credit', reservationLowered = '0.00') => ({ amount, resolution, reservationLowered });
const by = (resolutionType: 'refund' | 'credit', lowersDebt = false) => ({ resolutionType, lowersDebt });
const refund = (state: string) => ({ state, amount: '50.00', reported: '0.00', otherStatedMade: false });

describe('what an unfinished settlement left behind (#2903)', () => {
  it('finds the refund, the credit or the correction of an attempt that stored no decision', async () => {
    expect(await attempts().service.withoutDecision('c')).toBeNull();
    expect(await attempts({ refund: refund('issued') }).service.withoutDecision('c')).toEqual({
      moved: { resolutionType: 'refund', amount: '50.00' },
      correction: null,
    });
    expect(await attempts({ credit: credit('50.00'), correction }).service.withoutDecision('c')).toEqual({
      moved: { resolutionType: 'credit', amount: '50.00' },
      correction,
    });
    expect(await attempts({ correction }).service.withoutDecision('c')).toEqual({ moved: null, correction });
  });

  it('takes a refund the gateway refused as no attempt', async () => {
    expect(await attempts({ refund: refund('failed') }).service.withoutDecision('c')).toBeNull();
  });

  it('says of an unconfirmed refund why the operator cannot state that it was not made', async () => {
    const ask = async (over: Parameters<typeof attempts>[0], decision: { createCorrection: boolean } | null = null) =>
      (await attempts(over).service.refundUnconfirmed('c', decision))?.notMade ?? null;
    expect(await ask({ refund: refund('pending') })).toBe('allowed');
    expect(await ask({ refund: refund('issued') })).toBeNull();
    expect(await ask({ refund: refund('pending_manual') })).toBeNull();
    expect(await ask({})).toBeNull();
    // Confirmed as not made: nothing to state, unless its decision still stands.
    expect(await ask({ refund: refund('failed') })).toBeNull();
    expect(await ask({ refund: refund('failed') }, { createCorrection: true })).toBe('allowed');
    // The provider reported a refund that may be this one.
    expect(await ask({ refund: { ...refund('pending'), reported: '20.00' } })).toBe('partly_reported');
    // Another refund is known only by an operator's word, so the amounts do not say whether this one was made.
    const beside = { ...refund('pending'), otherStatedMade: true };
    expect(await attempts({ refund: beside }).service.refundUnconfirmed('c', null)).toMatchObject({ notMade: 'allowed', otherStatedMade: true });
    // The correction is issued after the money, and a switched-off invoices may know of one.
    expect(await ask({ refund: refund('pending'), correction })).toBe('corrected');
    const off = { refund: refund('pending'), off: ['invoices'], absent: ['invoices'] };
    expect(await ask(off)).toBe('invoices_off');
    expect(await ask(off, { createCorrection: true })).toBe('invoices_off');
    // This settlement issues none.
    expect(await ask(off, { createCorrection: false })).toBe('allowed');
    // Never installed: it knows of none.
    expect(await ask({ refund: refund('pending'), absent: ['invoices'] })).toBe('allowed');
  });

  // Issue #3377 — a refund to the credit limit an unpaid order was bought on.
  it('knows a refund that lowered the debt by what credit_limits recorded', async () => {
    const lowered = (amount: string, part: string) => attempts({ credit: credit(amount, 'refund', part) }).service;
    expect(await lowered('50.00', '50.00').withoutDecision('c')).toEqual({ moved: { resolutionType: 'refund', amount: '50.00' }, correction: null });
    expect(await lowered('50.00', '50.00').moneyState('c', by('refund', true))).toBe('moved');
    // The rest is paid out by payments, which says nothing of it.
    expect(await lowered('50.00', '20.00').moneyState('c', by('refund', true))).toBe('not_recorded');
    // No money was asked for; what was lowered is given back with the decision (issue #3395).
    expect(await lowered('50.00', '20.00').noMoneyAsked('c', by('refund', true))).toBe(true);
    const off = attempts({ credit: credit('50.00', 'refund', '20.00'), absent: ['credit_limits'] });
    expect(await off.service.noMoneyAsked('c', by('refund', true))).toBe(false);
    expect(await attempts().service.noMoneyAsked('c', by('refund', true))).toBe(true);
  });

  // Issue #3395 — what is owed comes first, and only the rest is paid out.
  it('splits the value of a return by what is owed for its order', async () => {
    const order = { id: 'o', owed: true };
    const owes = (amount: string | null, over: Parameters<typeof attempts>[0] = {}) =>
      attempts({ ...over, owed: amount === null ? null : { amount, currency: 'PLN' } }).service;
    expect(await owes('7000.00').debtSplit('c', order, '8000.00', 'PLN')).toEqual({ lowered: '7000.00', rest: '1000.00' });
    expect(await owes('7000.00').debtSplit('c', order, '500.00', 'PLN')).toEqual({ lowered: '500.00', rest: '0.00' });
    expect(await owes(null).debtSplit('c', order, '500.00', 'PLN')).toEqual({ lowered: '0.00', rest: '500.00' });
    expect(await owes('70.00').debtSplit('c', order, '100.00', 'EUR')).toEqual({ lowered: '0.00', rest: '100.00' });
    expect(await owes('70.00').debtSplit('c', { id: 'o', owed: false }, '100.00', 'PLN')).toEqual({ lowered: '0.00', rest: '100.00' });
    // An attempt of the case lowered it already: that stands for this settlement, and is owed again for another.
    const done = { credit: credit('100.00', 'refund', '70.00') };
    expect(await owes('5.00', done).debtSplit('c', order, '100.00', 'PLN')).toEqual({ lowered: '70.00', rest: '30.00' });
    expect(await owes('5.00', done).owed('c', order, 'PLN')).toBe('75.00');
    const off = owes('70.00', { absent: ['credit_limits'] });
    expect(await off.debtSplit('c', order, '100.00', 'PLN')).toBeNull();
    expect(await off.owed('c', order, 'PLN')).toBeNull();
  });

  it('asks nothing of a module that is switched off', async () => {
    const { deps, service } = attempts({ refund: refund('issued'), present: false });
    expect(await service.withoutDecision('c')).toBeNull();
    expect(await service.moneyState('c', by('refund'))).toBe('unknown');
    expect(await service.moneyState('c', by('credit'))).toBe('unknown');
    expect(deps.refundRecords.findByIdempotencyKey).not.toHaveBeenCalled();
    expect(deps.creditTopups.findForReturnCase).not.toHaveBeenCalled();
  });

  it.each([
    ['issued', 'moved'],
    ['pending', 'unknown'],
    ['failed', 'not_recorded'],
  ])('reports a refund recorded as %s as %s', async (state, expected) => {
    expect(await attempts({ refund: refund(state) }).service.moneyState('c', by('refund'))).toBe(expected);
  });

  it('reports a top-up as moved, and nothing recorded as such', async () => {
    expect(await attempts({ credit: credit('1.00') }).service.moneyState('c', by('credit'))).toBe('moved');
    expect(await attempts().service.moneyState('c', by('credit'))).toBe('not_recorded');
    expect(await attempts().service.moneyState('c', by('refund'))).toBe('not_recorded');
  });

  it('names the switched-off modules that would know, and none that was never installed', () => {
    expect(attempts({ off: ['invoices', 'payments'] }).service.unanswered()).toEqual(['payments', 'invoices']);
    expect(attempts({ present: false }).service.unanswered()).toEqual([]);
  });

  it('knows that no money was asked for only from an owner that answers so', async () => {
    expect(await attempts().service.noMoneyAsked('c', by('refund'))).toBe(true);
    expect(await attempts({ refund: refund('failed') }).service.noMoneyAsked('c', by('refund'))).toBe(true);
    // On the books for a person to pay, who may have.
    expect(await attempts({ refund: refund('pending_manual') }).service.noMoneyAsked('c', by('refund'))).toBe(false);
    expect(await attempts({ refund: refund('pending') }).service.noMoneyAsked('c', by('refund'))).toBe(false);
    expect(await attempts().service.noMoneyAsked('c', by('credit'))).toBe(true);
    expect(await attempts({ credit: credit('1.00') }).service.noMoneyAsked('c', by('credit'))).toBe(false);
    for (const type of ['refund', 'credit'] as const) expect(await attempts({ present: false }).service.noMoneyAsked('c', by(type))).toBe(false);
  });
});
