import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  AdminRole,
  AdminUser,
  Invoice,
  InvoiceLine,
  Order,
  OrderItem,
  Refund,
  ReturnCase,
} from '../../helpers/package-entities.js';
import { ADMIN_COOKIES, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, setSellerSettings, settledPastTheMandatoryCorrection } from './helpers.js';
import { CUSTOMER_COOKIE, anyReasonId, resetReturnGraph } from '../returns/helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

let CH: string;

interface IssuedLine {
  name: string;
  quantity: number;
  netValue: number;
  grossValue: number;
}

interface IssueResponse {
  data: { id: string; grossTotal: number; paidTotal: number; amountDue: number; lines: IssuedLine[] };
  corrections?: {
    issued: Array<{ returnCaseId: string; invoiceId: string; number: string }>;
    failed: Array<{ returnCaseId: string; code: string }>;
  };
}

/**
 * Issue #2754 — a complaint refunded as a price reduction before the order's
 * first VAT invoice. The goods were delivered at the full price, so that
 * invoice is issued at full value, as at delivery, with no price-reduction
 * line, and a corrective invoice for the reduction follows it straight away,
 * through the same corrective path as a complaint refunded after the invoice:
 * it references the first invoice, names the complaint and the date the
 * reduction was agreed, and carries the reduction at the goods' rate. A
 * proforma is no VAT invoice and may still show the reduction.
 */
