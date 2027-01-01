/**
 * The audit-state rule for `invoices` (`specs/conventions/audit-state.md` §6, D-288, #470).
 * An `Invoice` is `@TransitivelyScoped` under its Organization, so each audited action —
 * `invoice.issued`, `invoice.corrected` and `invoice.merge_reassign` — records numbers,
 * codes, ids and counts, never a buyer's name, tax id or address, a line's name, an amount
 * or the Organization anchor.
 *
 * Issuance, correction (issue #2474) and the merge batch each run through the real
 * `CommandBus`, which records into a recording port over an in-memory entity manager, seeded
 * with sentinels in every value-bearing field.
 */
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import type { OrderItemRecord, OrderReadPort, OrderRecord } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues, type AuditStateCarrier } from '@endora-commerce/test-kit/audit';
import { makeInvoiceMergeReassignCommand } from '../commands/invoice-merge-reassign.command.js';
import { Invoice } from '../entities/invoice.entity.js';
import { InvoiceLine } from '../entities/invoice-line.entity.js';
import { CorrectiveInvoiceProvider } from './corrective-invoice.js';
import { DebitNoteService } from './debit-note-service.js';
import { INVOICES_AUDIT_KEYS } from './invoice-audit-state.js';
import { InvoiceService } from './invoice-service.js';

const ORGANIZATION = randomUUID();
const SENTINELS = [
  ORGANIZATION,
  'S470-BUYER',
  'S470-COMPANY',
  'S470TAXID47',
  'S470-STREET',
  'S470-CITY',
  'S470-PRODUCT',
  'S470-LINE',
  'S470-CASE',
  470470.47,
  4704.7,
  470.47,
];

function expectClassifiedKeys(entries: readonly AuditStateCarrier[]): void {
  const keys: string[] = [];
  for (const entry of entries) {
    for (const state of [entry.stateBefore, entry.stateAfter]) keys.push(...Object.keys(state ?? {}));
  }
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys) expect(INVOICES_AUDIT_KEYS.has(key), key).toBe(true);
}

/** The real `CommandBus` over `em`, and every entry it records. */
function recordingBus(em: unknown) {
  const entries: RecordAuditInput[] = [];
  const bus = new CommandBus(
    { em: { fork: () => em } } as never,
    {
      recordWithin: (_em: unknown, input: RecordAuditInput) => {
        entries.push(structuredClone(input));
        return input as never;
      },
    } as never,
    new EventBus(),
  );
  return { entries, bus };
}

