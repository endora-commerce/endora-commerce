import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { moneySum } from '@endora-commerce/contracts';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { Refund } from '../entities/refund.entity.js';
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

/**
 * Issue #2787 — a return settled before the order's first VAT invoice is
 * corrected after it, as a complaint is, so its refund is deferred out of that
 * invoice's paid amount too. A legacy outcome — a return's `not_due` or an
 * opt-out (`not_requested`) — waits as well while the order has no VAT invoice
 * (Q-6), and is final once it has one.
 */
describe('ReturnRefundReadService.listForOrder — the refunds a correction will document (#2787)', () => {
  const cases = [
    { id: 'ret-await', orderId: ORDER, kind: 'return' },
    { id: 'ret-legacy', orderId: ORDER, kind: 'return' },
    { id: 'ret-optout', orderId: ORDER, kind: 'return' },
    { id: 'ret-issued', orderId: ORDER, kind: 'return' },
    { id: 'cmp-optout', orderId: ORDER, kind: 'complaint' },
    { id: 'cmp-legacy', orderId: ORDER, kind: 'complaint' },
  ];
  const refunds = [
    { id: 'f1', returnCaseId: 'ret-await', correctiveInvoiceOutcome: 'awaiting_invoice' },
    { id: 'f2', returnCaseId: 'ret-legacy', correctiveInvoiceOutcome: 'not_due' },
    { id: 'f3', returnCaseId: 'ret-optout', correctiveInvoiceOutcome: 'not_requested' },
    { id: 'f4', returnCaseId: 'ret-issued', correctiveInvoiceOutcome: 'issued' },
    { id: 'f5', returnCaseId: 'cmp-optout', correctiveInvoiceOutcome: 'not_requested' },
    { id: 'f6', returnCaseId: 'cmp-legacy', correctiveInvoiceOutcome: 'not_due' },
  ].map((r) => ({ ...r, resolutionType: 'refund', amount: '1.00', settlementState: 'issued' }));
  const em = {
    find: async (entity: unknown) => (entity === ReturnCase ? cases : entity === Refund ? refunds : []),
  } as unknown as EntityManager;

  it('defers every refund whose correction waits for the first invoice, a legacy one too', async () => {
    const read = new ReturnRefundReadService(() => em, async () => true);
    expect((await read.listForOrder(ORDER)).map((r) => r.awaitingCorrection === true)).toEqual([true, true, true, false, true, true]);
  });

  it("keeps a return's legacy outcome and an opt-out final once the order has its VAT invoice", async () => {
    const read = new ReturnRefundReadService(() => em, async () => false);
    expect((await read.listForOrder(ORDER)).map((r) => r.awaitingCorrection === true)).toEqual([true, false, false, false, false, true]);
  });
});

/**
 * Issue #2787 (PR 2) — a return case marked *Parcel refused — never delivered*.
 * The goods never reached the buyer, so the order's first VAT invoice leaves
 * them off (the #435 composition, now for these alone) and no correction
 * follows it: the quantities and the charges such a case gave back are
 * reported apart, flagged, and its `not_due` is final, never deferred.
 */
describe('ReturnRefundReadService — a refused parcel (#2787)', () => {
  const settled = (id: string, deliveryRefused: boolean, over: Record<string, unknown> = {}) => ({
    id,
    orderId: ORDER,
    kind: 'return',
    statusCode: 'resolved',
    resolutionType: 'refund',
    deliveryRefused,
    approvedDeliveryRefund: '0.00',
    approvedSurchargeRefund: '0.00',
    ...over,
  });
  const line = (id: string, returnCaseId: string, orderItemId: string, quantity: number, over: Record<string, unknown> = {}) => ({
    id,
    returnCaseId,
    orderItemId,
    quantity,
    approvedRefundAmount: '10.00',
    defaultRefundAmount: '10.00',
    defaultDiscountAmount: '0.00',
    ...over,
  });
  const cases = [
    settled('kept', false),
    settled('refused', true, { approvedDeliveryRefund: '9.99', approvedSurchargeRefund: '1.50' }),
    settled('refused-open', true, { statusCode: 'received', resolutionType: null }),
  ];
  const items = [
    line('i1', 'kept', 'A-line', 1, { defaultDiscountAmount: '1.00' }),
    line('i2', 'refused', 'A-line', 2, { defaultDiscountAmount: '2.00', approvedRefundAmount: '8.00' }),
    line('i3', 'refused', 'B-line', 1),
    line('i4', 'refused-open', 'B-line', 1),
  ];
  const refunds = [
    { id: 'f1', returnCaseId: 'kept', correctiveInvoiceOutcome: 'not_due' },
    { id: 'f2', returnCaseId: 'refused', correctiveInvoiceOutcome: 'not_due' },
  ].map((r) => ({ ...r, resolutionType: 'refund', amount: '1.00', settlementState: 'issued' }));
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) =>
      v && typeof v === 'object' && '$in' in v ? (v.$in as unknown[]).includes(row[k]) : row[k] === v,
    );
  const em = {
    find: async (entity: unknown, where: Record<string, unknown>) =>
      ((entity === ReturnCase ? cases : entity === ReturnCaseItem ? items : entity === Refund ? refunds : []) as Array<
        Record<string, unknown>
      >).filter((r) => matches(r, where)),
  } as unknown as EntityManager;

  it('reports what a refused parcel gave back in rows of its own, flagged', async () => {
    const read = new ReturnRefundReadService(() => em);
    expect(await read.listReturnedQuantities(ORDER)).toEqual([
      { orderItemId: 'A-line', quantity: 1, discount: '1.00', refund: '10.00', retained: '0.00' },
      { orderItemId: 'A-line', quantity: 2, discount: '2.00', refund: '10.00', retained: '2.00', deliveryRefused: true },
      { orderItemId: 'B-line', quantity: 1, discount: '0.00', refund: '10.00', retained: '0.00', deliveryRefused: true },
    ]);
  });

  it('reports the charges a refused parcel refunded, within the totals', async () => {
    const read = new ReturnRefundReadService(() => em);
    expect(await read.listRefundedCharges(ORDER)).toEqual({
      delivery: '9.99',
      surcharge: '1.50',
      deliveryRefused: { delivery: '9.99', surcharge: '1.50' },
    });
  });

  it("never defers a refused parcel's refund: its `not_due` is final, before the invoice too", async () => {
    const read = new ReturnRefundReadService(() => em, async () => true);
    expect((await read.listForOrder(ORDER)).map((r) => r.awaitingCorrection === true)).toEqual([true, false]);
  });
});

