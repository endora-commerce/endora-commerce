import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CorrectiveInvoiceInput, CorrectiveInvoicePort, OrderReturnContext } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import { Refund } from '../entities/refund.entity.js';
import { ReturnCorrectiveInvoiceService, type ReturnCorrectiveInvoiceServiceDeps } from './return-corrective-invoice-service.js';

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value && typeof value === 'object' && '$in' in (value as Row)) return ((value as { $in: unknown[] }).$in).includes(row[key]);
    return row[key] === value;
  });
}

/** An entity manager over three in-memory tables; `failOn` makes one read throw. */
function memoryEm(tables: Map<unknown, Row[]>, failOn?: (entity: unknown, where: Row) => boolean): () => EntityManager {
  const find = async (entity: unknown, where: Row) => {
    if (failOn?.(entity, where)) throw new Error('connection reset');
    return (tables.get(entity) ?? []).filter((row) => matches(row, where));
  };
  const em = {
    find,
    findOne: async (entity: unknown, where: Row) => (await find(entity, where))[0] ?? null,
    getConnection: () => ({
      transactional: async <T,>(work: (lock: unknown) => Promise<T>) => work({}),
      execute: async () => [],
    }),
  } as unknown as EntityManager;
  return () => em;
}

const ORDER = 'order-1';
const day = (d: number) => new Date(Date.UTC(2026, 11, d, 10));
/** The order's first VAT invoice, issued on 15 December. */
const INVOICED = { issuedAt: day(15) };

/** Widget (oi-1) 3 × 10.00 and Gadget (oi-2) 1 × 20.00, both at 23 %: 61.50 paid. */
const CONTEXT = {
  salesChannelId: 'channel-1',
  customerAccountId: 'cust-1',
  organizationId: 'org-1',
  payerOrganizationId: null,
  currency: 'PLN',
  completingStatusEnteredAt: day(1),
  placedAt: day(1),
  paymentMethodId: null,
  vatMethod: 'per_rate',
  productsPaidTotal: '61.50',
  discountTotal: '0.00',
  deliveryTotal: '0.00',
  paymentSurcharge: '0.00',
  lines: [
    { orderItemId: 'oi-1', productId: 'p-1', name: 'Widget', purchasedQty: 3, paidUnitAmount: 12.3, paidLineAmount: 36.9, unitNetPrice: '10.00', taxRate: '0.2300', returnableAtPurchase: true },
    { orderItemId: 'oi-2', productId: 'p-2', name: 'Gadget', purchasedQty: 1, paidUnitAmount: 24.6, paidLineAmount: 24.6, unitNetPrice: '20.00', taxRate: '0.2300', returnableAtPurchase: true },
  ],
} satisfies OrderReturnContext;

function complaintCase(id: string, over: Row = {}): Row {
  return {
    id,
    kind: 'complaint',
    orderId: ORDER,
    salesChannelId: 'channel-1',
    currency: 'PLN',
    rmaNumber: `RMA-${id}`,
    statusCode: 'resolved',
    resolutionType: 'refund',
    approvedDeliveryRefund: '0.00',
    approvedSurchargeRefund: '0.00',
    resolvedAt: day(10),
    ...over,
  };
}

const returnCase = (id: string, over: Row = {}): Row => complaintCase(id, { kind: 'return', ...over });

function refundRow(id: string, caseId: string, outcome: string, over: Row = {}): Row {
  return { id, returnCaseId: caseId, amount: '12.30', correctiveInvoiceOutcome: outcome, createdAt: day(10), ...over };
}

function itemRow(caseId: string, over: Row = {}): Row {
  return {
    id: `item-${caseId}`,
    returnCaseId: caseId,
    orderItemId: 'oi-1',
    productName: 'Widget',
    quantity: 1,
    approvedRefundAmount: '12.30',
    defaultRefundAmount: '12.30',
    defaultDiscountAmount: '0.00',
    ...over,
  };
}

