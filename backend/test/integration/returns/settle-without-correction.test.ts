import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  AdminReturnsListResponse,
  CorrectiveInvoicePort,
  PaymentRefundInput,
  PaymentRefundResult,
  ReturnCaseDetail,
  SettlementPrefill,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { Order, Payment, PaymentRefundRecord, ReturnCase } from '../../helpers/package-entities.js';
import { gatewayRefundRegistryOf } from '../../helpers/package-singletons.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const ADAPTER = 'without_correction_gateway';
const REFUSAL = 'INVOICE_CORRECTION_EXCEEDS_RATE_REMAINING';
const DOCUMENT = { number: 'KOR/ERP/7', date: '2026-12-20' };

interface ErrorBody {
  error: { code: string; details?: Record<string, unknown> };
}

/**
 * Issue #3412 — a settlement that was started, whose corrective invoice can no
 * longer be issued: the invoice was corrected in the meantime by another
 * document, say. The case is closed without it, no money is sent for that, and
 * the correction stays to be issued until it is, or another document replaces it.
 */
describe('returns — a settlement finished without its corrective invoice (#3412)', () => {
  let h: BackendServerHandle;
  const asked: PaymentRefundInput[] = [];
  let answers: PaymentRefundResult = { state: 'issued', externalReference: 're_1' };

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    gatewayRefundRegistryOf(h.container).register(
      {
        adapterKey: ADAPTER,
        refund: async (input) => {
          asked.push(input);
          return answers;
        },
      },
      'payments',
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    asked.length = 0;
    answers = { state: 'issued', externalReference: 're_1' };
  });

  afterAll(async () => {
    gatewayRefundRegistryOf(h.container).unregister(ADAPTER);
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });

  /** An invoiced order of three Widgets at 100.00; `gateway`: paid through one, which refunds it. */
  async function invoicedOrder(gateway: boolean): Promise<{ orderId: string; itemIds: string[] }> {
    const seeded = await seedReturnableOrder(h.em());
    if (gateway) {
      await withSystemScope('test: pay the order through the gateway', async () => {
        const em = h.em().fork();
        const order = await em.findOneOrFail(Order, { id: seeded.orderId });
        order.paymentMethodSnapshot = { code: ADAPTER, name: 'Gateway', kind: 'gateway', adapter: ADAPTER };
        em.persist(em.create(Payment, { orderId: order.id, paymentMethodId: order.paymentMethodId, status: 'paid', amount: '300.00', currency: 'PLN' }));
        await em.flush();
      });
    }
    const invoice = await admin('POST', `/api/v1/admin/orders/${seeded.orderId}/invoices`, { kind: 'invoice' });
    expect(invoice.statusCode, invoice.body).toBe(201);
    return seeded;
  }

  async function received({ orderId, itemIds }: { orderId: string; itemIds: string[] }): Promise<{ id: string; itemId: string }> {
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id, items } = (created.json() as { data: ReturnCaseDetail }).data;
    expect((await admin('POST', `/api/v1/admin/returns/${id}/authorize`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${id}/transition`, { to: 'received' })).statusCode).toBe(200);
    return { id, itemId: items[0]!.id };
  }

  const refundPaymentMethodId = SEED_PAYMENT_METHOD_ID;
  const settle = ({ id, itemId }: { id: string; itemId: string }, more: object = {}) =>
    admin('POST', `/api/v1/admin/returns/${id}/settlement`, {
      resolutionType: 'refund',
      refundPaymentMethodId,
      lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 100 }],
      ...more,
    });
  const without = (more: object = {}) => ({ withoutCorrectiveInvoice: more });
  const prefillOf = async (id: string) => ((await admin('GET', `/api/v1/admin/returns/${id}/settlement`)).json() as { data: SettlementPrefill }).data;
  const detailOf = async (id: string) => ((await admin('GET', `/api/v1/admin/returns/${id}`)).json() as { data: ReturnCaseDetail }).data;
  const toIssue = async () =>
    ((await admin('GET', '/api/v1/admin/returns?correction=to_issue&pageSize=200')).json() as { data: AdminReturnsListResponse }).data.rows;
  const recorded = (id: string) =>
    withSystemScope('test: read the refund records', () => h.em().fork().find(PaymentRefundRecord, { idempotencyKey: id }));
  const errorOf = (res: { json(): unknown }) => (res.json() as ErrorBody).error;
  const refusedAs = (code: string) => ({ code: 'RETURN_CORRECTION_WAIVER_REFUSED', details: { code } });
  const audited = (id: string, action: string) =>
    withSystemScope('test: read the audit log', async () =>
      (await h.em().fork().find(AuditLogEntry, { objectId: id, action }, { orderBy: { actedAt: 'desc' } })).map((e) => e.stateAfter),
    );

  /** `invoices` refuses every correction from now on; `atOnce: false`: only once the money has moved. */
  function correctionRefused(atOnce: boolean): void {
    const port = h.container.resolve<CorrectiveInvoicePort>('correctiveInvoicePort');
    const refuse = async () => {
      throw new HttpError(422, REFUSAL, 'test: the invoice was corrected by another document');
    };
    const validate = vi.spyOn(port, 'validateCorrection');
    const create = vi.spyOn(port, 'createCorrection').mockImplementation(async () => {
      validate.mockImplementation(refuse);
      return refuse();
    });
    if (atOnce) {
      validate.mockImplementation(refuse);
      create.mockImplementation(refuse);
    }
  }

  /** A case whose gateway refund went out and whose correction was then refused. */
  async function stuck(order?: { orderId: string; itemIds: string[] }): Promise<{ id: string; itemId: string }> {
    const rc = await received(order ?? (await invoicedOrder(true)));
    correctionRefused(false);
    expect(errorOf(await settle(rc))).toMatchObject({ code: REFUSAL });
    return rc;
  }

  it('closes the case, sends no money, and lists it until the correction is issued with the stored amounts', async () => {
    const order = await invoicedOrder(true);
    const other = await received(order);
    const rc = await stuck(order);
    expect((await prefillOf(rc.id)).decision).toMatchObject({ moneyState: 'moved', correctionRefused: true });
    expect(errorOf(await settle(other))).toMatchObject({ code: 'RETURN_SETTLEMENT_UNFINISHED' });

    const res = await settle(rc, without());
    expect(res.statusCode, res.body).toBe(200);
    expect(asked).toHaveLength(1);
    const detail = await detailOf(rc.id);
    expect(detail.statusCode).toBe('resolved');
    expect(detail.correctiveInvoice).toEqual({ outcome: 'failed', invoiceId: null });
    expect(await audited(rc.id, 'return.settled')).toMatchObject([{ correctiveInvoice: 'refused', correctionRefusedWith: REFUSAL }]);
    expect((await toIssue()).filter((r) => r.id === rc.id)).toMatchObject([{ correctionToIssue: true }]);

    vi.restoreAllMocks();
    expect((await settle(other)).statusCode).toBe(200);
    expect((await toIssue()).map((r) => r.id)).not.toContain(other.id);

    const issued = await admin('POST', `/api/v1/admin/returns/${rc.id}/corrective-invoice`);
    expect(issued.statusCode, issued.body).toBe(200);
    const { invoiceId } = (issued.json() as { data: { invoiceId: string } }).data;
    const invoice = (await admin('GET', `/api/v1/admin/invoices/${invoiceId}`)).json() as { data: { total: number } };
    expect(Math.abs(Number(invoice.data.total))).toBe(100);
    expect((await toIssue()).map((r) => r.id)).not.toContain(rc.id);
  });

  it('records the document that replaces the correction, and then neither lists the case nor issues anything', async () => {
    const rc = await stuck();
    expect(errorOf(await settle(rc, without({ document: { ...DOCUMENT, date: '2999-01-01' } })))).toMatchObject(refusedAs('future_date'));
    expect((await settle(rc, without({ document: DOCUMENT }))).statusCode).toBe(200);
    expect((await detailOf(rc.id)).correctiveInvoice).toEqual({ outcome: 'replaced', invoiceId: null, replacedBy: DOCUMENT });
    expect(await audited(rc.id, 'return.settled')).toMatchObject([
      { correctiveInvoice: 'replaced', correctionRefusedWith: REFUSAL, replacedByNumber: DOCUMENT.number, replacedByDate: DOCUMENT.date },
    ]);
    expect((await toIssue()).map((r) => r.id)).not.toContain(rc.id);
    vi.restoreAllMocks();
    expect((await admin('POST', `/api/v1/admin/returns/${rc.id}/corrective-invoice`)).statusCode).toBe(409);

    // The buyer is not shown the operator's record.
    const buyer = await h.app.inject({ method: 'GET', url: `/api/v1/returns/${rc.id}`, cookies: CUSTOMER_COOKIE });
    expect(buyer.body).not.toContain(DOCUMENT.number);
  });

  it('takes the document later, and a corrected number, but never for a case that waits for none', async () => {
    const rc = await stuck();
    const replace = (id: string, document: object) => admin('PUT', `/api/v1/admin/returns/${id}/corrective-invoice/replacement`, document);
    expect(errorOf(await replace(rc.id, DOCUMENT))).toMatchObject(refusedAs('not_to_issue'));
    await settle(rc, without());
    expect(errorOf(await replace(rc.id, { ...DOCUMENT, date: '2999-01-01' }))).toMatchObject(refusedAs('future_date'));
    expect((await replace(rc.id, { ...DOCUMENT, number: '  ' })).statusCode).toBe(400);
    expect((await replace(rc.id, DOCUMENT)).statusCode).toBe(200);
    expect((await toIssue()).map((r) => r.id)).not.toContain(rc.id);
    const corrected = await replace(rc.id, { ...DOCUMENT, number: ' KOR/ERP/8 ' });
    expect((corrected.json() as { data: object }).data).toEqual({
      outcome: 'replaced',
      invoiceId: null,
      replacedBy: { ...DOCUMENT, number: 'KOR/ERP/8' },
    });
    expect(await audited(rc.id, 'return_case.corrective_invoice.record')).toMatchObject([
      { replacedByNumber: 'KOR/ERP/8', trigger: 'operator' },
      { correctiveInvoice: 'replaced', replacedByNumber: DOCUMENT.number },
    ]);

    vi.restoreAllMocks();
    const settled = await received(await invoicedOrder(true));
    expect((await settle(settled)).statusCode).toBe(200);
    expect(errorOf(await replace(settled.id, DOCUMENT))).toMatchObject(refusedAs('not_to_issue'));
  });

  /** The case as an attempt of an older version left it: its money asked for, no decision stored. */
  const asOldAttempt = (id: string) =>
    withSystemScope('test: an attempt that stored no decision', () =>
      h.em().fork().nativeUpdate(ReturnCase, { id }, { settlementDecision: null, settlementDecidedAt: null, filedBeforeDecisions: true }),
    );

  it('finishes an attempt that stored no decision, whose money moved, once it is settled again', async () => {
    const rc = await stuck();
    await asOldAttempt(rc.id);
    expect(errorOf(await settle(rc, without()))).toMatchObject(refusedAs('not_started'));
    // The correction is refused again, but the money it follows has moved: the decision is stored.
    expect(errorOf(await settle(rc))).toMatchObject({ code: REFUSAL });
    expect((await prefillOf(rc.id)).decision).toMatchObject({ moneyState: 'moved', correctionRefused: true });
    expect((await settle(rc, without())).statusCode).toBe(200);
    expect(asked).toHaveLength(1);
    expect((await detailOf(rc.id)).statusCode).toBe('resolved');
  });

  it('does the same when nothing confirms the refund of such an attempt, on the word that it was made', async () => {
    const rc = await received(await invoicedOrder(true));
    answers = { state: 'failed', failureReason: 'timeout' };
    expect((await settle(rc)).statusCode).toBe(502);
    await asOldAttempt(rc.id);
    correctionRefused(true);
    expect(errorOf(await settle(rc))).toMatchObject({ code: REFUSAL });
    expect((await prefillOf(rc.id)).decision).toMatchObject({ moneyState: 'unknown', correctionRefused: true });
    expect((await settle(rc, { refundMade: { reference: 're_9', date: DOCUMENT.date }, ...without() })).statusCode).toBe(200);
    expect(asked).toHaveLength(1);
  });

  it('stores no decision for a refused correction when no earlier attempt moved money', async () => {
    const rc = await received(await invoicedOrder(true));
    correctionRefused(true);
    expect(errorOf(await settle(rc))).toMatchObject({ code: REFUSAL });
    expect((await prefillOf(rc.id)).decision).toBeUndefined();
    expect(asked).toHaveLength(0);
  });

  it('lists the oldest case first', async () => {
    const older = await stuck();
    vi.restoreAllMocks();
    const newer = await stuck();
    for (const rc of [newer, older]) expect((await settle(rc, without())).statusCode).toBe(200);
    const ids = (await toIssue()).map((r) => r.id);
    expect(ids.indexOf(older.id)).toBeLessThan(ids.indexOf(newer.id));
  });

  it('still issues the debit note of the decision', async () => {
    const rc = await received(await invoicedOrder(true));
    correctionRefused(false);
    const lines = [{ returnCaseItemId: rc.itemId, approvedRefundAmount: 60, deductionKind: 'damages', deductionReason: 'Scratched housing' }];
    expect(errorOf(await settle(rc, { lines }))).toMatchObject({ code: REFUSAL });
    const res = await settle(rc, { lines, ...without() });
    expect(res.statusCode, res.body).toBe(200);
    expect((await detailOf(rc.id)).debitNote).toMatchObject({ outcome: 'issued' });
    expect(asked).toHaveLength(1);
  });

  it('is refused while the correction can be issued, and for a case nothing was started for', async () => {
    const rc = await stuck();
    vi.restoreAllMocks();
    expect((await prefillOf(rc.id)).decision).not.toHaveProperty('correctionRefused');
    expect(errorOf(await settle(rc, without()))).toMatchObject(refusedAs('correction_possible'));
    const fresh = await received(await invoicedOrder(true));
    correctionRefused(true);
    expect(errorOf(await settle(fresh, without()))).toMatchObject(refusedAs('not_started'));
    expect((await prefillOf(fresh.id)).decision).toBeUndefined();
  });

  it('is refused while a gateway refund is unconfirmed, and taken once the operator states that it was made', async () => {
    const rc = await received(await invoicedOrder(true));
    answers = { state: 'failed', failureReason: 'timeout' };
    expect((await settle(rc)).statusCode).toBe(502);
    correctionRefused(true);
    for (const statement of [{}, { refundPaidByHand: true }]) {
      expect(errorOf(await settle(rc, without(statement)))).toMatchObject(refusedAs('money_not_moved'));
    }
    // A statement in a refused request states nothing: the refund is still unconfirmed.
    const made = { refundMade: { reference: 're_9', date: DOCUMENT.date } };
    const wrongDate = { document: { ...DOCUMENT, date: '2099-01-01' } };
    expect(errorOf(await settle(rc, { ...made, ...without(wrongDate) }))).toMatchObject(refusedAs('future_date'));
    expect(errorOf(await settle(rc, { refundNotMade: true, ...without() }))).toMatchObject(refusedAs('money_not_moved'));
    expect(await recorded(rc.id)).toMatchObject([{ state: 'pending' }]);
    expect((await prefillOf(rc.id)).refundUnconfirmed).toBeDefined();
    const res = await settle(rc, { ...made, ...without() });
    expect(res.statusCode, res.body).toBe(200);
    expect(asked).toHaveLength(1);
  });

  it('needs the operator to state a refund paid by hand, and never asks a gateway for it', async () => {
    const rc = await received(await invoicedOrder(false));
    correctionRefused(false);
    expect(errorOf(await settle(rc))).toMatchObject({ code: REFUSAL });
    expect((await prefillOf(rc.id)).decision).toMatchObject({ moneyState: 'not_recorded', correctionRefused: true });
    expect(errorOf(await settle(rc, without()))).toMatchObject(refusedAs('money_not_moved'));
    const refund = vi.spyOn(h.container.resolve<{ refund: () => Promise<unknown> }>('paymentRefundPort'), 'refund');
    expect((await settle(rc, without({ refundPaidByHand: true }))).statusCode).toBe(200);
    expect(refund).not.toHaveBeenCalled();
    // Issue #905 — stated as paid out already, so the case does not ask for it again.
    expect((await detailOf(rc.id)).refundPayout).toMatchObject({ amount: 100, paidOutAt: expect.any(String) as string });
    expect(await audited(rc.id, 'return.settled')).toMatchObject([{ refundStatedPaidByHand: true }]);
  });

  it('leaves no refund to be paid by hand once the operator states that they paid it', async () => {
    const order = await invoicedOrder(true);
    const rc = await received(order);
    // The gateway leaves it to a person.
    answers = { state: 'pending_manual', failureReason: 'manual' };
    correctionRefused(false);
    expect(errorOf(await settle(rc))).toMatchObject({ code: REFUSAL });
    expect(await recorded(rc.id)).toMatchObject([{ state: 'pending_manual' }]);
    expect(errorOf(await settle(rc, without()))).toMatchObject(refusedAs('money_not_moved'));
    expect(await recorded(rc.id)).toMatchObject([{ state: 'pending_manual' }]);
    expect((await settle(rc, without({ refundPaidByHand: true }))).statusCode).toBe(200);
    expect(asked).toHaveLength(1);
    expect(await recorded(rc.id)).toMatchObject([{ state: 'issued', amount: '100.00', result: { providerDetails: { paidByHand: true } } }]);
    // It counts against the payment of 300.00.
    const refund = (amount: number) =>
      h.container
        .resolve<{ refund: (input: PaymentRefundInput) => Promise<PaymentRefundResult> }>('paymentRefundPort')
        .refund({ orderId: order.orderId, amount, currency: 'PLN', idempotencyKey: randomUUID() });
    await expect(refund(200.01)).rejects.toMatchObject({ code: 'PAYMENT_REFUND_EXCEEDS_REMAINING', details: { maximum: '200.00' } });
  });

  it('records a refund paid by hand that no gateway was asked for', async () => {
    const rc = await received(await invoicedOrder(true));
    const port = h.container.resolve<{ refund: () => Promise<unknown> }>('paymentRefundPort');
    vi.spyOn(port, 'refund').mockRejectedValueOnce(new Error('test: the process ends before the gateway is asked'));
    expect((await settle(rc)).statusCode).toBe(500);
    correctionRefused(true);
    expect(await recorded(rc.id)).toEqual([]);
    expect((await settle(rc, without({ refundPaidByHand: true }))).statusCode).toBe(200);
    expect(asked).toEqual([]);
    expect(await recorded(rc.id)).toMatchObject([{ state: 'issued', amount: '100.00' }]);
  });

  it('says nothing of a refusal while invoices is off, and does not finish without the correction then', async () => {
    const rc = await stuck();
    vi.restoreAllMocks();
    await withModuleOff('invoices', 'deactivated', async () => {
      expect((await prefillOf(rc.id)).decision).not.toHaveProperty('correctionRefused');
      expect((await settle(rc, without())).statusCode).toBe(503);
    });
  });
});
