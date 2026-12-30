import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { moneyDifference, moneySum, type InvoiceReadPort } from '@endora-commerce/contracts';
import { Invoice, InvoiceLine, Order, OrderItem, Payment, Refund, ReturnCase, ReturnCaseItem } from '../../helpers/package-entities.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setSellerSettings } from '../invoices/helpers.js';
import type { ReturnErasureService } from '../../../../packages/modules/returns/src/backend/services/return-erasure-service.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, settleAsPreviewed } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const CHANNEL = 'ret-deduct';

interface Deduction {
  kind?: 'fee' | 'damages';
  reason: string;
}

interface NoteListItem {
  id: string;
  number: string;
  returnCaseId: string;
  total: number;
}

interface NoteDetail extends NoteListItem {
  invoiceId: string | null;
  invoiceNumber: string | null;
  correctionId: string | null;
  correctionNumber: string | null;
  lines: Array<{ name: string; amount: number }>;
}

/**
 * Issue #2787 (PR 3) — what an operator withholds on a return line, end to
 * end. A fee stays in the sale with its VAT: the correction leaves it and
 * names it with the operator's reason. Damages are outside VAT: the
 * correction credits the goods in full and a debit note documents the amount,
 * settled by set-off against the refund, before or after the first VAT
 * invoice, and on a refused parcel — which can withhold only damages. With
 * `invoices` off the note waits, and an operator issues it once it is back.
 * The note is not an invoice: nothing downstream of invoices hears of it, and
 * no reader of invoices lists it. Throughout, the invoice less its corrections
 * is what was paid less what was refunded less the damages (ruling Q-2).
 */