function service(options: {
  tables: Map<unknown, Row[]>;
  failOn?: (entity: unknown, where: Row) => boolean;
  run?: (command: Command<unknown>) => Promise<unknown>;
  timeZone?: string;
  firstInvoice?: { issuedAt: Date } | null;
  refuse?: (input: CorrectiveInvoiceInput) => unknown;
}) {
  const issued: CorrectiveInvoiceInput[] = [];
  const invoiced = options.firstInvoice === undefined ? INVOICED : options.firstInvoice;
  const correctiveInvoice: CorrectiveInvoicePort = {
    createCorrection: async (input) => {
      const refusal = options.refuse?.(input);
      if (refusal) throw refusal;
      issued.push(input);
      if (!invoiced) return { issued: false, reason: 'order_not_invoiced' };
      return { issued: true, invoiceId: `inv-${input.idempotencyKey}`, number: `KOR/${input.idempotencyKey}`, status: 'ready' };
    },
    validateCorrection: async () => undefined,
    validateNoCorrection: async () => undefined,
  } as CorrectiveInvoicePort;
  const commands: Array<Command<unknown>> = [];
  const recorded: Array<{ objectId: string; after: unknown }> = [];
  const resolveTimeZone = vi.fn(async () => options.timeZone ?? 'Europe/Warsaw');
  const svc = new ReturnCorrectiveInvoiceService({
    emFactory: memoryEm(options.tables, options.failOn),
    commandBus: {
      run: async <T,>(command: Command<T>): Promise<T> => {
        commands.push(command as Command<unknown>);
        if (options.run) return (await options.run(command as Command<unknown>)) as T;
        // What the Command records, read off a refund row it finds in the tables.
        const em = {
          findOneOrFail: async (_entity: unknown, where: Row) => (options.tables.get(Refund) ?? []).find((r) => r['id'] === where['id']),
          flush: async () => undefined,
        };
        const outcome = await command.run({ em, actor: { kind: 'system' } } as never);
        recorded.push({ objectId: command.objectId as string, after: outcome.after });
        return outcome.result;
      },
    },
    correctiveInvoice,
    resolveTimeZone,
    orderContext: { getReturnContext: async () => CONTEXT },
    firstInvoice: async () => invoiced,
  } as unknown as ReturnCorrectiveInvoiceServiceDeps);
  return { svc, issued, commands, recorded, resolveTimeZone };
}

/**
 * Review of #2756 — what follows an order's first VAT invoice must never undo
 * it. Every failure of one case's correction, the recording of its outcome
 * included, is reported for that case in `failed`; the call itself resolves.
 */
