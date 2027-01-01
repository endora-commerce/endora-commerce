import { describe, expect, it } from 'vitest';
import {
  classifySentAllocations,
  CountWriteCache,
  earliestOf,
  readCountWrites,
  settledFigures,
  shortCountedRows,
  totalSentSettlement,
  type CountWriteAudit,
  type CompletedRun,
  type SettlementFacts,
  type SettlementRow,
} from './sent-stock-settlement.js';

/**
 * Issue #3898 — the rules that decide what settling a sent order does with each allocation, and
 * what the product's figures become. Pure; the reads that feed them are covered by
 * `backend/test/integration/inventory/sent-stock-settlement.test.ts`.
 */

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 1, 12, minute));
const WAREHOUSE = 'w1';

function facts(overrides: Partial<SettlementFacts> = {}): SettlementFacts {
  return {
    allocationId: 'a1',
    orderId: 'o1',
    orderItemId: 'i1',
    productId: 'p1',
    variantId: null,
    warehouseId: WAREHOUSE,
    units: 3,
    sentFrom: at(30),
    sentTo: at(30),
    leftToRun: false,
    countedKey: 'p1||w1',
    countedRowExists: true,
    countedPerVariant: false,
    lastCountWrite: null,
    ...overrides,
  };
}

function classify(list: SettlementFacts[], options: { run?: CompletedRun | null; auditFloor?: Date | null } = {}) {
  return classifySentAllocations(list, {
    runOf: () => options.run ?? null,
    auditFloor: options.auditFloor === undefined ? at(0) : options.auditFloor,
  });
}

