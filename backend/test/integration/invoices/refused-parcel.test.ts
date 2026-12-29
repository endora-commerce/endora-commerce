import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { moneyDifference, moneySum, type InvoiceDetail } from '@endora-commerce/contracts';
import { Invoice, InvoiceLine, Order, OrderItem, Refund, ReturnCase } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, setSellerSettings } from './helpers.js';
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
    failed: Array<{ returnCaseId: string | null; code: string }>;
  };
}

/**
 * Issue #2787 (PR 2, accountant's ruling of 2026-12-20) — a return case marked
 * *Parcel refused — never delivered*. Two branches, each its own case here:
 *
 * - **(a) no VAT invoice covers the goods yet.** There was no delivery, so no
 *   tax point: the first VAT invoice leaves the refused quantities off, and no
 *   correction follows it. The refund is not deferred, and the case's
 *   correction outcome is a final `not_due`. An order refused in full has no
 *   sale to invoice and is refused, as 0.116.0 refused an order returned in
 *   full.
 * - **(b) a VAT invoice already covers them** (issued before dispatch): the
 *   settlement issues a correction zeroing them, whose line says the parcel
 *   was refused, with the return and the day it was settled. That correction
 *   is mandatory (coordinator's ruling), and since issue #2819 so is every
 *   other settlement's after a VAT invoice the platform issued: the
 *   operator's opt-out is refused.
 *
 * Either way the invoice less its corrections is what was paid less what was
 * refunded.
 */
