import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyDifference, moneySum } from '@endora-commerce/contracts';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { Invoice, InvoiceLine, Order, OrderItem, Refund, ReturnCase, ReturnCaseItem } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, setSellerSettings } from './helpers.js';
import { CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, withDeductionReasons } from '../returns/helpers.js';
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
    failed: Array<{ returnCaseId: string | null; code: string }>;
  };
}

/**
 * Issue #2787 (accountant's ruling of 2026-12-20) — goods delivered and given
 * back before the order's first VAT invoice. The tax point was the delivery,
 * so that invoice documents the sale at full value, every line at its ordered
 * quantity, and each return settled before it is documented by a corrective
 * invoice issued straight after it, under the order's returns lock: one per
 * return case, naming the return and the day it was settled. A line returned in
 * full after a complaint gets one correction carrying both (Q-B). The invoice
 * less its corrections is what was paid less what was refunded.
 */
describe('invoices — a return settled before the first VAT invoice is corrected after it (#2787)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-ret-corr');
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    for (const [key, pattern] of [
      ['invoices.numbering.invoice.pattern', 'FVRET {seq}/{YYYY}'],
      ['invoices.numbering.proforma.pattern', 'PFRET {seq}/{YYYY}'],
      ['invoices.numbering.correction.pattern', 'KORRET {seq}/{YYYY}'],
    ] as const) {
      await h.settings.adminService.setValueForSubset(key, ['inv-ret-corr'], pattern, null, {
        actorAdminUserId: '00000000-0000-0000-0000-000000000000',
      });
    }
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** A delivered, paid per-rate order: Widget 3 × 10.00 and Gadget 1 × 20.00 at 23 %, 61.50 by bank transfer. */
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
      productSnapshot: { sku: 'RET-1', name: 'Widget', primaryAssetUrl: null },
      quantity: 3,
      position: 0,
      unitPrice: '10.00',
      taxRate: '0.2300',
      lineTotal: '36.90',
    });
    const gadget = em.create(OrderItem, {
      orderId: order.id,
      productId: randomUUID(),
      productSnapshot: { sku: 'RET-2', name: 'Gadget', primaryAssetUrl: null },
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
   * Submit a case on `lines`, authorize, receive and settle it with a refund:
   * each line at `approve(default)`, the default when absent.
   */
  async function settleCase(
    orderId: string,
    kind: 'complaint' | 'return',
    lines: Array<{ orderItemId: string; quantity: number }>,
    options: {
      approve?: (defaultRefund: number) => number;
      createCorrectiveInvoice?: boolean;
      beforeSettling?: (caseId: string) => Promise<void>;
      /** A settled complaint on the same units, which filing would otherwise count against them. */
      over?: string;
    } = {},
  ): Promise<{ caseId: string; rmaNumber: string; correctiveInvoiceId: string | null }> {
    const reasonId = await anyReasonId(h.em());
    const restore = options.over ? await setAside(options.over) : null;
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind, lines: lines.map((l) => ({ ...l, reasonId })) },
    });
    if (restore) await restore();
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
    const prefill = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${detail.id}/settlement`, cookies: ADMIN_COOKIE });
    expect(prefill.statusCode, prefill.body).toBe(200);
    const defaults = new Map(
      (prefill.json() as { data: { items: Array<{ returnCaseItemId: string; defaultRefundAmount: number }> } }).data.items.map((it) => [
        it.returnCaseItemId,
        it.defaultRefundAmount,
      ]),
    );
    const settled = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/settlement`,
      cookies: ADMIN_COOKIE,
      payload: {
        resolutionType: 'refund',
        // Issue #2787 (PR 3) — a reduced return line says what it withheld.
        lines: await withDeductionReasons(
          h,
          detail.id,
          detail.items.map((it) => {
            const def = defaults.get(it.id) ?? it.defaultRefundAmount;
            return { returnCaseItemId: it.id, approvedRefundAmount: options.approve ? options.approve(def) : def };
          }),
        ),
        refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
        ...(options.createCorrectiveInvoice === undefined ? {} : { createCorrectiveInvoice: options.createCorrectiveInvoice }),
      },
    });
    expect(settled.statusCode, settled.body).toBe(200);
    const result = (settled.json() as { data: { correctiveInvoiceId?: string | null } }).data;
    return { caseId: detail.id, rmaNumber, correctiveInvoiceId: result.correctiveInvoiceId ?? null };
  }

  /**
   * Feature 155 (FR-033) counts a complaint's units against what a return may
   * still name, so a complaint and a return of the same units are reached only
   * by cases filed before it. Filing reproduces that by setting the complaint
   * aside (as rejected) for the moment of filing, and restoring it at once —
   * before the return is settled, so its default is recomputed with the
   * complaint money (issue #875).
   */
  async function setAside(caseId: string): Promise<() => Promise<void>> {
    const statusCode = await withSystemScope('test: set the complaint aside', async () => {
      const em = h.em().fork();
      const rc = await em.findOneOrFail(ReturnCase, { id: caseId });
      const was = rc.statusCode;
      rc.statusCode = 'rejected';
      await em.flush();
      return was;
    });
    return () =>
      withSystemScope('test: restore the complaint', async () => {
        const em = h.em().fork();
        (await em.findOneOrFail(ReturnCase, { id: caseId })).statusCode = statusCode;
        await em.flush();
      });
  }

  async function issue(orderId: string, kind: 'invoice' | 'proforma' = 'invoice'): Promise<IssueResponse> {
    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/invoices`, cookies: ADMIN_COOKIE, payload: { kind } });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as IssueResponse;
  }

  const linesOf = (lines: IssuedLine[]) =>
    lines.map((l) => [l.name, l.quantity, l.netValue, l.grossValue]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  const refundOf = (caseId: string) =>
    withSystemScope('test: read the refund row', () => h.em().fork().findOneOrFail(Refund, { returnCaseId: caseId }));

  /** The day a case was settled, in the shop's time zone (`returns.time_zone`'s default, Europe/Warsaw). */
  async function settledOn(caseId: string): Promise<string> {
    const rc = await withSystemScope('test: read the case', () => h.em().fork().findOneOrFail(ReturnCase, { id: caseId }));
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(
      rc.resolvedAt as Date,
    );
  }

  async function documentsOf(orderId: string) {
    return withSystemScope('test: read the documents', async () => {
      const em = h.em().fork();
      const original = await em.findOneOrFail(Invoice, { orderId, kind: 'invoice' });
      const corrections = await em.find(Invoice, { orderId, kind: 'correction' }, { orderBy: { issuedAt: 'asc', number: 'asc' } });
      const lines = await em.find(InvoiceLine, { invoiceId: { $in: corrections.map((c) => c.id) } }, { orderBy: { invoiceId: 'asc', ordinal: 'asc' } });
      return { original, corrections, lines };
    });
  }

  /**
   * The money identity (design §10, risk 1): the invoice less its corrections
   * is what was paid less what was refunded — the 61.50 received, less every
   * refund the order's cases recorded.
   */
  async function expectMoneyIdentity(orderId: string): Promise<void> {
    const { original, corrections } = await documentsOf(orderId);
    const refunds = await withSystemScope('test: read the refunds', async () => {
      const em = h.em().fork();
      const cases = await em.find(ReturnCase, { orderId });
      return em.find(Refund, { returnCaseId: { $in: cases.map((c) => c.id) } });
    });
    const invoiced = moneyDifference(original.total, moneySum(['0', ...corrections.map((c) => c.total)]));
    const kept = moneyDifference('61.50', moneySum(['0', ...refunds.map((r) => r.amount)]));
    expect(invoiced).toBe(kept);
  }

  it('settling a return before any invoice records that its correction awaits the invoice, whatever the opt-out', async () => {
    const { orderId, widget } = await seedOrder();
    let required: unknown;
    const { caseId, correctiveInvoiceId } = await settleCase(orderId, 'return', [{ orderItemId: widget, quantity: 1 }], {
      createCorrectiveInvoice: false,
      beforeSettling: async (id) => {
        const prefill = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}/settlement`, cookies: ADMIN_COOKIE });
        required = (prefill.json() as { data: { correctiveInvoiceRequired?: boolean } }).data.correctiveInvoiceRequired;
      },
    });
    expect(required).toBe(true);
    expect(correctiveInvoiceId).toBeNull();
    expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('awaiting_invoice');
  });

  it('a partial return: the invoice at full value, then one correction naming the return and its day', async () => {
    const { orderId, widget } = await seedOrder();
    const { caseId, rmaNumber } = await settleCase(orderId, 'return', [{ orderItemId: widget, quantity: 1 }]);
    const date = await settledOn(caseId);

    const issued = await issue(orderId);
    expect(linesOf(issued.data.lines)).toEqual([
      ['Gadget', 1, 20, 24.6],
      ['Widget', 3, 30, 36.9],
    ]);
    // The return refund is documented by the correction, so it is not netted out of what was paid.
    expect([issued.data.grossTotal, issued.data.paidTotal, issued.data.amountDue]).toEqual([61.5, 61.5, 0]);

    const { original, corrections, lines } = await documentsOf(orderId);
    expect(corrections.map((c) => [c.originalInvoiceId, c.total, c.netTotal, c.taxTotal, c.saleDate])).toEqual([
      [original.id, '12.30', '10.00', '2.30', original.saleDate],
    ]);
    expect(lines.map((l) => [l.name, l.quantity, l.taxRate, l.grossValue, l.orderItemId])).toEqual([
      [`Zwrot towaru (zwrot ${rmaNumber} z dnia ${date}): Widget`, '1.000', '0.2300', '12.30', widget],
    ]);
    expect(issued.corrections).toEqual({
      issued: [{ returnCaseId: caseId, invoiceId: corrections[0]!.id, number: corrections[0]!.number }],
      failed: [],
    });
    const refund = await refundOf(caseId);
    expect([refund.correctiveInvoiceOutcome, refund.correctiveInvoiceId]).toEqual(['issued', corrections[0]!.id]);
    await expectMoneyIdentity(orderId);
  });

  // Q-2 (a) — an order returned in full before the invoice: a full invoice
  // and a correction to zero, even with the order marked refunded.
  it('an order returned in full and marked refunded: a full invoice, then a correction to zero', async () => {
    const { orderId, widget, gadget } = await seedOrder();
    await settleCase(orderId, 'return', [
      { orderItemId: widget, quantity: 3 },
      { orderItemId: gadget, quantity: 1 },
    ]);
    await withSystemScope('test: the order marked refunded', async () => {
      const em = h.em().fork();
      (await em.findOneOrFail(Order, { id: orderId })).paymentStatus = 'refunded';
      await em.flush();
    });

    const issued = await issue(orderId);
    expect([issued.data.grossTotal, issued.data.paidTotal]).toEqual([61.5, 61.5]);
    const { corrections } = await documentsOf(orderId);
    expect(corrections.map((c) => c.total)).toEqual(['61.50']);
    await expectMoneyIdentity(orderId);
  });

  // Q-B — the complaint money and the return of the same line in one correction.
  it('a complaint, then the line returned in full: one correction to zero naming both', async () => {
    const { orderId, gadget } = await seedOrder();
    const complaint = await settleCase(orderId, 'complaint', [{ orderItemId: gadget, quantity: 1 }], { approve: () => 4.6 });
    const ret = await settleCase(orderId, 'return', [{ orderItemId: gadget, quantity: 1 }], { over: complaint.caseId });
    const agreed = await settledOn(complaint.caseId);
    const returned = await settledOn(ret.caseId);

    const issued = await issue(orderId);
    const { corrections, lines } = await documentsOf(orderId);
    expect(corrections.map((c) => c.total)).toEqual(['24.60']);
    expect(lines.map((l) => [l.name, l.quantity, l.grossValue])).toEqual([
      [
        `Zwrot towaru po reklamacji (reklamacja ${complaint.rmaNumber} uzgodniona ${agreed}; zwrot ${ret.rmaNumber} z dnia ${returned}): Gadget`,
        '1.000',
        '24.60',
      ],
    ]);
    expect(issued.corrections?.issued.map((c) => [c.returnCaseId, c.invoiceId]).sort()).toEqual(
      [
        [complaint.caseId, corrections[0]!.id],
        [ret.caseId, corrections[0]!.id],
      ].sort(),
    );
    const complaintRefund = await refundOf(complaint.caseId);
    expect([complaintRefund.correctiveInvoiceOutcome, complaintRefund.correctiveInvoiceId]).toEqual(['issued', corrections[0]!.id]);
    const entries = await h.em().fork().find(AuditLogEntry, { action: 'return_case.corrective_invoice.record', objectId: complaint.caseId });
    expect(entries.map((e) => (e.stateAfter as { includedInReturnCaseIds?: string[] }).includedInReturnCaseIds)).toEqual([[ret.caseId]]);
    expectNoAuditValues(entries as never, ['24.60', '4.60', 'Gadget', TEST_ORGANIZATION_ID]);
    await expectMoneyIdentity(orderId);
  });

  // Issue #2820 — the correction the pre-invoice planner builds over an
  // absorbed complaint states both, once, as its reason, and a mixed cause.
  it('states the absorbed complaint and the return as the reason of that correction, with a mixed cause', async () => {
    const { orderId, gadget } = await seedOrder();
    const complaint = await settleCase(orderId, 'complaint', [{ orderItemId: gadget, quantity: 1 }], { approve: () => 4.6 });
    const ret = await settleCase(orderId, 'return', [{ orderItemId: gadget, quantity: 1 }], { over: complaint.caseId });
    const agreed = await settledOn(complaint.caseId);
    const returned = await settledOn(ret.caseId);

    await issue(orderId);
    const { corrections } = await documentsOf(orderId);
    expect(corrections.map((c) => [c.correctionReason, c.correctionCause])).toEqual([
      [`Zwrot towaru po reklamacji (reklamacja ${complaint.rmaNumber} uzgodniona ${agreed}; zwrot ${ret.rmaNumber} z dnia ${returned})`, 'mixed'],
    ]);
  });

  it('a complaint, then the line returned in full with a fee withheld: the correction leaves the fee and names it', async () => {
    const { orderId, gadget } = await seedOrder();
    const complaint = await settleCase(orderId, 'complaint', [{ orderItemId: gadget, quantity: 1 }], { approve: () => 4.6 });
    // 20.00 left to refund after the complaint; 15.00 approved withholds 5.00.
    await settleCase(orderId, 'return', [{ orderItemId: gadget, quantity: 1 }], { approve: () => 15, over: complaint.caseId });

    await issue(orderId);
    const { corrections, lines } = await documentsOf(orderId);
    expect(corrections.map((c) => c.total)).toEqual(['19.60']);
    expect(lines[0]!.name).toContain('; potrącono 5,00 PLN brutto: Opened packaging): Gadget');
    expect(lines[0]!.name).not.toContain('Obniżka ceny');
    await expectMoneyIdentity(orderId);
  });

  it('a complaint on a line returned only in part keeps its own price-reduction correction', async () => {
    const { orderId, widget } = await seedOrder();
    const complaint = await settleCase(orderId, 'complaint', [{ orderItemId: widget, quantity: 1 }], { approve: () => 3 });
    const ret = await settleCase(orderId, 'return', [{ orderItemId: widget, quantity: 1 }]);

    await issue(orderId);
    const { corrections } = await documentsOf(orderId);
    expect(corrections).toHaveLength(2);
    expect((await refundOf(complaint.caseId)).correctiveInvoiceOutcome).toBe('issued');
    expect((await refundOf(ret.caseId)).correctiveInvoiceOutcome).toBe('issued');
    await expectMoneyIdentity(orderId);
  });

  it('names a return corrected after the invoice the same way (Q-7)', async () => {
    const { orderId, widget } = await seedOrder();
    await issue(orderId);
    const { caseId, rmaNumber, correctiveInvoiceId } = await settleCase(orderId, 'return', [{ orderItemId: widget, quantity: 1 }]);
    const date = await settledOn(caseId);
    const { lines } = await documentsOf(orderId);
    expect(correctiveInvoiceId).not.toBeNull();
    expect(lines.map((l) => l.name)).toEqual([`Zwrot towaru (zwrot ${rmaNumber} z dnia ${date}): Widget`]);
  });

  describe('a return settled before the upgrade', () => {
    async function asLegacy(caseId: string, outcome: 'not_due' | 'not_requested'): Promise<void> {
      await withSystemScope('test: write the refund as 0.116.0 did', async () => {
        const em = h.em().fork();
        const refund = await em.findOneOrFail(Refund, { returnCaseId: caseId });
        refund.correctiveInvoiceOutcome = outcome;
        refund.correctiveInvoiceId = null;
        await em.flush();
      });
    }

    it.each(['not_due', 'not_requested'] as const)('left on `%s` on an order not invoiced yet: shown waiting, then corrected after the invoice', async (outcome) => {
      const { orderId, widget } = await seedOrder();
      const { caseId } = await settleCase(orderId, 'return', [{ orderItemId: widget, quantity: 1 }]);
      await asLegacy(caseId, outcome);
      const detail = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${caseId}`, cookies: ADMIN_COOKIE });
      expect((detail.json() as { data: { correctiveInvoice: unknown } }).data.correctiveInvoice).toEqual({
        outcome: 'awaiting_invoice',
        invoiceId: null,
      });

      const issued = await issue(orderId);
      expect(issued.data.paidTotal).toBe(61.5);
      expect(issued.corrections?.issued.map((c) => c.returnCaseId)).toEqual([caseId]);
      expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('issued');
      await expectMoneyIdentity(orderId);
    });

    /** An order invoiced under 0.116.0: the returned line was left off its invoice, and the return is `not_due`. */
    async function invoicedBefore(): Promise<{ orderId: string; returnId: string; complaintId: string }> {
      const { orderId, gadget } = await seedOrder();
      const complaint = await settleCase(orderId, 'complaint', [{ orderItemId: gadget, quantity: 1 }], { approve: () => 4.6 });
      const ret = await settleCase(orderId, 'return', [{ orderItemId: gadget, quantity: 1 }], { over: complaint.caseId });
      await asLegacy(ret.caseId, 'not_due');
      await withSystemScope('test: the invoice 0.116.0 issued', async () => {
        const em = h.em().fork();
        const invoice = em.create(Invoice, {
          orderId,
          salesChannelId: CH,
          kind: 'invoice',
          number: `FVOLD ${randomUUID().slice(0, 8)}`,
          issuedAt: new Date(),
          saleDate: new Date().toISOString().slice(0, 10),
          currency: 'PLN',
          netTotal: '30.00',
          taxTotal: '6.90',
          total: '36.90',
          paidTotal: '36.90',
          issuedBy: 'system',
          status: 'ready',
        } as never);
        await em.persist(invoice).flush();
        const refund = await em.findOneOrFail(Refund, { returnCaseId: complaint.caseId });
        refund.correctiveInvoiceOutcome = 'failed';
        await em.flush();
      });
      return { orderId, returnId: ret.caseId, complaintId: complaint.caseId };
    }

    it('on an order already invoiced: the return is left untouched', async () => {
      const { orderId, returnId } = await invoicedBefore();
      const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${returnId}/corrective-invoice`, cookies: ADMIN_COOKIE });
      expect(res.statusCode, res.body).toBe(409);
      expect(await h.em().fork().find(Invoice, { orderId, kind: 'correction' })).toHaveLength(0);
      expect((await refundOf(returnId)).correctiveInvoiceOutcome).toBe('not_due');
    });

    // Q-4 (a), owner — a complaint left failed on a 0.116.0 invoice that
    // dropped its line: refused, for the accountant's manual correction.
    it('a complaint left failed on such an invoice is refused for a manual correction', async () => {
      const { orderId, complaintId } = await invoicedBefore();
      const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${complaintId}/corrective-invoice`, cookies: ADMIN_COOKIE });
      expect(res.statusCode, res.body).toBe(409);
      expect((res.json() as { error: { code: string } }).error.code).toBe('RETURN_CORRECTION_MANUAL_REQUIRED');
      expect(await h.em().fork().find(Invoice, { orderId, kind: 'correction' })).toHaveLength(0);
      expect((await refundOf(complaintId)).correctiveInvoiceOutcome).toBe('failed');
    });
  });

  describe('a return correction that cannot be issued after the invoice', () => {
    async function refused(): Promise<{ orderId: string; caseId: string; issued: IssueResponse }> {
      const { orderId, widget } = await seedOrder();
      const { caseId } = await settleCase(orderId, 'return', [{ orderItemId: widget, quantity: 1 }]);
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

    it('leaves the invoice issued, and is issued once from the return case', async () => {
      const { orderId, caseId, issued } = await refused();
      expect(issued.corrections).toEqual({ issued: [], failed: [{ returnCaseId: caseId, code: 'INVOICE_CORRECTION_CURRENCY_MISMATCH' }] });
      expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('failed');

      const retried = await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${caseId}/corrective-invoice`, cookies: ADMIN_COOKIE });
      expect(retried.statusCode, retried.body).toBe(200);
      const again = await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${caseId}/corrective-invoice`, cookies: ADMIN_COOKIE });
      expect(again.statusCode, again.body).toBe(200);
      const { corrections } = await documentsOf(orderId);
      expect(corrections.map((c) => c.total)).toEqual(['12.30']);
      expect((retried.json() as { data: unknown }).data).toEqual({ outcome: 'issued', invoiceId: corrections[0]!.id });
      await expectMoneyIdentity(orderId);
    });
  });

  // Review of #2806 — a return case with a refund and no goods line. No filing
  // path makes one (`lines` is `min(1)` and every line of an order's case names
  // its order line); only rows written past the API do. Its correction names
  // nothing to credit, so it is never asked for: the refund is recorded
  // `failed`, by the Command, with its own code, and the operator issues it
  // from the case once the case is repaired.
  describe('a return case with a refund and no goods line (rows written past the API)', () => {
    async function lineless(orderId: string): Promise<string> {
      return withSystemScope('test: a case with no line', async () => {
        const em = h.em().fork();
        const rc = em.create(ReturnCase, {
          kind: 'return',
          orderId,
          salesChannelId: CH,
          customerAccountId: TEST_CUSTOMER_ID,
          organizationId: TEST_ORGANIZATION_ID,
          statusCode: 'resolved',
          resolutionType: 'refund',
          currency: 'PLN',
          submittedAt: new Date(),
          resolvedAt: new Date(),
        } as never);
        em.create(Refund, {
          returnCaseId: (rc as { id: string }).id,
          resolutionType: 'refund',
          amount: '12.30',
          currency: 'PLN',
          settlementState: 'issued',
          correctiveInvoiceOutcome: 'awaiting_invoice',
        } as never);
        await em.flush();
        return (rc as { id: string }).id;
      });
    }

    const auditOf = (caseId: string) =>
      withSystemScope('test: read the audit', () =>
        h.em().fork().find(AuditLogEntry, { action: 'return_case.corrective_invoice.record', objectId: caseId }, { orderBy: { actedAt: 'asc' } }),
      );

    it('records it failed through the Command, asks for no document, and issues it from the case once repaired', async () => {
      const { orderId, widget } = await seedOrder();
      const caseId = await lineless(orderId);

      const issued = await issue(orderId);
      expect(issued.data.paidTotal).toBe(61.5);
      expect(issued.corrections).toEqual({ issued: [], failed: [{ returnCaseId: caseId, code: 'RETURN_CORRECTION_NO_LINES' }] });
      expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('failed');
      expect((await documentsOf(orderId)).corrections).toHaveLength(0);
      const recorded = await auditOf(caseId);
      expect(recorded).toHaveLength(1);
      expect((recorded[0]!.stateAfter as { correctiveInvoice?: string }).correctiveInvoice).toBe('failed');

      // The operator's retry, before the case is repaired: refused with the same code, nothing issued.
      const refusedAgain = await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${caseId}/corrective-invoice`, cookies: ADMIN_COOKIE });
      expect(refusedAgain.statusCode, refusedAgain.body).toBe(422);
      expect((refusedAgain.json() as { error: { code: string } }).error.code).toBe('RETURN_CORRECTION_NO_LINES');
      expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('failed');
      expect((await documentsOf(orderId)).corrections).toHaveLength(0);

      // Repaired — the line the refund paid for written back — the same action issues it.
      await withSystemScope('test: repair the case', async () => {
        const em = h.em().fork();
        em.create(ReturnCaseItem, {
          returnCaseId: caseId,
          orderItemId: widget,
          productName: 'Widget',
          quantity: 1,
          reasonId: await anyReasonId(h.em()),
          defaultRefundAmount: '12.30',
          defaultDiscountAmount: '0.00',
          approvedRefundAmount: '12.30',
        } as never);
        await em.flush();
      });
      const retried = await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${caseId}/corrective-invoice`, cookies: ADMIN_COOKIE });
      expect(retried.statusCode, retried.body).toBe(200);
      const { corrections } = await documentsOf(orderId);
      expect(corrections.map((c) => c.total)).toEqual(['12.30']);
      expect((retried.json() as { data: unknown }).data).toEqual({ outcome: 'issued', invoiceId: corrections[0]!.id });
      expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('issued');
      await expectMoneyIdentity(orderId);
    });

    it('does not hold back the corrections of the other cases', async () => {
      const { orderId, widget } = await seedOrder();
      const { caseId: returned } = await settleCase(orderId, 'return', [{ orderItemId: widget, quantity: 1 }]);
      const caseId = await lineless(orderId);
      const issued = await issue(orderId);
      expect(issued.corrections?.issued.map((c) => c.returnCaseId)).toEqual([returned]);
      expect(issued.corrections?.failed).toEqual([{ returnCaseId: caseId, code: 'RETURN_CORRECTION_NO_LINES' }]);
      expect((await refundOf(returned)).correctiveInvoiceOutcome).toBe('issued');
    });
  });

  // Review of PR #865, F3 — issuance holds the order's returns lock, so a
  // settlement in progress is either all before the invoice or all after it.
  it('waits for a settlement of the order in progress, then corrects it after the invoice', async () => {
    const { orderId, widget } = await seedOrder();
    const other = h.em().fork();
    await other.begin();
    let issuing: Promise<IssueResponse> | null = null;
    try {
      await other.execute('select pg_advisory_xact_lock(hashtext(?))', [`return_cases:${orderId}`]);
      let done = false;
      issuing = issue(orderId).finally(() => {
        done = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 750));
      expect(done, 'the invoice did not wait for the settlement in progress').toBe(false);
    } finally {
      await other.commit();
    }
    await issuing!;
    // Settled after the invoice: corrected at its settlement, under the same lock.
    const { caseId, correctiveInvoiceId } = await settleCase(orderId, 'return', [{ orderItemId: widget, quantity: 1 }]);
    expect(correctiveInvoiceId).not.toBeNull();
    expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('issued');
    await expectMoneyIdentity(orderId);
  });
});