describe('invoices audit state carries names, never values (#470)', () => {
  it('invoice.issued records the number, the kind and ids only', async () => {
    let invoice: Record<string, unknown> | null = null;
    const lines: Array<Record<string, unknown>> = [];
    const create = (_entity: unknown, data: Record<string, unknown>) => {
      if ('ordinal' in data) {
        const line = { id: randomUUID(), ...data };
        lines.push(line);
        return line;
      }
      invoice = { id: randomUUID(), ...data };
      return invoice;
    };
    const tx = { create, persist: () => ({ flush: async () => {} }), flush: async () => {}, nativeDelete: async () => 0 };
    const em = {
      create,
      findOne: async (_entity: unknown, where: Record<string, unknown>) => (where['id'] === undefined ? null : invoice),
      find: async () => lines,
      transactional: async <T>(cb: (t: unknown) => Promise<T>): Promise<T> => cb(tx),
    } as unknown as EntityManager;
    const order = {
      id: 'ord-470',
      businessId: 'ORD-470',
      organizationId: ORGANIZATION,
      salesChannelId: 'ch-470',
      status: 'placed',
      paymentStatus: 'unpaid',
      billingAddress: {
        recipientName: 'S470-BUYER',
        companyName: 'S470-COMPANY',
        taxId: 'S470TAXID47',
        street: 'S470-STREET',
        postalCode: '47-047',
        city: 'S470-CITY',
        country: 'PL',
      },
      paymentMethodSnapshot: { code: 'transfer', name: 'Transfer', kind: 'bank_transfer' },
      subtotal: '470470.47',
      taxTotal: '0.00',
      discountTotal: '0.00',
      deliveryTotal: '0.00',
      total: '470470.47',
      currency: 'PLN',
    } as unknown as OrderRecord;
    const item = {
      id: 'oi-470',
      orderId: 'ord-470',
      productId: 'p-470',
      productSnapshot: { sku: 'SKU-470', name: 'S470-PRODUCT' },
      packagingUnitSnapshot: null,
      quantity: 1,
      unitPrice: '470470.47',
      taxRate: '0',
      lineTotal: '470470.47',
    } as unknown as OrderItemRecord;
    const audit = recordingBus(em);
    const service = new InvoiceService(
      () => em,
      { findById: async () => order, listItems: async () => [item] } as unknown as OrderReadPort,
      { next: async () => 'FV 470/2026' } as unknown as ConstructorParameters<typeof InvoiceService>[2],
      {
        resolve: async () => ({
          name: 'Seller',
          taxId: '9876543210',
          addressLine1: 'Seller 1',
          addressLine2: '',
          postalCode: '00-002',
          city: 'Warsaw',
          country: 'PL',
        }),
      } as unknown as ConstructorParameters<typeof InvoiceService>[3],
      audit.bus,
    );

    await withSystemScope('invoices audit sentinel test', () => service.issue('ord-470', 'invoice'));

    expectNoAuditValues(audit.entries, SENTINELS);
    expectClassifiedKeys(audit.entries);
    expect(audit.entries.map((e) => e.action)).toEqual(['invoice.issued']);
    expect(audit.entries[0]?.stateAfter).toEqual({
      number: 'FV 470/2026',
      kind: 'invoice',
      orderId: 'ord-470',
      salesChannelId: 'ch-470',
    });
  });

  it('invoice.corrected records counts and charge kinds, never what was credited', async () => {
    const invoices: Array<Record<string, unknown>> = [
      {
        id: 'inv-470',
        orderId: 'ord-470',
        organizationId: ORGANIZATION,
        kind: 'invoice',
        status: 'ready',
        currency: 'PLN',
        salesChannelId: null,
        total: '12770.47',
        saleDate: '2026-11-01',
        buyerSnapshot: { name: 'S470-BUYER', taxId: 'S470TAXID47', street: 'S470-STREET' },
        vatSummary: [
          { taxRate: '0', netTotal: '470.47', vatAmount: '0.00', grossTotal: '470.47' },
          { taxRate: '0.23', netTotal: '10000.00', vatAmount: '2300.00', grossTotal: '12300.00' },
        ],
      },
    ];
    const lines: Array<Record<string, unknown>> = [
      {
        invoiceId: 'inv-470',
        ordinal: 1,
        name: 'S470-LINE',
        unit: 'szt.',
        quantity: '10.000',
        unitNetPrice: '1000.0000',
        taxRate: '0.2300',
        netValue: '10000.00',
        grossValue: '12300.00',
        orderItemId: 'A',
        lineKind: 'goods',
      },
      {
        invoiceId: 'inv-470',
        ordinal: 2,
        name: 'S470-LINE delivery',
        unit: 'usł.',
        quantity: '1.000',
        unitNetPrice: '470.4700',
        taxRate: '0.0000',
        netValue: '470.47',
        grossValue: '470.47',
        orderItemId: null,
        lineKind: 'delivery',
      },
    ];
    const matches = (row: Record<string, unknown>, where: Record<string, unknown>) =>
      Object.entries(where).every(([k, v]) =>
        v && typeof v === 'object' && '$in' in v ? (v.$in as unknown[]).includes(row[k]) : row[k] === v,
      );
    const tableOf = (entity: unknown) => (entity === Invoice ? invoices : entity === InvoiceLine ? lines : []);
    const em = {
      findOne: async (entity: unknown, where: Record<string, unknown>) => tableOf(entity).find((r) => matches(r, where)) ?? null,
      find: async (entity: unknown, where: Record<string, unknown>) => tableOf(entity).filter((r) => matches(r, where)),
      create: (entity: unknown, data: Record<string, unknown>) => {
        const row = { id: randomUUID(), ...data };
        tableOf(entity).push(row);
        return row;
      },
      persist: () => ({ flush: async () => undefined }),
      flush: async () => undefined,
      transactional: async <T>(cb: (tx: unknown) => Promise<T>) => cb(em),
    };
    const audit = recordingBus(em);
    const provider = new CorrectiveInvoiceProvider(() => em as unknown as EntityManager, undefined, audit.bus);

    const result = await withSystemScope('invoices audit sentinel test', () => provider.createCorrection({
      orderId: 'ord-470',
      lines: [{ orderItemId: 'A', productName: 'S470-PRODUCT', quantity: 1, amount: 4704.7, basis: 'price_reduction' }],
      charges: { delivery: 470.47 },
      total: 4704.7 + 470.47,
      currency: 'PLN',
      caseReference: 'S470-CASE',
    }));

    expect(result.issued).toBe(true);
    expectNoAuditValues(audit.entries, SENTINELS);
    expectClassifiedKeys(audit.entries);
    expect(audit.entries.map((e) => e.action)).toEqual(['invoice.corrected']);
    expect(audit.entries[0]?.stateAfter).toMatchObject({
      orderId: 'ord-470',
      originalInvoiceId: 'inv-470',
      priceReductionLines: 1,
      chargeKinds: ['delivery'],
    });
  });

  it('invoice.merge_reassign records the merge and the moved ids only', async () => {
    const survivorId = randomUUID();
    const moved = [randomUUID(), randomUUID()];
    const em = {
      fork: () => em,
      transactional: async <T>(fn: (scoped: unknown) => Promise<T>) => fn(em),
      execute: async () => moved.map((id) => ({ id })),
    };
    const entries: RecordAuditInput[] = [];
    const bus = new CommandBus(
      { em } as never,
      {
        recordWithin: (_em: unknown, input: RecordAuditInput) => {
          entries.push(structuredClone(input));
          return input as never;
        },
      } as never,
      new EventBus(),
    );

    await withSystemScope('invoices audit sentinel test', () =>
      bus.run(
        makeInvoiceMergeReassignCommand({
          hostType: 'organization',
          mergeId: randomUUID(),
          survivorId,
          loserId: randomUUID(),
          hostContext: {},
          batchSize: 100,
        }),
      ),
    );

    expectNoAuditValues(entries, SENTINELS);
    expectClassifiedKeys(entries);
    expect(entries.map((e) => e.action)).toEqual(['invoice.merge_reassign']);
    expect(entries[0]?.stateAfter).toMatchObject({ moved: 2, ids: moved });
  });

  // Issue #2787 (PR 3) — a debit note documents damages a return withheld: its
  // entry names the note, the order, the case and how many lines, never the
  // amounts, the operator's reasons or the buyer.
  it('debit_note.issued records the number, ids and the line count only', async () => {
    const rows: Array<Record<string, unknown>> = [];
    const create = (_entity: unknown, data: Record<string, unknown>) => {
      const row = { id: randomUUID(), ...data };
      rows.push(row);
      return row;
    };
    const em = {
      create,
      findOne: async () => null,
      find: async () => [],
      persist: () => ({ flush: async () => {} }),
      flush: async () => {},
      transactional: async <T>(cb: (t: unknown) => Promise<T>): Promise<T> => cb(em),
    };
    const audit = recordingBus(em);
    const service = new DebitNoteService({
      emFactory: () => em as unknown as EntityManager,
      orders: {
        listItems: async () => [],
        findById: async () =>
          ({
            id: 'ord-470',
            businessId: 'ORD-470',
            organizationId: ORGANIZATION,
            salesChannelId: 'ch-470',
            currency: 'PLN',
            billingAddress: {
              recipientName: 'S470-BUYER',
              companyName: 'S470-COMPANY',
              taxId: 'S470TAXID47',
              street: 'S470-STREET',
              postalCode: '47-047',
              city: 'S470-CITY',
              country: 'PL',
            },
          }) as unknown as OrderRecord,
      },
      numbers: () => ({ next: async () => 'NK 470/2026' }),
      sellerSettings: {
        resolve: async () => ({
          legalName: 'Seller',
          taxId: '9876543210',
          addressLine1: 'Seller 1',
          addressLine2: '',
          postalCode: '00-002',
          city: 'Warsaw',
          country: 'PL',
        }),
      } as never,
      commandBus: audit.bus,
    });

    await withSystemScope('invoices audit sentinel test', () =>
      service.issueForReturn({
        returnCaseId: 'case-470',
        orderId: 'ord-470',
        currency: 'PLN',
        rmaNumber: 'S470-CASE',
        settledOn: '2026-12-21',
        lines: [{ orderItemId: 'oi-470', productName: 'S470-PRODUCT', amount: '470470.47', reason: 'S470-LINE' }],
      }),
    );

    expectNoAuditValues(audit.entries, SENTINELS);
    expectClassifiedKeys(audit.entries);
    expect(audit.entries.map((e) => [e.action, e.objectType])).toEqual([['debit_note.issued', 'debit_note']]);
    expect(audit.entries[0]?.stateAfter).toEqual({
      number: 'NK 470/2026',
      orderId: 'ord-470',
      returnCaseId: 'case-470',
      salesChannelId: 'ch-470',
      lineCount: 1,
    });
  });

  it('INVOICES_AUDIT_KEYS holds numbers, codes, ids and counts only', () => {
    for (const forbidden of ['organizationId', 'total', 'grossTotal', 'credited', 'charges', 'buyerSnapshot', 'name', 'taxId']) {
      expect(INVOICES_AUDIT_KEYS.has(forbidden), forbidden).toBe(false);
    }
  });
});
