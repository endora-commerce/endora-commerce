import { describe, expect, it } from 'vitest';
import { describeSettlementRefusal, describeSettlementPreview, parseSettlementArguments } from './stock-settlement.js';

/**
 * Issue #3898 — `orders stock-settlement`: what it accepts, and what it prints. The run against a
 * database is `backend/test/integration/orders/stock-settlement-preview.test.ts`.
 */
const ID = '0b6f3d5e-9a51-4d2a-8f43-1f3c7a9b2e10';

describe('parseSettlementArguments (issue #3898)', () => {
  it('prepares a preview without flags', () => {
    expect(parseSettlementArguments([])).toEqual({ action: 'preview' });
    expect(parseSettlementArguments(['--'])).toEqual({ action: 'preview' });
  });

  it('abandons the open settlement, or the one named', () => {
    expect(parseSettlementArguments(['--abandon'])).toEqual({ action: 'abandon', settlementId: null });
    expect(parseSettlementArguments(['--abandon', `--settlement=${ID.toUpperCase()}`])).toEqual({ action: 'abandon', settlementId: ID });
  });

  it('refuses anything else', () => {
    expect(parseSettlementArguments(['--apply'])).toEqual({ error: 'Unknown argument: --apply' });
    expect(parseSettlementArguments(['--abandon', '--settlement=12'])).toEqual({
      error: '--settlement takes a settlement id (a UUID), got: 12',
    });
    expect(parseSettlementArguments([`--settlement=${ID}`])).toEqual({ error: '--settlement is given with --abandon only.' });
  });
});

describe('describeSettlementPreview (issue #3898)', () => {
  const preview = {
    settlementId: ID,
    asOf: new Date('2026-12-31T10:00:00.000Z'),
    orders: 2,
    totals: {
      consume: { allocations: 2, units: 5 },
      free: { allocations: 1, units: 3 },
      left_to_run: { allocations: 0, units: 0 },
      listed: { allocations: 1, units: 1 },
    },
    products: [
      { productId: 'p-1', onHandBefore: 10, onHandAfter: 5, reservedBefore: 8, reservedAfter: 0, orderableBefore: 2, orderableAfter: 5 },
    ],
    listed: [{ orderBusinessId: 'ORD-1', orderId: 'o-1', productId: 'p-1', variantId: null, warehouseId: 'w-1', units: 1, reason: 'on_hand_short' as const }],
  };

  it('names the settlement, the totals per outcome, each product and each listed allocation, and says nothing was written', () => {
    const lines = describeSettlementPreview(preview);
    expect(lines[0]).toBe(`[orders stock-settlement] settlement ${ID} previewed as of 2026-12-31T10:00:00.000Z: orders=2 allocations=4`);
    expect(lines).toContain('[orders stock-settlement] consume: 2 allocation(s), 5 piece(s)');
    expect(lines).toContain('[orders stock-settlement] free reservation only: 1 allocation(s), 3 piece(s)');
    expect(lines).toContain('[orders stock-settlement] left to ERP run: 0 allocation(s), 0 piece(s)');
    expect(lines).toContain('[orders stock-settlement] listed: 1 allocation(s), 1 piece(s)');
    expect(lines).toContain('[orders stock-settlement] product p-1: on hand 10 -> 5, reserved 8 -> 0, can be ordered 2 -> 5 (+3)');
    expect(lines).toContain('[orders stock-settlement] listed order ORD-1 (o-1): product p-1 in warehouse w-1, 1 piece(s), on_hand_short');
    expect(lines.at(-1)).toBe(
      '[orders stock-settlement] preview only: no stock was written. The preview is kept until it is applied or abandoned (--abandon).',
    );
  });
});

describe('describeSettlementRefusal (issue #3898)', () => {
  it('says why, and what to do', () => {
    expect(describeSettlementRefusal({ refused: 'consume_on_sent_off' })).toMatch(/orders\.stock\.consume_on_sent is off/);
    expect(describeSettlementRefusal({ refused: 'inventory_off' })).toMatch(/inventory is switched off/);
    expect(describeSettlementRefusal({ refused: 'settlement_open', settlementId: ID, status: 'previewed' })).toBe(
      `[orders stock-settlement] settlement ${ID} is open (previewed): abandon it with --abandon before preparing another.`,
    );
    expect(describeSettlementRefusal({ refused: 'not_open', settlementId: ID })).toMatch(/no open settlement/);
    expect(describeSettlementRefusal({ refused: 'abandoned', settlementId: ID })).toBe(
      `[orders stock-settlement] settlement ${ID} was abandoned while it was being prepared: nothing was written to the stock.`,
    );
  });
});
