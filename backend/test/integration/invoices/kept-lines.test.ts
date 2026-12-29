import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyDifference, moneySum } from '@endora-commerce/contracts';
import { CreditLimit, Invoice, InvoiceLine, Order, OrderItem, Payment, Refund, ReturnCase, ReturnCaseItem } from '../../helpers/package-entities.js';
import type { RefundRow } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, setSellerSettings } from './helpers.js';
import { CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, withDeductionReasons } from '../returns/helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

interface IssuedInvoice {
  grossTotal: number;
  paidTotal: number;
  amountDue: number;
  overpayment: number;
  lines: Array<{ name: string; quantity: number; unitNetPrice: number; netValue: number; grossValue: number }>;
  vatSummary: Array<{ taxRate: number; netTotal: number; vatAmount: number; grossTotal: number }>;
}

let CH: string;

/** What a complaint settled with money before any invoice records (#2754). */
const AWAITING_INVOICE = 'awaiting_invoice' as string as RefundRow['correctiveInvoiceOutcome'];

/**
 * Issue #435 listed only the lines the buyer kept on an invoice issued after a
 * return was settled. Issue #2787 (accountant's ruling of 2026-12-20)
 * supersedes it for the VAT invoice: the tax point was the delivery, so the
 * order's first VAT invoice documents the sale as delivered — every line at
 * its ordered quantity, the whole discount, the delivery — and each return
 * settled with a refund or a credit before it, whether or not the money has
 * been paid out, is documented by a corrective invoice issued straight after
 * it. The invoice less its corrections is what was paid less what was
 * refunded. A replacement or a repair changes nothing, and with `returns`
 * switched off nothing can say what came back, so no correction follows. The
 * proforma, no VAT document, still lists the kept lines.
 */
