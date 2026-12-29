import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import type { PaymentRefundPort, SettlementPreview } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder, settleAsPreviewed } from './helpers.js';

/**
 * Issue #3859 — what a settlement would come to, worked out by the step that settles the case. That the
 * two give the same figures is held by `settleAsPreviewed`, through which the other settlement suites
 * settle; here: what is only missing, what is wrong, and that nothing is written.
 */
describe('returns — the preview of a settlement (#3859)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const admin = (url: string, payload: object = {}) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${url}`, cookies: ADMIN_COOKIE, payload });
  const preview = (caseId: string, body: object) => admin(`${caseId}/settlement/preview`, body);
  const figures = async (caseId: string, body: object): Promise<SettlementPreview> => {
    const res = await preview(caseId, body);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: SettlementPreview }).data;
  };

  /** One unit of 100.00 returned and received. */
  async function received(paymentStatus?: 'awaiting_payment'): Promise<{ caseId: string; itemId: string }> {
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), paymentStatus ? { paymentStatus } : {});
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId: await anyReasonId(h.em()) }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id, items } = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    expect((await admin(`${id}/authorize`)).statusCode).toBe(200);
    expect((await admin(`${id}/transition`, { to: 'received' })).statusCode).toBe(200);
    return { caseId: id, itemId: items[0]!.id };
  }

  it('lists what is only missing beside the figures, and writes nothing', async () => {
    const { caseId, itemId } = await received();
    const refund = vi.spyOn(h.container.resolve<PaymentRefundPort>('paymentRefundPort'), 'refund');
    const written = () =>
      withSystemScope('test: what a preview wrote', async () => {
        const run = (sql: string) => h.em().getConnection().execute<Array<Record<string, unknown>>>(sql, sql.includes('?') ? [caseId] : []);
        return [
          await run('select * from return_cases where id = ?'),
          await run('select * from return_case_items where return_case_id = ?'),
          await run('select count(*) from audit_log_entries'),
          await run('select count(*) from refunds'),
          await run('select count(*) from payment_refund_records'),
        ];
      });
    const before = await written();
    const body = { resolutionType: 'refund', lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 80 }] };
    expect(await figures(caseId, body)).toEqual({
      currency: 'PLN',
      resolutionType: 'refund',
      total: 80,
      goods: 80,
      delivery: 0,
      surcharge: 0,
      withheld: 20,
      debtLowered: 0,
      amountDueLowered: 0,
      credited: 0,
      paidOut: 80,
      paidOutBy: 'hand',
      missing: [{ code: 'payment_method' }, { code: 'deduction_reason', returnCaseItemId: itemId }],
    });
    expect(await written()).toEqual(before);
    expect(refund).not.toHaveBeenCalled();
    refund.mockRestore();
    // The settlement refuses the same request, for the first of them.
    expect((await admin(`${caseId}/settlement`, body)).json()).toMatchObject({ error: { details: { code: 'payment_method_required' } } });

    const complete = {
      ...body,
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 80, deductionReason: 'Scratched' }],
    };
    expect((await settleAsPreviewed(h, caseId, { ...complete, payoutAmount: 80 })).statusCode).toBe(200);
    // A settled case has nothing to preview.
    expect((await preview(caseId, complete)).statusCode).toBe(409);
  });

  it('refuses what is wrong as the settlement does', async () => {
    const { caseId, itemId } = await received();
    const other = await received();
    const refund = { resolutionType: 'refund', refundPaymentMethodId: SEED_PAYMENT_METHOD_ID };
    for (const [body, code] of [
      [{ ...refund, lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 100.01 }] }, 'RETURN_REFUND_EXCEEDS_PAID'],
      [{ ...refund, lines: [{ returnCaseItemId: other.itemId, approvedRefundAmount: 1 }] }, 'VALIDATION_FAILED'],
      [{ ...refund, lines: [], deliveryRefundAmount: 5 }, 'RETURN_REFUND_EXCEEDS_PAID'],
      [{ ...refund, lines: [], payoutAmount: 90 }, 'RETURN_PAYOUT_MISMATCH'],
      [{ ...refund, lines: [], refundPaymentMethodId: randomUUID() }, 'RETURN_REFUND_METHOD_UNKNOWN'],
      [{ ...refund, lines: [], withoutCorrectiveInvoice: {} }, 'RETURN_CORRECTION_WAIVER_REFUSED'],
      [{ resolutionType: 'settled_outside', lines: [] }, 'RETURN_RESOLUTION_UNAVAILABLE_OFF_PLATFORM'],
    ] as const) {
      expect((await preview(caseId, body)).json()).toMatchObject({ error: { code } });
      const settled = await settleAsPreviewed(h, caseId, body);
      expect(settled.statusCode, settled.body).toBeGreaterThanOrEqual(409);
    }
    expect((await preview(randomUUID(), refund)).statusCode).toBe(404);
  });

  it('says that the operator has not said what became of the money of an unpaid order', async () => {
    const { caseId } = await received('awaiting_payment');
    expect(await figures(caseId, { resolutionType: 'credit', lines: [] })).toMatchObject({
      total: 100,
      credited: 100,
      missing: [{ code: 'payment_not_recorded' }],
    });
    expect(await figures(caseId, { resolutionType: 'refund', lines: [], paymentNotRecorded: 'amount_due_lowered' })).toMatchObject({
      amountDueLowered: 100,
      paidOut: 0,
      paidOutBy: null,
      missing: [],
    });
  });

  it('refuses a credit while Credit limits is off', async () => {
    const { caseId } = await received();
    const off = await withModuleOff('credit_limits', 'deactivated', () => preview(caseId, { resolutionType: 'credit', lines: [] }));
    expect(off.json()).toMatchObject({ error: { code: 'MODULE_DISABLED' } });
  });
});
