import { describe, expect, it } from 'vitest';
import { invoiceDetailSchema, invoiceLineKindSchema, type InvoiceDetail } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { Invoice } from '../entities/invoice.entity.js';
import { INVOICE_LINE_KINDS, InvoiceLine } from '../entities/invoice-line.entity.js';
import { InvoiceService } from './invoice-service.js';

/**
 * Issue #2663 — `buildDetail` publishes each line's `orderItemId` and
 * `lineKind`, which `invoice_lines` already stores. Without them a consumer of
 * `InvoiceDetail` (an e-invoice serializer, an ERP export) could tell which
 * goods line a `price_reduction` line reduces only from the line's name, which
 * a translation override can change.
 */

const INVOICE_ID = '00000000-0000-4000-8000-000000002663';
const ORDER_ID = '00000000-0000-4000-8000-000000002664';
const GOODS_ITEM = '00000000-0000-4000-8000-000000002665';
const OTHER_ITEM = '00000000-0000-4000-8000-000000002666';

function invoiceRow(kind: Invoice['kind']): Invoice {
  return {
    id: INVOICE_ID,
    orderId: ORDER_ID,
    origin: 'platform',
    kind,
    number: 'FV 1/2026',
    status: 'ready',
    currency: 'PLN',
    issuedAt: new Date('2026-12-17T10:00:00Z'),
    total: '113.16',
    taxTotal: '21.16',
    netTotal: '92.00',
    paidTotal: '0.00',
    vatSummary: null,
  } as unknown as Invoice;
}

function lineRow(over: Partial<InvoiceLine>): InvoiceLine {
  return {
    invoiceId: INVOICE_ID,
    unit: 'szt.',
    quantity: '1.000',
    unitNetPrice: '0.0000',
    taxRate: '0.2300',
    discountNet: '0.00',
    netValue: '0.00',
    grossValue: '0.00',
    orderItemId: null,
    lineKind: null,
    ...over,
  } as InvoiceLine;
}

const LINES: InvoiceLine[] = [
  lineRow({
    ordinal: 1,
    name: 'Widget',
    quantity: '2.000',
    unitNetPrice: '50.0000',
    netValue: '100.00',
    grossValue: '123.00',
    orderItemId: GOODS_ITEM,
    lineKind: 'goods',
  }),
  lineRow({
    ordinal: 2,
    name: 'Price reduction (complaint): Widget',
    quantity: '0.000',
    unitNetPrice: '-4.0000',
    netValue: '-8.00',
    grossValue: '-9.84',
    orderItemId: GOODS_ITEM,
    lineKind: 'price_reduction',
  }),
  lineRow({ ordinal: 3, name: 'Delivery', taxRate: '0.0000', lineKind: 'delivery' }),
  // Issued before #904: neither field recorded on a correction's goods line.
  lineRow({ ordinal: 4, name: 'Gadget', orderItemId: OTHER_ITEM, lineKind: null }),
];

function service(kind: Invoice['kind']): InvoiceService {
  const em = {
    findOne: async (entity: unknown, where: { id?: string }) =>
      entity === Invoice && where.id === INVOICE_ID ? invoiceRow(kind) : null,
    find: async (entity: unknown) => (entity === InvoiceLine ? LINES : []),
  };
  return new InvoiceService(
    () => em as never,
    { findById: async () => ({ id: ORDER_ID, businessId: 'ORD-1', organizationId: 'org-1' }) } as never,
    {} as never,
    {} as never,
    // Nothing here issues a document, so nothing runs a Command.
    {} as never,
  );
}

/** `buildDetail` checks the order's tenant scope; read as the system. */
function detailOf(kind: Invoice['kind']): Promise<InvoiceDetail> {
  return withSystemScope('invoices #2663 unit test', () => service(kind).buildDetail(INVOICE_ID));
}

describe('buildDetail — each line names its order item and its kind (#2663)', () => {
  for (const kind of ['invoice', 'proforma', 'correction'] as const) {
    it(`publishes orderItemId and lineKind on a ${kind}`, async () => {
      const detail = await detailOf(kind);
      expect(detail.lines.map((l) => [l.ordinal, l.orderItemId, l.lineKind])).toEqual([
        [1, GOODS_ITEM, 'goods'],
        [2, GOODS_ITEM, 'price_reduction'],
        [3, null, 'delivery'],
        [4, OTHER_ITEM, null],
      ]);
    });
  }

  it('lets a price reduction be matched to the goods line it reduces', async () => {
    const { lines } = await detailOf('invoice');
    const reduction = lines.find((l) => l.lineKind === 'price_reduction');
    const goods = lines.find((l) => l.lineKind === 'goods' && l.orderItemId === reduction?.orderItemId);
    expect(goods?.name).toBe('Widget');
  });

  it('builds a detail the published contract accepts', async () => {
    const detail = await detailOf('invoice');
    const parsed = invoiceDetailSchema.safeParse(detail);
    expect(parsed.success ? [] : parsed.error.issues.filter((i) => i.path[0] === 'lines')).toEqual([]);
  });

  it('stores exactly the kinds the contract publishes', () => {
    expect([...INVOICE_LINE_KINDS]).toEqual(invoiceLineKindSchema.options);
  });
});