describe('invoices — an invoice issued after a return is at full value, and corrected (#435, #2787)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-kept');
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    await h.settings.adminService.setValueForSubset(
      'invoices.numbering.invoice.pattern',
      ['inv-kept'],
      'FVKEPT {seq}/{YYYY}',
      null,
      { actorAdminUserId: '00000000-0000-0000-0000-000000000000' },
    );
    // The credit resolution tops up the organization's grant; without one it
    // stays `pending_manual`.
    const em = h.em().fork();
    if (!(await em.findOne(CreditLimit, { organizationId: TEST_ORGANIZATION_ID }))) {
      em.create(CreditLimit, { organizationId: TEST_ORGANIZATION_ID, grantedAmount: '500.00', currency: 'PLN' });
      await em.flush();
    }
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /**
   * A completed, paid order placed under the per-rate VAT method, the way
   * `OrderService.placeOrder` writes one. Two lines at 23 %: 3 × 10.00 (gross
   * 36.90) and 1 × 20.00 (gross 24.60); 50.00 net, 11.50 VAT, 61.50 total,
   * less `discountTotal` taken off the gross.
   */
  /** Issue #2787 (PR 3) — a settlement's lines, each reduced return line with its reason. */
  const reasoned = <L extends { returnCaseItemId: string; approvedRefundAmount: number }>(caseId: string, lines: L[], movesMoney: boolean) =>
    movesMoney ? withDeductionReasons(h, caseId, lines) : Promise.resolve(lines);

  async function seedOrder(
    opts: { deliveryTotal?: string; discountTotal?: string; kind?: 'bank_transfer' | 'gateway' } = {},
  ): Promise<{ orderId: string; widget: string; gadget: string }> {
    const em = h.em().fork();
    const delivery = opts.deliveryTotal ?? '0.00';
    const discount = opts.discountTotal ?? '0.00';
    const order = em.create(Order, {
      organizationId: TEST_ORGANIZATION_ID,
      placedByCustomerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: CH,
      status: 'completed',
      paymentStatus: 'paid',
      vatMethod: 'per_rate',
      deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
      billingAddress: {
        recipientName: 'Jan Kowalski',
        street: 'ul. Testowa 1',
        city: 'Warszawa',
        postalCode: '00-002',
        country: 'PL',
        companyName: 'Example Buyer Sp. z o.o.',
        taxId: '1231231230',
      },
      deliveryMethodId: randomUUID(),
      deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 0 },
      paymentMethodId: randomUUID(),
      paymentMethodSnapshot: { code: 'pm', name: 'Przelew', kind: opts.kind ?? 'bank_transfer' },
      subtotal: '50.00',
      taxTotal: '11.50',
      deliveryTotal: delivery,
      discountTotal: discount,
      total: ((6150 + Math.round(Number(delivery) * 100) - Math.round(Number(discount) * 100)) / 100).toFixed(2),
      currency: 'PLN',
      placedAt: new Date(),
    });
    await em.persist(order).flush();
    const widget = em.create(OrderItem, {
      orderId: order.id,
      productId: randomUUID(),
      productSnapshot: { sku: 'KEPT-1', name: 'Widget', primaryAssetUrl: null },
      quantity: 3,
      position: 0,
      unitPrice: '10.00',
      taxRate: '0.2300',
      lineTotal: '36.90',
    });
    const gadget = em.create(OrderItem, {
      orderId: order.id,
      productId: randomUUID(),
      productSnapshot: { sku: 'KEPT-2', name: 'Gadget', primaryAssetUrl: null },
      quantity: 1,
      position: 1,
      unitPrice: '20.00',
      taxRate: '0.2300',
      lineTotal: '24.60',
    });
    await em.persist([widget, gadget]).flush();
    return { orderId: order.id, widget: widget.id, gadget: gadget.id };
  }

  /**
   * A completed, paid per-rate order of one line, 3 × 10.01 at 23 %: 30.03 net,
   * 6.91 VAT, 36.94 gross, less `discount` taken off the gross.
   */
  async function seedTenOhOne(discount = '0.00'): Promise<{ orderId: string; item: string }> {
    const em = h.em().fork();
    const total = (Math.round(36.94 * 100) - Math.round(Number(discount) * 100)) / 100;
    const order = em.create(Order, {
      organizationId: TEST_ORGANIZATION_ID,
      placedByCustomerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: CH,
      status: 'completed',
      paymentStatus: 'paid',
      vatMethod: 'per_rate',
      deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
      billingAddress: {
        recipientName: 'Jan Kowalski',
        street: 'ul. Testowa 1',
        city: 'Warszawa',
        postalCode: '00-002',
        country: 'PL',
        companyName: 'Example Buyer Sp. z o.o.',
        taxId: '1231231230',
      },
      deliveryMethodId: randomUUID(),
      deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 0 },
      paymentMethodId: randomUUID(),
      paymentMethodSnapshot: { code: 'pm', name: 'Przelew', kind: 'bank_transfer' },
      subtotal: '30.03',
      taxTotal: '6.91',
      deliveryTotal: '0.00',
      discountTotal: discount,
      total: total.toFixed(2),
      currency: 'PLN',
      placedAt: new Date(),
    });
    await em.persist(order).flush();
    const item = em.create(OrderItem, {
      orderId: order.id,
      productId: randomUUID(),
      productSnapshot: { sku: 'KEPT-3', name: 'Bolt', primaryAssetUrl: null },
      quantity: 3,
      position: 0,
      unitPrice: '10.01',
      taxRate: '0.2300',
      lineTotal: '36.94',
    });
    await em.persist(item).flush();
    return { orderId: order.id, item: item.id };
  }

  /** Submit a return of `quantity` of `orderItemId`, authorize it, receive it and settle it as `resolutionType`. */
  async function settleReturn(
    orderId: string,
    orderItemId: string,
    quantity: number,
    resolutionType: 'refund' | 'credit' | 'replacement' | 'repair',
    /** The amount the operator approves for the line, given the default shown; the default when absent. */
    approve?: (defaultRefund: number) => number,
  ): Promise<string> {
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId, quantity, reasonId }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const detail = (created.json() as { data: { id: string; items: Array<{ id: string; defaultRefundAmount: number }> } })
      .data;
    const authorized = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/authorize`,
      cookies: ADMIN_COOKIE,
    });
    expect(authorized.statusCode, authorized.body).toBe(200);
    const received = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/transition`,
      cookies: ADMIN_COOKIE,
      payload: { to: 'received' },
    });
    expect(received.statusCode, received.body).toBe(200);
    const movesMoney = resolutionType === 'refund' || resolutionType === 'credit';
    const settled = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/settlement`,
      cookies: ADMIN_COOKIE,
      payload: {
        resolutionType,
        // Issue #2787 (PR 3) — a reduced return line says what it withheld.
        lines: await reasoned(
          detail.id,
          detail.items.map((it) => ({
            returnCaseItemId: it.id,
            approvedRefundAmount: movesMoney ? (approve ? approve(it.defaultRefundAmount) : it.defaultRefundAmount) : 0,
          })),
          movesMoney,
        ),
        ...(resolutionType === 'refund' ? { refundPaymentMethodId: SEED_PAYMENT_METHOD_ID } : {}),
      },
    });
    expect(settled.statusCode, settled.body).toBe(200);
    return detail.id;
  }

  async function issueRaw(orderId: string, kind: 'invoice' | 'proforma' = 'invoice') {
    return h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind },
    });
  }

  /** Every unit of both lines back, settled with a refund in the given state, seeded as a settlement writes it. */
  async function seedFullReturn(
    orderId: string,
    lines: Array<{ orderItemId: string; quantity: number; amount: string }>,
    settlementState: 'issued' | 'pending_manual',
  ): Promise<void> {
    await withSystemScope('test: seed a full return', async () => {
      const em = h.em().fork();
      for (const line of lines) {
        const rc = em.create(ReturnCase, {
          kind: 'return',
          orderId,
          salesChannelId: CH,
          customerAccountId: TEST_CUSTOMER_ID,
          organizationId: TEST_ORGANIZATION_ID,
          statusCode: 'resolved',
          currency: 'PLN',
          resolutionType: 'refund',
          submittedAt: new Date(),
        });
        em.create(ReturnCaseItem, {
          returnCaseId: rc.id,
          orderItemId: line.orderItemId,
          productId: randomUUID(),
          productName: 'Returned',
          quantity: line.quantity,
          defaultRefundAmount: line.amount,
          approvedRefundAmount: line.amount,
        });
        em.create(Refund, {
          returnCaseId: rc.id,
          resolutionType: 'refund',
          amount: line.amount,
          currency: 'PLN',
          settlementState,
        });
      }
      await em.flush();
    });
  }

  /**
   * A complaint on `orderItemId`, seeded as a settlement writes one: what is
   * measured is which complaints the invoice reads, so the case's state is set
   * directly. A `Refund` row is written only for a resolution that moves money.
   */
  async function seedComplaint(
    orderId: string,
    orderItemId: string,
    opts: {
      approved: string;
      resolutionType?: 'refund' | 'credit' | 'replacement' | 'repair' | null;
      statusCode?: string;
      settlementState?: 'issued' | 'pending_manual';
    },
  ): Promise<void> {
    const resolutionType = opts.resolutionType === undefined ? 'refund' : opts.resolutionType;
    await withSystemScope('test: seed a complaint', async () => {
      const em = h.em().fork();
      const rc = em.create(ReturnCase, {
        kind: 'complaint',
        orderId,
        salesChannelId: CH,
        customerAccountId: TEST_CUSTOMER_ID,
        organizationId: TEST_ORGANIZATION_ID,
        statusCode: opts.statusCode ?? 'resolved',
        currency: 'PLN',
        resolutionType,
        submittedAt: new Date(),
        ...(resolutionType ? { resolvedAt: new Date() } : {}),
      });
      em.create(ReturnCaseItem, {
        returnCaseId: rc.id,
        orderItemId,
        productId: randomUUID(),
        productName: 'Complained',
        quantity: 1,
        defaultRefundAmount: opts.approved,
        approvedRefundAmount: opts.approved,
      });
      if (resolutionType === 'refund' || resolutionType === 'credit') {
        em.create(Refund, {
          returnCaseId: rc.id,
          resolutionType,
          amount: opts.approved,
          currency: 'PLN',
          settlementState: opts.settlementState ?? 'issued',
          // Settled before any invoice: its correction waits for the first one (#2754).
          correctiveInvoiceOutcome: AWAITING_INVOICE,
        });
      }
      await em.flush();
    });
  }

  /** The corrections of the order's VAT invoice, oldest first, as `[total, net, VAT]`. */
  async function correctionTotals(orderId: string): Promise<string[][]> {
    return withSystemScope('test: read the corrections', async () => {
      const em = h.em().fork();
      const original = await em.findOneOrFail(Invoice, { orderId, kind: 'invoice' });
      const corrections = await em.find(
        Invoice,
        { originalInvoiceId: original.id, kind: 'correction' },
        { orderBy: { issuedAt: 'asc', number: 'asc' } },
      );
      return corrections.map((c) => [c.total, c.netTotal ?? '', c.taxTotal ?? '']);
    });
  }

  /**
   * The money identity (#2787): the invoice less its corrections is what was
   * received less every refund the order's cases recorded.
   */
  async function expectMoneyIdentity(orderId: string, received: string): Promise<void> {
    const { invoiced, refunded } = await withSystemScope('test: read the documents and refunds', async () => {
      const em = h.em().fork();
      const original = await em.findOneOrFail(Invoice, { orderId, kind: 'invoice' });
      const corrections = await em.find(Invoice, { originalInvoiceId: original.id, kind: 'correction' });
      const cases = await em.find(ReturnCase, { orderId });
      const refunds = await em.find(Refund, { returnCaseId: { $in: cases.map((c) => c.id) } });
      return {
        invoiced: moneyDifference(original.total, moneySum(['0', ...corrections.map((c) => c.total)])),
        refunded: moneySum(['0', ...refunds.map((r) => r.amount)]),
      };
    });
    expect(invoiced).toBe(moneyDifference(received, refunded));
  }

  /** The names of the order's correction lines, oldest correction first. */
  async function correctionLineNames(orderId: string): Promise<string[]> {
    return withSystemScope('test: read the correction lines', async () => {
      const em = h.em().fork();
      const corrections = await em.find(Invoice, { orderId, kind: 'correction' }, { orderBy: { issuedAt: 'asc', number: 'asc' } });
      const out: string[] = [];
      for (const c of corrections) {
        for (const l of await em.find(InvoiceLine, { invoiceId: c.id }, { orderBy: { ordinal: 'asc' } })) out.push(l.name);
      }
      return out;
    });
  }

  async function issueInvoice(orderId: string): Promise<IssuedInvoice> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'invoice' },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: IssuedInvoice }).data;
  }

  const linesOf = (invoice: IssuedInvoice) =>
    invoice.lines.map((l) => [l.name, l.quantity, l.netValue, l.grossValue]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  it('invoices a line returned in part at full value, and a correction credits the unit returned', async () => {
    const { orderId, widget } = await seedOrder();
    const caseId = await settleReturn(orderId, widget, 1, 'refund');
    // The whole default refund of the returned unit, issued: a bank-transfer
    // order's refund is recorded as issued and the operator makes the transfer.
    const refund = await withSystemScope('test: read the refund', () =>
      h.em().fork().findOneOrFail(Refund, { returnCaseId: caseId }),
    );
    expect([refund.amount, refund.settlementState]).toEqual(['12.30', 'issued']);

    const invoice = await issueInvoice(orderId);
    expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
    expect(invoice.vatSummary).toEqual([{ taxRate: 0.23, netTotal: 50, vatAmount: 11.5, grossTotal: 61.5 }]);
    // The refund is the correction's: the invoice states paid what it charges.
    expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([61.5, 61.5, 0, 0]);
    expect(await correctionTotals(orderId)).toEqual([['12.30', '10.00', '2.30']]);
    await expectMoneyIdentity(orderId, '61.50');
  });

  it('keeps a line returned in full on the invoice, and its correction credits it', async () => {
    const { orderId, gadget } = await seedOrder();
    await settleReturn(orderId, gadget, 1, 'credit');

    const invoice = await issueInvoice(orderId);
    expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
    expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([61.5, 61.5, 0, 0]);
    expect(await correctionTotals(orderId)).toEqual([['24.60', '20.00', '4.60']]);
    await expectMoneyIdentity(orderId, '61.50');
  });

  it('corrects a refund still waiting for a person the same way', async () => {
    const { orderId, widget } = await seedOrder();
    const caseId = await settleReturn(orderId, widget, 1, 'refund');
    // A refund waiting for a person to make it (`pending_manual`, as a credit
    // without a credit-limit grant records): the goods came back all the same.
    await withSystemScope('test: the refund waits for a person', async () => {
      const em = h.em().fork();
      (await em.findOneOrFail(Refund, { returnCaseId: caseId })).settlementState = 'pending_manual';
      await em.flush();
    });

    const invoice = await issueInvoice(orderId);
    expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
    expect([invoice.grossTotal, invoice.paidTotal, invoice.overpayment]).toEqual([61.5, 61.5, 0]);
    expect(await correctionTotals(orderId)).toEqual([['12.30', '10.00', '2.30']]);
  });

  it('changes nothing for a replacement', async () => {
    const { orderId, widget } = await seedOrder();
    await settleReturn(orderId, widget, 1, 'replacement');

    const invoice = await issueInvoice(orderId);
    expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
    expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue]).toEqual([61.5, 61.5, 0]);
  });

  // Issue #2754 — a complaint settled with money before the first VAT invoice
  // is a price reduction granted after delivery: the invoice is at full value,
  // with no reduction line, and a correction follows it. Every complaint whose
  // settlement is recorded counts, whatever state its refund is in.
  it('a complaint refund still waiting for a person: the invoice is at full value and the correction follows', async () => {
    const { orderId, widget } = await seedOrder();
    await seedComplaint(orderId, widget, { approved: '12.30', settlementState: 'pending_manual' });

    const invoice = await issueInvoice(orderId);
    expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
    expect(invoice.vatSummary).toEqual([{ taxRate: 0.23, netTotal: 50, vatAmount: 11.5, grossTotal: 61.5 }]);
    expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([61.5, 61.5, 0, 0]);
    expect(await correctionTotals(orderId)).toEqual([['12.30', '10.00', '2.30']]);
  });

  // Ruling Q1 (c) of 2026-11-07 — the refund is the drop in the kept goods'
  // value, so the invoice less its correction and what was paid agree to the
  // cent where the returned unit's own value would leave a cent over.
  it('3 × 10.01 at 23 %, 1 returned: refunds 12.32, invoices 36.94 and corrects 12.32 — 24.62 left, what was paid', async () => {
    const { orderId, item } = await seedTenOhOne();
    const caseId = await settleReturn(orderId, item, 1, 'refund');
    const refund = await withSystemScope('test: read the refund', () =>
      h.em().fork().findOneOrFail(Refund, { returnCaseId: caseId }),
    );
    expect(refund.amount).toBe('12.32');

    const invoice = await issueInvoice(orderId);
    expect(linesOf(invoice)).toEqual([['Bolt', 3, 30.03, 36.94]]);
    expect(invoice.vatSummary).toEqual([{ taxRate: 0.23, netTotal: 30.03, vatAmount: 6.91, grossTotal: 36.94 }]);
    expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([36.94, 36.94, 0, 0]);
    expect(await correctionTotals(orderId)).toEqual([['12.32', '10.01', '2.31']]);
    await expectMoneyIdentity(orderId, '36.94');
  });

  it('two partial returns: one correction each, and the one unit kept is what was paid', async () => {
    const { orderId, item } = await seedTenOhOne();
    await settleReturn(orderId, item, 1, 'refund');
    await settleReturn(orderId, item, 1, 'credit');

    const invoice = await issueInvoice(orderId);
    expect(linesOf(invoice)).toEqual([['Bolt', 3, 30.03, 36.94]]);
    expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([36.94, 36.94, 0, 0]);
    // 36.94 − 12.32 − 12.31 = 12.31.
    expect(await correctionTotals(orderId)).toEqual([
      ['12.32', '10.01', '2.31'],
      ['12.31', '10.01', '2.30'],
    ]);
    await expectMoneyIdentity(orderId, '36.94');
  });

  // Ruling Q3 of 2026-11-07 — the returned goods carry their share of the
  // discount back: the invoice takes the whole discount off, and the
  // correction credits the goods and that share.
  it('a discounted order: the whole discount on the invoice, the returned share credited back', async () => {
    // 36.94 less a 6.94 discount: 30.00 paid. The returned unit refunds 10.01 and carries 2.31 of the discount.
    const { orderId, item } = await seedTenOhOne('6.94');
    const caseId = await settleReturn(orderId, item, 1, 'refund');
    const refund = await withSystemScope('test: read the refund', () =>
      h.em().fork().findOneOrFail(Refund, { returnCaseId: caseId }),
    );
    expect(refund.amount).toBe('10.01');

    const invoice = await issueInvoice(orderId);
    expect(linesOf(invoice)).toEqual([
      ['Bolt', 3, 30.03, 36.94],
      // Named in the invoice's language (owner answer N5).
      ['Rabat', 1, -6.94, -6.94],
    ]);
    expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([30, 30, 0, 0]);
    // 30.00 − 10.01 = 19.99 left, what is left paid.
    expect((await correctionTotals(orderId)).map(([total]) => total)).toEqual(['10.01']);
    await expectMoneyIdentity(orderId, '30.00');
  });

  // Issue #3406 — what is kept, counted anew, rounds to 1452.48; the return of a free line refunded nothing.
  it('a free line returned for 0.00: the proforma stays at the 1452.47 that was paid', async () => {
    const { orderId, widget, gadget } = await seedOrder();
    await withSystemScope('test: one line free, one of three units of the other', async () => {
      const em = h.em().fork();
      Object.assign(await em.findOneOrFail(Order, { id: orderId }), {
        subtotal: '3614.81',
        taxTotal: '107.59',
        discountTotal: '2451.52',
        total: '1452.47',
      });
      Object.assign(await em.findOneOrFail(OrderItem, { id: widget }), {
        quantity: 1, unitPrice: '1597.49', taxRate: '0.0800', lineTotal: '1725.29', discountAmount: '1725.29', discountNet: '1597.49',
      });
      Object.assign(await em.findOneOrFail(OrderItem, { id: gadget }), {
        quantity: 3, unitPrice: '672.44', taxRate: '0.0800', lineTotal: '2178.71', discountAmount: '726.23', discountNet: '672.44',
      });
      await em.flush();
    });
    await settleReturn(orderId, widget, 1, 'refund');
    const res = await issueRaw(orderId, 'proforma');
    expect(res.statusCode, res.body).toBe(201);
    expect((res.json() as { data: IssuedInvoice }).data).toMatchObject({ grossTotal: 1452.47, netTotal: 1344.88 });
  });

  // Issue #854, owner ruling of 2026-11-07 — the amount withheld on a return is
  // part of the goods' price, at the goods' VAT rate. Since #2787 it simply
  // stays on the full-value invoice: the correction credits only what was
  // refunded, and its line names the fee, gross (never a price reduction).
  describe('an amount withheld on a return (#854, #2787)', () => {
    it('leaves what the operator withheld of a line returned in part on the invoice, and names it', async () => {
      const { orderId, widget } = await seedOrder();
      // The returned widget's default is 12.30; the operator keeps a 2.30 handling fee.
      await settleReturn(orderId, widget, 1, 'refund', () => 10);

      const invoice = await issueInvoice(orderId);
      expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
      expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([61.5, 61.5, 0, 0]);
      // 61.50 − 10.00 = 51.50 left: the 2.30 withheld stays sold, with its VAT.
      expect((await correctionTotals(orderId)).map(([total]) => total)).toEqual(['10.00']);
      const [name] = await correctionLineNames(orderId);
      expect(name).toContain('; potrącono 2,30 PLN brutto: Opened packaging): Widget');
      expect(name).not.toContain('Obniżka ceny');
      await expectMoneyIdentity(orderId, '61.50');
    });

    it('leaves it for a line returned in full', async () => {
      const { orderId, gadget } = await seedOrder();
      await settleReturn(orderId, gadget, 1, 'refund', () => 20);

      const invoice = await issueInvoice(orderId);
      expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
      expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([61.5, 61.5, 0, 0]);
      expect(await correctionTotals(orderId)).toEqual([['20.00', '16.26', '3.74']]);
      await expectMoneyIdentity(orderId, '61.50');
    });

    it('invoices an order returned in full when something was withheld, and corrects it down to that much', async () => {
      const { orderId, widget, gadget } = await seedOrder();
      await settleReturn(orderId, widget, 3, 'refund', () => 30);
      await settleReturn(orderId, gadget, 1, 'refund');

      const res = await issueRaw(orderId);
      expect(res.statusCode, res.body).toBe(201);
      const invoice = (res.json() as { data: IssuedInvoice }).data;
      expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
      // 61.50 − 30.00 − 24.60 = 6.90 left, sold.
      expect((await correctionTotals(orderId)).map(([total]) => total)).toEqual(['30.00', '24.60']);
      await expectMoneyIdentity(orderId, '61.50');
    });

    it('a discounted order: the fee is what was withheld, and the returned goods take their whole share back', async () => {
      // 36.94 less 6.94: 30.00 paid. The returned unit's default is 10.01 and carries 2.31; 5.00 approved.
      const { orderId, item } = await seedTenOhOne('6.94');
      await settleReturn(orderId, item, 1, 'refund', () => 5);

      const invoice = await issueInvoice(orderId);
      expect(linesOf(invoice)).toEqual([
        ['Bolt', 3, 30.03, 36.94],
        ['Rabat', 1, -6.94, -6.94],
      ]);
      expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([30, 30, 0, 0]);
      // 30.00 − 5.00 = 25.00 left.
      expect((await correctionTotals(orderId)).map(([total]) => total)).toEqual(['5.00']);
      expect((await correctionLineNames(orderId))[0]).toContain('; potrącono 5,01 PLN brutto: ');
      await expectMoneyIdentity(orderId, '30.00');
    });

    it('a later return is corrected at its settlement, and what was withheld stays on the invoice', async () => {
      const { orderId, widget } = await seedOrder();
      await settleReturn(orderId, widget, 1, 'refund', () => 10);
      const invoice = await issueInvoice(orderId);
      expect(invoice.grossTotal).toBe(61.5);

      // A second widget comes back after the invoice, at its 12.30 default.
      await settleReturn(orderId, widget, 1, 'refund');
      expect((await correctionTotals(orderId)).map(([total]) => total)).toEqual(['10.00', '12.30']);
      // Left: 1 widget, the gadget and the 2.30 withheld — 39.20, which is 61.50 − 10.00 − 12.30.
      await expectMoneyIdentity(orderId, '61.50');
    });

    // Issue #2754 — the complaint money is not netted against it: the
    // complaint's correction and the return's follow the invoice.
    it('a complaint refunded first: the ceiling-capped return is no fee, and both are corrected', async () => {
      const { orderId, widget } = await seedOrder();
      // A complaint on one widget refunded 20.00 first, issued: a bank transfer.
      await seedComplaint(orderId, widget, { approved: '20.00' });
      // Two widgets then come back: their default is 24.60, and the line
      // ceiling leaves 36.90 − 20.00 = 16.90 of it, which is approved.
      const caseId = await settleReturn(orderId, widget, 2, 'refund');
      const refund = await withSystemScope('test: read the refund', () =>
        h.em().fork().findOneOrFail(Refund, { returnCaseId: caseId }),
      );
      expect(refund.amount).toBe('16.90');

      const invoice = await issueInvoice(orderId);
      expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
      expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([61.5, 61.5, 0, 0]);
      // 61.50 − 20.00 − 16.90 = 24.60 left, what is left paid.
      expect((await correctionTotals(orderId)).map(([total]) => total)).toEqual(['20.00', '16.90']);
      // The line ceiling's cut is the complaint's money, not a fee.
      expect((await correctionLineNames(orderId))[1]).not.toContain('potrącono');
      await expectMoneyIdentity(orderId, '61.50');
    });

    // Issue #939 — a return the line ceiling capped, on a discounted order. The
    // discount line takes the returned goods' whole default discount off, not a
    // share scaled by the capped amount, so the invoice matches the settled
    // money to the cent, discount line included.
    it('a complaint refunded first on a discounted order: the ceiling-capped return carries its whole discount back', async () => {
      // 61.50 less a 6.15 discount: 55.35 paid.
      const { orderId, widget } = await seedOrder({ discountTotal: '6.15' });
      await seedComplaint(orderId, widget, { approved: '20.00' });
      // Two widgets come back. Their default is 22.14, carrying 2.46 of the
      // discount; the line is worth 33.21, so the ceiling leaves 33.21 − 20.00
      // = 13.21 of it, which is approved.
      const caseId = await settleReturn(orderId, widget, 2, 'refund');
      const em = h.em().fork();
      const line = await withSystemScope('test: read the settled line', () =>
        em.findOneOrFail(ReturnCaseItem, { returnCaseId: caseId }),
      );
      expect([line.defaultRefundAmount, line.defaultDiscountAmount, line.approvedRefundAmount]).toEqual([
        '22.14',
        '2.46',
        '13.21',
      ]);

      const invoice = await issueInvoice(orderId);
      expect(linesOf(invoice)).toEqual([
        ['Gadget', 1, 20, 24.6],
        ['Rabat', 1, -6.15, -6.15],
        ['Widget', 3, 30, 36.9],
      ]);
      expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([55.35, 55.35, 0, 0]);
      // 55.35 − 20.00 − 13.21 = 22.14 left. The return's correction carries the
      // two widgets' whole default discount (2.46) back, not a share scaled by
      // 13.21 / 22.14.
      expect((await correctionTotals(orderId)).map(([total]) => total)).toEqual(['20.00', '13.21']);
      await expectMoneyIdentity(orderId, '55.35');
    });
  });

  // Issue #2754 (superseding #1364 for the VAT invoice) — a complaint settled
  // with money before the first VAT invoice is a price reduction granted after
  // delivery: the invoice is issued at full value, as at delivery, with no
  // reduction line, and a correction for the reduction follows it at the goods'
  // rate. A proforma is no VAT invoice and still shows the reduction.
  describe('a complaint refunded before the first invoice (#1364, #2754)', () => {
    it('is not on the VAT invoice, which is at full value; its correction follows at the goods rate', async () => {
      const { orderId, widget } = await seedOrder();
      await seedComplaint(orderId, widget, { approved: '12.30' });

      const invoice = await issueInvoice(orderId);
      expect(linesOf(invoice)).toEqual([
        ['Gadget', 1, 20, 24.6],
        ['Widget', 3, 30, 36.9],
      ]);
      const { stored, corrected } = await withSystemScope('test: read the stored lines', async () => {
        const em = h.em().fork();
        const issued = await em.findOneOrFail(Invoice, { orderId, kind: 'invoice' });
        const correction = await em.findOneOrFail(Invoice, { originalInvoiceId: issued.id, kind: 'correction' });
        return {
          stored: await em.find(InvoiceLine, { invoiceId: issued.id }, { orderBy: { ordinal: 'asc' } }),
          corrected: await em.find(InvoiceLine, { invoiceId: correction.id }, { orderBy: { ordinal: 'asc' } }),
        };
      });
      expect(stored.map((l) => l.lineKind)).toEqual(['goods', 'goods']);
      const goods = stored.find((l) => l.orderItemId === widget)!;
      // The goods' order line, rate and unit, quantity 0.
      expect(corrected.map((l) => [l.orderItemId, l.taxRate, l.unit, l.quantity, l.netValue, l.grossValue])).toEqual([
        [widget, goods.taxRate, goods.unit, '0.000', '10.00', '12.30'],
      ]);
      expect(invoice.vatSummary).toEqual([{ taxRate: 0.23, netTotal: 50, vatAmount: 11.5, grossTotal: 61.5 }]);
      expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([61.5, 61.5, 0, 0]);
    });

    it('counts a complaint settled with a credit the same way', async () => {
      const { orderId, gadget } = await seedOrder();
      await seedComplaint(orderId, gadget, { approved: '6.15', resolutionType: 'credit' });

      const invoice = await issueInvoice(orderId);
      expect(linesOf(invoice)).toEqual([
        ['Gadget', 1, 20, 24.6],
        ['Widget', 3, 30, 36.9],
      ]);
      expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([61.5, 61.5, 0, 0]);
      expect(await correctionTotals(orderId)).toEqual([['6.15', '5.00', '1.15']]);
    });

    const untouched: Array<[string, Parameters<typeof seedComplaint>[2]]> = [
      ['not settled yet', { approved: '12.30', resolutionType: null, statusCode: 'received' }],
      ['settled by a replacement', { approved: '12.30', resolutionType: 'replacement' }],
      ['settled by a repair', { approved: '12.30', resolutionType: 'repair' }],
      ['rejected', { approved: '12.30', resolutionType: null, statusCode: 'rejected' }],
      ['cancelled', { approved: '12.30', resolutionType: null, statusCode: 'cancelled' }],
    ];
    for (const [label, complaint] of untouched) {
      it(`changes nothing for a complaint ${label}`, async () => {
        const { orderId, widget } = await seedOrder();
        await seedComplaint(orderId, widget, complaint);

        const invoice = await issueInvoice(orderId);
        expect(linesOf(invoice)).toEqual([
          ['Gadget', 1, 20, 24.6],
          ['Widget', 3, 30, 36.9],
        ]);
        expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue]).toEqual([61.5, 61.5, 0]);
        expect(await correctionTotals(orderId)).toEqual([]);
      });
    }

    it('nets nothing on the VAT invoice: the complaint and the return are corrected, the fee named', async () => {
      const { orderId, widget } = await seedOrder();
      await seedComplaint(orderId, widget, { approved: '20.00' });
      // Two widgets back, default 24.60 capped at 16.90 by the line ceiling;
      // the operator approves 4.60 and withholds 12.30.
      await settleReturn(orderId, widget, 2, 'refund', () => 4.6);

      const invoice = await issueInvoice(orderId);
      expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
      expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([61.5, 61.5, 0, 0]);
      // 61.50 − 20.00 − 4.60 = 36.90, what is left paid.
      expect((await correctionTotals(orderId)).map(([total]) => total)).toEqual(['20.00', '4.60']);
      expect((await correctionLineNames(orderId))[1]).toContain('; potrącono 12,30 PLN brutto: ');
      await expectMoneyIdentity(orderId, '61.50');
    });

    // Issue #2787 (Q-B, closing #2757's case) — the line came back in full
    // after the complaint: the return case that completes it carries the
    // complaint money in one correction that takes the line to zero, and the
    // complaint's refund is recorded issued with that document.
    it('a full return after a complaint: one correction carries both, and the complaint is issued with it', async () => {
      const { orderId, widget, gadget } = await seedOrder();
      await seedComplaint(orderId, widget, { approved: '20.00' });
      // Every unit back, the refunds waiting for a person: the widgets' 36.90
      // default capped at 16.90 by the line ceiling, the gadget at its 24.60.
      await withSystemScope('test: seed the full return', async () => {
        const em = h.em().fork();
        for (const back of [
          { orderItemId: widget, quantity: 3, def: '36.90', approved: '16.90' },
          { orderItemId: gadget, quantity: 1, def: '24.60', approved: '24.60' },
        ]) {
          const rc = em.create(ReturnCase, {
            kind: 'return',
            orderId,
            salesChannelId: CH,
            customerAccountId: TEST_CUSTOMER_ID,
            organizationId: TEST_ORGANIZATION_ID,
            statusCode: 'resolved',
            currency: 'PLN',
            resolutionType: 'refund',
            submittedAt: new Date(),
          });
          em.create(ReturnCaseItem, {
            returnCaseId: rc.id,
            orderItemId: back.orderItemId,
            productId: randomUUID(),
            productName: 'Returned',
            quantity: back.quantity,
            defaultRefundAmount: back.def,
            approvedRefundAmount: back.approved,
          });
          em.create(Refund, { returnCaseId: rc.id, resolutionType: 'refund', amount: back.approved, currency: 'PLN', settlementState: 'pending_manual' });
        }
        await em.flush();
      });

      const res = await issueRaw(orderId);
      expect(res.statusCode, res.body).toBe(201);
      const body = res.json() as {
        data: IssuedInvoice;
        corrections: { issued: Array<{ returnCaseId: string; invoiceId: string }>; failed: Array<{ code: string }> };
      };
      expect(linesOf(body.data)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
      expect(body.corrections.failed).toEqual([]);
      // 16.90 + 20.00 on the widgets, 24.60 on the gadget: the order at zero.
      expect((await correctionTotals(orderId)).map(([total]) => total).sort()).toEqual(['24.60', '36.90']);
      const complaint = await withSystemScope('test: read the complaint refund', async () => {
        const em = h.em().fork();
        const rc = await em.findOneOrFail(ReturnCase, { orderId, kind: 'complaint' });
        return em.findOneOrFail(Refund, { returnCaseId: rc.id });
      });
      expect(complaint.correctiveInvoiceOutcome).toBe('issued');
      expect(body.corrections.issued.find((c) => c.invoiceId === complaint.correctiveInvoiceId)).toBeDefined();
      await expectMoneyIdentity(orderId, '61.50');
    });

    it('a proforma carries the reduction the same way', async () => {
      const { orderId, widget } = await seedOrder();
      await seedComplaint(orderId, widget, { approved: '12.30' });

      const res = await issueRaw(orderId, 'proforma');
      expect(res.statusCode, res.body).toBe(201);
      const proforma = (res.json() as { data: IssuedInvoice }).data;
      expect(linesOf(proforma)).toEqual([
        ['Gadget', 1, 20, 24.6],
        ['Obniżka ceny (reklamacja): Widget', 0, -10, -12.3],
        ['Widget', 3, 30, 36.9],
      ]);
      expect(proforma.grossTotal).toBe(49.2);
    });

    // §10.17 P4 — a complaint before the invoice, then the units come back
    // after it: the invoice at full value and its complaint correction, then
    // the same credits as P1, where the complaint came after the invoice.
    it('P4 — 3 × 10.01 at 23 %, 6.15 before the invoice: 36.94 invoiced, 6.15, 12.32 and 12.31 credited, 6.16 left', async () => {
      const { orderId, item } = await seedTenOhOne();
      await seedComplaint(orderId, item, { approved: '6.15' });

      const invoice = await issueInvoice(orderId);
      expect(linesOf(invoice)).toEqual([['Bolt', 3, 30.03, 36.94]]);
      expect(invoice.vatSummary).toEqual([{ taxRate: 0.23, netTotal: 30.03, vatAmount: 6.91, grossTotal: 36.94 }]);
      expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue, invoice.overpayment]).toEqual([36.94, 36.94, 0, 0]);

      await settleReturn(orderId, item, 1, 'refund');
      await settleReturn(orderId, item, 1, 'refund');
      const { original, corrections, lines } = await withSystemScope('test: read the corrections', async () => {
        const em = h.em().fork();
        const original = await em.findOneOrFail(Invoice, { orderId, kind: 'invoice' });
        const corrections = await em.find(Invoice, { originalInvoiceId: original.id, kind: 'correction' }, { orderBy: { issuedAt: 'asc', number: 'asc' } });
        const lines = await em.find(InvoiceLine, { invoiceId: { $in: corrections.map((c) => c.id) } });
        return { original, corrections, lines };
      });
      expect(corrections.map((c) => [c.total, c.netTotal, c.taxTotal])).toEqual([
        ['6.15', '5.00', '1.15'],
        ['12.32', '10.01', '2.31'],
        ['12.31', '10.01', '2.30'],
      ]);
      // The reduction, then the goods, in the goods line's unit.
      const goodsUnit = (await withSystemScope('test: the goods unit', () =>
        h.em().fork().findOneOrFail(InvoiceLine, { invoiceId: original.id, lineKind: 'goods' }),
      )).unit;
      expect(lines.map((l) => [l.quantity, l.unit]).sort()).toEqual([
        ['0.000', goodsUnit],
        ['1.000', goodsUnit],
        ['1.000', goodsUnit],
      ]);
      // The last unit less the reduction: 36.94 − 6.15 − 12.32 − 12.31.
      const left = corrections.reduce((rest, c) => moneyDifference(rest, c.total), original.total);
      expect(left).toBe('6.16');
    });
  });

  // Review of PR #865, F3 — a settlement holds the order's `return_cases` lock
  // from before it moves money until it has recorded the resolution. An
  // invoice issued inside that window used to read the case unsettled and
  // leave its correction undone. Issuing takes the same lock, and corrects the
  // return it waited for straight after the invoice.
  it('waits for a settlement of the order in progress, then corrects it after the invoice', async () => {
    const { orderId, widget } = await seedOrder();
    const other = h.em().fork();
    await other.begin();
    let issuing: Promise<IssuedInvoice> | null = null;
    try {
      await withSystemScope('test: a settlement mid-write', async () => {
        await other.execute('select pg_advisory_xact_lock(hashtext(?))', [`return_cases:${orderId}`]);
        const rc = other.create(ReturnCase, {
          kind: 'return',
          orderId,
          salesChannelId: CH,
          customerAccountId: TEST_CUSTOMER_ID,
          organizationId: TEST_ORGANIZATION_ID,
          statusCode: 'resolved',
          currency: 'PLN',
          resolutionType: 'refund',
          submittedAt: new Date(),
        });
        other.create(ReturnCaseItem, {
          returnCaseId: rc.id,
          orderItemId: widget,
          productId: randomUUID(),
          productName: 'Widget',
          quantity: 1,
          defaultRefundAmount: '12.30',
          approvedRefundAmount: '12.30',
        });
        other.create(Refund, {
          returnCaseId: rc.id,
          resolutionType: 'refund',
          amount: '12.30',
          currency: 'PLN',
          settlementState: 'issued',
        });
        await other.flush();
      });

      let done = false;
      issuing = issueInvoice(orderId).finally(() => {
        done = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 750));
      expect(done, 'the invoice did not wait for the settlement in progress').toBe(false);
    } finally {
      await other.commit();
    }
    const invoice = await issuing!;
    expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
    expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue]).toEqual([61.5, 61.5, 0]);
    expect((await correctionTotals(orderId)).map(([total]) => total)).toEqual(['12.30']);
    await expectMoneyIdentity(orderId, '61.50');
  });

  // Issue #2787 (Q-2 (a)) — an order returned in full before it is invoiced
  // was refused (product-owner ruling on F4, review of PR #865). The tax point
  // was the delivery, so it is invoiced at full value now, whether or not the
  // refund has been paid out, and its corrections take it to zero.
  async function expectReturnedInFullCorrected(orderId: string, received: string): Promise<IssuedInvoice> {
    const res = await issueRaw(orderId);
    expect(res.statusCode, res.body).toBe(201);
    expect((await correctionTotals(orderId)).map(([total]) => total).sort()).toEqual(['24.60', '36.90']);
    await expectMoneyIdentity(orderId, received);
    return (res.json() as { data: IssuedInvoice }).data;
  }

  it('invoices an order returned in full whose refund waits for a person, and corrects it to zero', async () => {
    const { orderId, widget, gadget } = await seedOrder();
    await seedFullReturn(
      orderId,
      [
        { orderItemId: widget, quantity: 3, amount: '36.90' },
        { orderItemId: gadget, quantity: 1, amount: '24.60' },
      ],
      'pending_manual',
    );
    const invoice = await expectReturnedInFullCorrected(orderId, '61.50');
    expect([invoice.grossTotal, invoice.paidTotal]).toEqual([61.5, 61.5]);
  });

  it('does so as well for a gateway order whose refund waits for the gateway’s webhook', async () => {
    const { orderId, widget, gadget } = await seedOrder({ kind: 'gateway' });
    // Captured, and nothing refunded on the payment yet: the webhook has not arrived.
    const em = h.em().fork();
    em.create(Payment, {
      orderId,
      paymentMethodId: randomUUID(),
      status: 'paid',
      amount: '61.50',
      currency: 'PLN',
      paidAt: new Date(),
    });
    await em.flush();
    await seedFullReturn(
      orderId,
      [
        { orderItemId: widget, quantity: 3, amount: '36.90' },
        { orderItemId: gadget, quantity: 1, amount: '24.60' },
      ],
      'issued',
    );
    const invoice = await expectReturnedInFullCorrected(orderId, '61.50');
    expect([invoice.grossTotal, invoice.paidTotal]).toEqual([61.5, 61.5]);
  });

  it('keeps the delivery of an order returned in full: the corrections leave it', async () => {
    const { orderId, widget, gadget } = await seedOrder({ deliveryTotal: '10.00' });
    await seedFullReturn(
      orderId,
      [
        { orderItemId: widget, quantity: 3, amount: '36.90' },
        { orderItemId: gadget, quantity: 1, amount: '24.60' },
      ],
      'pending_manual',
    );
    const invoice = await expectReturnedInFullCorrected(orderId, '71.50');
    expect(invoice.grossTotal).toBe(71.5);
  });

  it('still issues a proforma for an order returned in full', async () => {
    const { orderId, widget, gadget } = await seedOrder();
    await seedFullReturn(
      orderId,
      [
        { orderItemId: widget, quantity: 3, amount: '36.90' },
        { orderItemId: gadget, quantity: 1, amount: '24.60' },
      ],
      'pending_manual',
    );
    const res = await issueRaw(orderId, 'proforma');
    expect(res.statusCode, res.body).toBe(201);
  });

  it('degrades without returns: every line is invoiced, as before', async () => {
    const { orderId, widget } = await seedOrder();
    await settleReturn(orderId, widget, 1, 'credit');

    const invoice = await withModuleOff('returns', 'deactivated', () => issueInvoice(orderId));
    expect(linesOf(invoice)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
    expect([invoice.grossTotal, invoice.paidTotal]).toEqual([61.5, 61.5]);
  });
});