describe('returns — fee or damages withheld on a return line (#2787, PR 3)', () => {
  let h: BackendServerHandle;
  let channelId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await ensureSalesChannelId(h.em(), CHANNEL);
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    for (const [key, pattern] of [
      ['invoices.numbering.invoice.pattern', 'FVDED {seq}/{YYYY}'],
      ['invoices.numbering.proforma.pattern', 'PFDED {seq}/{YYYY}'],
      ['invoices.numbering.correction.pattern', 'KORDED {seq}/{YYYY}'],
      ['invoices.numbering.debit_note.pattern', 'NKDED {seq}/{YYYY}'],
    ] as const) {
      await h.settings.adminService.setValueForSubset(key, [CHANNEL], pattern, null, {
        actorAdminUserId: '00000000-0000-0000-0000-000000000000',
      });
    }
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });

  /** A delivered, paid per-rate order: Widget 3 × 10.00 and Gadget 1 × 20.00 at 23 %, 61.50 by bank transfer. */
  async function seedOrder(): Promise<{ orderId: string; widget: string; gadget: string }> {
    const em = h.em().fork();
    const order = em.create(Order, {
      organizationId: TEST_ORGANIZATION_ID,
      placedByCustomerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: channelId,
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
      productSnapshot: { sku: 'DED-1', name: 'Widget', primaryAssetUrl: null },
      quantity: 3,
      position: 0,
      unitPrice: '10.00',
      taxRate: '0.2300',
      lineTotal: '36.90',
    });
    const gadget = em.create(OrderItem, {
      orderId: order.id,
      productId: randomUUID(),
      productSnapshot: { sku: 'DED-2', name: 'Gadget', primaryAssetUrl: null },
      quantity: 1,
      position: 1,
      unitPrice: '20.00',
      taxRate: '0.2300',
      lineTotal: '24.60',
    });
    await em.persist([widget, gadget]).flush();
    return { orderId: order.id, widget: widget.id, gadget: gadget.id };
  }

  /** A return of the Gadget, received and ready to settle; marked refused when asked. */
  async function receivedReturn(orderId: string, gadget: string, opts: { refused?: boolean } = {}) {
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: gadget, quantity: 1, reasonId }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const detail = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    const authorized = await admin('POST', `/api/v1/admin/returns/${detail.id}/authorize`);
    expect(authorized.statusCode, authorized.body).toBe(200);
    const rmaNumber = (authorized.json() as { data: { rmaNumber: string } }).data.rmaNumber;
    const received = await admin('POST', `/api/v1/admin/returns/${detail.id}/transition`, { to: 'received' });
    expect(received.statusCode, received.body).toBe(200);
    if (opts.refused) {
      const marked = await admin('PUT', `/api/v1/admin/returns/${detail.id}/delivery-refused`, { deliveryRefused: true });
      expect(marked.statusCode, marked.body).toBe(200);
    }
    return { caseId: detail.id, itemId: detail.items[0]!.id, rmaNumber };
  }

  /** Settle the Gadget's return at 15.00 of its 24.60, withholding 9.60 as `deduction`. */
  const settle = (caseId: string, itemId: string, deduction: Deduction, extra: Record<string, unknown> = {}) =>
    settleAsPreviewed(h, caseId, {
      resolutionType: 'refund',
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      lines: [
        {
          returnCaseItemId: itemId,
          approvedRefundAmount: 15,
          ...(deduction.kind ? { deductionKind: deduction.kind } : {}),
          deductionReason: deduction.reason,
        },
      ],
      ...extra,
    });

  async function settled(caseId: string, itemId: string, deduction: Deduction, extra: Record<string, unknown> = {}): Promise<void> {
    const res = await settle(caseId, itemId, deduction, extra);
    expect(res.statusCode, res.body).toBe(200);
  }

  async function detailOf(caseId: string) {
    const res = await admin('GET', `/api/v1/admin/returns/${caseId}`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as {
      data: {
        items: Array<{ deduction?: { kind: string; amount: number; reason: string | null } }>;
        debitNote?: { outcome: string; id: string | null; number: string | null };
      };
    }).data;
  }

  async function noteOf(caseId: string): Promise<NoteDetail | null> {
    const list = await admin('GET', `/api/v1/admin/debit-notes?filter[returnCaseId]=${caseId}`);
    expect(list.statusCode, list.body).toBe(200);
    const [item] = (list.json() as { data: NoteListItem[] }).data;
    if (!item) return null;
    const res = await admin('GET', `/api/v1/admin/debit-notes/${item.id}`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: NoteDetail }).data;
  }

  async function issueInvoice(orderId: string) {
    const res = await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string; number: string; grossTotal: number; paidTotal: number; amountDue: number } }).data;
  }

  async function documentsOf(orderId: string) {
    return withSystemScope('test: read the documents', async () => {
      const em = h.em().fork();
      const original = await em.findOne(Invoice, { orderId, kind: 'invoice' });
      const corrections = await em.find(Invoice, { orderId, kind: 'correction' }, { orderBy: { issuedAt: 'asc', number: 'asc' } });
      const lines = await em.find(InvoiceLine, { invoiceId: { $in: corrections.map((c) => c.id) } }, { orderBy: { ordinal: 'asc' } });
      return { original, corrections, lines };
    });
  }

  const refundOf = (caseId: string) =>
    withSystemScope('test: read the refund row', () => h.em().fork().findOneOrFail(Refund, { returnCaseId: caseId }));

  /**
   * The money identity with damages (ruling Q-2): the invoice less its
   * corrections is the 61.50 received, less every refund the order's cases
   * recorded, less the damages its notes document.
   */
  async function expectMoneyIdentity(orderId: string): Promise<void> {
    const { original, corrections } = await documentsOf(orderId);
    const { refunds, damages } = await withSystemScope('test: read the refunds and damages', async () => {
      const em = h.em().fork();
      const cases = await em.find(ReturnCase, { orderId });
      const ids = cases.map((c) => c.id);
      const items = await em.find(ReturnCaseItem, { returnCaseId: { $in: ids }, deductionKind: 'damages' });
      return { refunds: await em.find(Refund, { returnCaseId: { $in: ids } }), damages: items.map((it) => it.deductionAmount ?? '0') };
    });
    const invoiced = moneyDifference(original!.total, moneySum(['0', ...corrections.map((c) => c.total)]));
    const kept = moneyDifference(moneyDifference('61.50', moneySum(['0', ...refunds.map((r) => r.amount)])), moneySum(['0', ...damages]));
    expect(invoiced).toBe(kept);
  }

  it('damages before the first invoice: the invoice at full value, the correction crediting the goods in full, and a note', async () => {
    const { orderId, gadget } = await seedOrder();
    const { caseId, itemId, rmaNumber } = await receivedReturn(orderId, gadget);
    await settled(caseId, itemId, { kind: 'damages', reason: 'Scratched housing' });

    const detail = await detailOf(caseId);
    expect(detail.items[0]!.deduction).toEqual({ kind: 'damages', amount: 9.6, reason: 'Scratched housing' });
    expect(detail.debitNote).toMatchObject({ outcome: 'issued', number: expect.stringMatching(/^NKDED \d+\/\d{4}$/) });
    const note = await noteOf(caseId);
    expect(note).toMatchObject({ total: 9.6, invoiceId: null, correctionId: null, number: detail.debitNote!.number });
    expect(note!.lines).toEqual([expect.objectContaining({ amount: 9.6, name: `Odszkodowanie (Scratched housing) — zwrot ${rmaNumber}: Gadget` })]);

    const invoice = await issueInvoice(orderId);
    expect(invoice.grossTotal).toBe(61.5);
    const { corrections } = await documentsOf(orderId);
    // Damages are credited with the goods: the line goes back in full.
    expect(corrections.map((c) => c.total)).toEqual(['24.60']);
    await expectMoneyIdentity(orderId);
  });

  it('damages after the first invoice: the correction credits the goods in full, and the note names both documents', async () => {
    const { orderId, gadget } = await seedOrder();
    const invoice = await issueInvoice(orderId);
    const { caseId, itemId } = await receivedReturn(orderId, gadget);
    await settled(caseId, itemId, { kind: 'damages', reason: 'Scratched housing' });

    const { corrections } = await documentsOf(orderId);
    expect(corrections.map((c) => c.total)).toEqual(['24.60']);
    expect(await noteOf(caseId)).toMatchObject({
      total: 9.6,
      invoiceId: invoice.id,
      invoiceNumber: invoice.number,
      correctionId: corrections[0]!.id,
      correctionNumber: corrections[0]!.number,
    });
    await expectMoneyIdentity(orderId);
  });

  // A debit note is not an invoice: no list or download of invoices carries it.
  // Since issue #3284 the return names it, and whoever reads the order opens it.
  it('the customer opens the note from the return, never among the order’s invoices; nobody without the order does', async () => {
    const { orderId, gadget } = await seedOrder();
    const invoice = await issueInvoice(orderId);
    const { caseId, itemId } = await receivedReturn(orderId, gadget);
    await settled(caseId, itemId, { kind: 'damages', reason: 'Scratched housing' });
    const note = await noteOf(caseId);
    expect(note).not.toBeNull();

    const customer = (url: string) => h.app.inject({ method: 'GET', url, cookies: CUSTOMER_COOKIE });
    const list = await customer(`/api/v1/orders/${orderId}/invoices`);
    expect(list.statusCode, list.body).toBe(200);
    const rows = (list.json() as { data: Array<{ id: string; kind: string; number: string }> }).data;
    // The list is reachable and holds the order's VAT documents — so the note's absence is not an empty answer.
    expect(rows.map((r) => r.id)).toContain(invoice.id);
    expect(rows.map((r) => r.kind).sort()).toEqual(['correction', 'invoice']);
    expect(rows.map((r) => r.id)).not.toContain(note!.id);
    expect(rows.map((r) => r.number)).not.toContain(note!.number);

    const pdf = await customer(`/api/v1/orders/${orderId}/invoices/${note!.id}/pdf`);
    expect(pdf.statusCode).toBe(404);
    expect(pdf.headers['content-type']).not.toContain('application/pdf');
    const invoicePdf = await customer(`/api/v1/orders/${orderId}/invoices/${invoice.id}/pdf`);
    expect(invoicePdf.statusCode).toBe(200);

    const saleDocuments = await customer('/api/v1/account/organization/invoices');
    expect(saleDocuments.statusCode, saleDocuments.body).toBe(200);
    expect(saleDocuments.body).not.toContain(note!.id);
    expect(saleDocuments.body).not.toContain(note!.number);

    const notePdf = (cookies: Record<string, string>, order = orderId, id = note!.id) =>
      h.app.inject({ method: 'GET', url: `/api/v1/orders/${order}/debit-notes/${id}/pdf`, cookies });
    const own = await notePdf(CUSTOMER_COOKIE);
    expect(own.statusCode).toBe(200);
    expect(own.headers['content-type']).toContain('application/pdf');
    await seedOtherTestCustomer(h.em());
    // Another member of the same Organization, and a buyer of another one.
    expect((await notePdf({ b2b_session: 'stub-empty-draft-customer-session' })).statusCode).toBe(404);
    expect((await notePdf({ b2b_session: 'stub-customer-session-other-org' })).statusCode).toBe(404);
    expect([401, 403, 404]).toContain((await notePdf({})).statusCode);
    // Not through another order of the same buyer, and not a document that is no note.
    const { orderId: another } = await seedOrder();
    expect((await notePdf(CUSTOMER_COOKIE, another)).statusCode).toBe(404);
    expect((await notePdf(CUSTOMER_COOKIE, orderId, invoice.id)).statusCode).toBe(404);
  });

  it('a fee stays in the sale: the correction leaves it, named with the operator’s reason, and no note', async () => {
    const { orderId, gadget } = await seedOrder();
    await issueInvoice(orderId);
    const { caseId, itemId } = await receivedReturn(orderId, gadget);
    await settled(caseId, itemId, { kind: 'fee', reason: 'Opened packaging' });

    const { corrections, lines } = await documentsOf(orderId);
    expect(corrections.map((c) => c.total)).toEqual(['15.00']);
    expect(lines[0]!.name).toContain('potrącono 9,60 PLN brutto: Opened packaging): Gadget');
    expect((await detailOf(caseId)).debitNote).toBeUndefined();
    expect(await noteOf(caseId)).toBeNull();
    await expectMoneyIdentity(orderId);
  });

  it('a refused parcel before the first invoice: no correction is due, the note documents the damages, and the invoice is paid as it charges', async () => {
    const { orderId, gadget } = await seedOrder();
    const { caseId, itemId, rmaNumber } = await receivedReturn(orderId, gadget, { refused: true });
    await settled(caseId, itemId, { kind: 'damages', reason: 'Parcel not collected' });

    expect((await refundOf(caseId)).correctiveInvoiceOutcome).toBe('not_due');
    const note = await noteOf(caseId);
    expect(note!.lines).toEqual([expect.objectContaining({ amount: 9.6, name: `Odszkodowanie za nieodebranie przesyłki — zwrot ${rmaNumber}: Gadget` })]);

    // The transfer counts once an operator confirmed it (issue #3819).
    const confirmed = await h.app.inject({ method: 'PUT', url: `/api/v1/admin/returns/${caseId}/refund-payout`, cookies: ADMIN_COOKIE, payload: { paidOut: true } });
    expect(confirmed.statusCode, confirmed.body).toBe(200);

    // The goods stay off the invoice; the damages are paid toward the note, not the invoice (Q-2).
    const invoice = await issueInvoice(orderId);
    expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue]).toEqual([36.9, 36.9, 0]);
    expect((await documentsOf(orderId)).corrections).toEqual([]);
    await expectMoneyIdentity(orderId);
  });

  it('a refused parcel after the first invoice: the delivery-refused correction to zero, and a note', async () => {
    const { orderId, gadget } = await seedOrder();
    await issueInvoice(orderId);
    const { caseId, itemId } = await receivedReturn(orderId, gadget, { refused: true });
    await settled(caseId, itemId, { kind: 'damages', reason: 'Parcel not collected' });

    const { corrections, lines } = await documentsOf(orderId);
    expect(corrections.map((c) => c.total)).toEqual(['24.60']);
    expect(lines[0]!.name).toMatch(/^Odmowa przyjęcia przesyłki/);
    expect(await noteOf(caseId)).toMatchObject({ total: 9.6, correctionId: corrections[0]!.id });
    await expectMoneyIdentity(orderId);
  });

  it('a refused parcel withholds nothing but damages', async () => {
    const { orderId, gadget } = await seedOrder();
    const { caseId, itemId } = await receivedReturn(orderId, gadget, { refused: true });
    for (const deduction of [{ kind: 'fee', reason: 'Handling' }, { reason: 'Handling' }] as Deduction[]) {
      const res = await settle(caseId, itemId, deduction);
      expect(res.statusCode, res.body).toBe(422);
      expect((res.json() as { error: { details: { code: string } } }).error.details.code).toBe('delivery_refused_withheld');
    }
    expect(await noteOf(caseId)).toBeNull();
  });

  it('with invoices off the settlement stands and the note waits; with it back, the operator issues it once, and nothing downstream hears of it', async () => {
    const { orderId, gadget } = await seedOrder();
    const { caseId, itemId } = await receivedReturn(orderId, gadget);
    await withModuleOff('invoices', 'deactivated', async () => {
      await settled(caseId, itemId, { kind: 'damages', reason: 'Scratched housing' }, { createCorrectiveInvoice: false });
      expect((await detailOf(caseId)).debitNote).toEqual({ outcome: 'unavailable', id: null, number: null });
      const retry = await admin('POST', `/api/v1/admin/returns/${caseId}/debit-note`);
      expect(retry.statusCode, retry.body).toBe(503);
    });

    // Ruling Q-6 — a note is not an invoice: no `invoice.*` event, so no ledger handler runs.
    const emit = vi.spyOn(h.eventBus, 'emit');
    let issued: { outcome: string; id: string; number: string };
    let emitted: string[];
    try {
      const res = await admin('POST', `/api/v1/admin/returns/${caseId}/debit-note`);
      expect(res.statusCode, res.body).toBe(200);
      issued = (res.json() as { data: typeof issued }).data;
      emitted = emit.mock.calls.map((call) => String(call[0]));
    } finally {
      emit.mockRestore();
    }
    expect(emitted.filter((name) => name.startsWith('invoice'))).toEqual([]);
    expect(issued.outcome).toBe('issued');
    expect((await detailOf(caseId)).debitNote).toEqual({ outcome: 'issued', id: issued.id, number: issued.number });

    const again = await admin('POST', `/api/v1/admin/returns/${caseId}/debit-note`);
    expect(again.statusCode).toBe(409);
    expect((again.json() as { error: { details: { code: string } } }).error.details.code).toBe('debit_note_not_pending');

    // No reader of invoices lists the note.
    const read = h.container.resolve<InvoiceReadPort>('invoiceReadPort');
    expect((await withSystemScope('test: list the invoices', () => read.listForOrder(orderId))).map((i) => i.id)).not.toContain(issued.id);
    const invoices = await admin('GET', `/api/v1/admin/invoices?filter[orderId]=${orderId}`);
    expect((invoices.json() as { data: Array<{ id: string }> }).data.map((i) => i.id)).not.toContain(issued.id);
  });

  // Ruling Q-7 — erasing the customer clears the operator's reason on the case; the
  // issued note is an accounting document and keeps its snapshot.
  it('erasing the customer clears the operator’s reason on the case, and the debit note keeps its own', async () => {
    const { orderId, gadget } = await seedOrder();
    const { caseId, itemId, rmaNumber } = await receivedReturn(orderId, gadget);
    await settled(caseId, itemId, { kind: 'damages', reason: 'Scratched housing' });
    const before = await noteOf(caseId);

    const erasure = h.container.resolve('returnsErasureService') as ReturnErasureService;
    expect(await erasure.eraseForAccount(TEST_CUSTOMER_ID)).toBeGreaterThan(0);

    expect((await detailOf(caseId)).items[0]!.deduction).toEqual({ kind: 'damages', amount: 9.6, reason: null });
    expect(await noteOf(caseId)).toEqual(before);
    expect(before!.lines[0]!.name).toBe(`Odszkodowanie (Scratched housing) — zwrot ${rmaNumber}: Gadget`);
  });

  // Backend review of #2818 — a retry after erasure has no reason left: the
  // note's line states the generic wording, never an empty "()".
  it('a note issued after the customer was erased names its line in the generic wording', async () => {
    const { orderId, gadget } = await seedOrder();
    const { caseId, itemId, rmaNumber } = await receivedReturn(orderId, gadget);
    await withModuleOff('invoices', 'deactivated', async () => {
      await settled(caseId, itemId, { kind: 'damages', reason: 'Scratched housing' }, { createCorrectiveInvoice: false });
    });
    const erasure = h.container.resolve('returnsErasureService') as ReturnErasureService;
    expect(await erasure.eraseForAccount(TEST_CUSTOMER_ID)).toBeGreaterThan(0);

    const res = await admin('POST', `/api/v1/admin/returns/${caseId}/debit-note`);
    expect(res.statusCode, res.body).toBe(200);
    expect((await noteOf(caseId))!.lines).toEqual([
      expect.objectContaining({ amount: 9.6, name: `Odszkodowanie (związane ze zwrotem towaru) — zwrot ${rmaNumber}: Gadget` }),
    ]);
  });

  /**
   * Backend review of #2818 — one case withholding a fee on one line and
   * damages on another: a Widget approved at 10.00 of its 12.30 (a 2.30 fee)
   * and the Gadget at 15.00 of its 24.60 (9.60 damages), 25.00 refunded.
   */
  async function feeAndDamagesReturn(orderId: string, widget: string, gadget: string) {
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: {
        orderId,
        kind: 'return',
        lines: [
          { orderItemId: widget, quantity: 1, reasonId },
          { orderItemId: gadget, quantity: 1, reasonId },
        ],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const detail = (created.json() as { data: { id: string; items: Array<{ id: string; orderItemId: string }> } }).data;
    const authorized = await admin('POST', `/api/v1/admin/returns/${detail.id}/authorize`);
    expect(authorized.statusCode, authorized.body).toBe(200);
    const rmaNumber = (authorized.json() as { data: { rmaNumber: string } }).data.rmaNumber;
    const received = await admin('POST', `/api/v1/admin/returns/${detail.id}/transition`, { to: 'received' });
    expect(received.statusCode, received.body).toBe(200);
    const widgetItem = detail.items.find((it) => it.orderItemId === widget)!.id;
    const gadgetItem = detail.items.find((it) => it.orderItemId === gadget)!.id;
    const res = await admin('POST', `/api/v1/admin/returns/${detail.id}/settlement`, {
      resolutionType: 'refund',
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      // Issue #3757 — said for the partly paid order; a paid one ignores it.
      paymentNotRecorded: 'payment_received',
      lines: [
        { returnCaseItemId: widgetItem, approvedRefundAmount: 10, deductionKind: 'fee', deductionReason: 'Opened packaging' },
        { returnCaseItemId: gadgetItem, approvedRefundAmount: 15, deductionKind: 'damages', deductionReason: 'Scratched housing' },
      ],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: { totalRefundAmount: number } }).data.totalRefundAmount).toBe(25);
    return { caseId: detail.id, rmaNumber };
  }

  async function expectFeeAndDamagesDocuments(caseId: string, orderId: string, rmaNumber: string): Promise<void> {
    const detail = await detailOf(caseId);
    expect(detail.items.map((it) => it.deduction).sort((a, b) => a!.kind.localeCompare(b!.kind))).toEqual([
      { kind: 'damages', amount: 9.6, reason: 'Scratched housing' },
      { kind: 'fee', amount: 2.3, reason: 'Opened packaging' },
    ]);
    expect((await refundOf(caseId)).amount).toBe('25.00');
    // The note documents the damages only: one line, the Gadget's.
    const note = await noteOf(caseId);
    expect(note).toMatchObject({ total: 9.6, number: detail.debitNote!.number });
    expect(note!.lines).toEqual([
      expect.objectContaining({ amount: 9.6, name: `Odszkodowanie (Scratched housing) — zwrot ${rmaNumber}: Gadget` }),
    ]);
    // One correction: the Widget's fee stays in the sale (10.00 credited, named
    // with the reason), the Gadget is credited in full (24.60): 25.00 + 9.60.
    const { corrections, lines } = await documentsOf(orderId);
    expect(corrections.map((c) => c.total)).toEqual(['34.60']);
    const names = lines.map((l) => l.name);
    expect(names.some((n) => n.includes('potrącono 2,30 PLN brutto: Opened packaging): Widget'))).toBe(true);
    expect(names.filter((n) => n.includes('Gadget')).every((n) => !n.includes('potrącono'))).toBe(true);
  }

  it('a fee and damages on one case, before the first invoice: the refund, the correction, the note and what the invoice states paid', async () => {
    const { orderId, widget, gadget } = await seedOrder();
    const { caseId, rmaNumber } = await feeAndDamagesReturn(orderId, widget, gadget);

    // The correction follows the invoice: the invoice states paid what it
    // charges, neither the refund nor the damages netted out of it.
    const invoice = await issueInvoice(orderId);
    expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue]).toEqual([61.5, 61.5, 0]);
    await expectFeeAndDamagesDocuments(caseId, orderId, rmaNumber);
    // 61.50 − 34.60 = 26.90 = 61.50 received − 25.00 refunded − 9.60 damages.
    await expectMoneyIdentity(orderId);
  });

  it('a fee and damages on one case, after the first invoice: one correction for both, and the note', async () => {
    const { orderId, widget, gadget } = await seedOrder();
    const invoice = await issueInvoice(orderId);
    const { caseId, rmaNumber } = await feeAndDamagesReturn(orderId, widget, gadget);
    await expectFeeAndDamagesDocuments(caseId, orderId, rmaNumber);
    const { corrections } = await documentsOf(orderId);
    expect(await noteOf(caseId)).toMatchObject({ invoiceId: invoice.id, invoiceNumber: invoice.number, correctionId: corrections[0]!.id });
    await expectMoneyIdentity(orderId);
  });

  it('a fee and damages on one case of a partly paid order: the invoice states paid what was received', async () => {
    const { orderId, widget, gadget } = await seedOrder();
    await withSystemScope('test: a partly paid order', async () => {
      const em = h.em().fork();
      await em.nativeUpdate(Order, { id: orderId }, { paymentStatus: 'awaiting_payment' });
      em.create(Payment, { orderId, paymentMethodId: randomUUID(), status: 'paid', amount: '40.00', currency: 'PLN', paidAt: new Date() } as never);
      await em.flush();
    });
    const { caseId } = await feeAndDamagesReturn(orderId, widget, gadget);

    // 40.00 received; the refund and the damages wait for the correction.
    const invoice = await issueInvoice(orderId);
    expect([invoice.grossTotal, invoice.paidTotal, invoice.amountDue]).toEqual([61.5, 40, 21.5]);
    const { corrections } = await documentsOf(orderId);
    expect(corrections.map((c) => c.total)).toEqual(['34.60']);
    expect((await noteOf(caseId))!.total).toBe(9.6);
  });

  it('a line settled before 0.117.0 — no kind stored — is a fee, and takes no note', async () => {
    const { orderId, gadget } = await seedOrder();
    const { caseId, itemId } = await receivedReturn(orderId, gadget);
    await settled(caseId, itemId, { kind: 'fee', reason: 'Opened packaging' });
    // As 0.117.0 stored it: no kind, no amount, no reason.
    await withSystemScope('test: a legacy line', async () => {
      await h.em().fork().nativeUpdate(ReturnCaseItem, { id: itemId }, { deductionKind: null, deductionAmount: null, deductionReason: null });
    });

    await issueInvoice(orderId);
    const { corrections, lines } = await documentsOf(orderId);
    // Replayed as a fee: the 9.60 stays in the sale.
    expect(corrections.map((c) => c.total)).toEqual(['15.00']);
    expect(lines[0]!.name).toContain('potrącono 9,60 PLN brutto');
    expect(await noteOf(caseId)).toBeNull();
    await expectMoneyIdentity(orderId);
  });
});
