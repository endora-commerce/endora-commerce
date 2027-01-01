import { describe, expect, it } from 'vitest';
import {
  describeSettlementApplied,
  describeSettlementPreview,
  describeSettlementRefusal,
  parseSettlementArguments,
} from './stock-settlement.js';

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

  it('applies the settlement named, which it needs', () => {
    expect(parseSettlementArguments(['--apply', `--settlement=${ID}`])).toEqual({ action: 'apply', settlementId: ID });
    expect(parseSettlementArguments([`--settlement=${ID}`, '--apply'])).toEqual({ action: 'apply', settlementId: ID });
    expect(parseSettlementArguments(['--apply'])).toEqual({ error: '--apply needs --settlement=<settlement id>: the preview it executes.' });
    expect(parseSettlementArguments(['--apply', '--abandon', `--settlement=${ID}`])).toEqual({ error: '--apply and --abandon exclude each other.' });
  });

  it('refuses anything else', () => {
    expect(parseSettlementArguments(['--dry-run'])).toEqual({ error: 'Unknown argument: --dry-run' });
    expect(parseSettlementArguments(['--abandon', '--settlement=12'])).toEqual({
      error: '--settlement takes a settlement id (a UUID), got: 12',
    });
    expect(parseSettlementArguments([`--settlement=${ID}`])).toEqual({ error: '--settlement is given with --apply or --abandon only.' });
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
    expect(lines.at(-2)).toBe(
      '[orders stock-settlement] goods that came back and were not entered into stock have to be entered by hand after the settling.',
    );
    expect(lines.at(-1)).toBe(
      `[orders stock-settlement] preview only: no stock was written. The preview is kept until it is applied (--apply --settlement=${ID}) or abandoned (--abandon).`,
    );
  });
});

describe('describeSettlementApplied (issue #3898)', () => {
  const applied = {
    settlementId: ID,
    status: 'finished' as const,
    done: { consume: { allocations: 1, units: 2 }, free: { allocations: 1, units: 3 } },
    changedSincePreview: { allocations: 1, units: 3 },
    skipped: { allocations: 0, units: 0 },
    deltaByOutcome: { consume: { allocations: -1, units: -3 }, free: { allocations: 0, units: 0 } },
    differsFromPreview: true,
    products: [{ productId: 'p-1', onHandTaken: 2, reservedFreed: 5, orderableAdded: 3 }],
    digestSent: true,
  };

  it('names what was written, what changed since the preview, and how it differs from it', () => {
    const lines = describeSettlementApplied(applied);
    expect(lines[0]).toBe(`[orders stock-settlement] settlement ${ID} applied: finished`);
    expect(lines).toContain('[orders stock-settlement] consumed: 1 allocation(s), 2 piece(s) (preview -1 allocation(s), -3 piece(s))');
    expect(lines).toContain('[orders stock-settlement] reservation freed: 1 allocation(s), 3 piece(s)');
    expect(lines).toContain('[orders stock-settlement] changed since preview, left as it is: 1 allocation(s), 3 piece(s)');
    expect(lines).toContain('[orders stock-settlement] no longer open, left as it is: 0 allocation(s), 0 piece(s)');
    expect(lines).toContain('[orders stock-settlement] product p-1: on hand -2, reserved -5, can be ordered +3');
    expect(lines).toContain('[orders stock-settlement] the result differs from the preview: the figures above are the ones written.');
    expect(lines.at(-1)).toBe('[orders stock-settlement] low-stock digest: sent.');
  });

  it('says nothing differs when nothing does', () => {
    const lines = describeSettlementApplied({
      ...applied,
      changedSincePreview: { allocations: 0, units: 0 },
      deltaByOutcome: { consume: { allocations: 0, units: 0 }, free: { allocations: 0, units: 0 } },
      differsFromPreview: false,
    });
    expect(lines).toContain('[orders stock-settlement] consumed: 1 allocation(s), 2 piece(s)');
    expect(lines).toContain('[orders stock-settlement] the result equals the preview.');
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
    expect(describeSettlementRefusal({ refused: 'consume_on_sent_off', settlementId: ID, paused: true })).toBe(
      `[orders stock-settlement] orders.stock.consume_on_sent is off: settlement ${ID} is paused before its next batch. Switch it on and run --apply again to carry on.`,
    );
    expect(describeSettlementRefusal({ refused: 'inventory_off', settlementId: ID, paused: true })).toBe(
      `[orders stock-settlement] inventory is switched off: settlement ${ID} is paused before its next batch. Switch it on and run --apply again to carry on.`,
    );
    expect(describeSettlementRefusal({ refused: 'not_previewed', settlementId: ID, status: 'previewing' })).toBe(
      `[orders stock-settlement] settlement ${ID} is previewing: only a previewed settlement is applied, or one being applied carried on.`,
    );
    expect(describeSettlementRefusal({ refused: 'not_previewed', settlementId: ID, status: null })).toBe(
      `[orders stock-settlement] there is no settlement ${ID}.`,
    );
    expect(describeSettlementRefusal({ refused: 'abandoned', settlementId: ID })).toBe(
      `[orders stock-settlement] settlement ${ID} was abandoned while it was being prepared: nothing was written to the stock.`,
    );
  });
});
