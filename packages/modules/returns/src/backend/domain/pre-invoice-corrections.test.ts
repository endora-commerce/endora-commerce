import { describe, expect, it } from 'vitest';
import { planPreInvoiceCorrections, type PlanCase } from './pre-invoice-corrections.js';

/**
 * Issue #2787 — the corrections the order's first VAT invoice is followed by.
 * That invoice charges every line at full value, so each return case settled
 * before it gets one correction, keyed by the case. When a line came back in
 * full before the invoice, the return case that completes it carries all the
 * complaint money of that line too, in one correction that takes the line to
 * zero (or to the fee withheld), and that complaint gets no correction of its
 * own for it (accountant's answer Q-B on #2757).
 */
const ORDER = 'order-1';
const at = (day: number, hour = 10) => new Date(Date.UTC(2026, 11, day, hour));

function kase(
  id: string,
  kind: 'return' | 'complaint',
  day: number,
  lines: PlanCase['lines'],
  over: Partial<PlanCase> = {},
): PlanCase {
  const amount = lines.reduce((sum, l) => sum + Number(l.approved), 0).toFixed(2);
  return {
    id,
    kind,
    orderId: ORDER,
    currency: 'PLN',
    rmaNumber: `RMA-${id}`,
    resolvedAt: at(day),
    refund: { id: `refund-${id}`, amount, createdAt: at(day), pending: true },
    lines,
    deliveryRefund: '0.00',
    surchargeRefund: '0.00',
    ...over,
  };
}

const line = (orderItemId: string, quantity: number, approved: string, over: Partial<PlanCase['lines'][number]> = {}) => ({
  orderItemId,
  productName: orderItemId === 'X' ? 'Widget' : 'Gadget',
  quantity,
  approved,
  discount: '0.00',
  withheld: '0.00',
  ...over,
});

/** Widget (X) 3 units, Gadget (Y) 1 unit. */
const ordered = new Map([
  ['X', 3],
  ['Y', 1],
]);
const plan = (cases: PlanCase[]) => planPreInvoiceCorrections({ cases, orderedQuantities: ordered, timeZone: 'Europe/Warsaw' });

