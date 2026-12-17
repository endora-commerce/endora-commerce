import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { moneySum } from '@endora-commerce/contracts';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { complaintMoney, type OrderCases } from './default-refund-service.js';
import { ReturnRefundReadService } from './return-refund-read-service.js';

/**
 * Issue #1364 — `listPriceReductions` answers, per order line, the complaint
 * money an invoice issued afterwards takes off the goods: the same cases and
 * the same amounts the default refund counts against the line
 * (`caseDefaults`' `complaints`), so the invoice and the refunds never
 * disagree about one order. A complaint counts once its settlement is recorded
 * with a refund or a credit, whatever state the money is in; an unsettled,
 * rejected, cancelled, replaced or repaired one does not, and a return never.
 */
const ORDER = 'order-1';

type CaseRow = Pick<ReturnCase, 'id' | 'orderId' | 'kind' | 'statusCode' | 'resolutionType'>;
type ItemRow = Pick<ReturnCaseItem, 'id' | 'returnCaseId' | 'orderItemId' | 'quantity' | 'approvedRefundAmount' | 'defaultRefundAmount'>;

const kase = (
  id: string,
  kind: 'return' | 'complaint',
  resolutionType: 'refund' | 'credit' | 'replacement' | 'repair' | null,
  statusCode = 'resolved',
): CaseRow => ({
  id,
  orderId: ORDER,
  kind,
  statusCode,
  resolutionType,
});

let seq = 0;
const item = (returnCaseId: string, orderItemId: string, approved: string): ItemRow => ({
  id: `item-${String(++seq).padStart(3, '0')}`,
  returnCaseId,
  orderItemId,
  quantity: 1,
  approvedRefundAmount: approved,
  defaultRefundAmount: approved,
});

const CASES: CaseRow[] = [
  kase('c-refund', 'complaint', 'refund'),
  kase('c-credit', 'complaint', 'credit'),
  kase('c-replaced', 'complaint', 'replacement'),
  kase('c-repaired', 'complaint', 'repair'),
  kase('c-open', 'complaint', null, 'received'),
  kase('c-rejected', 'complaint', null, 'rejected'),
  kase('c-cancelled', 'complaint', null, 'cancelled'),
  kase('r-refund', 'return', 'refund'),
  kase('c-zero', 'complaint', 'refund'),
];

const ITEMS: ItemRow[] = [
  item('c-refund', 'B-line', '6.15'),
  item('c-credit', 'B-line', '2.00'),
  item('c-credit', 'A-line', '5.40'),
  item('c-replaced', 'B-line', '3.00'),
  item('c-repaired', 'A-line', '2.00'),
  item('c-open', 'A-line', '1.00'),
  item('c-rejected', 'B-line', '4.00'),
  item('c-cancelled', 'B-line', '4.00'),
  item('r-refund', 'B-line', '12.32'),
  item('c-zero', 'C-line', '0.00'),
];

/** An entity manager over the rows above, answering the two reads the service makes. */
function fakeEm(): EntityManager {
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) =>
      v && typeof v === 'object' && '$in' in v ? (v.$in as unknown[]).includes(row[k]) : row[k] === v,
    );
  const tableOf = (entity: unknown): Array<Record<string, unknown>> =>
    entity === ReturnCase ? (CASES as never) : entity === ReturnCaseItem ? (ITEMS as never) : [];
  return {
    find: async (entity: unknown, where: Record<string, unknown>) => tableOf(entity).filter((r) => matches(r, where)),
  } as unknown as EntityManager;
}

describe('ReturnRefundReadService.listPriceReductions (#1364)', () => {
  it('sums the approved amounts of complaints settled with a refund or a credit, per order line, whatever the money state', async () => {
    const read = new ReturnRefundReadService(() => fakeEm());
    expect(await read.listPriceReductions(ORDER)).toEqual([
      { orderItemId: 'A-line', gross: '5.40' },
      { orderItemId: 'B-line', gross: '8.15' },
    ]);
  });

  it('is the set and the amounts the default refund counts against the line', async () => {
    const read = new ReturnRefundReadService(() => fakeEm());
    const history: OrderCases = { cases: CASES as ReturnCase[], items: ITEMS as never };
    const perLine = new Map<string, string[]>();
    for (const c of complaintMoney(history)) perLine.set(c.orderItemId, [...(perLine.get(c.orderItemId) ?? []), c.amount]);
    const counted = [...perLine]
      .map(([orderItemId, amounts]) => ({ orderItemId, gross: moneySum(amounts) }))
      .filter((c) => Number(c.gross) > 0)
      .sort((a, b) => a.orderItemId.localeCompare(b.orderItemId));
    expect(await read.listPriceReductions(ORDER)).toEqual(counted);
  });

  it('answers nothing for an order without cases', async () => {
    const read = new ReturnRefundReadService(() => fakeEm());
    expect(await read.listPriceReductions('another-order')).toEqual([]);
  });
});