describe('ReturnCorrectiveInvoiceService.issuePendingCorrectiveInvoices', () => {
  it('reports a case whose outcome cannot be recorded, and goes on with the next', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [complaintCase('c1'), complaintCase('c2')]],
      [Refund, [refundRow('r1', 'c1', 'awaiting_invoice'), refundRow('r2', 'c2', 'awaiting_invoice')]],
      [ReturnCaseItem, [itemRow('c1'), itemRow('c2')]],
    ]);
    const { svc, issued } = service({
      tables,
      run: async (command) => {
        if (command.objectId === 'c1') throw new Error('serialization failure');
        return undefined;
      },
    });

    await expect(svc.issuePendingCorrectiveInvoices(ORDER)).resolves.toEqual({
      issued: [{ returnCaseId: 'c2', invoiceId: 'inv-c2', number: 'KOR/c2' }],
      failed: [{ returnCaseId: 'c1', code: 'INTERNAL' }],
    });
    expect(issued.map((i) => i.idempotencyKey)).toEqual(['c1', 'c2']);
  });

  it("reports a case whose lines cannot be read the same way", async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [complaintCase('c1')]],
      [Refund, [refundRow('r1', 'c1', 'awaiting_invoice')]],
      [ReturnCaseItem, [itemRow('c1')]],
    ]);
    const { svc, issued } = service({ tables, failOn: (entity) => entity === ReturnCaseItem });

    await expect(svc.issuePendingCorrectiveInvoices(ORDER)).resolves.toEqual({
      issued: [],
      failed: [{ returnCaseId: 'c1', code: 'INTERNAL' }],
    });
    expect(issued).toEqual([]);
  });

  // Review of #2806 — a money case with no goods line (only rows written past
  // the API: every order case is filed with at least one line naming its order
  // line). Its correction would credit nothing, so it is never asked for: the
  // refund is recorded `failed` by the Command, with its own code, and the
  // other cases are corrected all the same.
  it.each([
    ['return', returnCase],
    ['complaint', complaintCase],
  ] as const)('records a %s with no line failed with RETURN_CORRECTION_NO_LINES, asking for no document', async (_kind, make) => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [make('c1'), returnCase('c2', { resolvedAt: day(11) })]],
      [Refund, [refundRow('r1', 'c1', 'awaiting_invoice'), refundRow('r2', 'c2', 'awaiting_invoice', { createdAt: day(11) })]],
      [ReturnCaseItem, [itemRow('c2')]],
    ]);
    const { svc, issued, recorded } = service({ tables });

    await expect(svc.issuePendingCorrectiveInvoices(ORDER)).resolves.toEqual({
      issued: [{ returnCaseId: 'c2', invoiceId: 'inv-c2', number: 'KOR/c2' }],
      failed: [{ returnCaseId: 'c1', code: 'RETURN_CORRECTION_NO_LINES' }],
    });
    expect(issued.map((i) => i.idempotencyKey)).toEqual(['c2']);
    expect(recorded.find((r) => r.objectId === 'c1')?.after).toMatchObject({ correctiveInvoice: 'failed' });
    expect(tables.get(Refund)!.find((r) => r['id'] === 'r1')!['correctiveInvoiceOutcome']).toBe('failed');
  });

  it('asks for a return with no goods line that refunds a charge: the correction credits the charge', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [returnCase('c1', { approvedDeliveryRefund: '15.99' })]],
      [Refund, [refundRow('r1', 'c1', 'awaiting_invoice', { amount: '15.99' })]],
      [ReturnCaseItem, []],
    ]);
    const { svc, issued } = service({ tables });

    await expect(svc.issuePendingCorrectiveInvoices(ORDER)).resolves.toEqual({
      issued: [{ returnCaseId: 'c1', invoiceId: 'inv-c1', number: 'KOR/c1' }],
      failed: [],
    });
    expect(issued).toEqual([expect.objectContaining({ lines: [], total: 15.99, charges: { delivery: 15.99 } })]);
  });

  // Issue #2787 (Q-6) — before the first VAT invoice nothing waives a
  // correction: a complaint 0.115.0 left on `not_due` and a return 0.116.0
  // left on `not_due` are both picked up after that invoice.
  it('picks up a complaint and a return left on `not_due`, and records both issued', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [complaintCase('c1'), returnCase('c2', { resolvedAt: day(11) })]],
      [Refund, [refundRow('r1', 'c1', 'not_due'), refundRow('r2', 'c2', 'not_due', { createdAt: day(11) })]],
      [ReturnCaseItem, [itemRow('c1'), itemRow('c2')]],
    ]);
    const { svc, issued, commands } = service({ tables });

    await expect(svc.issuePendingCorrectiveInvoices(ORDER)).resolves.toEqual({
      issued: [
        { returnCaseId: 'c1', invoiceId: 'inv-c1', number: 'KOR/c1' },
        { returnCaseId: 'c2', invoiceId: 'inv-c2', number: 'KOR/c2' },
      ],
      failed: [],
    });
    expect(issued.map((i) => i.idempotencyKey)).toEqual(['c1', 'c2']);
    expect(commands.map((c) => [c.action, c.objectId])).toEqual([
      ['return_case.corrective_invoice.record', 'c1'],
      ['return_case.corrective_invoice.record', 'c2'],
    ]);
  });

  it('picks up a refund the operator opted out of before the invoice (Q-6)', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [returnCase('c1'), complaintCase('c2', { resolvedAt: day(11) })]],
      [Refund, [refundRow('r1', 'c1', 'not_requested'), refundRow('r2', 'c2', 'not_requested', { createdAt: day(11) })]],
      [ReturnCaseItem, [itemRow('c1'), itemRow('c2', { orderItemId: 'oi-2', productName: 'Gadget' })]],
    ]);
    const { svc, issued } = service({ tables });

    const out = await svc.issuePendingCorrectiveInvoices(ORDER);
    expect(out.issued.map((i) => i.returnCaseId)).toEqual(['c1', 'c2']);
    expect(issued.map((i) => i.idempotencyKey)).toEqual(['c1', 'c2']);
  });

  it('corrects a return and a complaint settled before the invoice, oldest refund first', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [returnCase('ret', { resolvedAt: day(9) }), complaintCase('cmp', { resolvedAt: day(5) })]],
      [
        Refund,
        [
          refundRow('r-ret', 'ret', 'awaiting_invoice', { createdAt: day(9), amount: '24.60' }),
          refundRow('r-cmp', 'cmp', 'awaiting_invoice', { createdAt: day(5), amount: '3.00' }),
        ],
      ],
      [
        ReturnCaseItem,
        [
          itemRow('ret', { orderItemId: 'oi-2', productName: 'Gadget', approvedRefundAmount: '24.60', defaultRefundAmount: '24.60' }),
          itemRow('cmp', { approvedRefundAmount: '3.00' }),
        ],
      ],
    ]);
    const { svc, issued } = service({ tables });

    const out = await svc.issuePendingCorrectiveInvoices(ORDER);
    expect(out.failed).toEqual([]);
    expect(issued.map((i) => [i.idempotencyKey, i.total, i.lines.map((l) => l.basis)])).toEqual([
      ['cmp', 3, ['price_reduction']],
      ['ret', 24.6, ['returned_goods']],
    ]);
    expect(issued[1]).toMatchObject({ caseReference: 'RMA-ret', returnedOn: '2026-12-09' });
  });

  // Q-B — a line returned in full after a complaint on it: one correction.
  it('folds a complaint on a line returned in full into the return, and records it issued with that document', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [complaintCase('cmp', { resolvedAt: day(5) }), returnCase('ret', { resolvedAt: day(9) })]],
      [
        Refund,
        [
          refundRow('r-cmp', 'cmp', 'awaiting_invoice', { createdAt: day(5), amount: '4.60' }),
          refundRow('r-ret', 'ret', 'awaiting_invoice', { createdAt: day(9), amount: '20.00' }),
        ],
      ],
      [
        ReturnCaseItem,
        [
          itemRow('cmp', { orderItemId: 'oi-2', productName: 'Gadget', approvedRefundAmount: '4.60', defaultRefundAmount: '24.60' }),
          itemRow('ret', { orderItemId: 'oi-2', productName: 'Gadget', approvedRefundAmount: '20.00', defaultRefundAmount: '24.60' }),
        ],
      ],
    ]);
    const { svc, issued, recorded } = service({ tables });

    await expect(svc.issuePendingCorrectiveInvoices(ORDER)).resolves.toEqual({
      issued: [
        { returnCaseId: 'ret', invoiceId: 'inv-ret', number: 'KOR/ret' },
        { returnCaseId: 'cmp', invoiceId: 'inv-ret', number: 'KOR/ret' },
      ],
      failed: [],
    });
    expect(issued).toHaveLength(1);
    expect(issued[0]!.total).toBe(24.6);
    // The ceiling took the complaint money off the default: nothing was withheld, so no fee.
    expect(issued[0]!.lines).toEqual([
      {
        orderItemId: 'oi-2',
        productName: 'Gadget',
        quantity: 1,
        amount: 24.6,
        basis: 'returned_goods',
        includedComplaints: [{ caseReference: 'RMA-cmp', agreedOn: '2026-12-05' }],
      },
    ]);
    expect(recorded).toEqual([
      { objectId: 'ret', after: { refundId: 'r-ret', correctiveInvoice: 'issued', correctiveInvoiceId: 'inv-ret', trigger: 'invoice_issued' } },
      {
        objectId: 'cmp',
        after: {
          refundId: 'r-cmp',
          correctiveInvoice: 'issued',
          correctiveInvoiceId: 'inv-ret',
          trigger: 'invoice_issued',
          includedInReturnCaseIds: ['ret'],
        },
      },
    ]);
  });

  it('names the fee the operator withheld on a returned line, not the ceiling cut', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [complaintCase('cmp', { resolvedAt: day(5) }), returnCase('ret', { resolvedAt: day(9) })]],
      [
        Refund,
        [
          refundRow('r-cmp', 'cmp', 'awaiting_invoice', { createdAt: day(5), amount: '4.60' }),
          refundRow('r-ret', 'ret', 'awaiting_invoice', { createdAt: day(9), amount: '15.00' }),
        ],
      ],
      [
        ReturnCaseItem,
        [
          itemRow('cmp', { orderItemId: 'oi-2', productName: 'Gadget', approvedRefundAmount: '4.60', defaultRefundAmount: '24.60' }),
          itemRow('ret', { orderItemId: 'oi-2', productName: 'Gadget', approvedRefundAmount: '15.00', defaultRefundAmount: '24.60' }),
        ],
      ],
    ]);
    const { svc, issued } = service({ tables });

    await svc.issuePendingCorrectiveInvoices(ORDER);
    expect(issued[0]!.lines[0]).toMatchObject({ amount: 19.6, fee: { amount: 5 } });
    expect(issued[0]!.total).toBe(19.6);
  });

  // Issue #2787 (PR 3) — what the settlement stored beats the replay: damages
  // take the line to zero, a fee names the operator's reason.
  it('credits stored damages in full, and names a stored fee with its reason', async () => {
    const tables = (kind: string, reason: string) =>
      new Map<unknown, Row[]>([
        [ReturnCase, [complaintCase('cmp', { resolvedAt: day(5) }), returnCase('ret', { resolvedAt: day(9) })]],
        [
          Refund,
          [
            refundRow('r-cmp', 'cmp', 'awaiting_invoice', { createdAt: day(5), amount: '4.60' }),
            refundRow('r-ret', 'ret', 'awaiting_invoice', { createdAt: day(9), amount: '15.00' }),
          ],
        ],
        [
          ReturnCaseItem,
          [
            itemRow('cmp', { orderItemId: 'oi-2', productName: 'Gadget', approvedRefundAmount: '4.60', defaultRefundAmount: '24.60' }),
            itemRow('ret', {
              orderItemId: 'oi-2',
              productName: 'Gadget',
              approvedRefundAmount: '15.00',
              defaultRefundAmount: '24.60',
              deductionKind: kind,
              deductionAmount: '5.00',
              deductionReason: reason,
            }),
          ],
        ],
      ]);
    const damages = service({ tables: tables('damages', 'Scratched housing') });
    await damages.svc.issuePendingCorrectiveInvoices(ORDER);
    expect(damages.issued[0]!.lines[0]).toMatchObject({ amount: 24.6 });
    expect(damages.issued[0]!.lines[0]).not.toHaveProperty('fee');
    expect(damages.issued[0]!.total).toBe(24.6);

    const fee = service({ tables: tables('fee', 'Opened') });
    await fee.svc.issuePendingCorrectiveInvoices(ORDER);
    expect(fee.issued[0]!.lines[0]).toMatchObject({ amount: 19.6, fee: { amount: 5, reason: 'Opened' } });
    expect(fee.issued[0]!.total).toBe(19.6);
  });

  it('credits stored damages in full on a return settled after the invoice whose correction failed', async () => {
    const LATE = '00000000-0000-4000-8000-000000002791';
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [returnCase(LATE, { resolvedAt: day(20) })]],
      [Refund, [refundRow('r-late', LATE, 'failed', { createdAt: day(20), amount: '10.30' })]],
      [ReturnCaseItem, [itemRow(LATE, { approvedRefundAmount: '10.30', deductionKind: 'damages', deductionAmount: '2.00', deductionReason: 'Dented' })]],
    ]);
    const { svc, issued } = service({ tables });
    await expect(svc.issueForCase(LATE)).resolves.toMatchObject({ outcome: 'issued' });
    expect(issued[0]!.lines[0]).toMatchObject({ amount: 12.3 });
    expect(issued[0]!.lines[0]).not.toHaveProperty('fee');
    expect(issued[0]!.total).toBe(12.3);
  });

  it('records every refund a refused document carries as failed, and goes on', async () => {
    const tables = new Map<unknown, Row[]>([
      [
        ReturnCase,
        [complaintCase('cmp', { resolvedAt: day(5) }), returnCase('ret', { resolvedAt: day(9) }), returnCase('ret2', { resolvedAt: day(11) })],
      ],
      [
        Refund,
        [
          refundRow('r-cmp', 'cmp', 'awaiting_invoice', { createdAt: day(5), amount: '4.60' }),
          refundRow('r-ret', 'ret', 'awaiting_invoice', { createdAt: day(9), amount: '20.00' }),
          refundRow('r-ret2', 'ret2', 'awaiting_invoice', { createdAt: day(11) }),
        ],
      ],
      [
        ReturnCaseItem,
        [
          itemRow('cmp', { orderItemId: 'oi-2', productName: 'Gadget', approvedRefundAmount: '4.60', defaultRefundAmount: '24.60' }),
          itemRow('ret', { orderItemId: 'oi-2', productName: 'Gadget', approvedRefundAmount: '20.00', defaultRefundAmount: '24.60' }),
          itemRow('ret2'),
        ],
      ],
    ]);
    const { svc, recorded } = service({
      tables,
      refuse: (input) =>
        input.idempotencyKey === 'ret' ? new HttpError(422, 'INVOICE_CORRECTION_EXCEEDS_RATE_REMAINING', 'Too much.') : undefined,
    });

    await expect(svc.issuePendingCorrectiveInvoices(ORDER)).resolves.toEqual({
      issued: [{ returnCaseId: 'ret2', invoiceId: 'inv-ret2', number: 'KOR/ret2' }],
      failed: [
        { returnCaseId: 'ret', code: 'INVOICE_CORRECTION_EXCEEDS_RATE_REMAINING' },
        { returnCaseId: 'cmp', code: 'INVOICE_CORRECTION_EXCEEDS_RATE_REMAINING' },
      ],
    });
    expect(recorded.map((r) => [r.objectId, (r.after as { correctiveInvoice: string }).correctiveInvoice])).toEqual([
      ['ret', 'failed'],
      ['ret2', 'issued'],
      ['cmp', 'failed'],
    ]);
  });

  // Review of #2756, point 4 — the agreed date is the shop's calendar day.
  it("names the day the complaint was settled in the shop's time zone", async () => {
    const tables = new Map<unknown, Row[]>([
      // 00:30 on 1 December in Warsaw.
      [ReturnCase, [complaintCase('c1', { resolvedAt: new Date('2026-11-30T23:30:00.000Z') })]],
      [Refund, [refundRow('r1', 'c1', 'awaiting_invoice', { createdAt: new Date('2026-11-30T23:30:00.000Z') })]],
      [ReturnCaseItem, [itemRow('c1')]],
    ]);
    const { svc, issued, resolveTimeZone } = service({ tables, timeZone: 'Europe/Warsaw' });

    await svc.issuePendingCorrectiveInvoices(ORDER);
    expect(issued.map((i) => i.reductionAgreedOn)).toEqual(['2026-12-01']);
    expect(resolveTimeZone).toHaveBeenCalledWith('channel-1');
  });
});