describe('planPreInvoiceCorrections (#2787)', () => {
  it('a partial return: one correction for its units, naming the return and its day', () => {
    const out = plan([kase('r1', 'return', 10, [line('X', 1, '12.30')])]);
    expect(out.documents).toEqual([
      {
        caseId: 'r1',
        refundId: 'refund-r1',
        pending: true,
        carries: [],
        input: {
          orderId: ORDER,
          lines: [{ orderItemId: 'X', productName: 'Widget', quantity: 1, amount: 12.3, basis: 'returned_goods' }],
          total: 12.3,
          currency: 'PLN',
          idempotencyKey: 'r1',
          caseReference: 'RMA-r1',
          returnedOn: '2026-12-10',
        },
      },
    ]);
    expect(out.absorbed).toEqual([]);
    expect(out.manualCorrection).toEqual([]);
  });

  it('a line returned in full after a complaint: one correction carries both, the complaint none of its own', () => {
    const out = plan([
      kase('c1', 'complaint', 5, [line('Y', 1, '4.60')]),
      kase('r1', 'return', 10, [line('Y', 1, '20.00')]),
    ]);
    expect(out.documents.map((d) => [d.caseId, d.input.total, d.carries])).toEqual([
      ['r1', 24.6, [{ caseId: 'c1', refundId: 'refund-c1' }]],
    ]);
    expect(out.documents[0]!.input.lines).toEqual([
      {
        orderItemId: 'Y',
        productName: 'Gadget',
        quantity: 1,
        amount: 24.6,
        basis: 'returned_goods',
        includedComplaints: [{ caseReference: 'RMA-c1', agreedOn: '2026-12-05' }],
      },
    ]);
    expect(out.absorbed).toEqual([{ caseId: 'c1', refundId: 'refund-c1', carriedBy: ['r1'], ownDocument: false }]);
  });

  it('a line returned in full over two cases: the completing one carries the complaint money', () => {
    const out = plan([
      kase('c1', 'complaint', 4, [line('X', 1, '3.00')]),
      kase('r1', 'return', 6, [line('X', 2, '24.60')]),
      kase('r2', 'return', 9, [line('X', 1, '9.30')]),
    ]);
    expect(out.documents.map((d) => [d.caseId, d.input.total, d.input.lines.map((l) => l.amount)])).toEqual([
      ['r1', 24.6, [24.6]],
      ['r2', 12.3, [12.3]],
    ]);
    expect(out.documents[1]!.input.lines[0]!.includedComplaints).toEqual([{ caseReference: 'RMA-c1', agreedOn: '2026-12-04' }]);
    expect(out.documents[0]!.input.lines[0]).not.toHaveProperty('includedComplaints');
  });

  it('a complaint on two lines, one of them returned in full: its own correction for the other', () => {
    const out = plan([
      kase('c1', 'complaint', 5, [line('X', 1, '2.00'), line('Y', 1, '4.60')]),
      kase('r1', 'return', 10, [line('Y', 1, '20.00')]),
    ]);
    expect(out.documents.map((d) => [d.caseId, d.input.total, d.input.lines.map((l) => [l.orderItemId, l.amount, l.basis])])).toEqual([
      ['c1', 2, [['X', 2, 'price_reduction']]],
      ['r1', 24.6, [['Y', 24.6, 'returned_goods']]],
    ]);
    expect(out.documents[0]!.input).toMatchObject({ idempotencyKey: 'c1', caseReference: 'RMA-c1', reductionAgreedOn: '2026-12-05' });
    expect(out.absorbed).toEqual([{ caseId: 'c1', refundId: 'refund-c1', carriedBy: ['r1'], ownDocument: true }]);
  });

  it('a partial return leaves the complaint its price-reduction correction', () => {
    const out = plan([
      kase('c1', 'complaint', 5, [line('X', 1, '3.00')]),
      kase('r1', 'return', 10, [line('X', 1, '9.30')]),
    ]);
    expect(out.documents.map((d) => [d.caseId, d.input.total, d.carries])).toEqual([
      ['c1', 3, []],
      ['r1', 9.3, []],
    ]);
    expect(out.absorbed).toEqual([]);
  });

  it('names the fee withheld on a returned line, and keeps it out of the credit', () => {
    const out = plan([
      kase('c1', 'complaint', 5, [line('Y', 1, '4.60')]),
      kase('r1', 'return', 10, [line('Y', 1, '15.00', { withheld: '5.00' })]),
    ]);
    expect(out.documents[0]!.input.lines[0]).toEqual(
      expect.objectContaining({ amount: 19.6, fee: { amount: 5 }, includedComplaints: [{ caseReference: 'RMA-c1', agreedOn: '2026-12-05' }] }),
    );
    expect(out.documents[0]!.input.total).toBe(19.6);
  });

  // Issue #2787 (PR 3) — damages are outside VAT: the completing return takes
  // the line to zero, the complaint money folded in, and the debit note
  // documents the damages. A fee names the operator's reason.
  it('takes a line returned in full to zero when what was withheld on it is damages', () => {
    const out = plan([
      kase('c1', 'complaint', 5, [line('Y', 1, '4.60')]),
      kase('r1', 'return', 10, [line('Y', 1, '15.00', { withheld: '5.00', deductionKind: 'damages', deductionReason: 'Scratched' })]),
    ]);
    expect(out.documents[0]!.input.lines[0]).toEqual(
      expect.objectContaining({ amount: 24.6, includedComplaints: [{ caseReference: 'RMA-c1', agreedOn: '2026-12-05' }] }),
    );
    expect(out.documents[0]!.input.lines[0]).not.toHaveProperty('fee');
    expect(out.documents[0]!.input.total).toBe(24.6);
  });

  it("names the operator's reason for a fee", () => {
    const out = plan([kase('r1', 'return', 10, [line('X', 1, '8.00', { withheld: '2.00', deductionKind: 'fee', deductionReason: 'Opened' })])]);
    expect(out.documents[0]!.input.lines[0]).toEqual(expect.objectContaining({ amount: 8, fee: { amount: 2, reason: 'Opened' } }));
    expect(out.documents[0]!.input.total).toBe(8);
  });

  it('carries the order charges and the discount a consumer withdrawal refunds', () => {
    const out = plan([
      kase('r1', 'return', 10, [line('X', 3, '30.00', { discount: '6.90' }), line('Y', 1, '20.00')], {
        deliveryRefund: '10.00',
        refund: { id: 'refund-r1', amount: '60.00', createdAt: at(10), pending: true },
      }),
    ]);
    expect(out.documents[0]!.input).toMatchObject({
      total: 60,
      charges: { delivery: 10 },
      lines: [expect.objectContaining({ orderItemId: 'X', amount: 30, discount: 6.9 }), expect.objectContaining({ orderItemId: 'Y', amount: 20 })],
    });
  });

  it("names the return's day in the shop's time zone, as the complaint's", () => {
    // 23:30 UTC on 30 November is 00:30 on 1 December in Warsaw.
    const out = plan([kase('r1', 'return', 10, [line('X', 1, '12.30')], { resolvedAt: new Date('2026-11-30T23:30:00.000Z') })]);
    expect(out.documents[0]!.input.returnedOn).toBe('2026-12-01');
  });

  it('is the same plan whatever order the cases are read in', () => {
    const cases = [
      kase('c1', 'complaint', 5, [line('X', 1, '2.00'), line('Y', 1, '4.60')]),
      kase('r1', 'return', 10, [line('Y', 1, '20.00')]),
      kase('r2', 'return', 10, [line('X', 3, '30.00')]),
    ];
    expect(plan([...cases].reverse())).toEqual(plan(cases));
    // Two cases settled at the same moment are taken by id; the complaint is
    // folded into both, one line each, and has no correction of its own.
    expect(plan(cases).documents.map((d) => d.caseId)).toEqual(['r1', 'r2']);
    expect(plan(cases).absorbed).toEqual([{ caseId: 'c1', refundId: 'refund-c1', carriedBy: ['r1', 'r2'], ownDocument: false }]);
  });

  it('marks a document waiting only while one of its refunds waits', () => {
    const out = plan([
      kase('r1', 'return', 6, [line('X', 1, '12.30')], { refund: { id: 'refund-r1', amount: '12.30', createdAt: at(6), pending: false } }),
      kase('r2', 'return', 9, [line('X', 1, '12.30')]),
    ]);
    expect(out.documents.map((d) => [d.caseId, d.pending])).toEqual([
      ['r1', false],
      ['r2', true],
    ]);
  });

  it('does not fold in a complaint whose correction is already issued', () => {
    const out = plan([
      kase('c1', 'complaint', 5, [line('Y', 1, '4.60')], { refund: { id: 'refund-c1', amount: '4.60', createdAt: at(5), pending: false } }),
      kase('r1', 'return', 10, [line('Y', 1, '20.00')]),
    ]);
    expect(out.documents.map((d) => [d.caseId, d.input.total, d.carries])).toEqual([
      ['c1', 4.6, []],
      ['r1', 20, []],
    ]);
  });

  // Q-4 (owner, 2026-12-20) — invoiced under 0.116.0 net of the return, the
  // line is not on the invoice: such a complaint is for the accountant.
  it('names a waiting complaint on a line a final return took off the invoice for a manual correction', () => {
    const out = plan([
      kase('c1', 'complaint', 5, [line('Y', 1, '4.60')]),
      kase('r1', 'return', 10, [line('Y', 1, '20.00')], {
        refund: { id: 'refund-r1', amount: '20.00', createdAt: at(10), pending: false, final: true },
      }),
    ]);
    expect(out.manualCorrection).toEqual(['c1']);
    expect(out.documents.map((d) => [d.caseId, d.pending])).toEqual([['r1', false]]);
    expect(out.absorbed).toEqual([]);
  });

  // A retry: the completer's correction was issued, the complaint's recording
  // failed. The same document carries it again, under the same key.
  it('keeps a waiting complaint on the correction of a completer already issued', () => {
    const out = plan([
      kase('c1', 'complaint', 5, [line('Y', 1, '4.60')]),
      kase('r1', 'return', 10, [line('Y', 1, '20.00')], { refund: { id: 'refund-r1', amount: '20.00', createdAt: at(10), pending: false } }),
    ]);
    expect(out.manualCorrection).toEqual([]);
    expect(out.documents.map((d) => [d.caseId, d.pending, d.input.total])).toEqual([['r1', true, 24.6]]);
    expect(out.absorbed).toEqual([{ caseId: 'c1', refundId: 'refund-c1', carriedBy: ['r1'], ownDocument: false }]);
  });

  // Review of #2806 — a money case with no line (rows written past the API)
  // still gets its document, empty, so its caller refuses it and records it
  // failed rather than leaving it waiting unseen.
  it('keeps a document for a complaint with no line, so it is reported rather than left waiting', () => {
    const out = plan([kase('c1', 'complaint', 5, [], { refund: { id: 'refund-c1', amount: '4.60', createdAt: at(5), pending: true } })]);
    expect(out.documents.map((d) => [d.caseId, d.pending, d.input.lines, d.input.total])).toEqual([['c1', true, [], 0]]);
  });
});