describe('invoices — a refused parcel (#2787)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-refused');
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    for (const [key, pattern] of [
      ['invoices.numbering.invoice.pattern', 'FVREF {seq}/{YYYY}'],
      ['invoices.numbering.proforma.pattern', 'PFREF {seq}/{YYYY}'],
      ['invoices.numbering.correction.pattern', 'KORREF {seq}/{YYYY}'],
    ] as const) {
      await h.settings.adminService.setValueForSubset(key, ['inv-refused'], pattern, null, {
        actorAdminUserId: '00000000-0000-0000-0000-000000000000',
      });
    }
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** A paid per-rate order: Widget 3 × 10.00 and Gadget 1 × 20.00 at 23 %, 61.50 by bank transfer. */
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
      productSnapshot: { sku: 'REF-1', name: 'Widget', primaryAssetUrl: null },
      quantity: 3,
      position: 0,
      unitPrice: '10.00',
      taxRate: '0.2300',
      lineTotal: '36.90',
    });
    const gadget = em.create(OrderItem, {
      orderId: order.id,
      productId: randomUUID(),
      productSnapshot: { sku: 'REF-2', name: 'Gadget', primaryAssetUrl: null },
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
   * File a return on `lines`, authorize and receive it, mark it refused when
   * asked, and settle it with a refund at the defaults.
   */
  async function settleReturn(
    orderId: string,
    lines: Array<{ orderItemId: string; quantity: number }>,
    options: { refused?: boolean; createCorrectiveInvoice?: boolean; refusedWith?: string; damages?: number } = {},
  ): Promise<{ caseId: string; rmaNumber: string; correctiveInvoiceId: string | null; correctiveInvoiceRequired: unknown }> {
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: lines.map((l) => ({ ...l, reasonId })) },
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
    if (options.refused) {
      const marked = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/returns/${detail.id}/delivery-refused`,
        cookies: ADMIN_COOKIE,
        payload: { deliveryRefused: true },
      });
      expect(marked.statusCode, marked.body).toBe(200);
    }
    const prefill = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${detail.id}/settlement`, cookies: ADMIN_COOKIE });
    expect(prefill.statusCode, prefill.body).toBe(200);
    const pf = (prefill.json() as {
      data: { correctiveInvoiceRequired?: boolean; items: Array<{ returnCaseItemId: string; defaultRefundAmount: number }> };
    }).data;
    const settle = (createCorrectiveInvoice: boolean | undefined) =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/returns/${detail.id}/settlement`,
        cookies: ADMIN_COOKIE,
        payload: {
          resolutionType: 'refund',
          lines: pf.items.map((it) => ({
            returnCaseItemId: it.returnCaseItemId,
            approvedRefundAmount: Number(moneyDifference(it.defaultRefundAmount, options.damages ?? 0)),
            ...(options.damages ? { deductionKind: 'damages', deductionReason: 'Damaged on the way back' } : {}),
          })),
          refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
          ...(createCorrectiveInvoice === undefined ? {} : { createCorrectiveInvoice }),
        },
      });
    let settled = await settle(options.createCorrectiveInvoice);
    if (options.refusedWith) {
      // Refused before anything moves (issue #2819); settled again with the correction.
      expect(settled.statusCode, settled.body).toBe(422);
      expect((settled.json() as { error: unknown }).error).toMatchObject({ code: 'VALIDATION_FAILED', details: { code: options.refusedWith } });
      expect(await withSystemScope('test: nothing settled', () => h.em().fork().find(Refund, { returnCaseId: detail.id }))).toHaveLength(0);
      settled = await settle(undefined);
    }
    expect(settled.statusCode, settled.body).toBe(200);
    const result = (settled.json() as { data: { correctiveInvoiceId?: string | null } }).data;
    return {
      caseId: detail.id,
      rmaNumber,
      correctiveInvoiceId: result.correctiveInvoiceId ?? null,
      correctiveInvoiceRequired: pf.correctiveInvoiceRequired,
    };
  }

  const issueRaw = (orderId: string) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/invoices`, cookies: ADMIN_COOKIE, payload: { kind: 'invoice' } });

  async function issue(orderId: string): Promise<IssueResponse> {
    const res = await issueRaw(orderId);
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as IssueResponse;
  }

  /** The operator confirms the manual transfer of a case's refund (a bank-transfer order). */
  const paidOut = (caseId: string) =>
    withSystemScope('test: the manual refund paid out', async () => {
      const em = h.em().fork();
      (await em.findOneOrFail(Refund, { returnCaseId: caseId })).settlementState = 'issued';
      await em.flush();
    });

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

  /** The invoice less its corrections is the 61.50 received less every refund the order's cases recorded. */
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

  describe('(a) no VAT invoice covers the goods yet', () => {
    it('leaves the refused goods off the first invoice, with no correction for them, and corrects a delivered return beside them', async () => {
      const { orderId, widget, gadget } = await seedOrder();
      const refused = await settleReturn(orderId, [{ orderItemId: gadget, quantity: 1 }], { refused: true });
      const delivered = await settleReturn(orderId, [{ orderItemId: widget, quantity: 1 }]);
      await paidOut(refused.caseId);

      // Nothing is corrected for a refused parcel, so nothing is mandatory, and its outcome is final.
      expect(refused.correctiveInvoiceRequired).toBe(false);
      expect(delivered.correctiveInvoiceRequired).toBe(true);
      expect((await refundOf(refused.caseId)).correctiveInvoiceOutcome).toBe('not_due');
      const shown = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${refused.caseId}`, cookies: ADMIN_COOKIE });
      expect((shown.json() as { data: { correctiveInvoice: unknown; deliveryRefused: unknown } }).data).toMatchObject({
        correctiveInvoice: { outcome: 'not_due', invoiceId: null },
        deliveryRefused: true,
      });

      const issued = await issue(orderId);
      expect(issued.data.lines.map((l) => [l.name, l.quantity, l.grossValue])).toEqual([['Widget', 3, 36.9]]);
      // The refused parcel's refund is not deferred: what was paid for it is not on the invoice.
      expect([issued.data.grossTotal, issued.data.paidTotal, issued.data.amountDue]).toEqual([36.9, 36.9, 0]);
      expect(issued.corrections?.issued.map((c) => c.returnCaseId)).toEqual([delivered.caseId]);
      expect(issued.corrections?.failed).toEqual([]);

      const { corrections } = await documentsOf(orderId);
      expect(corrections.map((c) => c.total)).toEqual(['12.30']);
      const refund = await refundOf(refused.caseId);
      expect([refund.correctiveInvoiceOutcome, refund.correctiveInvoiceId ?? null]).toEqual(['not_due', null]);
      await expectMoneyIdentity(orderId);

      // Asked from the case, there is still nothing to issue.
      const retried = await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${refused.caseId}/corrective-invoice`, cookies: ADMIN_COOKIE });
      expect(retried.statusCode, retried.body).toBe(409);
    });

    // Issue #3406 — the delivery at 23 % is left alone there, and no net gives 5.27.
    it('charges a delivery left alone at its rate as it was paid, and comes to the money kept', async () => {
      const { orderId, widget, gadget } = await seedOrder();
      await withSystemScope('test: two rates and a delivery', async () => {
        const em = h.em().fork();
        const order = await em.findOneOrFail(Order, { id: orderId });
        Object.assign(order, {
          subtotal: '50.06',
          deliveryTotal: '8.42',
          taxTotal: '9.05',
          total: '66.39',
          chargeLines: [
            { kind: 'delivery', rate: '0.05', gross: '3.15', net: '3.00' },
            { kind: 'delivery', rate: '0.23', gross: '5.27', net: '4.28' },
          ],
        });
        Object.assign(await em.findOneOrFail(OrderItem, { id: widget }), { unitPrice: '10.02', lineTotal: '36.97' });
        Object.assign(await em.findOneOrFail(OrderItem, { id: gadget }), { taxRate: '0.0500', lineTotal: '21.00' });
        await em.flush();
      });
      const refused = await settleReturn(orderId, [{ orderItemId: widget, quantity: 3 }], { refused: true });
      await paidOut(refused.caseId);
      expect((await refundOf(refused.caseId)).amount).toBe('36.97');

      const issued = await issue(orderId);
      expect([issued.data.grossTotal, issued.data.paidTotal, issued.data.amountDue]).toEqual([29.42, 29.42, 0]);
      const { original } = await documentsOf(orderId);
      expect(original.vatSummary?.map((r) => [Number(r.taxRate), r.netTotal, r.vatAmount, r.grossTotal])).toEqual([
        [0.05, '23.00', '1.15', '24.15'],
        [0.23, '4.28', '0.99', '5.27'],
      ]);

      // Every reader is handed the stored VAT; the net times the rate would be 0.98.
      const shown = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices/${original.id}`, cookies: ADMIN_COOKIE });
      expect(shown.statusCode, shown.body).toBe(200);
      const { data } = shown.json() as { data: InvoiceDetail };
      expect([data.netTotal, data.taxTotal, data.grossTotal]).toEqual([27.28, 2.14, 29.42]);
      expect(data.vatSummary).toContainEqual({ taxRate: 0.23, netTotal: 4.28, vatAmount: 0.99, grossTotal: 5.27 });
      expect(data.lines.find((l) => l.lineKind === 'delivery' && l.taxRate === 0.23)).toMatchObject({ netValue: 4.28, grossValue: 5.27 });
    });

    // Issue #2904 — what an operator reads before marking the order refunded, and the way back.
    it('shows the damages before the refunded mark, and invoices the kept goods once a mark set by mistake is withdrawn', async () => {
      const { orderId, gadget } = await seedOrder();
      const refused = await settleReturn(orderId, [{ orderItemId: gadget, quantity: 1 }], { refused: true, damages: 10 });
      await paidOut(refused.caseId);
      const mark = (method: 'GET' | 'DELETE') =>
        h.app.inject({ method, url: `/api/v1/admin/orders/${orderId}/refund-mark`, cookies: ADMIN_COOKIE });

      const shown = await mark('GET');
      expect(shown.statusCode, shown.body).toBe(200);
      expect((shown.json() as { data: unknown }).data).toEqual({
        currency: 'PLN',
        received: '61.50',
        refunded: '14.60',
        keptDamages: '10.00',
        keptFees: '0.00',
        markAdds: '46.90',
        goodsKept: true,
        withdrawable: false,
      });

      const marked = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/orders/${orderId}/payment-status`,
        cookies: ADMIN_COOKIE,
        payload: { to: 'refunded' },
      });
      expect(marked.statusCode, marked.body).toBe(200);
      const refusedInvoice = await issueRaw(orderId);
      expect(refusedInvoice.statusCode, refusedInvoice.body).toBe(422);
      expect((refusedInvoice.json() as { error: { code: string } }).error.code).toBe('INVOICE_ORDER_REFUNDED');

      const withdrawn = await mark('DELETE');
      expect(withdrawn.statusCode, withdrawn.body).toBe(200);
      const issued = await issue(orderId);
      expect(issued.data.lines.map((l) => [l.name, l.quantity, l.grossValue])).toEqual([['Widget', 3, 36.9]]);
      expect([issued.data.grossTotal, issued.data.paidTotal, issued.data.amountDue]).toEqual([36.9, 36.9, 0]);
    });

    it('refuses the invoice of an order refused in full, as an order returned in full was', async () => {
      const { orderId, widget, gadget } = await seedOrder();
      await settleReturn(
        orderId,
        [
          { orderItemId: widget, quantity: 3 },
          { orderItemId: gadget, quantity: 1 },
        ],
        { refused: true },
      );
      const res = await issueRaw(orderId);
      expect(res.statusCode, res.body).toBe(422);
      expect((res.json() as { error: { code: string; details: { reason?: string } } }).error).toMatchObject({
        code: 'INVOICE_ORDER_REFUNDED',
        details: { reason: 'returned_in_full' },
      });
      expect(await h.em().fork().find(Invoice, { orderId })).toHaveLength(0);
    });
  });

  describe('(b) a VAT invoice already covers the goods', () => {
    it('corrects them to zero at the settlement, saying the parcel was refused', async () => {
      const { orderId, gadget } = await seedOrder();
      // Invoiced before dispatch.
      const invoice = await issue(orderId);
      expect(invoice.data.grossTotal).toBe(61.5);

      const { caseId, rmaNumber, correctiveInvoiceId } = await settleReturn(orderId, [{ orderItemId: gadget, quantity: 1 }], { refused: true });
      const date = await settledOn(caseId);
      expect(correctiveInvoiceId).not.toBeNull();

      const { original, corrections, lines } = await documentsOf(orderId);
      expect(corrections.map((c) => [c.originalInvoiceId, c.total])).toEqual([[original.id, '24.60']]);
      expect(lines.map((l) => [l.name, l.quantity, l.grossValue])).toEqual([
        [`Odmowa przyjęcia przesyłki (zwrot ${rmaNumber} z dnia ${date}): Gadget`, '1.000', '24.60'],
      ]);
      expect(lines[0]!.name).not.toMatch(/przyjęcie towaru/);
      const refund = await refundOf(caseId);
      expect([refund.correctiveInvoiceOutcome, refund.correctiveInvoiceId]).toEqual(['issued', corrections[0]!.id]);
      await expectMoneyIdentity(orderId);
    });

    // Coordinator's ruling (issue #2787) — the invoice covers goods never
    // delivered, so their correction is mandatory; since issue #2819 an
    // ordinary return settled after the invoice is held to the same rule, and
    // the opt-out is refused for both, with nothing settled.
    it('refuses the opt-out for them, as for an ordinary return, and corrects them', async () => {
      const { orderId, widget, gadget } = await seedOrder();
      await issue(orderId);

      const optOut = { createCorrectiveInvoice: false, refusedWith: 'corrective_invoice_required' };
      const refused = await settleReturn(orderId, [{ orderItemId: gadget, quantity: 1 }], { refused: true, ...optOut });
      expect(refused.correctiveInvoiceRequired).toBe(true);
      expect(refused.correctiveInvoiceId).not.toBeNull();
      const date = await settledOn(refused.caseId);
      const delivered = await settleReturn(orderId, [{ orderItemId: widget, quantity: 1 }], optOut);
      expect(delivered.correctiveInvoiceRequired).toBe(true);
      expect(delivered.correctiveInvoiceId).not.toBeNull();

      const { corrections, lines } = await documentsOf(orderId);
      expect(corrections.map((c) => c.total)).toEqual(['24.60', '12.30']);
      expect(lines.map((l) => [l.name, l.grossValue])).toContainEqual([
        `Odmowa przyjęcia przesyłki (zwrot ${refused.rmaNumber} z dnia ${date}): Gadget`,
        '24.60',
      ]);
      for (const caseId of [refused.caseId, delivered.caseId]) {
        expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('issued');
      }
      await expectMoneyIdentity(orderId);
    });
  });
});