/** Issue #2787 — *Issue corrective invoice* on a return case, and on a complaint folded into one. */
describe('ReturnCorrectiveInvoiceService.issueForCase (#2787)', () => {
  const RET = '00000000-0000-4000-8000-000000002787';
  const CMP = '00000000-0000-4000-8000-000000002788';

  function foldedIn(retOutcome: string, cmpOutcome: string) {
    return new Map<unknown, Row[]>([
      [ReturnCase, [complaintCase(CMP, { resolvedAt: day(5) }), returnCase(RET, { resolvedAt: day(9) })]],
      [
        Refund,
        [
          refundRow('r-cmp', CMP, cmpOutcome, { createdAt: day(5), amount: '4.60' }),
          refundRow('r-ret', RET, retOutcome, { createdAt: day(9), amount: '20.00' }),
        ],
      ],
      [
        ReturnCaseItem,
        [
          itemRow(CMP, { orderItemId: 'oi-2', productName: 'Gadget', approvedRefundAmount: '4.60', defaultRefundAmount: '24.60' }),
          itemRow(RET, { orderItemId: 'oi-2', productName: 'Gadget', approvedRefundAmount: '20.00', defaultRefundAmount: '24.60' }),
        ],
      ],
    ]);
  }

  it('issues a failed return correction from the return case', async () => {
    const { svc, issued } = service({ tables: foldedIn('failed', 'failed') });
    await expect(svc.issueForCase(RET)).resolves.toEqual({ outcome: 'issued', invoiceId: `inv-${RET}` });
    expect(issued.map((i) => [i.idempotencyKey, i.total])).toEqual([[RET, 24.6]]);
  });

  it('issues the return correction a failed complaint is folded into from the complaint', async () => {
    const { svc, issued, recorded } = service({ tables: foldedIn('failed', 'failed') });
    await expect(svc.issueForCase(CMP)).resolves.toEqual({ outcome: 'issued', invoiceId: `inv-${RET}` });
    expect(issued.map((i) => i.idempotencyKey)).toEqual([RET]);
    expect(recorded.map((r) => r.objectId)).toEqual([RET, CMP]);
  });

  it('answers that a return still waits while the order has no VAT invoice, a legacy one too', async () => {
    for (const outcome of ['awaiting_invoice', 'not_due', 'not_requested']) {
      const { svc, issued, commands } = service({ tables: foldedIn(outcome, 'awaiting_invoice'), firstInvoice: null });
      await expect(svc.issueForCase(RET)).resolves.toEqual({ outcome: 'awaiting_invoice', invoiceId: null });
      expect(issued).toEqual([]);
      expect(commands).toEqual([]);
    }
  });

  it('refuses a failed case with no line with RETURN_CORRECTION_NO_LINES, keeps it failed, and issues it once repaired', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [returnCase(RET, { resolvedAt: day(9) })]],
      [Refund, [refundRow('r-ret', RET, 'failed', { createdAt: day(9) })]],
      [ReturnCaseItem, []],
    ]);
    const { svc, issued, recorded } = service({ tables });
    await expect(svc.issueForCase(RET)).rejects.toMatchObject({
      statusCode: 422,
      code: 'RETURN_CORRECTION_NO_LINES',
      details: { returnCaseId: RET },
    });
    expect(issued).toEqual([]);
    expect(recorded.map((r) => r.after)).toEqual([expect.objectContaining({ correctiveInvoice: 'failed' })]);

    tables.get(ReturnCaseItem)!.push(itemRow(RET));
    await expect(svc.issueForCase(RET)).resolves.toEqual({ outcome: 'issued', invoiceId: `inv-${RET}` });
    expect(issued.map((i) => i.idempotencyKey)).toEqual([RET]);
  });

  it("leaves a return's `not_due` final once the order was invoiced", async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [returnCase(RET, { resolvedAt: day(9) })]],
      [Refund, [refundRow('r-ret', RET, 'not_due', { createdAt: day(9) })]],
      [ReturnCaseItem, [itemRow(RET)]],
    ]);
    const { svc, issued } = service({ tables });
    await expect(svc.issueForCase(RET)).rejects.toMatchObject({ statusCode: 409, code: 'INVALID_TRANSITION' });
    expect(issued).toEqual([]);
  });

  // Q-4 (a), owner — a 0.116.0 invoice left the returned line off, so the
  // complaint on it cannot be corrected here: the accountant corrects it.
  it('refuses a complaint on a line a return took off a 0.116.0 invoice, for a manual correction', async () => {
    const { svc, issued, commands } = service({ tables: foldedIn('not_due', 'failed') });
    await expect(svc.issueForCase(CMP)).rejects.toMatchObject({
      statusCode: 409,
      code: 'RETURN_CORRECTION_MANUAL_REQUIRED',
      details: expect.objectContaining({ returnCaseId: CMP }),
    });
    expect(issued).toEqual([]);
    expect(commands).toEqual([]);
  });
});

