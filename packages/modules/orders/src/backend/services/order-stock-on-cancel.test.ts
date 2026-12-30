import { describe, expect, it } from 'vitest';
import { stockOnCancelLines } from './order-stock-on-cancel.js';

const A = '00000000-0000-4000-8000-00000000c001';
const B = '00000000-0000-4000-8000-00000000c002';
const items = [
  { id: A, quantity: 2 },
  { id: B, quantity: 5 },
];
const base = { sent: true, switchedOn: true, inventoryPresent: true, consumed: [], consumePending: false, hasSyncedReference: false, items };

/** Issue #3841 — what the cancel dialog of a sent order lists to add back by hand. */
describe('stockOnCancelLines', () => {
  it('lists nothing for an order that is not sent', () => {
    expect(stockOnCancelLines({ ...base, sent: false })).toBeNull();
  });

  it('lists nothing while the switch is off: a release gives back what is held, as before', () => {
    expect(stockOnCancelLines({ ...base, switchedOn: false })).toBeNull();
  });

  // The coordinator's review: a module that is off behaves as if never installed (Principle XVII).
  it('answers nothing while inventory is off, also while a consume is owed', () => {
    expect(stockOnCancelLines({ ...base, inventoryPresent: false, consumePending: true })).toBeNull();
    expect(
      stockOnCancelLines({ ...base, inventoryPresent: false, consumed: [{ consumed: 1, units: 2, leftToStockRun: 0, lines: [{ orderItemId: A, units: 2 }] }] }),
    ).toBeNull();
  });

  // The coordinator's ruling B: a cancel consumes first only what a consume still owes.
  const UNLISTED = { lines: [], unlisted: true };

  it('lists what the completed consumes took off, line by line, added up over every entry into sent', () => {
    expect(
      stockOnCancelLines({
        ...base,
        consumed: [
          { consumed: 1, units: 2, leftToStockRun: 1, lines: [{ orderItemId: A, units: 2 }] },
          { consumed: 0, units: 0, leftToStockRun: 0, lines: [] },
        ],
      }),
    ).toEqual({ lines: [{ orderItemId: A, units: 2 }] });
  });

  it('says the order was sent, with no list, when the consume left every allocation to the ERP', () => {
    expect(stockOnCancelLines({ ...base, consumed: [{ consumed: 0, units: 0, leftToStockRun: 2, lines: [] }] })).toEqual(UNLISTED);
  });

  it('lists the order lines while a consume is still owed: the cancel takes them off first', () => {
    expect(stockOnCancelLines({ ...base, consumePending: true })).toEqual({
      lines: [{ orderItemId: A, units: 2 }, { orderItemId: B, units: 5 }],
    });
  });

  it('says the order was sent, with no list, while a consume is owed for an order a system confirmed: its runs may keep the stock', () => {
    expect(stockOnCancelLines({ ...base, consumePending: true, hasSyncedReference: true })).toEqual(UNLISTED);
  });

  it('says the order was sent, with no list, when no consume was owed: sent before the upgrade, or placed sent; the cancel releases', () => {
    expect(stockOnCancelLines(base)).toEqual(UNLISTED);
  });

  it('says the order was sent, with no list, when its consume ran while the switch was off; the cancel releases', () => {
    expect(stockOnCancelLines({ ...base, consumed: [{ consumed: 0, switchedOff: true }] })).toEqual(UNLISTED);
  });

  it('says the order was sent, with no list, when it has no line left to name', () => {
    expect(stockOnCancelLines({ ...base, consumePending: true, items: [] })).toEqual(UNLISTED);
  });
});
