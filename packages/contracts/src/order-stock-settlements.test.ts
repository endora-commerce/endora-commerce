import { describe, expect, it } from 'vitest';
import { StockSettlementSchema } from './order-stock-settlements.js';

/** A settlement as a server before 0.119.0 answered it: no `lastProgressAt`, no `consumeOnSent`. */
const older = {
  id: '00000000-0000-4000-8000-000000000001',
  status: 'applying',
  asOf: '2026-12-31T10:00:00.000Z',
  startedAt: '2026-12-31T10:05:00.000Z',
  finishedAt: null,
  digestSentAt: null,
  lastError: null,
  totals: null,
  applied: null,
  progress: { items: 4, pending: 3, done: 1, changedSincePreview: 0, skipped: 0 },
  reasons: [],
};

describe('StockSettlementSchema (issue #3964)', () => {
  it('parses an answer from a server that sends neither lastProgressAt nor consumeOnSent', () => {
    const parsed = StockSettlementSchema.parse(older);
    expect(parsed.lastProgressAt).toBeUndefined();
    expect(parsed.consumeOnSent).toBeUndefined();
  });

  it('parses both when a server sends them, lastProgressAt null included', () => {
    expect(StockSettlementSchema.parse({ ...older, lastProgressAt: null, consumeOnSent: false })).toMatchObject({ lastProgressAt: null, consumeOnSent: false });
    expect(StockSettlementSchema.parse({ ...older, lastProgressAt: '2026-12-31T10:06:00.000Z' }).lastProgressAt).toBe('2026-12-31T10:06:00.000Z');
  });
});