/**
 * Issue #2787 (PR 2) — a return case marked *Parcel refused — never delivered*
 * and settled before the order's first VAT invoice: the goods are left off
 * that invoice, so no correction follows it. Its `not_due` is final, never the
 * legacy outcome the issuance picks up, and the line it took off is shorter on
 * the invoice by what it took.
 */
describe('ReturnCorrectiveInvoiceService — a refused parcel (#2787)', () => {
  const REFUSED = '00000000-0000-4000-8000-000000002790';

  it('never corrects a refused parcel settled before the invoice, and corrects a delivered return beside it', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [returnCase('refused', { resolvedAt: day(3), deliveryRefused: true }), returnCase('ret', { resolvedAt: day(9) })]],
      [
        Refund,
        [
          refundRow('r-refused', 'refused', 'not_due', { createdAt: day(3), amount: '24.60' }),
          refundRow('r-ret', 'ret', 'awaiting_invoice', { createdAt: day(9) }),
        ],
      ],
      [
        ReturnCaseItem,
        [
          itemRow('refused', { orderItemId: 'oi-2', productName: 'Gadget', approvedRefundAmount: '24.60', defaultRefundAmount: '24.60' }),
          itemRow('ret'),
        ],
      ],
    ]);
    const { svc, issued, commands } = service({ tables });

    await expect(svc.issuePendingCorrectiveInvoices(ORDER)).resolves.toEqual({
      issued: [{ returnCaseId: 'ret', invoiceId: 'inv-ret', number: 'KOR/ret' }],
      failed: [],
    });
    expect(issued.map((i) => i.idempotencyKey)).toEqual(['ret']);
    expect(commands.map((c) => c.objectId)).toEqual(['ret']);
  });

  it('counts a line as returned in full against what the invoice lists of it, less the refused units', async () => {
    // Widget 3: 2 refused (off the invoice), a complaint on the third, then the third returned.
    const tables = new Map<unknown, Row[]>([
      [
        ReturnCase,
        [
          returnCase('refused', { resolvedAt: day(2), deliveryRefused: true }),
          complaintCase('cmp', { resolvedAt: day(5) }),
          returnCase('ret', { resolvedAt: day(9) }),
        ],
      ],
      [
        Refund,
        [
          refundRow('r-refused', 'refused', 'not_due', { createdAt: day(2), amount: '24.60' }),
          refundRow('r-cmp', 'cmp', 'awaiting_invoice', { createdAt: day(5), amount: '3.00' }),
          refundRow('r-ret', 'ret', 'awaiting_invoice', { createdAt: day(9), amount: '9.30' }),
        ],
      ],
      [
        ReturnCaseItem,
        [
          itemRow('refused', { quantity: 2, approvedRefundAmount: '24.60', defaultRefundAmount: '24.60' }),
          itemRow('cmp', { approvedRefundAmount: '3.00' }),
          itemRow('ret', { approvedRefundAmount: '9.30', defaultRefundAmount: '9.30' }),
        ],
      ],
    ]);
    const { svc, issued } = service({ tables });

    const out = await svc.issuePendingCorrectiveInvoices(ORDER);
    expect(out.failed).toEqual([]);
    expect(out.issued.map((i) => [i.returnCaseId, i.invoiceId]).sort()).toEqual([
      ['cmp', 'inv-ret'],
      ['ret', 'inv-ret'],
    ]);
    expect(issued.map((i) => i.idempotencyKey)).toEqual(['ret']);
    expect(issued[0]!.lines[0]).toMatchObject({ includedComplaints: [{ caseReference: 'RMA-cmp', agreedOn: '2026-12-05' }] });
  });

  it('answers that a refused parcel settled before the invoice has no correction pending, with or without an invoice', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [returnCase(REFUSED, { resolvedAt: day(3), deliveryRefused: true })]],
      [Refund, [refundRow('r-refused', REFUSED, 'not_due', { createdAt: day(3) })]],
      [ReturnCaseItem, [itemRow(REFUSED)]],
    ]);
    for (const firstInvoice of [null, INVOICED]) {
      const { svc, issued } = service({ tables, firstInvoice });
      await expect(svc.issueForCase(REFUSED)).rejects.toMatchObject({
        statusCode: 409,
        code: 'INVALID_TRANSITION',
        details: { code: 'corrective_invoice_not_pending' },
      });
      expect(issued).toEqual([]);
    }
  });

  it('issues a refused parcel settled after the invoice whose correction failed, saying so', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [returnCase(REFUSED, { resolvedAt: day(20), deliveryRefused: true })]],
      [Refund, [refundRow('r-refused', REFUSED, 'failed', { createdAt: day(20) })]],
      [ReturnCaseItem, [itemRow(REFUSED)]],
    ]);
    const { svc, issued } = service({ tables });
    await expect(svc.issueForCase(REFUSED)).resolves.toEqual({ outcome: 'issued', invoiceId: `inv-${REFUSED}` });
    expect(issued[0]).toMatchObject({ deliveryRefused: true, returnedOn: '2026-12-20' });
  });
});
