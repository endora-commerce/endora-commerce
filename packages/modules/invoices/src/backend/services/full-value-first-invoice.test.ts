import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderItemRecord, OrderReadPort, OrderRecord, OrderReturnRefund } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { describe, expect, it } from 'vitest';

import { InvoiceService, type ReturnRefundsLookup } from './invoice-service.js';

/**
 * Issue #2787 (accountant's ruling of 2026-12-20) — the tax point is the
 * delivery, so the order's first VAT invoice documents the sale as it was
 * delivered: every line at its ordered quantity and full value, the whole
 * discount, the delivery and the surcharge, whatever came back before it. A
 * return settled before it is documented by the corrective invoice that
 * follows it. The proforma is a request for payment, not a VAT document, and
 * keeps showing what is still owed (#435, #854, #1364).
 */

function recordingEm(): { emFactory: () => EntityManager; lines: Array<Record<string, unknown>>; invoice: () => Record<string, unknown> | null } {
  const lines: Array<Record<string, unknown>> = [];
  let invoice: Record<string, unknown> | null = null;
  const create = (_entity: unknown, data: Record<string, unknown>): Record<string, unknown> => {
    if ('ordinal' in data) {
      const line = { id: `line-${lines.length + 1}`, ...data };
      lines.push(line);
      return line;
    }
    invoice = { id: '00000000-0000-4000-8000-278700000001', ...data };
    return invoice;
  };
  const tx = { create, persist: () => ({ flush: async () => {} }), flush: async () => {}, nativeDelete: async () => 0 };
  const em = {
    create,
    findOne: async (_entity: unknown, where: Record<string, unknown>) => (where['id'] === undefined ? null : invoice),
    find: async () => lines,
    transactional: async <T>(cb: (t: unknown) => Promise<T>): Promise<T> => cb(tx),
  } as unknown as EntityManager;
  return { emFactory: () => em, lines, invoice: () => invoice };
}

function runner(emFactory: () => EntityManager): Pick<CommandBus, 'run'> {
  return {
    run: <T>(command: Command<T>): Promise<T> =>
      emFactory().transactional(async (em) => {
        const outcome = await command.run({
          em,
          actor: { actorAdminUserId: null, impersonatedCustomerAccountId: null, kind: 'system' },
        });
        return outcome.result;
      }),
  };
}

/** Widget 3 × 10.00 and Gadget 1 × 20.00 at 23 %, a 5.00 discount, 10.00 delivery, a 2.00 surcharge: 68.50, paid. */
const order = {
  id: 'ord-2787',
  businessId: 'ORD-2787',
  organizationId: 'org-1',
  salesChannelId: 'ch-1',
  status: 'completed',
  paymentStatus: 'paid',
  billingAddress: {
    recipientName: 'Buyer',
    companyName: 'Buyer sp. z o.o.',
    taxId: '1234567890',
    street: 'Main 1',
    postalCode: '00-001',
    city: 'Warsaw',
    country: 'PL',
  },
  paymentMethodSnapshot: { code: 'transfer', name: 'Transfer', kind: 'bank_transfer', additionalPrice: 2 },
  subtotal: '50.00',
  taxTotal: '11.50',
  discountTotal: '5.00',
  deliveryTotal: '10.00',
  total: '68.50',
  currency: 'PLN',
} as unknown as OrderRecord;

const items = [
  {
    id: 'oi-1',
    orderId: order.id,
    productId: 'p-1',
    productSnapshot: { sku: 'SKU-1', name: 'Widget' },
    packagingUnitSnapshot: null,
    quantity: 3,
    unitPrice: '10.00',
    taxRate: '0.23',
    lineTotal: '36.90',
  },
  {
    id: 'oi-2',
    orderId: order.id,
    productId: 'p-2',
    productSnapshot: { sku: 'SKU-2', name: 'Gadget' },
    packagingUnitSnapshot: null,
    quantity: 1,
    unitPrice: '20.00',
    taxRate: '0.23',
    lineTotal: '24.60',
  },
] as unknown as OrderItemRecord[];

const readPort = { findById: async () => order, listItems: async () => items } as unknown as OrderReadPort;

/**
 * Everything came back before the invoice: both lines in full, the delivery and
 * the surcharge refunded by a consumer's withdrawal, 2.00 withheld on the
 * Gadget, and a complaint of 3.00 on the Widget. Every refund is still to be
 * documented by a correction.
 */
