import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { Order, Refund, ReturnCase } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { captureReturnsNotificationJobs, processReturnsNotification, type CapturedReturnsJob } from './notification-jobs.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const CHANNEL = 'ret-buyer-settled';
const ACTOR = { actorAdminUserId: '00000000-0000-0000-0000-000000000000' };

/**
 * Issue #3284 — what the buyer of a settled return is told: on the case, the amount, what was
 * withheld and why, and the documents; and by e-mail, once how it was settled and, with
 * `invoices.email.send_on_issue`, the correction and the debit note.
 */
describe('returns — the buyer sees how the case was settled', () => {
  let h: BackendServerHandle;
  let mailer: InMemoryMailer;
  let channelId: string;
  const jobs: CapturedReturnsJob[] = [];

  beforeAll(async () => {
    mailer = new InMemoryMailer();
    h = await setupBackendServer({ organizationsMailer: mailer, moduleOverrides: captureReturnsNotificationJobs(jobs) });
    channelId = await ensureSalesChannelId(h.em(), CHANNEL);
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    for (const [key, pattern] of [
      ['invoices.numbering.invoice.pattern', 'FVBSS {seq}/{YYYY}'],
      ['invoices.numbering.correction.pattern', 'KORBSS {seq}/{YYYY}'],
      ['invoices.numbering.debit_note.pattern', 'NKBSS {seq}/{YYYY}'],
    ] as const) {
      await h.settings.adminService.setValueForSubset(key, [CHANNEL], pattern, null, ACTOR);
    }
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const sendOnIssue = (on: boolean) =>
    h.settings.adminService.setValueForSubset('invoices.email.send_on_issue', [CHANNEL], on, null, ACTOR);
  const mailsOf = (kind: string, orderId: string) => mailer.sent.filter((m) => m.meta?.['kind'] === kind && m.meta?.['orderId'] === orderId);

  /** An invoiced order of which one line came back, settled with 1.00 withheld as damages. */
  async function settledReturn(opts: { refused?: boolean } = {}): Promise<{ orderId: string; caseId: string }> {
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), { salesChannelId: channelId, lines: [{ quantity: 3 }, { quantity: 1 }] });
    await withSystemScope('test: the order is paid, and its total is its lines', async () => {
      const em = h.em().fork();
      const order = await em.findOneOrFail(Order, { id: orderId });
      Object.assign(order, { subtotal: '40.00', total: '40.00', paymentStatus: 'paid' });
      await em.flush();
    });
    const invoiced = await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' });
    expect(invoiced.statusCode, invoiced.body).toBe(201);
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[1]!, quantity: 1, reasonId }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id: caseId, items } = (created.json() as { data: { id: string; items: Array<{ id: string; defaultRefundAmount: number }> } }).data;
    expect((await admin('POST', `/api/v1/admin/returns/${caseId}/authorize`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${caseId}/transition`, { to: 'received' })).statusCode).toBe(200);
    if (opts.refused) {
      expect((await admin('PUT', `/api/v1/admin/returns/${caseId}/delivery-refused`, { deliveryRefused: true })).statusCode).toBe(200);
    }
    const settled = await admin('POST', `/api/v1/admin/returns/${caseId}/settlement`, {
      resolutionType: 'refund',
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      lines: [
        {
          returnCaseItemId: items[0]!.id,
          approvedRefundAmount: Math.round((items[0]!.defaultRefundAmount - 1) * 100) / 100,
          deductionKind: 'damages',
          deductionReason: 'Scratched housing',
        },
      ],
    });
    expect(settled.statusCode, settled.body).toBe(200);
    return { orderId, caseId };
  }

  const debitNoteJobs = (caseId: string) =>
    jobs.filter((j) => j.kind === 'debit_note_issued' && j.returnCaseId === caseId);

  async function caseAsBuyer(caseId: string) {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/returns/${caseId}`, cookies: CUSTOMER_COOKIE });
    expect(res.statusCode, res.body).toBe(200);
    return {
      body: res.body,
      data: (res.json() as {
        data: {
          resolutionType: string;
          creditDebt?: { lowered: number; rest: number; restOutstanding?: true };
          resolutionNote: string | null;
          deliveryRefused?: boolean;
          items: Array<{ deduction?: { kind: string; amount: number; reason: string | null } }>;
          correctiveInvoice?: { invoiceId: string | null };
          debitNote?: { id: string | null; number: string | null };
        };
      }).data,
    };
  }

  it('shows the withheld amount, its reason and the documents, and mails each of them once', async () => {
    await sendOnIssue(true);
    const { orderId, caseId } = await settledReturn();
    const { data } = await caseAsBuyer(caseId);
    expect(data).toMatchObject({ resolutionType: 'refund', resolutionNote: null });
    expect(data.items[0]!.deduction).toEqual({ kind: 'damages', amount: 1, reason: 'Scratched housing' });
    expect(data.debitNote).toMatchObject({ id: expect.any(String), number: expect.stringMatching(/^NKBSS/) });
    expect(data.correctiveInvoice?.invoiceId).toEqual(expect.any(String));

    // The debit note's e-mail is a job (issue #3513); a second run of it would send the e-mail again, under the same message id.
    expect(debitNoteJobs(caseId)).toHaveLength(1);
    await processReturnsNotification(h, debitNoteJobs(caseId)[0]!);
    await vi.waitFor(() => {
      expect(mailsOf('invoice_correction_issued', orderId)).toHaveLength(1);
    }, 10_000);
    expect(mailsOf('debit_note_issued', orderId)).toHaveLength(1);
    expect(mailsOf('debit_note_issued', orderId)[0]!.text).toContain(data.debitNote!.number!);

    const own = jobs.filter((j) => 'returnCaseId' in j && j.returnCaseId === caseId && j.kind === 'case_settled');
    expect(own).toHaveLength(1);
    await processReturnsNotification(h, own[0]!);
    const settled = mailer.sent.filter((m) => m.meta?.['kind'] === 'return_settled' && m.meta?.['returnCaseId'] === caseId);
    expect(settled).toHaveLength(1);
    // The amount is in the e-mail; the reason is on the page.
    expect(settled[0]!.text).toContain(`/returns/${caseId}`);
    expect(settled[0]!.text).not.toContain('Scratched housing');
  });

  it('queues the e-mail also of a debit note an operator issues later (#3513)', async () => {
    const { caseId } = await settledReturn();
    await withSystemScope('test: the debit note failed at settlement', () =>
      h.em().fork().nativeUpdate(ReturnCase, { id: caseId }, { debitNoteOutcome: 'failed', debitNoteId: null, debitNoteNumber: null }),
    );
    const before = debitNoteJobs(caseId).length;
    const res = await admin('POST', `/api/v1/admin/returns/${caseId}/debit-note`);
    expect(res.statusCode, res.body).toBeLessThan(300);
    expect(debitNoteJobs(caseId)).toHaveLength(before + 1);
  });

  it('calls a credit settled on 0.117.0 outstanding only when none was given', async () => {
    const { caseId } = await settledReturn();
    // The row 0.117.0 wrote: it knew no `creditDebtLowered`, and `creditLimitTopupApplied` said whether the limit was raised.
    const settledOn0117 = (given: boolean) =>
      withSystemScope('test: a credit settled before the upgrade', async () => {
        const em = h.em().fork();
        const refund = await em.findOneOrFail(Refund, { returnCaseId: caseId });
        Object.assign(refund, {
          resolutionType: 'credit',
          paymentMethodId: null,
          creditDebtLowered: null,
          creditLimitTopupApplied: given,
          settlementState: given ? 'issued' : 'pending_manual',
        });
        await em.flush();
        return Number(refund.amount);
      });
    await settledOn0117(true);
    expect((await caseAsBuyer(caseId)).data.creditDebt).toBeUndefined();
    const amount = await settledOn0117(false);
    expect((await caseAsBuyer(caseId)).data.creditDebt).toEqual({ lowered: 0, rest: amount, restOutstanding: true });
  });

  it('lists only what was given back when the refund lowered a debt too (issue #905)', async () => {
    const { caseId } = await settledReturn();
    const debtLoweredBy = (rest: number) =>
      withSystemScope('test: a refund that met a credit limit', async () => {
        const em = h.em().fork();
        const refund = await em.findOneOrFail(Refund, { returnCaseId: caseId });
        refund.creditDebtLowered = (Number(refund.amount) - rest).toFixed(2);
        await em.flush();
        return Number(refund.creditDebtLowered);
      });
    const listed = async () => {
      const buyers = await h.app.inject({ method: 'GET', url: '/api/v1/returns', cookies: CUSTOMER_COOKIE });
      const operators = await h.app.inject({ method: 'GET', url: '/api/v1/admin/returns?pageSize=200', cookies: ADMIN_COOKIE });
      type Row = { id: string; refundLowered?: object };
      return [(buyers.json() as { data: Row[] }).data, (operators.json() as { data: { rows: Row[] } }).data.rows].map(
        (rows) => rows.find((row) => row.id === caseId)!,
      );
    };
    for (const row of await listed()) expect(row).not.toHaveProperty('refundLowered');
    for (const rest of [1, 0]) {
      const amount = await debtLoweredBy(rest);
      for (const row of await listed()) expect(row.refundLowered).toEqual({ amount, what: 'debt', givenBack: rest });
    }
  });

  it('mails neither document while the setting is off', async () => {
    await sendOnIssue(false);
    const { orderId, caseId } = await settledReturn();
    await processReturnsNotification(h, debitNoteJobs(caseId)[0]!);
    // The correction's e-mail is not awaited by the settlement: give a wrong one the time to appear.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(mailsOf('invoice_correction_issued', orderId)).toHaveLength(0);
    expect(mailsOf('debit_note_issued', orderId)).toHaveLength(0);
  });

  it('of a parcel that was not collected, says so and never the shop’s own words', async () => {
    await sendOnIssue(false);
    const { caseId } = await settledReturn({ refused: true });
    const { data, body } = await caseAsBuyer(caseId);
    expect(data.deliveryRefused).toBe(true);
    expect(data.items[0]!.deduction).toEqual({ kind: 'damages', amount: 1, reason: null });
    expect(body).not.toContain('Scratched housing');
  });
});
