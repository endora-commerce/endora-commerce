import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { Invoice, Refund, ReturnCase } from '../../helpers/package-entities.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

/**
 * Issue #2819 (owner's ruling, 2026-12-22, after the accountant's answer) —
 * once the platform issued the order's VAT invoice, every settlement that
 * lowers its value must issue a corrective invoice (art. 106j(1) of the Polish
 * VAT Act): a returned-goods refund, a complaint's price reduction, a refused
 * parcel (#2787). `createCorrectiveInvoice: false` is refused `422
 * VALIDATION_FAILED`, `details.code` `corrective_invoice_required`, before any
 * money moves.
 *
 * What stays as it was: a VAT invoice issued elsewhere — imported from an ERP,
 * or anything while `invoices` is off — keeps the opt-out; a replacement moves
 * no money and corrects nothing; and an outcome already recorded as
 * `not_requested` is left as it is.
 */
describe('returns — the correction is mandatory after a VAT invoice the platform issued (#2819)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** Create a case, authorize it, mark it refused when asked, and move it to `received`. */
  async function receivedCase(
    kind: 'return' | 'complaint',
    opts: { orderId?: string; itemId?: string; refused?: boolean } = {},
  ): Promise<{ id: string; itemId: string; orderId: string }> {
    const seeded = opts.orderId ? null : await seedReturnableOrder(h.em());
    const orderId = opts.orderId ?? seeded!.orderId;
    const orderItemId = opts.itemId ?? seeded!.itemIds[0];
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind, lines: [{ orderItemId, quantity: 1, reasonId }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const detail = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    const authorized = await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${detail.id}/authorize`, cookies: ADMIN_COOKIE });
    expect(authorized.statusCode, authorized.body).toBe(200);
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
    return { id: detail.id, itemId: detail.items[0]!.id, orderId };
  }

  async function issueInvoice(orderId: string): Promise<void> {
    const issued = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/invoices`,
      cookies: ADMIN_COOKIE,
      payload: { kind: 'invoice' },
    });
    expect(issued.statusCode, issued.body).toBe(201);
  }

  /** A VAT invoice for the order imported from an ERP connector (feature 119), not issued by the platform. */
  async function importErpInvoice(orderId: string): Promise<void> {
    await withSystemScope('test: an ERP-imported VAT invoice', async () => {
      const em = h.em().fork();
      const externalId = randomUUID();
      em.create(Invoice, {
        orderId,
        organizationId: TEST_ORGANIZATION_ID,
        origin: 'erp_import',
        externalDocumentRef: { system: 'test-erp', externalId, documentKind: 'invoice' },
        kind: 'invoice',
        number: `ERP/${externalId.slice(0, 8)}`,
        currency: 'PLN',
        total: '350.00',
        status: 'ready',
      });
      await em.flush();
    });
  }

  async function prefillOf(id: string): Promise<{ correctiveInvoiceRequired?: boolean; correctiveInvoiceBasis?: string }> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}/settlement`, cookies: ADMIN_COOKIE });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { correctiveInvoiceRequired?: boolean; correctiveInvoiceBasis?: string } }).data;
  }

  function settle(
    id: string,
    itemId: string,
    payload: { resolutionType?: string; amount?: number; createCorrectiveInvoice?: boolean; deductionReason?: string } = {},
  ) {
    const resolutionType = payload.resolutionType ?? 'refund';
    return h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${id}/settlement`,
      cookies: ADMIN_COOKIE,
      payload: {
        resolutionType,
        lines: [
          {
            returnCaseItemId: itemId,
            approvedRefundAmount: payload.amount ?? 100,
            ...(payload.deductionReason === undefined ? {} : { deductionReason: payload.deductionReason }),
          },
        ],
        ...(resolutionType === 'refund' ? { refundPaymentMethodId: SEED_PAYMENT_METHOD_ID } : {}),
        ...(payload.createCorrectiveInvoice === undefined ? {} : { createCorrectiveInvoice: payload.createCorrectiveInvoice }),
      },
    });
  }

  const stateOf = (id: string, orderId: string) =>
    withSystemScope('test: read the case, its refund and the corrections', async () => {
      const em = h.em().fork();
      const rc = await em.findOneOrFail(ReturnCase, { id });
      return {
        statusCode: rc.statusCode,
        resolutionType: rc.resolutionType ?? null,
        refunds: await em.find(Refund, { returnCaseId: id }),
        corrections: await em.find(Invoice, { orderId, kind: 'correction' }),
      };
    });

  async function reloadedOutcome(id: string): Promise<{ outcome: string; invoiceId: string | null } | null> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}`, cookies: ADMIN_COOKIE });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { correctiveInvoice: { outcome: string; invoiceId: string | null } | null } }).data.correctiveInvoice;
  }

  it.each([
    ['a returned-goods refund', 'return' as const, {}],
    ['a complaint price reduction', 'complaint' as const, {}],
    ['a refused parcel (#2787)', 'return' as const, { refused: true }],
  ])('refuses the opt-out for %s, writes nothing, and settles with the correction', async (_label, kind, opts) => {
    const { id, itemId, orderId } = await receivedCase(kind, opts);
    await issueInvoice(orderId);
    expect(await prefillOf(id)).toMatchObject({ correctiveInvoiceRequired: true, correctiveInvoiceBasis: 'platform_invoice' });

    const refused = await settle(id, itemId, { createCorrectiveInvoice: false });
    expect(refused.statusCode, refused.body).toBe(422);
    expect((refused.json() as { error: unknown }).error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { code: 'corrective_invoice_required' },
    });
    const untouched = await stateOf(id, orderId);
    expect([untouched.statusCode, untouched.resolutionType]).toEqual(['received', null]);
    expect(untouched.refunds).toHaveLength(0);
    expect(untouched.corrections).toHaveLength(0);

    const settled = await settle(id, itemId, { createCorrectiveInvoice: true });
    expect(settled.statusCode, settled.body).toBe(200);
    const after = await stateOf(id, orderId);
    expect(after.corrections).toHaveLength(1);
    expect(after.refunds.map((r) => [r.correctiveInvoiceOutcome, r.correctiveInvoiceId])).toEqual([['issued', after.corrections[0]!.id]]);
  });

  it('a partial refund after the invoice is corrected when the opt-out is omitted', async () => {
    const { id, itemId, orderId } = await receivedCase('return');
    await issueInvoice(orderId);
    // Issue #2787 (PR 3) — a reduced line says what was withheld; the
    // operator's words name the fee on the line, never the correction's reason.
    const settled = await settle(id, itemId, { amount: 40, deductionReason: 'Box torn open' });
    expect(settled.statusCode, settled.body).toBe(200);
    const after = await stateOf(id, orderId);
    expect(after.corrections.map((c) => c.total)).toEqual(['40.00']);
    expect(after.corrections[0]!.correctionReason).not.toContain('Box torn open');
  });

  it('a complaint settled by replacement after the invoice moves no money and corrects nothing, opt-out or not', async () => {
    const { id, itemId, orderId } = await receivedCase('complaint');
    await issueInvoice(orderId);
    const settled = await settle(id, itemId, { resolutionType: 'replacement', amount: 0, createCorrectiveInvoice: false });
    expect(settled.statusCode, settled.body).toBe(200);
    const after = await stateOf(id, orderId);
    expect(after.resolutionType).toBe('replacement');
    expect(after.refunds).toHaveLength(0);
    expect(after.corrections).toHaveLength(0);
    expect(await reloadedOutcome(id)).toBeNull();
  });

  it('keeps the opt-out after a VAT invoice imported from an ERP, and says it was issued elsewhere', async () => {
    const { id, itemId, orderId } = await receivedCase('return');
    await importErpInvoice(orderId);
    expect(await prefillOf(id)).toMatchObject({ correctiveInvoiceRequired: false, correctiveInvoiceBasis: 'issued_elsewhere' });

    const settled = await settle(id, itemId, { createCorrectiveInvoice: false });
    expect(settled.statusCode, settled.body).toBe(200);
    const after = await stateOf(id, orderId);
    expect(after.corrections).toHaveLength(0);
    expect(after.refunds.map((r) => r.correctiveInvoiceOutcome)).toEqual(['not_requested']);
  });

  // Off-state (Constitution XVII): with `invoices` off nothing can say who
  // issued the order's VAT invoice, so the opt-out stays; and an outcome
  // recorded as `not_requested` is left as it is once `invoices` is back,
  // although the platform's invoice is there (no migration, no rewrite).
  it('keeps the opt-out while invoices is off, and leaves the not_requested it records untouched', async () => {
    const { id, itemId, orderId } = await receivedCase('return');
    await issueInvoice(orderId);

    await withModuleOff('invoices', 'deactivated', async () => {
      expect(await prefillOf(id)).toMatchObject({ correctiveInvoiceRequired: false, correctiveInvoiceBasis: 'issued_elsewhere' });
      const settled = await settle(id, itemId, { createCorrectiveInvoice: false });
      expect(settled.statusCode, settled.body).toBe(200);
    });

    const after = await stateOf(id, orderId);
    expect(after.corrections).toHaveLength(0);
    expect(after.refunds.map((r) => r.correctiveInvoiceOutcome)).toEqual(['not_requested']);
    expect(await reloadedOutcome(id)).toEqual({ outcome: 'not_requested', invoiceId: null });

    // A later case of the same order is held to the rule; the earlier one is not reopened.
    const later = await receivedCase('return', { orderId, itemId: await orderItemOf(id) });
    const refused = await settle(later.id, later.itemId, { createCorrectiveInvoice: false });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(await reloadedOutcome(id)).toEqual({ outcome: 'not_requested', invoiceId: null });
    expect((await stateOf(id, orderId)).refunds.map((r) => r.correctiveInvoiceOutcome)).toEqual(['not_requested']);
  });

  async function orderItemOf(caseId: string): Promise<string> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${caseId}`, cookies: ADMIN_COOKIE });
    return (res.json() as { data: { items: Array<{ orderItemId: string }> } }).data.items[0]!.orderItemId;
  }
});
