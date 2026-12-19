import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CorrectiveInvoiceInput, CorrectiveInvoicePort } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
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
  const em = {
    find: async (entity: unknown, where: Row) => {
      if (failOn?.(entity, where)) throw new Error('connection reset');
      return (tables.get(entity) ?? []).filter((row) => matches(row, where));
    },
  } as unknown as EntityManager;
  return () => em;
}

const ORDER = 'order-1';

function complaintCase(id: string, over: Row = {}): Row {
  return {
    id,
    kind: 'complaint',
    orderId: ORDER,
    salesChannelId: 'channel-1',
    currency: 'PLN',
    rmaNumber: `RMA-${id}`,
    approvedDeliveryRefund: '0.00',
    approvedSurchargeRefund: '0.00',
    resolvedAt: new Date('2026-12-10T10:00:00.000Z'),
    ...over,
  };
}

function refundRow(id: string, caseId: string, outcome: string): Row {
  return { id, returnCaseId: caseId, amount: '12.30', correctiveInvoiceOutcome: outcome, createdAt: new Date('2026-12-10T10:00:00.000Z') };
}

function itemRow(caseId: string): Row {
  return {
    id: `item-${caseId}`,
    returnCaseId: caseId,
    orderItemId: 'oi-1',
    productName: 'Widget',
    quantity: 1,
    approvedRefundAmount: '12.30',
    defaultDiscountAmount: '0.00',
  };
}

function service(options: {
  tables: Map<unknown, Row[]>;
  failOn?: (entity: unknown, where: Row) => boolean;
  run?: (command: Command<unknown>) => Promise<unknown>;
  timeZone?: string;
}) {
  const issued: CorrectiveInvoiceInput[] = [];
  const correctiveInvoice: CorrectiveInvoicePort = {
    createCorrection: async (input) => {
      issued.push(input);
      return { issued: true, invoiceId: `inv-${input.idempotencyKey}`, number: `KOR/${input.idempotencyKey}`, status: 'ready' };
    },
    validateCorrection: async () => undefined,
  } as CorrectiveInvoicePort;
  const commands: Array<Command<unknown>> = [];
  const resolveTimeZone = vi.fn(async () => options.timeZone ?? 'Europe/Warsaw');
  const svc = new ReturnCorrectiveInvoiceService({
    emFactory: memoryEm(options.tables, options.failOn),
    commandBus: {
      run: async <T,>(command: Command<T>): Promise<T> => {
        commands.push(command as Command<unknown>);
        return (options.run ? options.run(command as Command<unknown>) : undefined) as T;
      },
    },
    correctiveInvoice,
    resolveTimeZone,
  } as unknown as ReturnCorrectiveInvoiceServiceDeps);
  return { svc, issued, commands, resolveTimeZone };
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

  // The coordinator's ruling on point 3: 0.115.0 stored a complaint settled
  // before the invoice as `not_due`; it is picked up like `awaiting_invoice`.
  it('picks up a complaint refund 0.115.0 left on `not_due`, and records it issued', async () => {
    const tables = new Map<unknown, Row[]>([
      [ReturnCase, [complaintCase('c1'), { ...complaintCase('c2'), kind: 'return' }]],
      [Refund, [refundRow('r1', 'c1', 'not_due'), refundRow('r2', 'c2', 'not_due')]],
      [ReturnCaseItem, [itemRow('c1'), itemRow('c2')]],
    ]);
    const { svc, issued, commands } = service({ tables });

    await expect(svc.issuePendingCorrectiveInvoices(ORDER)).resolves.toEqual({
      issued: [{ returnCaseId: 'c1', invoiceId: 'inv-c1', number: 'KOR/c1' }],
      failed: [],
    });
    // The return on `not_due` is never asked for a correction.
    expect(issued.map((i) => i.idempotencyKey)).toEqual(['c1']);
    expect(commands.map((c) => [c.action, c.objectId])).toEqual([['return_case.corrective_invoice.record', 'c1']]);
  });

  // Review of #2756, point 4 — the agreed date is the shop's calendar day.
  it("names the day the complaint was settled in the shop's time zone", async () => {
    const tables = new Map<unknown, Row[]>([
      // 00:30 on 1 December in Warsaw.
      [ReturnCase, [complaintCase('c1', { resolvedAt: new Date('2026-11-30T23:30:00.000Z') })]],
      [Refund, [refundRow('r1', 'c1', 'awaiting_invoice')]],
      [ReturnCaseItem, [itemRow('c1')]],
    ]);
    const { svc, issued, resolveTimeZone } = service({ tables, timeZone: 'Europe/Warsaw' });

    await svc.issuePendingCorrectiveInvoices(ORDER);
    expect(issued.map((i) => i.reductionAgreedOn)).toEqual(['2026-12-01']);
    expect(resolveTimeZone).toHaveBeenCalledWith('channel-1');
  });
});
