import { describe, expect, it, vi } from 'vitest';
import { SettlementAttempts, type SettlementAttemptsDeps } from './settlement-attempts.js';

const correction = { invoiceId: 'inv', number: 'KOR/1', total: '50.00', lines: [] };

function attempts(over: { refund?: unknown; credit?: unknown; correction?: unknown; present?: boolean } = {}) {
  const deps = {
    isPresent: () => over.present ?? true,
    refundRecords: { findByIdempotencyKey: vi.fn(async () => over.refund ?? null) },
    creditTopups: { findForReturnCase: vi.fn(async () => over.credit ?? null) },
    issuedCorrections: { findByIdempotencyKey: vi.fn(async () => over.correction ?? null) },
  };
  return { deps, service: new SettlementAttempts(deps as unknown as SettlementAttemptsDeps) };
}
const refund = (state: string) => ({ state, amount: '50.00' });

describe('what an unfinished settlement left behind (#2903)', () => {
  it('finds the refund, the credit or the correction of an attempt that stored no decision', async () => {
    expect(await attempts().service.withoutDecision('c')).toBeNull();
    expect(await attempts({ refund: refund('issued') }).service.withoutDecision('c')).toEqual({
      moved: { resolutionType: 'refund', amount: '50.00' },
      correction: null,
    });
    expect(await attempts({ credit: { amount: '50.00' }, correction }).service.withoutDecision('c')).toEqual({
      moved: { resolutionType: 'credit', amount: '50.00' },
      correction,
    });
    expect(await attempts({ correction }).service.withoutDecision('c')).toEqual({ moved: null, correction });
  });

  it('takes a refund the gateway refused as no attempt', async () => {
    expect(await attempts({ refund: refund('failed') }).service.withoutDecision('c')).toBeNull();
  });

  it('asks nothing of a module that is switched off', async () => {
    const { deps, service } = attempts({ refund: refund('issued'), present: false });
    expect(await service.withoutDecision('c')).toBeNull();
    expect(await service.moneyState('c', 'refund')).toBe('unknown');
    expect(await service.moneyState('c', 'credit')).toBe('unknown');
    expect(deps.refundRecords.findByIdempotencyKey).not.toHaveBeenCalled();
    expect(deps.creditTopups.findForReturnCase).not.toHaveBeenCalled();
  });

  it.each([
    ['issued', 'moved'],
    ['pending', 'unknown'],
    ['failed', 'not_recorded'],
  ])('reports a refund recorded as %s as %s', async (state, expected) => {
    expect(await attempts({ refund: refund(state) }).service.moneyState('c', 'refund')).toBe(expected);
  });

  it('reports a top-up as moved, and nothing recorded as such', async () => {
    expect(await attempts({ credit: { amount: '1.00' } }).service.moneyState('c', 'credit')).toBe('moved');
    expect(await attempts().service.moneyState('c', 'credit')).toBe('not_recorded');
    expect(await attempts().service.moneyState('c', 'refund')).toBe('not_recorded');
  });
});