describe('classifySentAllocations (issue #3898)', () => {
  it('leaves an allocation of an order a synchronising system confirmed to the run, whatever else holds', () => {
    expect(classify([facts({ leftToRun: true, lastCountWrite: at(40) })])).toEqual([
      { allocationId: 'a1', outcome: 'left_to_run', reason: 'left_to_stock_run' },
    ]);
  });

  it('lists an allocation whose row was counted by hand after it was sent, and after the last run', () => {
    expect(classify([facts({ lastCountWrite: at(30) })])).toEqual([
      { allocationId: 'a1', outcome: 'listed', reason: 'counted_by_hand_after_sent' },
    ]);
    expect(
      classify([facts({ lastCountWrite: at(50) })], { run: { snapshotAt: at(35), completedAt: at(40) } }),
    ).toEqual([{ allocationId: 'a1', outcome: 'listed', reason: 'counted_by_hand_after_sent' }]);
  });

  it('lists a hand count inside the window of an inexact sending', () => {
    expect(classify([facts({ sentFrom: at(10), sentTo: at(50), lastCountWrite: at(20) })])).toEqual([
      { allocationId: 'a1', outcome: 'listed', reason: 'counted_by_hand_after_sent' },
    ]);
  });

  it('frees the reservation only when the run after the sending read the stock after the pieces left', () => {
    expect(classify([facts()], { run: { snapshotAt: at(31), completedAt: at(32) } })).toEqual([
      { allocationId: 'a1', outcome: 'free', reason: 'run_snapshot_after_sent' },
    ]);
  });

  it('consumes when a run completed after the sending read the stock before the pieces left', () => {
    expect(classify([facts()], { run: { snapshotAt: at(29), completedAt: at(31) } })).toEqual([
      { allocationId: 'a1', outcome: 'consume', reason: 'run_snapshot_before_sent' },
    ]);
  });

  it('lists a run whose snapshot falls inside the window the order may have been sent in', () => {
    expect(
      classify([facts({ sentFrom: at(10), sentTo: at(50) })], { run: { snapshotAt: at(20), completedAt: at(55) } }),
    ).toEqual([{ allocationId: 'a1', outcome: 'listed', reason: 'run_snapshot_in_sent_window' }]);
    // The snapshot at the exact moment cannot tell before from after.
    expect(classify([facts()], { run: { snapshotAt: at(30), completedAt: at(31) } })).toEqual([
      { allocationId: 'a1', outcome: 'listed', reason: 'run_snapshot_in_sent_window' },
    ]);
  });

  it('judges a hand count before the last run by the run, the newer write', () => {
    expect(
      classify([facts({ lastCountWrite: at(35) })], { run: { snapshotAt: at(36), completedAt: at(37) } }),
    ).toEqual([{ allocationId: 'a1', outcome: 'free', reason: 'run_snapshot_after_sent' }]);
  });

  it('consumes when nothing was written since the sending, a run and a count before it included', () => {
    expect(
      classify([facts({ lastCountWrite: at(20) })], { run: { snapshotAt: at(10), completedAt: at(11) } }),
    ).toEqual([{ allocationId: 'a1', outcome: 'consume', reason: 'nothing_since_sent' }]);
  });

  it('lists an order that may have been sent before stock files were recorded, and one when the floor is unknown', () => {
    expect(classify([facts({ sentFrom: at(5), sentTo: at(30) })], { auditFloor: at(10) })).toEqual([
      { allocationId: 'a1', outcome: 'listed', reason: 'history_before_audit' },
    ]);
    expect(classify([facts()], { auditFloor: null })).toEqual([
      { allocationId: 'a1', outcome: 'listed', reason: 'history_before_audit' },
    ]);
  });

  it('lists a consume whose counted row is missing: it holds nothing to take', () => {
    expect(classify([facts({ countedRowExists: false })])).toEqual([{ allocationId: 'a1', outcome: 'listed', reason: 'on_hand_short' }]);
    // A free takes nothing off it.
    expect(classify([facts({ countedRowExists: false })], { run: { snapshotAt: at(31), completedAt: at(32) } })).toEqual([
      { allocationId: 'a1', outcome: 'free', reason: 'run_snapshot_after_sent' },
    ]);
  });

  describe('a row of a product counted per variant, which a run may leave alone', () => {
    const variantRow = (overrides: Partial<SettlementFacts> = {}) =>
      facts({ variantId: 'v1', countedKey: 'p1|v1|w1', countedPerVariant: true, ...overrides });

    it('is listed after a hand count since the sending, also when a later run completed: the run may not have written it', () => {
      // Sent at 30, counted at 35, a run that read the shelf at 20 completed at 40 naming only the product.
      expect(classify([variantRow({ lastCountWrite: at(35) })], { run: { snapshotAt: at(20), completedAt: at(40) } })).toEqual([
        { allocationId: 'a1', outcome: 'listed', reason: 'counted_by_hand_after_sent' },
      ]);
      expect(classify([variantRow({ lastCountWrite: at(35) })], { run: { snapshotAt: at(36), completedAt: at(40) } })).toEqual([
        { allocationId: 'a1', outcome: 'listed', reason: 'counted_by_hand_after_sent' },
      ]);
    });

    it('is listed, not freed, after a run that read the shelf after the sending', () => {
      expect(classify([variantRow()], { run: { snapshotAt: at(31), completedAt: at(32) } })).toEqual([
        { allocationId: 'a1', outcome: 'listed', reason: 'run_may_have_left_row' },
      ]);
    });

    it('is consumed after a run that read the shelf before the sending: right whether the run wrote it or not', () => {
      expect(classify([variantRow()], { run: { snapshotAt: at(29), completedAt: at(31) } })).toEqual([
        { allocationId: 'a1', outcome: 'consume', reason: 'run_snapshot_before_sent' },
      ]);
    });

    it('keeps a hand count before the sending to the rules a shared row follows', () => {
      expect(classify([variantRow({ lastCountWrite: at(20) })])).toEqual([{ allocationId: 'a1', outcome: 'consume', reason: 'nothing_since_sent' }]);
    });
  });
});

describe('shortCountedRows (issue #3898)', () => {
  it('names every counted row whose consumes take more than it holds, summed over every move', () => {
    const short = shortCountedRows(
      [
        { productId: 'p1', countedLevelId: 'r1', reservedLevelId: 'r1', outcome: 'consume', units: 3 },
        { productId: 'p1', countedLevelId: 'r1', reservedLevelId: 'r1', outcome: 'consume', units: 2 },
        { productId: 'p2', countedLevelId: 'r2', reservedLevelId: 'r2', outcome: 'consume', units: 9 },
      ],
      (id) => (id === 'r1' ? 4 : 9),
    );
    expect([...short]).toEqual(['r1']);
  });

  it('does not count a free, a listed or a left one towards what a row must hold', () => {
    const short = shortCountedRows(
      [
        { productId: 'p1', countedLevelId: 'r1', reservedLevelId: 'r1', outcome: 'free', units: 5 },
        { productId: 'p1', countedLevelId: 'r1', reservedLevelId: 'r1', outcome: 'listed', units: 5 },
        { productId: 'p1', countedLevelId: 'r1', reservedLevelId: 'r1', outcome: 'left_to_run', units: 5 },
      ],
      () => 0,
    );
    expect([...short]).toEqual([]);
  });
});