const allBack = (refunds: OrderReturnRefund[]): ReturnRefundsLookup => ({
  refundsFor: async () => refunds,
  returnedQuantitiesFor: async () => [
    { orderItemId: 'oi-1', quantity: 3, discount: '2.90', retained: '0.00' },
    { orderItemId: 'oi-2', quantity: 1, discount: '2.10', retained: '2.00' },
  ],
  refundedChargesFor: async () => ({ delivery: '10.00', surcharge: '2.00' }),
  priceReductionsFor: async () => [{ orderItemId: 'oi-1', gross: '3.00' }],
  unfinishedSettlementFor: async () => null,
  returnsTimeZoneFor: async () => 'UTC',
  issuePendingCorrections: async () => ({ issued: [], failed: [] }),
});

async function issued(kind: 'invoice' | 'proforma', returns: ReturnRefundsLookup) {
  const { emFactory, lines, invoice } = recordingEm();
  const service = new InvoiceService(
    emFactory,
    readPort,
    { next: async () => 'FV 1/2026' } as unknown as ConstructorParameters<typeof InvoiceService>[2],
    {
      resolve: async () => ({ name: 'Seller', taxId: '9876543210', addressLine1: 'S 1', addressLine2: '', postalCode: '00-002', city: 'Warsaw', country: 'PL' }),
    } as unknown as ConstructorParameters<typeof InvoiceService>[3],
    runner(emFactory),
    undefined,
    undefined,
    undefined,
    undefined,
    returns,
  );
  await withSystemScope('invoices full-value unit test', () => service.issue(order.id, kind));
  return {
    lines: lines.map((l) => [l['name'], l['quantity'], l['grossValue'], l['lineKind']]),
    invoice: invoice()!,
  };
}

describe('invoices — the first VAT invoice is issued at full value (#2787)', () => {
  const deferred = (amount: string): OrderReturnRefund => ({
    resolutionType: 'refund',
    amount,
    settlementState: 'issued',
    awaitingCorrection: true,
  });

  it('lists every line at its ordered quantity, the whole discount, the delivery and the surcharge', async () => {
    const { lines, invoice } = await issued('invoice', allBack([deferred('62.50'), deferred('3.00')]));
    expect(lines).toEqual([
      ['Widget', '3', '36.90', 'goods'],
      ['Gadget', '1', '24.60', 'goods'],
      ['Delivery', '1', '10.00', 'delivery'],
      ['Payment method surcharge', '1', '2.00', 'payment_surcharge'],
      ['Discount', '1', '-5.00', 'discount'],
    ]);
    // No `retained` and no `price_reduction` line on a VAT invoice.
    expect(lines.map((l) => l[3])).not.toContain('retained');
    expect(lines.map((l) => l[3])).not.toContain('price_reduction');
    // An order returned in full is invoiced, and the deferred refunds leave what was paid standing.
    expect([invoice['total'], invoice['paidTotal']]).toEqual(['68.50', '68.50']);
  });

  it('keeps the proforma showing what is still owed', async () => {
    const { lines } = await issued(
      'proforma',
      {
        ...allBack([]),
        returnedQuantitiesFor: async () => [{ orderItemId: 'oi-2', quantity: 1, discount: '2.10', retained: '2.00' }],
        refundedChargesFor: async () => ({ delivery: '0.00', surcharge: '0.00' }),
        priceReductionsFor: async () => [],
      },
    );
    expect(lines).toEqual([
      ['Widget', '3', '36.90', 'goods'],
      ['Retained on return: Gadget', '1', '2.00', 'retained'],
      ['Delivery', '1', '10.00', 'delivery'],
      ['Payment method surcharge', '1', '2.00', 'payment_surcharge'],
      ['Discount', '1', '-2.90', 'discount'],
    ]);
  });
});

/**
 * Issue #2787 (PR 2, accountant's ruling of 2026-12-20) — a parcel refused and
 * never delivered: there was no delivery, so no tax point, and the first VAT
 * invoice leaves those goods off. The #435 composition — the quantity less
 * what came back, the discount and the charges those cases carried back, what
 * was withheld as part of the price — now applies to them alone. Their refunds
 * are not deferred, so no correction follows. An order refused in full keeps
 * the refusal 0.116.0 gave an order returned in full.
 */
