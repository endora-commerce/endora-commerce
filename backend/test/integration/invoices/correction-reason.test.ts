import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { InvoiceCorrectedEvent, InvoiceReadPort } from '@endora-commerce/contracts';
import { Invoice, Order, OrderItem, ReturnCase } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, setSellerSettings } from './helpers.js';
import { CUSTOMER_COOKIE, anyReasonId, resetReturnGraph } from '../returns/helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

let CH: string;

/**
 * Issue #2820 — a correction a return case issues states, once for the whole
 * document, why it corrects (its line reasons without the products, in the
 * invoice's language, 256 characters at most) and what caused it. Both are
 * stored on the correction, read through `invoiceReadPort` and the admin
 * detail, and carried by `invoice.corrected.v1`. A correction issued before
 * them reads `null`.
 */
describe('invoices — the correction reason and cause (#2820)', () => {
  let h: BackendServerHandle;
  const corrected: InvoiceCorrectedEvent[] = [];
  let off: (() => void) | undefined;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'inv-reason');
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    for (const [key, pattern] of [
      ['invoices.numbering.invoice.pattern', 'FVRSN {seq}/{YYYY}'],
      ['invoices.numbering.proforma.pattern', 'PFRSN {seq}/{YYYY}'],
      ['invoices.numbering.correction.pattern', 'KORRSN {seq}/{YYYY}'],
    ] as const) {
      await h.settings.adminService.setValueForSubset(key, ['inv-reason'], pattern, null, {
        actorAdminUserId: '00000000-0000-0000-0000-000000000000',
      });
    }
    // The bus delivers asynchronously: the assertion below waits for the event.
    off = h.eventBus.on('invoice.corrected.v1', (payload) => {
      corrected.push(payload as unknown as InvoiceCorrectedEvent);
    });
  });
  afterAll(async () => {
    off?.();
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
      productSnapshot: { sku: 'RSN-1', name: 'Widget', primaryAssetUrl: null },
      quantity: 3,
      position: 0,
      unitPrice: '10.00',
      taxRate: '0.2300',
      lineTotal: '36.90',
    });
    const gadget = em.create(OrderItem, {
      orderId: order.id,
      productId: randomUUID(),
      productSnapshot: { sku: 'RSN-2', name: 'Gadget', primaryAssetUrl: null },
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

  /** The day a case was settled, in the shop's time zone (`returns.time_zone`'s default, Europe/Warsaw). */
  async function settledOn(caseId: string): Promise<string> {
    const rc = await withSystemScope('test: read the case', () => h.em().fork().findOneOrFail(ReturnCase, { id: caseId }));
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(
      rc.resolvedAt as Date,
    );
  }

  const readPort = () => h.container.resolve<InvoiceReadPort>('invoiceReadPort');
  const record = (id: string) => withSystemScope('test: read the record', () => readPort().findById(id));
  const stored = (id: string) =>
    withSystemScope('test: read the row', async () => {
      const row = await h.em().fork().findOneOrFail(Invoice, { id });
      return [row.correctionReason ?? null, row.correctionCause ?? null];
    });

  it('a return: stored, read through the port and the admin detail, and carried by invoice.corrected.v1', async () => {
    const { orderId, widget } = await seedOrder();
    const invoiceId = await issue(orderId);
    const { caseId, rmaNumber, correctiveInvoiceId } = await settle(orderId, [{ orderItemId: widget, quantity: 1 }]);
    const reason = `Zwrot towaru (zwrot ${rmaNumber} z dnia ${await settledOn(caseId)})`;

    expect(await stored(correctiveInvoiceId)).toEqual([reason, 'return']);
    expect(await record(correctiveInvoiceId)).toMatchObject({ kind: 'correction', correctionReason: reason, correctionCause: 'return' });
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices/${correctiveInvoiceId}`, cookies: ADMIN_COOKIE });
    expect(detail.statusCode, detail.body).toBe(200);
    expect((detail.json() as { data: Record<string, unknown> }).data).toMatchObject({ correctionReason: reason, correctionCause: 'return' });
    await vi.waitFor(() =>
      expect(corrected.find((e) => e.invoiceId === correctiveInvoiceId)).toMatchObject({
        originalInvoiceId: invoiceId,
        orderId,
        correctionReason: reason,
        correctionCause: 'return',
      }),
    );

    // The corrected VAT invoice is no correction: it states neither.
    expect(await record(invoiceId)).toMatchObject({ correctionReason: null, correctionCause: null });
  });

  it('a complaint and then a return of the same product: each correction states its own cause', async () => {
    const { orderId, widget } = await seedOrder();
    await issue(orderId);
    const complaint = await settle(orderId, [{ orderItemId: widget, quantity: 1 }], { kind: 'complaint', amounts: [6.15] });
    expect(await stored(complaint.correctiveInvoiceId)).toEqual([
      `Uznana reklamacja (${complaint.rmaNumber} uzgodniona ${await settledOn(complaint.caseId)}) – obniżka ceny`,
      'complaint',
    ]);
    const back = await settle(orderId, [{ orderItemId: widget, quantity: 1 }]);
    expect(await stored(back.correctiveInvoiceId)).toEqual([`Zwrot towaru (zwrot ${back.rmaNumber} z dnia ${await settledOn(back.caseId)})`, 'return']);
  });

  it('a refused parcel', async () => {
    const { orderId, gadget } = await seedOrder();
    await issue(orderId);
    const refused = await settle(orderId, [{ orderItemId: gadget, quantity: 1 }], { refused: true });
    expect(await stored(refused.correctiveInvoiceId)).toEqual([
      `Odmowa przyjęcia przesyłki (zwrot ${refused.rmaNumber} z dnia ${await settledOn(refused.caseId)})`,
      'refused_parcel',
    ]);
  });

  it('a correction issued before 0.117.0 keeps null for both', async () => {
    const { orderId, widget } = await seedOrder();
    const invoiceId = await issue(orderId);
    const { correctiveInvoiceId } = await settle(orderId, [{ orderItemId: widget, quantity: 1 }]);
    // As the migration leaves a row it found: no backfill.
    await withSystemScope('test: a correction from before the columns', () =>
      h.em().fork().getConnection().execute(`update "invoices" set "correction_reason" = null, "correction_cause" = null where "id" = ?`, [correctiveInvoiceId]),
    );
    expect(await record(correctiveInvoiceId)).toMatchObject({ originalInvoiceId: invoiceId, correctionReason: null, correctionCause: null });
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices/${correctiveInvoiceId}`, cookies: ADMIN_COOKIE });
    expect((detail.json() as { data: Record<string, unknown> }).data).toMatchObject({ correctionReason: null, correctionCause: null });
    const pdf = await h.app.inject({ method: 'GET', url: `/api/v1/admin/invoices/${correctiveInvoiceId}/pdf`, cookies: ADMIN_COOKIE });
    expect(pdf.statusCode).toBe(200);
  });

  it('the column refuses a cause it does not know', async () => {
    const { orderId, widget } = await seedOrder();
    await issue(orderId);
    const { correctiveInvoiceId } = await settle(orderId, [{ orderItemId: widget, quantity: 1 }]);
    await expect(
      withSystemScope('test: an unknown cause', () =>
        h.em().fork().getConnection().execute(`update "invoices" set "correction_cause" = 'price_change' where "id" = ?`, [correctiveInvoiceId]),
      ),
    ).rejects.toThrow(/invoices_correction_cause_check/);
  });
});
