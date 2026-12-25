import { randomUUID } from 'crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AdminUser, Invoice, InvoiceLine, Refund, ReturnCase, ReturnCaseItem, TranslationBundle } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';

const INVOICES_MODULE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packages/modules/invoices');

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

/**
 * Issue #2903 — a return settlement writes nothing on the case until its final
 * commit, so after a commit that failed the case is still `received` and the
 * operator can settle it again. The corrective invoice the first attempt issued
 * is keyed by the case: a second attempt with another fee, or with damages in
 * place of a fee, would get it back unchanged, and the document would disagree
 * with the amounts the case stores.
 *
 * The second attempt is refused with `422 INVOICE_CORRECTION_AMOUNT_CHANGED`
 * before any money moves and any document is issued; the issued document never
 * changes. The same amounts settle the case on the same document.
 */
describe('returns — a settlement retried with another correction after a failed commit (#2903)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    // The harness installs no bundle, so the envelope would answer the
    // written English sentence whatever the language (`settle-refund.test.ts`).
    await h.adminI18n.i18nService.installBundlesForModule('invoices', INVOICES_MODULE_PATH, 'i18n');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await h.em().nativeDelete(TranslationBundle, { moduleId: 'invoices' });
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });

  /** The admin's stored language, which the envelope translates a refusal into. */
  async function setAdminLanguage(value: string | null): Promise<string | null> {
    const em = h.em().fork();
    const user = await em.findOneOrFail(AdminUser, { id: TEST_ADMIN_ID });
    const before = user.preferredLanguage ?? null;
    user.preferredLanguage = value;
    await em.flush();
    return before;
  }

  /**
   * One Widget of 100.00 returned and received, on an order whose VAT invoice
   * is issued, so the settlement corrects it.
   */
  async function receivedCase(): Promise<{ caseId: string; itemId: string; orderItemId: string; orderId: string }> {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const invoice = await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' });
    expect(invoice.statusCode, invoice.body).toBe(201);
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const detail = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    expect((await admin('POST', `/api/v1/admin/returns/${detail.id}/authorize`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${detail.id}/transition`, { to: 'received' })).statusCode).toBe(200);
    return { caseId: detail.id, itemId: detail.items[0]!.id, orderItemId: itemIds[0]!, orderId };
  }

  /** Approve `approved` of the 100.00 line, withholding the rest as a fee or as damages, or nothing at the full 100.00. */
  const settle = (caseId: string, itemId: string, approved: number, kind: 'damages' | 'fee' = 'fee') =>
    admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, {
      resolutionType: 'refund',
      refundPaymentMethodId: randomUUID(),
      lines: [
        approved >= 100
          ? { returnCaseItemId: itemId, approvedRefundAmount: approved }
          : { returnCaseItemId: itemId, approvedRefundAmount: approved, deductionKind: kind, deductionReason: 'Scratched housing' },
      ],
    });

  /** The next `return.settled` Command fails, as a commit that could not be written. */
  function failNextCommit(): void {
    const bus = h.container.resolve<CommandBus>('commandBus');
    const run = bus.run.bind(bus);
    let failed = false;
    vi.spyOn(bus, 'run').mockImplementation(async (command) => {
      if (command.action === 'return.settled' && !failed) {
        failed = true;
        throw new Error('test: the settlement commit failed');
      }
      return run(command);
    });
  }

  /** The case, its refunds, and every correction and debit note of the order, as stored. */
  async function state(caseId: string, orderId: string) {
    const stored = await withSystemScope('test: read the case and its documents', async () => {
      const em = h.em().fork();
      const rc = await em.findOneOrFail(ReturnCase, { id: caseId });
      const items = await em.find(ReturnCaseItem, { returnCaseId: caseId });
      const corrections = await em.find(Invoice, { orderId, kind: 'correction' });
      const lines = await em.find(InvoiceLine, { invoiceId: { $in: corrections.map((c) => c.id) } }, { orderBy: { ordinal: 'asc' } });
      return {
        statusCode: rc.statusCode,
        approved: items.map((it) => it.approvedRefundAmount),
        refunds: (await em.find(Refund, { returnCaseId: caseId })).map((r) => [r.amount, r.correctiveInvoiceId]),
        corrections: corrections.map((c) => ({ id: c.id, number: c.number, total: c.total, net: c.netTotal, reason: c.correctionReason })),
        lines: lines.map((l) => [l.name, l.quantity, l.netValue, l.grossValue]),
      };
    });
    const notes = await admin('GET', `/api/v1/admin/debit-notes?filter[returnCaseId]=${caseId}`);
    expect(notes.statusCode, notes.body).toBe(200);
    return { ...stored, notes: (notes.json() as { data: unknown[] }).data.length };
  }

  /** Attempt 1: a fee of 50.00 on the 100.00 line; refund and correction are made, the commit fails. */
  async function failedAttempt() {
    const seeded = await receivedCase();
    failNextCommit();
    const failed = await settle(seeded.caseId, seeded.itemId, 50);
    expect(failed.statusCode, failed.body).toBe(500);
    vi.restoreAllMocks();
    const before = await state(seeded.caseId, seeded.orderId);
    expect(before.statusCode).toBe('received');
    expect(before.refunds).toEqual([]);
    expect(before.corrections).toEqual([expect.objectContaining({ total: '50.00' })]);
    expect(before.notes).toBe(0);
    const refundPort = h.container.resolve<{ refund: (...args: unknown[]) => unknown }>('paymentRefundPort');
    return { ...seeded, before, refund: vi.spyOn(refundPort, 'refund') };
  }

  for (const [label, approved, kind, requested] of [
    ['another fee', 70, 'fee', '70.00'],
    ['the fee turned into damages', 50, 'damages', '100.00'],
    ['nothing withheld', 100, 'fee', '100.00'],
  ] as const) {
    it(`refuses a retry with ${label}, issuing and refunding nothing; the first amounts then settle on the same document`, async () => {
      const { caseId, itemId, orderItemId, orderId, before, refund } = await failedAttempt();
      const issued = before.corrections[0]!;

      const changed = await settle(caseId, itemId, approved, kind);
      expect(changed.statusCode, changed.body).toBe(422);
      const error = (changed.json() as ErrorBody).error;
      expect(error.code).toBe('INVOICE_CORRECTION_AMOUNT_CHANGED');
      expect(error.details).toEqual({
        idempotencyKey: caseId,
        correctionId: issued.id,
        number: issued.number,
        currency: 'PLN',
        total: '50.00',
        lineAmounts: 'Widget: 50.00 PLN',
        lines: [{ orderItemId, chargeKind: null, quantity: 1, amount: '50.00' }],
        requestedTotal: requested,
        requestedLines: [{ orderItemId, chargeKind: null, quantity: 1, amount: requested }],
      });
      expect(error.message).toContain(issued.number);
      expect(error.message).toContain('Widget: 50.00 PLN');
      expect(refund).not.toHaveBeenCalled();
      expect(await state(caseId, orderId)).toEqual(before);

      const same = await settle(caseId, itemId, 50);
      expect(same.statusCode, same.body).toBe(200);
      const settled = await state(caseId, orderId);
      expect(settled.statusCode).toBe('resolved');
      expect(settled.approved).toEqual(['50.00']);
      expect(settled.refunds).toEqual([['50.00', issued.id]]);
      expect(settled.corrections).toEqual(before.corrections);
      expect(settled.lines).toEqual(before.lines);
    });
  }

  it('refuses a retry as a replacement while the failed attempt\'s correction stands, in the operator\'s language', async () => {
    const { caseId, orderId, before, refund } = await failedAttempt();
    const language = await setAdminLanguage('pl');
    try {
      const res = await admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, { resolutionType: 'replacement', lines: [] });
      expect(res.statusCode, res.body).toBe(422);
      const error = (res.json() as ErrorBody).error;
      expect(error.code).toBe('INVOICE_CORRECTION_AMOUNT_CHANGED');
      expect(error.details).toMatchObject({ requestedTotal: '0.00', requestedLines: [] });
      expect(error.message).toContain(`Dla tej sprawy wystawiono już fakturę korygującą ${before.corrections[0]!.number} na 50.00 PLN`);
    } finally {
      await setAdminLanguage(language);
    }
    expect(refund).not.toHaveBeenCalled();
    expect(await state(caseId, orderId)).toEqual(before);
  });

  it('settles a replacement on a case with no correction as before', async () => {
    const { caseId, orderId } = await receivedCase();
    const res = await admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, { resolutionType: 'replacement', lines: [] });
    expect(res.statusCode, res.body).toBe(200);
    expect(await state(caseId, orderId)).toMatchObject({ statusCode: 'resolved', corrections: [], refunds: [] });
  });
});
