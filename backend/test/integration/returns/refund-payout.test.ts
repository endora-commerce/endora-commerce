import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Migration } from '@mikro-orm/migrations';
import type { PaymentRefundResult, ReturnCaseDetail, ReturnRefundPayout } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { Order, Payment, PaymentRefundRecord, Refund, ReturnCase } from '../../helpers/package-entities.js';
import { gatewayRefundRegistryOf } from '../../helpers/package-singletons.js';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const ADAPTER = 'refund_payout_gateway';

/**
 * Issue #905 — a refund that a person sends is settled first and paid out
 * later. An operator confirms the payout on the case, once, and may take that
 * back. A refund a gateway sent asks for nothing.
 */
describe('returns — the payout of a refund that a person sends (#905)', () => {
  let h: BackendServerHandle;
  let answer: PaymentRefundResult = { state: 'issued', externalReference: 're_1' };

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    gatewayRefundRegistryOf(h.container).register({ adapterKey: ADAPTER, refund: async () => answer }, 'payments');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    answer = { state: 'issued', externalReference: 're_1' };
  });
  afterAll(async () => {
    gatewayRefundRegistryOf(h.container).unregister(ADAPTER);
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });

  /** A settled return of 100.00; `gateway`: of an order paid through one. */
  async function settled(gateway: boolean): Promise<string> {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    if (gateway) {
      await withSystemScope('test: pay the order through the gateway', async () => {
        const em = h.em().fork();
        const order = await em.findOneOrFail(Order, { id: orderId });
        order.paymentMethodSnapshot = { code: ADAPTER, name: 'Gateway', kind: 'gateway', adapter: ADAPTER };
        em.persist(em.create(Payment, { orderId, paymentMethodId: order.paymentMethodId, status: 'paid', amount: '300.00', currency: 'PLN' }));
        await em.flush();
      });
    }
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId: await anyReasonId(h.em()) }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id, items } = (created.json() as { data: ReturnCaseDetail }).data;
    expect((await admin('POST', `/api/v1/admin/returns/${id}/authorize`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${id}/transition`, { to: 'received' })).statusCode).toBe(200);
    const res = await admin('POST', `/api/v1/admin/returns/${id}/settlement`, {
      resolutionType: 'refund',
      refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      createCorrectiveInvoice: false,
      lines: [{ returnCaseItemId: items[0]!.id, approvedRefundAmount: 100 }],
    });
    expect(res.statusCode, res.body).toBe(200);
    return id;
  }

  const record = (id: string, paidOut: boolean) => admin('PUT', `/api/v1/admin/returns/${id}/refund-payout`, { paidOut });
  const payoutIn = (res: { json(): unknown }) => (res.json() as { data: ReturnRefundPayout }).data;
  const payoutOf = async (id: string) =>
    ((await admin('GET', `/api/v1/admin/returns/${id}`)).json() as { data: ReturnCaseDetail }).data.refundPayout;
  const rowOf = (id: string) => withSystemScope('test: read the refund', () => h.em().fork().findOneOrFail(Refund, { returnCaseId: id }));
  const recorded = (id: string) =>
    withSystemScope('test: read the refund records', () => h.em().fork().find(PaymentRefundRecord, { idempotencyKey: id }));
  const audited = (id: string) =>
    withSystemScope('test: read the audit log', async () =>
      (
        await h.em().fork().find(AuditLogEntry, { objectId: id, action: 'return_case.refund_payout.record' }, { orderBy: { actedAt: 'asc' } })
      ).map((e) => [e.stateBefore, e.stateAfter]),
    );

  it('waits for the operator after a bank transfer was settled, who confirms it and may take that back', async () => {
    const id = await settled(false);
    expect(await payoutOf(id)).toEqual({ amount: 100, paidOutAt: null, by: null });

    const confirmed = await record(id, true);
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    const payout = payoutIn(confirmed);
    expect(payout).toMatchObject({ amount: 100, paidOutAt: expect.any(String) as string, by: expect.any(String) as string });
    expect(await payoutOf(id)).toEqual(payout);
    expect(await rowOf(id)).toMatchObject({ settlementState: 'issued', payoutDue: true });
    // The buyer is not shown the operator's record.
    const buyer = await h.app.inject({ method: 'GET', url: `/api/v1/returns/${id}`, cookies: CUSTOMER_COOKIE });
    expect(buyer.statusCode).toBe(200);
    expect(buyer.body).not.toContain('refundPayout');

    expect(payoutIn(await record(id, false))).toEqual({ amount: 100, paidOutAt: null, by: null });
    const { id: refundId } = await rowOf(id);
    expect(await audited(id)).toEqual([
      [{ refundId, paidOut: false }, { refundId, paidOut: true }],
      [{ refundId, paidOut: true }, { refundId, paidOut: false }],
    ]);
  });

  it('keeps one date when it is confirmed twice, or from two windows at once', async () => {
    const id = await settled(false);
    const [a, b] = await Promise.all([record(id, true), record(id, true)]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    const first = payoutIn(a).paidOutAt;
    expect(payoutIn(b).paidOutAt).toBe(first);
    expect(payoutIn(await record(id, true)).paidOutAt).toBe(first);
    expect(await audited(id)).toHaveLength(1);
  });

  it('asks for nothing when a gateway sent the refund', async () => {
    const id = await settled(true);
    expect(await payoutOf(id)).toBeUndefined();
    const refused = await record(id, true);
    expect(refused.statusCode).toBe(409);
    expect((refused.json() as { error: unknown }).error).toMatchObject({
      code: 'RETURN_REFUND_STATEMENT_REFUSED',
      details: { code: 'no_payout_due' },
    });
  });

  it('tells payments of a refund the gateway left to a person, and keeps it told when the confirmation is taken back', async () => {
    answer = { state: 'pending_manual', failureReason: 'manual' };
    const id = await settled(true);
    expect(await payoutOf(id)).toMatchObject({ amount: 100, paidOutAt: null });
    expect(await recorded(id)).toMatchObject([{ state: 'pending_manual' }]);
    expect((await record(id, true)).statusCode).toBe(200);
    expect(await recorded(id)).toMatchObject([{ state: 'issued', result: { providerDetails: { paidByHand: true } } }]);
    expect(await rowOf(id)).toMatchObject({ settlementState: 'pending_manual' });
    expect((await record(id, false)).statusCode).toBe(200);
    expect(await recorded(id)).toMatchObject([{ state: 'issued' }]);
    expect((await record(id, true)).statusCode).toBe(200);
  });

  /** What the order's page says was given back, and what a proforma states paid. */
  async function counted(id: string, reportedByProvider?: string): Promise<[string, number]> {
    const orderId = await withSystemScope('test: the order of the case', async () => {
      const em = h.em().fork();
      const rc = await em.findOneOrFail(ReturnCase, { id });
      if (reportedByProvider) await em.nativeUpdate(Payment, { orderId: rc.orderId! }, { status: 'partially_refunded', refundedAmount: reportedByProvider });
      return rc.orderId!;
    });
    const mark = await admin('GET', `/api/v1/admin/orders/${orderId}/refund-mark`);
    expect(mark.statusCode, mark.body).toBe(200);
    const proforma = await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'proforma' });
    expect(proforma.statusCode, proforma.body).toBe(201);
    // An order has one proforma: the next look needs this one out of the way.
    await h.em().fork().execute(`delete from "invoices" where "order_id" = ? and "kind" = 'proforma'`, [orderId]);
    return [(mark.json() as { data: { refunded: string } }).data.refunded, (proforma.json() as { data: { paidTotal: number } }).data.paidTotal];
  }

  it.each([true, false])('counts the refund from the confirmation on, on the order and on a document (#3819), through a gateway: %s', async (gateway) => {
    answer = { state: 'pending_manual', failureReason: 'manual' };
    const id = await settled(gateway);
    expect(await counted(id)).toEqual(['0.00', 300]);
    await record(id, true);
    expect(await counted(id)).toEqual(['100.00', 200]);
    await record(id, false);
    expect(await counted(id)).toEqual(['0.00', 300]);
    await record(id, true);
    if (!gateway) return;
    // The provider reports the same money, then more: a refund made in its panel.
    expect(await counted(id, '100.00')).toEqual(['100.00', 200]);
    expect(await counted(id, '120.00')).toEqual(['120.00', 180]);
  });

  it('is not confirmed while a gateway may have made the refund', async () => {
    answer = { state: 'pending_manual', failureReason: 'manual' };
    const id = await settled(true);
    vi.spyOn(h.container.resolve<{ statePaidByHand: () => Promise<boolean> }>('paymentRefundPort'), 'statePaidByHand').mockResolvedValue(false);
    const refused = await record(id, true);
    expect(refused.statusCode).toBe(409);
    expect((refused.json() as { error: unknown }).error).toMatchObject({ details: { code: 'gateway_asked' } });
    expect((await payoutOf(id))?.paidOutAt).toBeNull();
  });

  it('answers 404 for no case, and 400 for no answer', async () => {
    expect((await record(randomUUID(), true)).statusCode).toBe(404);
    expect((await admin('PUT', `/api/v1/admin/returns/${randomUUID()}/refund-payout`, {})).statusCode).toBe(400);
  });
});

describe('returns — the refunds settled before payouts were confirmed (#905)', () => {
  let db: TestDb;

  beforeAll(async () => {
    db = await setupTestDb();
    await db.beginTx();
  });
  afterAll(async () => {
    await db.rollbackTx();
    await db.close();
  });

  /** The migration has run on this database: its statements are executed by hand, inside the transaction rolled back after. */
  async function run(em: EntityManager, direction: 'up' | 'down'): Promise<void> {
    const url = new URL('../../../../packages/modules/returns/src/migrations/index.js', import.meta.url).href;
    const { migrations } = (await import(url)) as { migrations: Array<(new (driver: never, config: never) => Migration) & { name: string }> };
    const Found = migrations.find((m) => m.name.endsWith('ReturnsRefundPayout'))!;
    const migration = new Found(undefined as never, undefined as never);
    await migration[direction]();
    for (const sql of migration.getQueries()) await em.execute(String(sql));
  }

  it('asks only about those recorded as waiting to be settled by hand', async () => {
    const em = db.em();
    await run(em, 'down');
    const caseId = randomUUID();
    await em.execute(
      `insert into "return_cases"
         ("id", "kind", "order_id", "purchase_date", "organization_id", "customer_account_id", "sales_channel_id",
          "status_code", "currency", "submitted_at", "created_at", "updated_at")
       values (?, 'complaint', null, current_date, ?, ?, ?, 'resolved', 'PLN', now(), now(), now())`,
      [caseId, randomUUID(), randomUUID(), randomUUID()],
    );
    const refund = async (state: string, lowered: string | null = null): Promise<string> => {
      const id = randomUUID();
      await em.execute(
        `insert into "refunds"
           ("id", "return_case_id", "resolution_type", "amount", "currency", "settlement_state", "credit_debt_lowered", "created_at", "updated_at")
         values (?, ?, 'refund', 10, 'PLN', ?, ?, now(), now())`,
        [id, caseId, state, lowered],
      );
      return id;
    };
    const waiting = [await refund('pending_manual'), await refund('pending_manual', '4.00')];
    await refund('issued');
    await refund('pending_manual', '10.00');
    await em.execute('set constraints all immediate');

    await run(em, 'up');
    const due = await em.execute<Array<{ id: string; paid_out_at: unknown }>>(
      `select "id", "paid_out_at" from "refunds" where "return_case_id" = ? and "payout_due"`,
      [caseId],
    );
    expect(due.map((r) => r.id).sort()).toEqual([...waiting].sort());
    expect(due.every((r) => r.paid_out_at === null)).toBe(true);
    await expect(em.execute(`update "refunds" set "paid_out_at" = now() where "return_case_id" = ? and not "payout_due"`, [caseId])).rejects.toThrow(
      /refunds_paid_out_check/,
    );
  });
});
