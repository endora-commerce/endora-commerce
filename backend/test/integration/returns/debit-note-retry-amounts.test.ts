import { randomUUID } from 'crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AdminUser, Invoice, Refund, ReturnCase, ReturnCaseItem, TranslationBundle } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const INVOICES_MODULE_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../packages/modules/invoices');

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

/**
 * Issue #2903 — a return settlement writes nothing on the case until its final
 * commit, so after a commit that failed the case is still `received` and the
 * operator can settle it again. The debit note the first attempt issued is
 * keyed by the case: a second attempt with other damages would get it back
 * unchanged, and the note would disagree with the damages the case stores.
 *
 * The first attempt stores its decision, so another one is refused with
 * `409 RETURN_SETTLEMENT_DECIDED` before any document is issued and any money
 * moves; the same one settles the case and answers the same note. A case an
 * older version left behind stores none: there the note itself refuses, with
 * `422 DEBIT_NOTE_AMOUNT_CHANGED`, and names what it states.
 */
describe('returns — a settlement retried with other damages after a failed commit (#2903)', () => {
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

  /**
   * Approve `approved` of the 100.00 line, withholding the rest as damages, as
   * a fee, or — at the full 100.00 — nothing.
   */
  const refundPaymentMethodId = SEED_PAYMENT_METHOD_ID;
  const settle = (caseId: string, itemId: string, approved: number, kind: 'damages' | 'fee' = 'damages') =>
    admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, {
      resolutionType: 'refund',
      refundPaymentMethodId,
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

  /** The case's debit notes as the admin API answers them: number, total and line amounts. */
  async function notesOf(caseId: string): Promise<Array<{ id: string; number: string; total: number; lines: number[] }>> {
    const list = await admin('GET', `/api/v1/admin/debit-notes?filter[returnCaseId]=${caseId}`);
    expect(list.statusCode, list.body).toBe(200);
    const notes = [];
    for (const item of (list.json() as { data: Array<{ id: string }> }).data) {
      const res = await admin('GET', `/api/v1/admin/debit-notes/${item.id}`);
      expect(res.statusCode, res.body).toBe(200);
      const note = (res.json() as { data: { id: string; number: string; total: number; lines: Array<{ amount: number }> } }).data;
      notes.push({ id: note.id, number: note.number, total: note.total, lines: note.lines.map((l) => l.amount) });
    }
    return notes;
  }

  async function state(caseId: string, orderId: string) {
    const stored = await withSystemScope('test: read the case and its documents', async () => {
      const em = h.em().fork();
      const rc = await em.findOneOrFail(ReturnCase, { id: caseId });
      const items = await em.find(ReturnCaseItem, { returnCaseId: caseId });
      return {
        statusCode: rc.statusCode,
        debitNote: { outcome: rc.debitNoteOutcome ?? null, id: rc.debitNoteId ?? null },
        damages: items.map((it) => it.deductionAmount ?? null),
        refunds: (await em.find(Refund, { returnCaseId: caseId })).map((r) => r.amount),
        corrections: (await em.find(Invoice, { orderId, kind: 'correction' })).map((c) => c.id),
      };
    });
    return { ...stored, notes: await notesOf(caseId) };
  }

  it('refuses a retry with other damages, issuing and refunding nothing; the same damages then settle on the same note', async () => {
    const { caseId, itemId, orderId } = await receivedCase();

    // Attempt 1: damages 50.00. The refund, the correction and the note are
    // issued, then the commit fails, so the case writes nothing.
    failNextCommit();
    const failed = await settle(caseId, itemId, 50);
    expect(failed.statusCode, failed.body).toBe(500);
    vi.restoreAllMocks();
    const afterFailure = await state(caseId, orderId);
    expect(afterFailure.statusCode).toBe('received');
    expect(afterFailure.refunds).toHaveLength(0);
    expect(afterFailure.corrections).toHaveLength(1);
    expect(afterFailure.notes).toEqual([{ id: expect.any(String), number: expect.any(String), total: 50, lines: [50] }]);
    const note = afterFailure.notes[0]!;

    // Attempt 2: damages 30.00. Refused before any document is issued and any
    // money moves, naming the decision the failed attempt stored.
    const refundPort = h.container.resolve<{ refund: (...args: unknown[]) => unknown }>('paymentRefundPort');
    const refund = vi.spyOn(refundPort, 'refund');
    const changed = await settle(caseId, itemId, 70);
    expect(changed.statusCode, changed.body).toBe(409);
    expect((changed.json() as ErrorBody).error.code).toBe('RETURN_SETTLEMENT_DECIDED');
    expect(refund).not.toHaveBeenCalled();
    const afterRefusal = await state(caseId, orderId);
    expect(afterRefusal).toEqual(afterFailure);

    // In the operator's language: the bundle's sentence, filled from `details`.
    const before = await setAdminLanguage('pl');
    try {
      const polish = await settle(caseId, itemId, 70);
      expect(polish.headers['content-language']).toBe('pl');
      const body = polish.json() as ErrorBody;
      expect(body.error.code).toBe('RETURN_SETTLEMENT_DECIDED');
      expect(body.error.message).toContain('50.00 PLN');
      expect(body.error.message).not.toBe((changed.json() as ErrorBody).error.message);
    } finally {
      await setAdminLanguage(before);
    }
    expect(await state(caseId, orderId)).toEqual(afterFailure);

    // Attempt 3: the same damages as the note. Settled, on the same note, with
    // no second correction.
    const same = await settle(caseId, itemId, 50);
    expect(same.statusCode, same.body).toBe(200);
    // The refund port the spy watches is the one the settlement calls.
    expect(refund).toHaveBeenCalledTimes(1);
    const settled = await state(caseId, orderId);
    expect(settled.statusCode).toBe('resolved');
    expect(settled.debitNote).toEqual({ outcome: 'issued', id: note.id });
    expect(settled.damages).toEqual(['50.00']);
    expect(settled.refunds).toEqual(['50.00']);
    expect(settled.corrections).toEqual(afterFailure.corrections);
    expect(settled.notes).toEqual([note]);
  });

  // Review of #2932 — a retry that withholds no damages never built a note's
  // input, so it settled with a full refund while the note of the failed
  // attempt still claimed 50.00. It is another decision, refused the same way.
  for (const [label, approved, kind] of [
    ['approves the line at its full default', 100, 'damages'],
    ['switches the 50.00 to a fee', 50, 'fee'],
  ] as const) {
    it(`refuses a retry that ${label} while the failed attempt's note stands, issuing and refunding nothing`, async () => {
      const { caseId, itemId, orderId } = await receivedCase();
      failNextCommit();
      expect((await settle(caseId, itemId, 50)).statusCode).toBe(500);
      vi.restoreAllMocks();
      const afterFailure = await state(caseId, orderId);
      expect(afterFailure.statusCode).toBe('received');
      expect(afterFailure.refunds).toHaveLength(0);
      expect(afterFailure.corrections).toHaveLength(1);
      expect(afterFailure.notes).toEqual([{ id: expect.any(String), number: expect.any(String), total: 50, lines: [50] }]);

      const refundPort = h.container.resolve<{ refund: (...args: unknown[]) => unknown }>('paymentRefundPort');
      const refund = vi.spyOn(refundPort, 'refund');
      const retried = await settle(caseId, itemId, approved, kind);
      expect(retried.statusCode, retried.body).toBe(409);
      expect((retried.json() as ErrorBody).error.code).toBe('RETURN_SETTLEMENT_DECIDED');
      expect(refund).not.toHaveBeenCalled();
      expect(await state(caseId, orderId)).toEqual(afterFailure);
    });
  }

  // A version before #2903 stored no decision. The correction credits 100.00
  // whether 50.00 or 30.00 of it is damages, so only the note can tell.
  for (const [label, approved, requested] of [
    ['with other damages', 70, '30.00'],
    ['with no damages', 100, '0.00'],
  ] as const) {
    it(`an older version's failed attempt: its note refuses a retry ${label}, in the operator's language`, async () => {
      const { caseId, itemId, orderId } = await receivedCase();
      failNextCommit();
      expect((await settle(caseId, itemId, 50)).statusCode).toBe(500);
      vi.restoreAllMocks();
      await withSystemScope('test: a case of an older version', () =>
        h.em().fork().nativeUpdate(ReturnCase, { id: caseId }, { settlementDecision: null, settlementDecidedAt: null }),
      );
      const afterFailure = await state(caseId, orderId);
      const note = afterFailure.notes[0]!;
      const refund = vi.spyOn(h.container.resolve<{ refund: (...args: unknown[]) => unknown }>('paymentRefundPort'), 'refund');

      const before = await setAdminLanguage('pl');
      try {
        const retried = await settle(caseId, itemId, approved);
        expect(retried.statusCode, retried.body).toBe(422);
        const error = (retried.json() as ErrorBody).error;
        expect(error.code).toBe('DEBIT_NOTE_AMOUNT_CHANGED');
        expect(error.details).toMatchObject({
          returnCaseId: caseId,
          debitNoteId: note.id,
          number: note.number,
          currency: 'PLN',
          total: '50.00',
          lineAmounts: expect.stringMatching(/Widget: 50\.00 PLN$/),
          requestedTotal: requested,
        });
        expect(error.message).toBe(
          `Dla tego zwrotu wystawiono już notę księgową ${note.number} na 50.00 PLN (${String(error.details!.lineAmounts)}), więc nie można ` +
            'wystawić noty na inne kwoty. Rozlicz zwrot z tymi kwotami odszkodowania w każdej pozycji. Niczego nie wystawiono.',
        );
      } finally {
        await setAdminLanguage(before);
      }
      expect(refund).not.toHaveBeenCalled();
      expect(await state(caseId, orderId)).toEqual(afterFailure);
    });
  }

  it('settles a first settlement without damages on a case with no note as before', async () => {
    const { caseId, itemId, orderId } = await receivedCase();
    const res = await settle(caseId, itemId, 100);
    expect(res.statusCode, res.body).toBe(200);
    const settled = await state(caseId, orderId);
    expect(settled.statusCode).toBe('resolved');
    expect(settled.refunds).toEqual(['100.00']);
    expect(settled.debitNote).toEqual({ outcome: null, id: null });
    expect(settled.notes).toEqual([]);
  });
});