describe('invoices — a refused parcel stays off the first VAT invoice (#2787)', () => {
  const refused = (over: Partial<ReturnRefundsLookup> = {}): ReturnRefundsLookup => ({
    refundsFor: async () => [{ resolutionType: 'refund', amount: '27.70', settlementState: 'issued' }],
    returnedQuantitiesFor: async () => [
      // Delivered and given back: stays on the invoice, a correction follows.
      { orderItemId: 'oi-1', quantity: 1, discount: '1.00', retained: '0.00' },
      // Never delivered: off the invoice.
      { orderItemId: 'oi-1', quantity: 1, discount: '0.90', retained: '0.00', deliveryRefused: true },
      { orderItemId: 'oi-2', quantity: 1, discount: '2.10', retained: '0.00', deliveryRefused: true },
    ],
    refundedChargesFor: async () => ({
      delivery: '10.00',
      surcharge: '0.00',
      deliveryRefused: { delivery: '10.00', surcharge: '0.00' },
    }),
    priceReductionsFor: async () => [],
    unfinishedSettlementFor: async () => null,
    returnsTimeZoneFor: async () => 'UTC',
    issuePendingCorrections: async () => ({ issued: [], failed: [] }),
    ...over,
  });

  it('leaves the refused quantities, their discount and their charges off; keeps everything delivered at full value', async () => {
    const { lines } = await issued('invoice', refused());
    expect(lines).toEqual([
      ['Widget', '2', '24.60', 'goods'],
      ['Payment method surcharge', '1', '2.00', 'payment_surcharge'],
      ['Discount', '1', '-2.00', 'discount'],
    ]);
  });

  it('refuses an order refused in full, as an order returned in full was', async () => {
    const all = refused({
      returnedQuantitiesFor: async () => [
        { orderItemId: 'oi-1', quantity: 3, discount: '2.90', retained: '0.00', deliveryRefused: true },
        { orderItemId: 'oi-2', quantity: 1, discount: '2.10', retained: '0.00', deliveryRefused: true },
      ],
      refundedChargesFor: async () => ({
        delivery: '10.00',
        surcharge: '2.00',
        deliveryRefused: { delivery: '10.00', surcharge: '2.00' },
      }),
      refundsFor: async () => [{ resolutionType: 'refund', amount: '68.50', settlementState: 'pending_manual' }],
    });
    await expect(issued('invoice', all)).rejects.toMatchObject({
      statusCode: 422,
      code: 'INVOICE_ORDER_REFUNDED',
      details: { reason: 'returned_in_full' },
    });
  });

  it('keeps the proforma composing every return as before', async () => {
    const { lines } = await issued('proforma', refused({ refundsFor: async () => [] }));
    expect(lines).toEqual([
      ['Widget', '1', '12.30', 'goods'],
      ['Payment method surcharge', '1', '2.00', 'payment_surcharge'],
      ['Discount', '1', '-1.00', 'discount'],
    ]);
  });
});

describe('invoices — nothing withheld on a refused parcel is charged on the VAT invoice (#2787)', () => {
  it('never charges an amount withheld on a refused line on the VAT invoice: no retained line is composed for it', async () => {
    const withheld: ReturnRefundsLookup = {
      refundsFor: async () => [{ resolutionType: 'refund', amount: '25.70', settlementState: 'issued' }],
      returnedQuantitiesFor: async () => [
        { orderItemId: 'oi-1', quantity: 1, discount: '1.00', retained: '0.00' },
        { orderItemId: 'oi-1', quantity: 1, discount: '0.90', retained: '0.00', deliveryRefused: true },
        // The returns module refuses this combination; were a port to report it,
        // the goods still stay off and nothing is charged for what was withheld.
        { orderItemId: 'oi-2', quantity: 1, discount: '2.10', retained: '2.00', deliveryRefused: true },
      ],
      refundedChargesFor: async () => ({
        delivery: '10.00',
        surcharge: '0.00',
        deliveryRefused: { delivery: '10.00', surcharge: '0.00' },
      }),
      priceReductionsFor: async () => [],
      unfinishedSettlementFor: async () => null,
      returnsTimeZoneFor: async () => 'UTC',
      issuePendingCorrections: async () => ({ issued: [], failed: [] }),
    };
    const { lines } = await issued('invoice', withheld);
    expect(lines.map((l) => l[3])).not.toContain('retained');
    expect(lines).toEqual([
      ['Widget', '2', '24.60', 'goods'],
      ['Payment method surcharge', '1', '2.00', 'payment_surcharge'],
      ['Discount', '1', '-2.00', 'discount'],
    ]);
  });
});
