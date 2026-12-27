/**
 * Issue #2474 — issuing an invoice and issuing a correction are Commands
 * (Constitution XIII).
 *
 * `InvoiceService.issue` runs `invoice.issued` and
 * `CorrectiveInvoiceProvider.createCorrection` runs `invoice.corrected`
 * through the **real** `CommandBus` here, with a recording audit port and an
 * in-memory EntityManager. The bus writes the one entry, naming whoever is in
 * scope, on the transaction the document is written on; the services write
 * none by hand.
 *
 * An `Invoice` is `@TransitivelyScoped` under its Organization, so the entries
 * carry names only (`specs/conventions/audit-state.md` §6): the keys of
 * `INVOICES_AUDIT_KEYS`, which `invoice-audit-sentinels.test.ts` holds.
 */
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import type { OrderItemRecord, OrderReadPort, OrderRecord } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Invoice } from '../entities/invoice.entity.js';
import { InvoiceLine } from '../entities/invoice-line.entity.js';
import { CorrectiveInvoiceProvider } from './corrective-invoice.js';
import { InvoiceService } from './invoice-service.js';

const ADMIN_USER = randomUUID();
const ORGANIZATION = randomUUID();

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) =>
    value !== null && typeof value === 'object' && '$in' in value
      ? (value.$in as unknown[]).includes(row[key])
      : row[key] === value,
  );
}

/**
 * Two views of one store: the Command's transactional `em` (what the bus
 * forks) and the services' own `emFactory()`. A row written through the second
 * is counted, so a write made outside the Command's transaction shows.
 */
function memoryEms(stored: { invoices?: Row[]; lines?: Row[] } = {}) {
  const invoices: Row[] = [...(stored.invoices ?? [])];
  const lines: Row[] = [...(stored.lines ?? [])];
  const writesOutside: string[] = [];
  const tableOf = (entity: unknown): Row[] => (entity === Invoice ? invoices : entity === InvoiceLine ? lines : []);
  const findOne = async (entity: unknown, where: Row): Promise<Row | null> =>
    tableOf(entity).find((row) => matches(row, where)) ?? null;
  const find = async (entity: unknown, where: Row): Promise<Row[]> => tableOf(entity).filter((row) => matches(row, where));
  const insert = (entity: unknown, data: Row): Row => {
    const row = { id: randomUUID(), ...data };
    tableOf(entity).push(row);
    return row;
  };
  const tx = {
    findOne,
    find,
    create: insert,
    persist() {
      return this;
    },
    flush: async () => undefined,
    nativeDelete: async () => 0,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outsideTx = {
    findOne,
    find,
    create: (entity: unknown, data: Row) => {
      writesOutside.push('create');
      return insert(entity, data);
    },
    persist() {
      writesOutside.push('persist');
      return this;
    },
    flush: async () => {
      writesOutside.push('flush');
    },
  };
  const outside = {
    ...outsideTx,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(outsideTx),
  };
  return { invoices, lines, tx, outside, writesOutside };
}

/**
 * The real bus over the in-memory transaction. The object handed to the
 * services answers both shapes, so a service that still records by hand is
 * counted in `handWritten` rather than failing on a missing method.
 */
function harness(stored: { invoices?: Row[]; lines?: Row[] } = {}) {
  const ems = memoryEms(stored);
  const entries: RecordAuditInput[] = [];
  const handWritten: unknown[] = [];
  const auditPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
  };
  const bus = new CommandBus({ em: ems.tx } as never, auditPort as never, new EventBus());
  const commandBus = {
    run: bus.run.bind(bus),
    record: async (input: unknown) => {
      handWritten.push(structuredClone(input));
    },
  };
  return { ...ems, entries, handWritten, commandBus };
}

const order = {
  id: 'ord-2474',
  businessId: 'ORD-2474',
  organizationId: ORGANIZATION,
  salesChannelId: 'ch-2474',
  status: 'placed',
  paymentStatus: 'unpaid',
  billingAddress: {
    recipientName: 'Buyer',
    companyName: 'Buyer Ltd',
    taxId: '1231231230',
    street: 'Street 1',
    postalCode: '00-001',
    city: 'City',
    country: 'PL',
  },
  paymentMethodSnapshot: { code: 'transfer', name: 'Transfer', kind: 'bank_transfer' },
  subtotal: '100.00',
  taxTotal: '0.00',
  discountTotal: '0.00',
  deliveryTotal: '0.00',
  total: '100.00',
  currency: 'PLN',
} as unknown as OrderRecord;