describe('totalSentSettlement (issue #3898)', () => {
  const row = (overrides: Partial<SettlementRow>): SettlementRow => ({
    id: 'r1',
    productId: 'p1',
    variantId: null,
    warehouseId: WAREHOUSE,
    onHand: 4,
    reserved: 6,
    retired: false,
    ...overrides,
  });

  it('leaves the consumes of a short row out of the figures, and names the row', () => {
    const answer = totalSentSettlement([row({}), row({ id: 'r2', warehouseId: 'w2', onHand: 10, reserved: 1 })], new Set(), [
      { productId: 'p1', countedLevelId: 'r1', reservedLevelId: 'r1', outcome: 'consume', units: 5 },
      { productId: 'p1', countedLevelId: 'r2', reservedLevelId: 'r2', outcome: 'consume', units: 1 },
    ]);
    expect(answer.shortLevelIds).toEqual(['r1']);
    expect(answer.products).toEqual([
      { productId: 'p1', onHandBefore: 14, onHandAfter: 13, reservedBefore: 7, reservedAfter: 6, orderableBefore: 9, orderableAfter: 9 },
    ]);
  });

  it('answers a product whose rows are all gone at zero', () => {
    expect(
      totalSentSettlement([], new Set(), [{ productId: 'p9', countedLevelId: null, reservedLevelId: null, outcome: 'free', units: 2 }]).products,
    ).toEqual([{ productId: 'p9', onHandBefore: 0, onHandAfter: 0, reservedBefore: 0, reservedAfter: 0, orderableBefore: 0, orderableAfter: 0 }]);
  });
});

describe('earliestOf (issue #3898)', () => {
  it('takes the earliest of more dates than a spread of arguments can hold', () => {
    const dates = Array.from({ length: 300_000 }, (_, index) => new Date(Date.UTC(2026, 0, 1) + (300_000 - index) * 1000));
    expect(earliestOf(dates)).toEqual(new Date(Date.UTC(2026, 0, 1) + 1000));
    expect(earliestOf([])).toBeNull();
  });
});

describe('settledFigures (issue #3898)', () => {
  const row = (overrides: Partial<SettlementRow>): SettlementRow => ({
    id: 'r1',
    productId: 'p1',
    variantId: null,
    warehouseId: WAREHOUSE,
    onHand: 10,
    reserved: 4,
    retired: false,
    ...overrides,
  });

  it('leaves what can be ordered alone for a consume, and raises it by the pieces of a free', () => {
    const rows = [row({ id: 'r1' })];
    const consumed = settledFigures(rows, new Set(), [{ outcome: 'consume', units: 3, countedRowId: 'r1', reservedRowId: 'r1' }]);
    expect(consumed).toEqual([
      { productId: 'p1', onHandBefore: 10, onHandAfter: 7, reservedBefore: 4, reservedAfter: 1, orderableBefore: 6, orderableAfter: 6 },
    ]);
    const freed = settledFigures(rows, new Set(), [{ outcome: 'free', units: 3, countedRowId: 'r1', reservedRowId: 'r1' }]);
    expect(freed).toEqual([
      { productId: 'p1', onHandBefore: 10, onHandAfter: 10, reservedBefore: 4, reservedAfter: 1, orderableBefore: 6, orderableAfter: 9 },
    ]);
  });

  it('takes on hand off the product row and reserved off the variant row of a product whose variants share stock', () => {
    const rows = [
      row({ id: 'own', onHand: 10, reserved: 0 }),
      row({ id: 'red', variantId: 'v-red', onHand: 0, reserved: 3 }),
    ];
    const figures = settledFigures(rows, new Set(), [
      { outcome: 'consume', units: 3, countedRowId: 'own', reservedRowId: 'red' },
    ]);
    expect(figures).toEqual([
      { productId: 'p1', onHandBefore: 10, onHandAfter: 7, reservedBefore: 3, reservedAfter: 0, orderableBefore: 7, orderableAfter: 7 },
    ]);
  });

  it('counts only the variants of a product that counts per variant, and never a retired row', () => {
    const rows = [
      row({ id: 'own', onHand: 50, reserved: 0 }),
      row({ id: 'red', variantId: 'v-red', onHand: 5, reserved: 2 }),
      row({ id: 'old', variantId: 'v-old', onHand: 9, reserved: 0, retired: true }),
    ];
    const figures = settledFigures(rows, new Set(['p1']), [
      { outcome: 'free', units: 2, countedRowId: 'red', reservedRowId: 'red' },
    ]);
    expect(figures).toEqual([
      { productId: 'p1', onHandBefore: 5, onHandAfter: 5, reservedBefore: 2, reservedAfter: 0, orderableBefore: 3, orderableAfter: 5 },
    ]);
  });

  it('clamps at 0 and never lets a warehouse that owes pieces take from another', () => {
    const rows = [
      row({ id: 'r1', onHand: 1, reserved: 5 }),
      row({ id: 'r2', warehouseId: 'w2', onHand: 4, reserved: 0 }),
    ];
    const figures = settledFigures(rows, new Set(), [{ outcome: 'free', units: 9, countedRowId: 'r1', reservedRowId: 'r1' }]);
    expect(figures).toEqual([
      { productId: 'p1', onHandBefore: 5, onHandAfter: 5, reservedBefore: 5, reservedAfter: 0, orderableBefore: 4, orderableAfter: 5 },
    ]);
  });

  it('changes nothing for what is left to the run or listed', () => {
    const rows = [row({ id: 'r1' })];
    const figures = settledFigures(rows, new Set(), [
      { outcome: 'listed', units: 3, countedRowId: 'r1', reservedRowId: 'r1' },
      { outcome: 'left_to_run', units: 3, countedRowId: 'r1', reservedRowId: 'r1' },
    ]);
    expect(figures).toEqual([
      { productId: 'p1', onHandBefore: 10, onHandAfter: 10, reservedBefore: 4, reservedAfter: 4, orderableBefore: 6, orderableAfter: 6 },
    ]);
  });
});

