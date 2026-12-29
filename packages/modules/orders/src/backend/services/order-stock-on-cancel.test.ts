import { describe, expect, it } from 'vitest';
import { stockOnCancelLines } from './order-stock-on-cancel.js';

const A = '00000000-0000-4000-8000-00000000c001';
const B = '00000000-0000-4000-8000-00000000c002';
const items = [
  { id: A, quantity: 2 },
  { id: B, quantity: 5 },
];
const base = { sent: true, switchedOn: true, consumed: null, hasSyncedReference: false, items };

/** Issue #3841 — what the cancel dialog of a sent order lists to add back by hand. */
describe('stockOnCancelLines', () => {
  it('lists nothing for an order that is not sent', () => {
    expect(stockOnCancelLines({ ...base, sent: false })).toBeNull();
  });

  it('lists nothing while the switch is off: a release gives back what is held, as before', () => {
    expect(stockOnCancelLines({ ...base, switchedOn: false })).toBeNull();
  });

  it('lists what the completed consume took off, line by line', () => {
    expect(
      stockOnCancelLines({ ...base, consumed: { consumed: 1, units: 2, leftToStockRun: 1, lines: [{ orderItemId: A, units: 2 }] } }),
    ).toEqual({ lines: [{ orderItemId: A, units: 2 }] });
  });

  it('lists nothing when the consume left every allocation to the ERP', () => {
    expect(stockOnCancelLines({ ...base, consumed: { consumed: 0, units: 0, leftToStockRun: 2, lines: [] } })).toBeNull();
  });

  it('lists the order lines when nothing was consumed yet — an order sent before the upgrade, or a consume still waiting', () => {
    expect(stockOnCancelLines(base)).toEqual({ lines: [{ orderItemId: A, units: 2 }, { orderItemId: B, units: 5 }] });
  });

  it('reads a consume completed while the switch was off as nothing consumed yet', () => {
    expect(stockOnCancelLines({ ...base, consumed: { consumed: 0, switchedOff: true } })).toEqual({
      lines: [{ orderItemId: A, units: 2 }, { orderItemId: B, units: 5 }],
    });
  });

  it('lists nothing for an order a system confirmed and nothing recorded: its runs may keep the stock', () => {
    expect(stockOnCancelLines({ ...base, hasSyncedReference: true })).toBeNull();
  });
});