/**
 * Issue #2787 (PR 3) — damages are outside VAT: a debit note documents them,
 * never an invoice. The proforma and the first VAT invoice keep on the goods
 * only what was withheld as a fee (a line settled before 0.117.0 counts as
 * one), and the money a refund did not return because of damages is reported
 * with it, so the invoice reconciles what was paid (Q-2).
 */
describe('ReturnRefundReadService — damages (#2787, PR 3)', () => {
  const cases = [
    { id: 'r-damages', orderId: ORDER, kind: 'return', statusCode: 'resolved', resolutionType: 'refund', deliveryRefused: false },
    { id: 'r-fee', orderId: ORDER, kind: 'return', statusCode: 'resolved', resolutionType: 'refund', deliveryRefused: false },
  ];
  const line = (id: string, returnCaseId: string, orderItemId: string, over: Record<string, unknown>) => ({
    id,
    returnCaseId,
    orderItemId,
    quantity: 1,
    approvedRefundAmount: '8.00',
    defaultRefundAmount: '10.00',
    defaultDiscountAmount: '0.00',
    ...over,
  });
  const items = [
    line('d1', 'r-damages', 'A-line', { deductionKind: 'damages', deductionAmount: '2.00', deductionReason: 'Scratched' }),
    line('d2', 'r-damages', 'B-line', { approvedRefundAmount: '7.50', deductionKind: 'damages', deductionAmount: '2.50', deductionReason: 'Dented' }),
    line('f1', 'r-fee', 'A-line', { deductionKind: 'fee', deductionAmount: '2.00', deductionReason: 'Opened' }),
    // Settled before 0.117.0: no kind, a fee.
    line('l1', 'r-fee', 'B-line', { deductionKind: null, deductionAmount: null, deductionReason: null }),
  ];
  const refunds = [
    { id: 'f-d', returnCaseId: 'r-damages', correctiveInvoiceOutcome: 'issued' },
    { id: 'f-f', returnCaseId: 'r-fee', correctiveInvoiceOutcome: 'issued' },
  ].map((r) => ({ ...r, resolutionType: 'refund', amount: '15.50', settlementState: 'issued' }));
  const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) =>
      v && typeof v === 'object' && '$in' in v ? (v.$in as unknown[]).includes(row[k]) : row[k] === v,
    );
  const em = {
    find: async (entity: unknown, where: Record<string, unknown>) =>
      ((entity === ReturnCase ? cases : entity === ReturnCaseItem ? items : entity === Refund ? refunds : []) as Array<
        Record<string, unknown>
      >).filter((r) => matches(r, where)),
  } as unknown as EntityManager;

  it('keeps only fees as retained, a legacy line counting as one', async () => {
    const read = new ReturnRefundReadService(() => em);
    expect(await read.listReturnedQuantities(ORDER)).toEqual([
      { orderItemId: 'A-line', quantity: 2, discount: '0.00', refund: '20.00', retained: '2.00' },
      { orderItemId: 'B-line', quantity: 2, discount: '0.00', refund: '20.00', retained: '2.00' },
    ]);
  });

  it('reports the damages withheld by each refund, and none where there are none', async () => {
    const read = new ReturnRefundReadService(() => em);
    const out = await read.listForOrder(ORDER);
    expect(out[0]).toMatchObject({ amount: '15.50', damages: '4.50' });
    expect(out[1]).not.toHaveProperty('damages');
  });
});