const item = {
  id: 'oi-2474',
  orderId: 'ord-2474',
  productId: 'p-2474',
  productSnapshot: { sku: 'SKU-2474', name: 'Product' },
  packagingUnitSnapshot: null,
  quantity: 1,
  unitPrice: '100.00',
  taxRate: '0',
  lineTotal: '100.00',
} as unknown as OrderItemRecord;

function invoiceService(h: ReturnType<typeof harness>): InvoiceService {
  return new InvoiceService(
    () => h.outside as unknown as EntityManager,
    { findById: async () => order, listItems: async () => [item] } as unknown as OrderReadPort,
    { next: async () => 'FV 2474/2026' } as unknown as ConstructorParameters<typeof InvoiceService>[2],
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
    h.commandBus as never,
  );
}

/** An issued invoice of `ord-2474` with one goods line, the correction's original. */
function issuedOriginal(): { invoices: Row[]; lines: Row[] } {
  return {
    invoices: [
      {
        id: 'inv-2474',
        orderId: 'ord-2474',
        kind: 'invoice',
        status: 'ready',
        currency: 'PLN',
        salesChannelId: null,
        total: '123.00',
        saleDate: '2026-12-01',
        vatSummary: [{ taxRate: '0.23', netTotal: '100.00', vatAmount: '23.00', grossTotal: '123.00' }],
      },
    ],
    lines: [
      {
        invoiceId: 'inv-2474',
        ordinal: 1,
        name: 'Product',
        unit: 'szt.',
        quantity: '1.000',
        unitNetPrice: '100.0000',
        taxRate: '0.2300',
        netValue: '100.00',
        grossValue: '123.00',
        orderItemId: 'oi-2474',
        lineKind: 'goods',
      },
    ],
  };
}

function corrective(h: ReturnType<typeof harness>): CorrectiveInvoiceProvider {
  return new CorrectiveInvoiceProvider(() => h.outside as unknown as EntityManager, undefined, h.commandBus as never);
}

const CORRECTION = {
  orderId: 'ord-2474',
  lines: [{ orderItemId: 'oi-2474', productName: 'Product', quantity: 1, amount: 123 }],
  total: 123,
  currency: 'PLN',
  idempotencyKey: 'case-2474',
};

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'invoices command test', fn);
}

describe('issuing an invoice is a Command (#2474)', () => {
  it('records one `invoice.issued` entry naming the operator, on the transaction the invoice is written on', async () => {
    const h = harness();

    const detail = await asAdmin(() => invoiceService(h).issue('ord-2474', 'invoice', { issuedBy: ADMIN_USER }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'invoice.issued',
      objectType: 'invoice',
      objectId: detail.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { number: 'FV 2474/2026', kind: 'invoice', orderId: 'ord-2474', salesChannelId: 'ch-2474' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.invoices.map((r) => r['id'])).toEqual([detail.id]);
    expect(h.lines.every((l) => l['invoiceId'] === detail.id)).toBe(true);
  });

  it('an issuance with no operator in scope (the auto-issue reactor) records one entry naming nobody', async () => {
    const h = harness();

    const detail = await withSystemScope('invoices command test: auto-issue', () =>
      invoiceService(h).issue('ord-2474', 'invoice', { issuedBy: 'system' }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({ action: 'invoice.issued', objectId: detail.id, actorAdminUserId: null });
    expect(h.writesOutside).toEqual([]);
  });
});

describe('issuing a correction is a Command (#2474)', () => {
  it('records one `invoice.corrected` entry naming the operator, on the transaction the correction is written on', async () => {
    const h = harness(issuedOriginal());

    const result = await asAdmin(() => corrective(h).createCorrection(CORRECTION));

    if (!result.issued) throw new Error(`Expected a correction: ${result.reason}`);
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'invoice.corrected',
      objectType: 'invoice',
      objectId: result.invoiceId,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { orderId: 'ord-2474', originalInvoiceId: 'inv-2474', priceReductionLines: 0 },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.invoices.filter((r) => r['kind'] === 'correction').map((r) => r['id'])).toEqual([result.invoiceId]);
  });

  it('the same correction asked for again answers the issued one and records nothing more', async () => {
    const h = harness(issuedOriginal());

    const first = await asAdmin(() => corrective(h).createCorrection(CORRECTION));
    const again = await asAdmin(() => corrective(h).createCorrection(CORRECTION));

    expect(again).toEqual(first);
    expect(h.handWritten).toEqual([]);
    expect(h.entries.map((e) => e.action)).toEqual(['invoice.corrected']);
  });

  it('an order that was never invoiced gets no correction, and nothing is recorded', async () => {
    const h = harness();

    const result = await asAdmin(() => corrective(h).createCorrection(CORRECTION));

    expect(result).toEqual({ issued: false, reason: 'order_not_invoiced' });
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.invoices).toEqual([]);
  });
});