describe('invoices — a complaint refunded before the first VAT invoice is corrected after it (#2754)', () => {
  let h: BackendServerHandle;
  const READER_COOKIE = `stub-2754-returns-reader-${randomUUID()}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-cmp-corr');
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    for (const [key, pattern] of [
      ['invoices.numbering.invoice.pattern', 'FVCMP {seq}/{YYYY}'],
      ['invoices.numbering.proforma.pattern', 'PFCMP {seq}/{YYYY}'],
      ['invoices.numbering.correction.pattern', 'KORCMP {seq}/{YYYY}'],
    ] as const) {
      await h.settings.adminService.setValueForSubset(key, ['inv-cmp-corr'], pattern, null, {
        actorAdminUserId: '00000000-0000-0000-0000-000000000000',
      });
    }
    // An operator who may read returns and nothing more.
    const em = h.em().fork();
    const role = em.create(AdminRole, {
      id: randomUUID(),
      code: `returns_reader_2754_${randomUUID().slice(0, 8)}`,
      name: 'Returns reader (#2754)',
      permissions: ['returns:read'],
    } as never);
    await em.persist(role).flush();
    const reader = em.create(AdminUser, {
      id: randomUUID(),
      email: `returns-reader-2754-${randomUUID().slice(0, 8)}@example.com`,
      passwordHash: 'x',
      firstName: 'Returns',
      lastName: 'Reader',
      adminRoleId: (role as { id: string }).id,
      status: 'active',
    } as never);
    await em.persist(reader).flush();
    ADMIN_COOKIES[READER_COOKIE] = { adminUserId: (reader as { id: string }).id };
  });
  afterAll(async () => {
    delete ADMIN_COOKIES[READER_COOKIE];
    await teardownBackendServer(h);
  });

  /**
   * A delivered (completed), paid per-rate order: Widget 3 × 10.00 and Gadget
   * 1 × 20.00, both at 23 %, 61.50 paid by bank transfer.
   */
  async function seedOrder(): Promise<{ orderId: string; widget: string; gadget: string }> {
    const em = h.em().fork();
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
      subtotal: '50.00',
      taxTotal: '11.50',
      deliveryTotal: '0.00',
      discountTotal: '0.00',
      total: '61.50',
      currency: 'PLN',
      placedAt: new Date(),
    });
    await em.persist(order).flush();
    const widget = em.create(OrderItem, {
      orderId: order.id,
      productId: randomUUID(),
      productSnapshot: { sku: 'CMP-1', name: 'Widget', primaryAssetUrl: null },
      quantity: 3,
      position: 0,
      unitPrice: '10.00',
      taxRate: '0.2300',
      lineTotal: '36.90',
    });
    const gadget = em.create(OrderItem, {
      orderId: order.id,
      productId: randomUUID(),
      productSnapshot: { sku: 'CMP-2', name: 'Gadget', primaryAssetUrl: null },
      quantity: 1,
      position: 1,
      unitPrice: '20.00',
      taxRate: '0.2300',
      lineTotal: '24.60',
    });
    await em.persist([widget, gadget]).flush();
    return { orderId: order.id, widget: widget.id, gadget: gadget.id };
  }

  /** Submit a case on one unit of `orderItemId`, authorize, receive and settle it with a refund of `amount`. */
  async function settleCase(
    orderId: string,
    orderItemId: string,
    kind: 'complaint' | 'return',
    amount?: number,
    options: { createCorrectiveInvoice?: boolean; beforeSettling?: (caseId: string) => Promise<void> } = {},
  ): Promise<{ caseId: string; rmaNumber: string; correctiveInvoiceId: string | null }> {
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind, lines: [{ orderItemId, quantity: 1, reasonId }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const detail = (created.json() as { data: { id: string; items: Array<{ id: string; defaultRefundAmount: number }> } }).data;
    const authorized = await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${detail.id}/authorize`, cookies: ADMIN_COOKIE });
    expect(authorized.statusCode, authorized.body).toBe(200);
    const rmaNumber = (authorized.json() as { data: { rmaNumber: string } }).data.rmaNumber;
    const received = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/transition`,
      cookies: ADMIN_COOKIE,
      payload: { to: 'received' },
    });
    expect(received.statusCode, received.body).toBe(200);
    if (options.beforeSettling) await options.beforeSettling(detail.id);
    const settled = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/settlement`,
      cookies: ADMIN_COOKIE,
      payload: {
        resolutionType: 'refund',
        lines: detail.items.map((it) => ({ returnCaseItemId: it.id, approvedRefundAmount: amount ?? it.defaultRefundAmount })),
        refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
        ...(options.createCorrectiveInvoice === undefined ? {} : { createCorrectiveInvoice: options.createCorrectiveInvoice }),
      },
    });
    expect(settled.statusCode, settled.body).toBe(200);
    const result = (settled.json() as { data: { correctiveInvoiceId?: string | null } }).data;
    return { caseId: detail.id, rmaNumber, correctiveInvoiceId: result.correctiveInvoiceId ?? null };
  }

  async function issue(orderId: string, kind: 'invoice' | 'proforma' = 'invoice'): Promise<IssueResponse> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind },
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as IssueResponse;
  }

  const linesOf = (lines: IssuedLine[]) =>
    lines.map((l) => [l.name, l.quantity, l.netValue, l.grossValue]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  /** The case's refund row, read under system scope. */
  const refundOf = (caseId: string) =>
    withSystemScope('test: read the refund row', () => h.em().fork().findOneOrFail(Refund, { returnCaseId: caseId }));

  /**
   * The date the reduction was agreed: the day the complaint was settled
   * (`resolvedAt`), in the shop's time zone — `returns.time_zone`, whose
   * default this channel keeps.
   */
  async function agreedOn(caseId: string): Promise<string> {
    const rc = await withSystemScope('test: read the case', () => h.em().fork().findOneOrFail(ReturnCase, { id: caseId }));
    expect(rc.resolvedAt).toBeInstanceOf(Date);
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(
      rc.resolvedAt as Date,
    );
  }

  /**
   * Rewrite a refund row as 0.115.0 left a complaint settled before the
   * invoice: `not_due`, the one outcome the not-invoiced answer was stored as.
   */
  async function asLegacyNotDue(caseId: string): Promise<void> {
    await withSystemScope('test: write the refund as 0.115.0 did', async () => {
      const em = h.em().fork();
      const refund = await em.findOneOrFail(Refund, { returnCaseId: caseId });
      refund.correctiveInvoiceOutcome = 'not_due';
      refund.correctiveInvoiceId = null;
      await em.flush();
    });
  }

  const issueCorrection = (caseId: string) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${caseId}/corrective-invoice`, cookies: ADMIN_COOKIE });

  async function correctionsOf(orderId: string) {
    return withSystemScope('test: read the documents', async () => {
      const em = h.em().fork();
      const original = await em.findOneOrFail(Invoice, { orderId, kind: 'invoice' });
      const corrections = await em.find(Invoice, { orderId, kind: 'correction' }, { orderBy: { issuedAt: 'asc', number: 'asc' } });
      const lines = await em.find(
        InvoiceLine,
        { invoiceId: { $in: corrections.map((c) => c.id) } },
        { orderBy: { invoiceId: 'asc', ordinal: 'asc' } },
      );
      return { original, corrections, lines };
    });
  }

  it('settling the complaint before any invoice records that its correction awaits the invoice', async () => {
    const { orderId, widget } = await seedOrder();
    const { caseId, correctiveInvoiceId } = await settleCase(orderId, widget, 'complaint', 12.3);
    expect(correctiveInvoiceId).toBeNull();
    const refund = await refundOf(caseId);
    expect(refund.correctiveInvoiceOutcome).toBe('awaiting_invoice');
    // No correction: the column is null, which the ORM hydrates as `undefined` (`forceUndefined`).
    expect(refund.correctiveInvoiceId).toBeUndefined();
  });

  // (a) — delivered, a complaint refunded as a reduction, then the first VAT invoice.
  it('issues the first VAT invoice at full value with no reduction line, then one correction referencing it at the goods rate', async () => {
    const { orderId, widget } = await seedOrder();
    const { caseId, rmaNumber } = await settleCase(orderId, widget, 'complaint', 12.3);
    const date = await agreedOn(caseId);

    const issued = await issue(orderId);
    expect(linesOf(issued.data.lines)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
    expect(issued.data.grossTotal).toBe(61.5);
    const stored = await withSystemScope('test: read the invoice lines', () =>
      h.em().fork().find(InvoiceLine, { invoiceId: issued.data.id }, { orderBy: { ordinal: 'asc' } }),
    );
    expect(stored.map((l) => l.lineKind)).toEqual(['goods', 'goods']);

    const { original, corrections, lines } = await correctionsOf(orderId);
    expect(original.id).toBe(issued.data.id);
    expect(corrections).toHaveLength(1);
    const correction = corrections[0]!;
    expect([correction.originalInvoiceId, correction.total, correction.netTotal, correction.taxTotal]).toEqual([
      original.id,
      '12.30',
      '10.00',
      '2.30',
    ]);
    // The sale date is the first invoice's; the correction's own issue date is today.
    expect(correction.saleDate).toBe(original.saleDate);
    expect(lines.map((l) => [l.name, l.quantity, l.taxRate, l.netValue, l.grossValue, l.orderItemId])).toEqual([
      [`Uznana reklamacja (${rmaNumber} uzgodniona ${date}) – obniżka ceny: Widget`, '0.000', '0.2300', '10.00', '12.30', widget],
    ]);
    expect(issued.corrections).toEqual({
      issued: [{ returnCaseId: caseId, invoiceId: correction.id, number: correction.number }],
      failed: [],
    });
    const refund = await refundOf(caseId);
    expect([refund.correctiveInvoiceOutcome, refund.correctiveInvoiceId]).toEqual(['issued', correction.id]);
  });

  // Ruling Q2 = A — the correction accounts for the complaint refund, so the
  // first invoice does not net it out of what was paid. Since issue #2787 a
  // return refunded before the invoice is not netted either: the invoice is at
  // full value and the return's own correction follows it.
  it('does not net the complaint refund, nor a return refund, out of the first invoice paidTotal', async () => {
    const { orderId, widget, gadget } = await seedOrder();
    await settleCase(orderId, widget, 'complaint', 12.3);
    await settleCase(orderId, gadget, 'return');

    const issued = await issue(orderId);
    expect(linesOf(issued.data.lines)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
    expect([issued.data.grossTotal, issued.data.paidTotal, issued.data.amountDue]).toEqual([61.5, 61.5, 0]);
    const { corrections } = await correctionsOf(orderId);
    expect(corrections.map((c) => c.total)).toEqual(['12.30', '24.60']);
  });

  // (b) — the same flow with a proforma.
  it('shows the reduction on a proforma, and issues no correction for it', async () => {
    const { orderId, widget } = await seedOrder();
    const { caseId } = await settleCase(orderId, widget, 'complaint', 12.3);

    const proforma = await issue(orderId, 'proforma');
    expect(linesOf(proforma.data.lines)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Obniżka ceny (reklamacja): Widget', 0, -10, -12.3],
      ['Widget', 3, 30, 36.9],
    ]);
    expect(proforma.data.grossTotal).toBe(49.2);
    expect(await h.em().fork().find(Invoice, { orderId, kind: 'correction' })).toHaveLength(0);
    expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('awaiting_invoice');
  });

  // (c) — a complaint refunded after the first invoice: one correction, as before.
  it('corrects a complaint refunded after the first invoice once, as before', async () => {
    const { orderId, widget } = await seedOrder();
    const issued = await issue(orderId);
    expect(issued.corrections).toEqual({ issued: [], failed: [] });
    const { caseId, rmaNumber, correctiveInvoiceId } = await settleCase(orderId, widget, 'complaint', 12.3);
    const date = await agreedOn(caseId);

    const { original, corrections, lines } = await correctionsOf(orderId);
    expect(original.total).toBe('61.50');
    expect(corrections.map((c) => [c.id, c.originalInvoiceId, c.total, c.netTotal, c.taxTotal])).toEqual([
      [correctiveInvoiceId, original.id, '12.30', '10.00', '2.30'],
    ]);
    expect(lines.map((l) => [l.name, l.quantity, l.taxRate])).toEqual([
      [`Uznana reklamacja (${rmaNumber} uzgodniona ${date}) – obniżka ceny: Widget`, '0.000', '0.2300'],
    ]);
    const refund = await refundOf(caseId);
    expect([refund.correctiveInvoiceOutcome, refund.correctiveInvoiceId]).toEqual(['issued', correctiveInvoiceId]);
  });

  it('records each outcome through one Command whose audit-log entry carries no value', async () => {
    const { orderId, widget } = await seedOrder();
    const { caseId } = await settleCase(orderId, widget, 'complaint', 12.3);
    await issue(orderId);
    const { corrections } = await correctionsOf(orderId);
    const refund = await refundOf(caseId);

    const entries = await h.em().fork().find(AuditLogEntry, {
      action: 'return_case.corrective_invoice.record',
      objectId: caseId,
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.objectType).toBe('return_case');
    expect(entries[0]!.stateBefore).toEqual({ refundId: refund.id, correctiveInvoice: 'awaiting_invoice' });
    expect(entries[0]!.stateAfter).toEqual({
      refundId: refund.id,
      correctiveInvoice: 'issued',
      correctiveInvoiceId: corrections[0]!.id,
      trigger: 'invoice_issued',
    });
    expectNoAuditValues(entries as never, ['12.30', '12.3', 'Widget', TEST_ORGANIZATION_ID]);
  });

  // Review point 5 — before the first VAT invoice a complaint's correction is
  // what documents the reduction, so the operator cannot opt out of it there.
  it('ignores an opt-out of the correction for a complaint settled before the first invoice', async () => {
    const { orderId, widget } = await seedOrder();
    let required: unknown;
    const { caseId } = await settleCase(orderId, widget, 'complaint', 12.3, {
      createCorrectiveInvoice: false,
      beforeSettling: async (id) => {
        const prefill = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}/settlement`, cookies: ADMIN_COOKIE });
        expect(prefill.statusCode, prefill.body).toBe(200);
        required = (prefill.json() as { data: { correctiveInvoiceRequired?: boolean } }).data.correctiveInvoiceRequired;
      },
    });
    expect(required).toBe(true);
    expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('awaiting_invoice');
    const issued = await issue(orderId);
    expect(issued.corrections?.issued.map((c) => c.returnCaseId)).toEqual([caseId]);
    expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('issued');
  });

  // Issue #2819 (owner's ruling) — after the VAT invoice the platform issued
  // the correction is mandatory as well: the opt-out is refused, not ignored.
  it('refuses the opt-out for a complaint settled after the first invoice', async () => {
    const { orderId, widget } = await seedOrder();
    await issue(orderId);
    let required: unknown;
    let optedOut: { statusCode: number; body: string } | undefined;
    const { caseId } = await settleCase(orderId, widget, 'complaint', 12.3, {
      beforeSettling: async (id) => {
        const prefill = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}/settlement`, cookies: ADMIN_COOKIE });
        const data = (prefill.json() as { data: { correctiveInvoiceRequired?: boolean; items: Array<{ returnCaseItemId: string }> } }).data;
        required = data.correctiveInvoiceRequired;
        optedOut = await h.app.inject({
          method: 'POST',
          url: `/api/v1/admin/returns/${id}/settlement`,
          cookies: ADMIN_COOKIE,
          payload: {
            resolutionType: 'refund',
            lines: data.items.map((it) => ({ returnCaseItemId: it.returnCaseItemId, approvedRefundAmount: 12.3 })),
            refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
            createCorrectiveInvoice: false,
          },
        });
      },
    });
    expect(required).toBe(true);
    expect(optedOut?.statusCode, optedOut?.body).toBe(422);
    expect(JSON.parse(optedOut!.body)).toMatchObject({ error: { code: 'VALIDATION_FAILED', details: { code: 'corrective_invoice_required' } } });
    expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('issued');
    expect(await h.em().fork().find(Invoice, { orderId, kind: 'correction' })).toHaveLength(1);
  });

  describe('a complaint 0.115.0 settled before the invoice (outcome `not_due`)', () => {
    it('is corrected straight after the first VAT invoice, as one waiting for it', async () => {
      const { orderId, widget } = await seedOrder();
      const { caseId } = await settleCase(orderId, widget, 'complaint', 12.3);
      await asLegacyNotDue(caseId);

      const issued = await issue(orderId);
      const { original, corrections } = await correctionsOf(orderId);
      expect(corrections.map((c) => [c.originalInvoiceId, c.total])).toEqual([[original.id, '12.30']]);
      expect(issued.corrections).toEqual({
        issued: [{ returnCaseId: caseId, invoiceId: corrections[0]!.id, number: corrections[0]!.number }],
        failed: [],
      });
      const refund = await refundOf(caseId);
      expect([refund.correctiveInvoiceOutcome, refund.correctiveInvoiceId]).toEqual(['issued', corrections[0]!.id]);
    });

    it('is issued from the case on an order invoiced before the upgrade', async () => {
      const { orderId, widget } = await seedOrder();
      await issue(orderId);
      // The shape 0.115.0 left when the invoice came after the complaint: no correction, `not_due`.
      const { caseId } = await settledPastTheMandatoryCorrection(h, orderId, () =>
        settleCase(orderId, widget, 'complaint', 12.3, { createCorrectiveInvoice: false }),
      );
      await asLegacyNotDue(caseId);

      const res = await issueCorrection(caseId);
      expect(res.statusCode, res.body).toBe(200);
      const { original, corrections } = await correctionsOf(orderId);
      expect(corrections.map((c) => [c.originalInvoiceId, c.total])).toEqual([[original.id, '12.30']]);
      expect((res.json() as { data: unknown }).data).toEqual({ outcome: 'issued', invoiceId: corrections[0]!.id });
      expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('issued');
    });

    // Issue #2787 — a return settled before the order's first VAT invoice is
    // corrected after it as well; one 0.116.0 left on `not_due` is picked up.
    it('corrects a return left on `not_due` after the first invoice too', async () => {
      const { orderId, gadget } = await seedOrder();
      const { caseId } = await settleCase(orderId, gadget, 'return');
      expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('awaiting_invoice');
      await asLegacyNotDue(caseId);

      const issued = await issue(orderId);
      expect(issued.corrections?.issued.map((c) => c.returnCaseId)).toEqual([caseId]);
      expect(await h.em().fork().find(Invoice, { orderId, kind: 'correction' })).toHaveLength(1);
      expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('issued');
    });
  });

  it('answers, from the case, that a correction still waits while the order has no invoice', async () => {
    const { orderId, widget } = await seedOrder();
    const { caseId } = await settleCase(orderId, widget, 'complaint', 12.3);
    const res = await issueCorrection(caseId);
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: unknown }).data).toEqual({ outcome: 'awaiting_invoice', invoiceId: null });
    expect(await h.em().fork().find(Invoice, { orderId, kind: 'correction' })).toHaveLength(0);
    expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('awaiting_invoice');
  });

  describe('a correction that cannot be issued after the invoice', () => {
    /** A complaint settled before the invoice whose correction the invoices module will refuse. */
    async function refusedCorrection(): Promise<{ orderId: string; caseId: string; issued: IssueResponse }> {
      const { orderId, widget } = await seedOrder();
      const { caseId } = await settleCase(orderId, widget, 'complaint', 12.3);
      // A case in another currency than the invoice: the corrective path refuses it.
      await withSystemScope('test: move the case to another currency', async () => {
        const em = h.em().fork();
        (await em.findOneOrFail(ReturnCase, { id: caseId })).currency = 'EUR';
        await em.flush();
      });
      const issued = await issue(orderId);
      await withSystemScope('test: restore the case currency', async () => {
        const em = h.em().fork();
        (await em.findOneOrFail(ReturnCase, { id: caseId })).currency = 'PLN';
        await em.flush();
      });
      return { orderId, caseId, issued };
    }

    it('leaves the invoice issued, answers a warning and records the refund failed', async () => {
      const { orderId, caseId, issued } = await refusedCorrection();
      expect(issued.data.grossTotal).toBe(61.5);
      expect(issued.corrections).toEqual({
        issued: [],
        failed: [{ returnCaseId: caseId, code: 'INVOICE_CORRECTION_CURRENCY_MISMATCH' }],
      });
      expect(await h.em().fork().find(Invoice, { orderId, kind: 'invoice' })).toHaveLength(1);
      expect(await h.em().fork().find(Invoice, { orderId, kind: 'correction' })).toHaveLength(0);
      const refund = await refundOf(caseId);
      expect(refund.correctiveInvoiceOutcome).toBe('failed');
      // No correction: the column is null, which the ORM hydrates as `undefined` (`forceUndefined`).
      expect(refund.correctiveInvoiceId).toBeUndefined();
      const reloaded = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${caseId}`, cookies: ADMIN_COOKIE });
      expect((reloaded.json() as { data: { correctiveInvoice: unknown } }).data.correctiveInvoice).toEqual({
        outcome: 'failed',
        invoiceId: null,
      });
    });

    it('issues it from the refund action, once, whatever the retries', async () => {
      const { orderId, caseId } = await refusedCorrection();

      const retried = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/returns/${caseId}/corrective-invoice`,
        cookies: ADMIN_COOKIE,
      });
      expect(retried.statusCode, retried.body).toBe(200);
      const { original, corrections } = await correctionsOf(orderId);
      expect(corrections.map((c) => [c.originalInvoiceId, c.total])).toEqual([[original.id, '12.30']]);
      expect((retried.json() as { data: unknown }).data).toEqual({ outcome: 'issued', invoiceId: corrections[0]!.id });

      const again = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/returns/${caseId}/corrective-invoice`,
        cookies: ADMIN_COOKIE,
      });
      expect(again.statusCode, again.body).toBe(200);
      expect(await h.em().fork().find(Invoice, { orderId, kind: 'correction' })).toHaveLength(1);
      const refund = await refundOf(caseId);
      expect([refund.correctiveInvoiceOutcome, refund.correctiveInvoiceId]).toEqual(['issued', corrections[0]!.id]);

      const entries = await h.em().fork().find(
        AuditLogEntry,
        { action: 'return_case.corrective_invoice.record', objectId: caseId },
        { orderBy: { actedAt: 'asc' } },
      );
      expect(entries.map((e) => (e.stateAfter as { trigger: string; correctiveInvoice: string }).correctiveInvoice)).toEqual([
        'failed',
        'issued',
      ]);
      expect((entries[1]!.stateAfter as { trigger: string }).trigger).toBe('operator');
    });

    it('is refused to an operator without the returns write permission', async () => {
      const { caseId } = await refusedCorrection();
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/returns/${caseId}/corrective-invoice`,
        cookies: { b2b_admin_session: READER_COOKIE },
      });
      expect(res.statusCode, res.body).toBe(403);
      expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('failed');
    });
  });
});