describe('readCountWrites (issue #3898)', () => {
  interface Entry {
    id: string;
    action: string;
    objectType: string;
    objectId: string;
    actedAt: Date;
    stateAfter: Record<string, unknown> | null;
  }
  /** An audit log that answers as the kernel's does: by ids, or one action newest first, paged. */
  function auditOf(entries: Entry[]): CountWriteAudit & { pages: number } {
    const log = {
      pages: 0,
      async findByObjectIds(input: { action: string; objectType: string; objectIds: readonly string[] }) {
        return entries
          .filter((e) => e.action === input.action && e.objectType === input.objectType && input.objectIds.includes(e.objectId))
          .sort((a, b) => a.actedAt.getTime() - b.actedAt.getTime());
      },
      async query(filter: { action?: string; after?: { actedAt: Date; id: string }; limit?: number }) {
        log.pages += 1;
        const sorted = entries
          .filter((e) => e.action === filter.action)
          .sort((a, b) => b.actedAt.getTime() - a.actedAt.getTime() || b.id.localeCompare(a.id));
        const after = filter.after;
        const rest = after
          ? sorted.filter((e) => e.actedAt < after.actedAt || (e.actedAt.getTime() === after.actedAt.getTime() && e.id < after.id))
          : sorted;
        return rest.slice(0, filter.limit ?? 100);
      },
    };
    return log as unknown as CountWriteAudit & { pages: number };
  }
  const entry = (id: string, action: string, objectType: string, objectId: string, minute: number, stateAfter: Record<string, unknown> | null = null): Entry => ({
    id,
    action,
    objectType,
    objectId,
    actedAt: at(minute),
    stateAfter,
  });

  it('takes the latest hand count of a product in a warehouse, and the latest split or share of a product', async () => {
    const writes = await readCountWrites(
      auditOf([
        entry('1', 'stock_level.adjust', 'stock_level', 'p1:w1', 10),
        entry('2', 'stock_level.adjust', 'stock_level', 'p1:w1', 20),
        entry('3', 'stock_level.adjust', 'stock_level', 'p1:w2', 40),
        entry('4', 'stock_level.split_product_stock', 'stock_level', 'p1', 15),
        entry('5', 'stock_level.share_product_stock', 'stock_level', 'p1', 25),
      ]),
      ['p1'],
      ['w1'],
      at(0),
    );
    expect(writes.lastWrite('p1', 'w1')).toEqual(at(25));
    expect(writes.lastWrite('p2', 'w1')).toBeNull();
  });

  it('takes a stock file of its warehouse, an import of the warehouses it names, and an import naming none as every warehouse', async () => {
    const audit = auditOf([
      entry('1', 'stock_level.bulk_import', 'bulk_operation', 'b1', 30, { warehouseId: 'w1' }),
      entry('2', 'stock_level.bulk_import', 'bulk_operation', 'b2', 50, { warehouseId: 'w9' }),
      entry('3', 'inventory.stock_levels.import', 'stock_level', 'i1', 35, { warehouseIds: ['w2'] }),
      entry('4', 'inventory.stock_levels.import', 'stock_level', 'i2', 20, { rows: 1 }),
    ]);
    const writes = await readCountWrites(audit, ['p1'], ['w1', 'w2', 'w3'], at(0));
    expect(writes.lastWrite('p1', 'w1')).toEqual(at(30));
    expect(writes.lastWrite('p1', 'w2')).toEqual(at(35));
    expect(writes.lastWrite('p1', 'w3')).toEqual(at(20));
  });

  it('stops reading files at the earliest moment that can matter, a page at a time', async () => {
    // 1200 stock files, one a second from minute 0: the newest at 19:59 past.
    const second = (index: number): Date => new Date(at(0).getTime() + index * 1000);
    const files = Array.from({ length: 1200 }, (_, index) => ({
      ...entry(String(index).padStart(5, '0'), 'stock_level.bulk_import', 'bulk_operation', `b${index}`, 0, { warehouseId: 'w1' }),
      actedAt: second(index),
    }));
    const audit = auditOf(files);
    const writes = await readCountWrites(audit, ['p1'], ['w1'], second(900));
    expect(writes.lastWrite('p1', 'w1')).toEqual(second(1199));
    // Newest first, 500 a page: the first page reaches back to second 700, past 900, so the files
    // take one page, and the imports, of which there are none, another.
    expect(audit.pages).toBe(2);
  });

  describe('with a cache kept across the batches of one run', () => {
    const second = (index: number): Date => new Date(at(0).getTime() + index * 1000);
    const file = (index: number, warehouseId = 'w1') => ({
      ...entry(`f${String(index).padStart(5, '0')}`, 'stock_level.bulk_import', 'bulk_operation', `b${index}`, 0, { warehouseId }),
      actedAt: second(index),
    });

    it('reads the history once, then only its head, and still sees a file written after it was filled', async () => {
      const log: Entry[] = Array.from({ length: 1200 }, (_, index) => file(index, 'w9'));
      const audit = auditOf(log);
      const cache = new CountWriteCache();

      expect((await readCountWrites(audit, ['p1'], ['w1'], second(0), cache)).lastWrite('p1', 'w1')).toBeNull();
      const filled = audit.pages;
      // Three pages of files back to the start, and one of imports.
      expect(filled).toBe(4);

      // A file of this warehouse, written after the cache was filled.
      log.push(file(5000, 'w1'));
      expect((await readCountWrites(audit, ['p1'], ['w1'], second(0), cache)).lastWrite('p1', 'w1')).toEqual(second(5000));
      // The head only: a page of files and one of imports.
      expect(audit.pages - filled).toBe(2);
    });

    it('reads further back when a later batch reaches before what it holds', async () => {
      const log: Entry[] = [file(10, 'w1'), file(1000, 'w2')];
      const audit = auditOf(log);
      const cache = new CountWriteCache();
      expect((await readCountWrites(audit, ['p1'], ['w1', 'w2'], second(500), cache)).lastWrite('p1', 'w1')).toBeNull();
      expect((await readCountWrites(audit, ['p1'], ['w1', 'w2'], second(0), cache)).lastWrite('p1', 'w1')).toEqual(second(10));
    });

    it('reads every new file of a history it held none of', async () => {
      const log: Entry[] = [];
      const audit = auditOf(log);
      const cache = new CountWriteCache();
      await readCountWrites(audit, ['p1'], ['w1'], second(0), cache);
      log.push(...Array.from({ length: 1200 }, (_, index) => file(index, index === 0 ? 'w1' : 'w9')));
      expect((await readCountWrites(audit, ['p1'], ['w1'], second(0), cache)).lastWrite('p1', 'w1')).toEqual(second(0));
    });

    it('answers no write before the batch asks from, although it holds one', async () => {
      const audit = auditOf([file(10, 'w1')]);
      const cache = new CountWriteCache();
      await readCountWrites(audit, ['p1'], ['w1'], second(0), cache);
      expect((await readCountWrites(audit, ['p1'], ['w1'], second(20), cache)).lastWrite('p1', 'w1')).toBeNull();
    });
  });
});
