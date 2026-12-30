import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InvoiceDetail, InvoiceReadPort } from '@endora-commerce/contracts';
import { Order, OrderItem } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, setSellerSettings } from './helpers.js';
import { CUSTOMER_COOKIE, anyReasonId, resetReturnGraph } from '../returns/helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

let CH: string;

/**
 * Issue #3282 — a correction asks for no payment: `amountDue` is 0 and the
 * reduction is stated on its own, beside the invoice it corrects. The wording
 * its PDF prints is stored when it is issued, so one issued before the column
 * keeps its print, while its `amountDue` is 0 as well.
 */
describe('invoices — a correction states a reduction (#3282)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-wording');
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    for (const [key, pattern] of [
      ['invoices.numbering.invoice.pattern', 'FVWRD {seq}/{YYYY}'],
      ['invoices.numbering.proforma.pattern', 'PFWRD {seq}/{YYYY}'],
      ['invoices.numbering.correction.pattern', 'KORWRD {seq}/{YYYY}'],
    ] as const) {
      await h.settings.adminService.setValueForSubset(key, ['inv-wording'], pattern, null, {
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
      productSnapshot: { sku: 'WRD-1', name: 'Widget', primaryAssetUrl: null },
      quantity: 3,
      position: 0,
      unitPrice: '10.00',
      taxRate: '0.2300',
      lineTotal: '36.90',
    });
    const gadget = em.create(OrderItem, {
      orderId: order.id,
      productId: randomUUID(),
      productSnapshot: { sku: 'WRD-2', name: 'Gadget', primaryAssetUrl: null },
      quantity: 1,
      position: 1,
      unitPrice: '20.00',
      taxRate: '0.2300',
      lineTotal: '24.60',
    });
    await em.persist([widget, gadget]).flush();
    return { orderId: order.id, widget: widget.id, gadget: gadget.id };
  }

  async function issue(orderId: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'invoice' },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  /** File a case on `lines`, authorize and receive it, mark it refused when asked, and settle it with a refund. */
  async function settle(
    orderId: string,
    lines: Array<{ orderItemId: string; quantity: number }>,
    opts: { kind?: 'return' | 'complaint'; amounts?: number[]; refused?: boolean } = {},
  ): Promise<{ caseId: string; rmaNumber: string; correctiveInvoiceId: string }> {
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: opts.kind ?? 'return', lines: lines.map((l) => ({ ...l, reasonId })) },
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
    if (opts.refused) {
      const marked = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/returns/${detail.id}/delivery-refused`,
        cookies: ADMIN_COOKIE,
        payload: { deliveryRefused: true },
      });
      expect(marked.statusCode, marked.body).toBe(200);
    }
    const settled = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/settlement`,
      cookies: ADMIN_COOKIE,
      payload: {
        resolutionType: 'refund',
        lines: detail.items.map((it, i) => ({ returnCaseItemId: it.id, approvedRefundAmount: opts.amounts?.[i] ?? it.defaultRefundAmount })),
        refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    });
    expect(settled.statusCode, settled.body).toBe(200);
    const correctiveInvoiceId = (settled.json() as { data: { correctiveInvoiceId?: string | null } }).data.correctiveInvoiceId;
    if (!correctiveInvoiceId) throw new Error('expected the settlement to issue a correction');
    return { caseId: detail.id, rmaNumber, correctiveInvoiceId };
  }

  async function detailOf(id: string): Promise<InvoiceDetail> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices/${id}`, cookies: ADMIN_COOKIE });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: InvoiceDetail }).data;
  }
  const sql = (statement: string, params: unknown[]) =>
    withSystemScope('test: change the row', () => h.em().fork().getConnection().execute(statement, params));

  it('names the corrected invoice and asks for no payment', async () => {
    const { orderId, widget } = await seedOrder();
    const invoiceId = await issue(orderId);
    const { correctiveInvoiceId } = await settle(orderId, [{ orderItemId: widget, quantity: 1 }]);
    const invoice = await detailOf(invoiceId);
    const correction = await detailOf(correctiveInvoiceId);

    expect(correction).toMatchObject({
      grossTotal: 12.3,
      paidTotal: 0,
      amountDue: 0,
      overpayment: 0,
      reductionAmount: 12.3,
      correctionWording: 'reduction',
      correctedInvoice: { id: invoiceId, number: invoice.number, issuedAt: invoice.issuedAt, ksefReferenceNumber: null },
    });
    expect(invoice).toMatchObject({ reductionAmount: null, correctionWording: null, correctedInvoice: null });

    // The KSeF number is read when the document is, so one recorded later is stated too.
    await sql(`update "invoices" set "ksef_reference_number" = 'KSEF-FV-1' where "id" = ?`, [invoiceId]);
    expect((await detailOf(correctiveInvoiceId)).correctedInvoice?.ksefReferenceNumber).toBe('KSEF-FV-1');

    // The stored amounts are the ones from before: positive, nothing paid.
    const record = await withSystemScope('test: read the record', () =>
      h.container.resolve<InvoiceReadPort>('invoiceReadPort').findById(correctiveInvoiceId),
    );
    expect([Number(record?.total), Number(record?.paidTotal)]).toEqual([12.3, 0]);
    const pdf = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices/${correctiveInvoiceId}/pdf`, cookies: ADMIN_COOKIE });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
  });

  it('a correction issued before the column keeps its print and is due nothing', async () => {
    const { orderId, widget } = await seedOrder();
    await issue(orderId);
    const { correctiveInvoiceId } = await settle(orderId, [{ orderItemId: widget, quantity: 1 }]);
    await sql(`update "invoices" set "correction_wording" = null where "id" = ?`, [correctiveInvoiceId]);
    expect(await detailOf(correctiveInvoiceId)).toMatchObject({ amountDue: 0, reductionAmount: 12.3, correctionWording: null });
  });

  it('the column refuses a wording it does not know', async () => {
    const { orderId, widget } = await seedOrder();
    await issue(orderId);
    const { correctiveInvoiceId } = await settle(orderId, [{ orderItemId: widget, quantity: 1 }]);
    await expect(
      sql(`update "invoices" set "correction_wording" = 'other' where "id" = ?`, [correctiveInvoiceId]),
    ).rejects.toThrow(/invoices_correction_wording_check/);
  });
});
