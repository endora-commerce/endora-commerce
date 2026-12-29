import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PaymentRefundInput, PaymentRefundResult, ReceivePaymentPort } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { withModuleOff } from '../../helpers/off-state.js';
import { Order, Payment, Refund, ReturnCase } from '../../helpers/package-entities.js';
import { gatewayRefundRegistryOf } from '../../helpers/package-singletons.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const ALL_IDS = REGISTERED_MANIFESTS.map((entry) => entry.manifest.id);
const ADAPTER = 'settlement_retry_gateway';

/**
 * Issue #1630 — a settlement retried after its gateway refund went through.
 *
 * The settlement refunds first and issues the corrective invoice second, and
 * writes nothing until both have answered, so a correction that fails leaves
 * the case `received` and the settlement is retried with the same idempotency
 * key (the case id). By then the gateway's webhook has reported the refund, so
 * the payment has nothing left to refund. The retry must settle — by replaying
 * the refund already issued for that key — and must not call the gateway again.
 */
describe('returns — a settlement retried after its gateway refund (#1630)', () => {
  let h: BackendServerHandle;
  const calls: PaymentRefundInput[] = [];
  /** Run by the handler after it has "refunded", once. */
  let afterRefund: (() => Promise<void>) | null = null;
  /** What the gateway module answers instead of a refund made, until reset. */
  let refuses: PaymentRefundResult | null = null;

  beforeAll(async () => {
    h = await setupBackendServer();
    registryCache.__setEnabledForTesting(ALL_IDS);
    await resetReturnGraph(h.em());
    gatewayRefundRegistryOf(h.container).register(
      {
        adapterKey: ADAPTER,
        refund: async (input) => {
          calls.push(input);
          const hook = afterRefund;
          afterRefund = null;
          if (hook) await hook();
          if (refuses) return refuses;
          return { state: 'issued', externalReference: `re_${calls.length}` };
        },
      },
      'payments',
    );
  });

  afterAll(async () => {
    registryCache.__setEnabledForTesting(ALL_IDS);
    gatewayRefundRegistryOf(h.container).unregister(ADAPTER);
    await teardownBackendServer(h);
  });

  /** A `received` one-unit case (100.00) on a gateway order whose paid payment is 100.00. */
  async function receivedGatewayCase(): Promise<{ id: string; itemId: string; orderId: string; paymentId: string }> {
    const { orderId, itemIds } = await seedReturnableOrder(h.em());
    const paymentId = await withSystemScope('test: pay the order through the gateway', async () => {
      const em = h.em().fork();
      const order = await em.findOneOrFail(Order, { id: orderId });
      order.paymentMethodSnapshot = { code: ADAPTER, name: 'Retry gateway', kind: 'gateway', adapter: ADAPTER };
      const payment = em.create(Payment, {
        orderId,
        paymentMethodId: order.paymentMethodId,
        status: 'paid',
        amount: '100.00',
        currency: 'PLN',
      });
      em.persist(payment);
      await em.flush();
      return payment.id;
    });
    const reasonId = await anyReasonId(h.em());
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId }] },
    });
    const detail = (created.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    await h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${detail.id}/authorize`, cookies: ADMIN_COOKIE });
    await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${detail.id}/transition`,
      cookies: ADMIN_COOKIE,
      payload: { to: 'received' },
    });
    return { id: detail.id, itemId: detail.items[0]!.id, orderId, paymentId };
  }

  /** One method for both attempts: another one would be another decision (#2903). */
  const refundPaymentMethodId = SEED_PAYMENT_METHOD_ID;
  const settle = (id: string, itemId: string) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${id}/settlement`,
      cookies: ADMIN_COOKIE,
      payload: {
        resolutionType: 'refund',
        lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 100 }],
        refundPaymentMethodId,
        createCorrectiveInvoice: true,
      },
    });

  async function caseState(id: string) {
    return withSystemScope('test: read the case', async () => {
      const em = h.em().fork();
      const rc = await em.findOneOrFail(ReturnCase, { id });
      return { statusCode: rc.statusCode, refunds: await em.find(Refund, { returnCaseId: id }) };
    });
  }

  async function ledgerRows(idempotencyKey: string): Promise<number> {
    const rows = await h
      .em()
      .getConnection()
      .execute<Array<{ n: string }>>(
        'select count(*) as n from payment_refund_records where idempotency_key = ?',
        [idempotencyKey],
      );
    return Number(rows[0]!.n);
  }

  it('settles the retry by replaying the refund, and calls the gateway once', async () => {
    calls.length = 0;
    const { id, itemId, paymentId } = await receivedGatewayCase();

    // The gateway refunds; its webhook reports the refund; then the corrective
    // invoice cannot be issued, because `invoices` is switched off.
    afterRefund = async () => {
      await withSystemScope('test: the gateway webhook', async () => {
        await h.container.resolve<ReceivePaymentPort>('receivePaymentPort').reflectRefund({
          paymentId,
          refundedAmount: 100,
          currency: 'PLN',
          fullyRefunded: false,
        });
      });
      registryCache.__setEnabledForTesting(ALL_IDS, { deactivated: ['invoices'] });
    };

    const failed = await settle(id, itemId);
    expect(failed.statusCode).toBe(503);
    expect((failed.json() as { error: { details?: unknown } }).error.details).toEqual({ module: 'invoices' });
    expect(calls).toHaveLength(1);
    const refunded = await withSystemScope('test: read the payment', () =>
      h.em().fork().findOneOrFail(Payment, { id: paymentId }),
    );
    expect(refunded.refundedAmount, 'the webhook reported the refund').toBe('100.00');
    expect((await caseState(id)).statusCode).toBe('received');

    registryCache.__setEnabledForTesting(ALL_IDS);
    const retried = await settle(id, itemId);

    expect(retried.statusCode, retried.body).toBe(200);
    const data = (retried.json() as { data: { refund: { settlementState: string; externalReference: string | null } } })
      .data;
    expect(data.refund).toMatchObject({ settlementState: 'issued', externalReference: 're_1' });
    expect(calls, 'the retry must not refund a second time').toHaveLength(1);
    const settled = await caseState(id);
    expect(settled.statusCode).toBe('resolved');
    expect(settled.refunds).toHaveLength(1);
  });

  /** Issue #2903 — a refund the gateway answers `failed`, which may hide one it made. */
  const post = (id: string, payload: object) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${id}/settlement`, cookies: ADMIN_COOKIE, payload });
  const prefillOf = async (id: string) =>
    (
      (await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}/settlement`, cookies: ADMIN_COOKIE })).json() as {
        data: { decision?: { moneyState: string }; refundUnconfirmed?: { notMade: string } };
      }
    ).data;
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; details?: { code?: string } } }).error;
  const asCredit = (itemId: string) => ({
    resolutionType: 'credit',
    lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 100 }],
  });

  it.each([
    [
      'the process died after the refund, and its repeat is refused as already refunded',
      async (id: string, itemId: string) => {
        afterRefund = async () => {
          throw new Error('test: the process died');
        };
        expect((await settle(id, itemId)).statusCode).toBe(500);
        refuses = { state: 'failed', failureReason: 'already refunded', nothingMoved: true };
      },
    ],
    [
      'the first answer is a failure the module does not mark as definite',
      async () => {
        refuses = { state: 'failed', failureReason: 'something went wrong' };
      },
    ],
  ])('pays no other way until the operator says that no refund was made, when %s', async (_name, before) => {
    const { id, itemId } = await receivedGatewayCase();
    try {
      await before(id, itemId);
      const failed = await settle(id, itemId);
      expect(failed.statusCode, failed.body).toBe(502);
      expect(errorOf(failed)).toMatchObject({ code: 'RETURN_REFUND_GATEWAY_FAILED', details: { code: 'unconfirmed' } });
      expect(await prefillOf(id)).toMatchObject({ decision: { moneyState: 'unknown' }, refundUnconfirmed: { notMade: 'allowed' } });
      const refused = await post(id, asCredit(itemId));
      expect(refused.statusCode, refused.body).toBe(409);
      expect(errorOf(refused).code).toBe('RETURN_SETTLEMENT_DECIDED');

      const stated = await post(id, { ...asCredit(itemId), refundNotMade: true });
      expect(stated.statusCode, stated.body).toBe(200);
      const { statusCode, refunds } = await caseState(id);
      expect(statusCode).toBe('resolved');
      expect(refunds.map((r) => r.resolutionType)).toEqual(['credit']);
      const audit = await h.em().getConnection().execute<Array<{ action: string; after: object }>>(
        `select action, state_after as after from audit_log_entries where object_id = ? order by acted_at`,
        [id],
      );
      expect(audit).toContainEqual({ action: 'return.settlement_decision_dropped', after: { cause: 'refund_stated_not_made' } });
      expect(audit.find((e) => e.action === 'return.settled')).toMatchObject({
        after: { resolutionType: 'credit', refundStatedNotMade: true },
      });
    } finally {
      refuses = null;
    }
  });

  it('settles another way at once after a refusal the module marks as definite', async () => {
    const { id, itemId } = await receivedGatewayCase();
    refuses = { state: 'failed', failureReason: 'declined', nothingMoved: true };
    try {
      const failed = await settle(id, itemId);
      expect(errorOf(failed)).toMatchObject({ code: 'RETURN_REFUND_GATEWAY_FAILED' });
      expect(errorOf(failed).details).not.toHaveProperty('code');
      expect(await prefillOf(id)).not.toHaveProperty('decision');
      expect((await post(id, asCredit(itemId))).statusCode).toBe(200);
    } finally {
      refuses = null;
    }
  });

  it.each(['settings', 'payments'])('keeps the decision when %s goes off after the gateway was asked', async (moduleId) => {
    const { id, itemId } = await receivedGatewayCase();
    afterRefund = async () => {
      throw new ModuleDisabledError(moduleId);
    };
    expect((await settle(id, itemId)).statusCode).toBe(503);
    expect(await prefillOf(id)).toMatchObject({ decision: { moneyState: 'unknown' }, refundUnconfirmed: { notMade: 'allowed' } });
  });

  it('ignores the statement when the gateway confirmed the refund', async () => {
    const { id, itemId } = await receivedGatewayCase();
    afterRefund = async () => {
      registryCache.__setEnabledForTesting(ALL_IDS, { deactivated: ['invoices'] });
    };
    expect((await settle(id, itemId)).statusCode).toBe(503);
    registryCache.__setEnabledForTesting(ALL_IDS);
    expect(await prefillOf(id)).not.toHaveProperty('refundUnconfirmed');
    const refused = await post(id, { ...asCredit(itemId), refundNotMade: true });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(errorOf(refused).code).toBe('RETURN_SETTLEMENT_DECIDED');
  });

  /** Issues #2903, #3342 — the operator's word that the refund was made. */
  it('finishes on the word that the refund was made, with its reference, and refuses one about no such refund', async () => {
    const { id, itemId } = await receivedGatewayCase();
    const made = { reference: ' re_panel ', date: '2026-01-15' };
    const body = {
      resolutionType: 'refund',
      lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 100 }],
      refundPaymentMethodId,
      createCorrectiveInvoice: true,
    };
    calls.length = 0;
    const early = await post(id, { ...body, refundMade: made });
    expect(errorOf(early)).toMatchObject({ code: 'RETURN_REFUND_STATEMENT_REFUSED', details: { code: 'none_unconfirmed' } });
    expect(calls, 'no money is sent on it').toHaveLength(0);

    afterRefund = async () => {
      throw new Error('test: the process died');
    };
    expect((await settle(id, itemId)).statusCode).toBe(500);
    calls.length = 0;
    const future = await post(id, { ...body, refundMade: { ...made, date: '2999-01-01' } });
    expect(errorOf(future)).toMatchObject({ code: 'RETURN_REFUND_STATEMENT_REFUSED', details: { code: 'future_date' } });

    const stated = await post(id, { ...body, refundMade: made });
    expect(stated.statusCode, stated.body).toBe(200);
    expect(calls).toHaveLength(0);
    const { refunds } = await caseState(id);
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      settlementState: 'issued',
      externalReference: 're_panel',
      providerDetails: { statedByOperator: true, refundedOn: '2026-01-15' },
    });
    const audit = await h.em().getConnection().execute<Array<{ action: string; actor: string | null; after: object }>>(
      `select action, actor_admin_user_id as actor, state_after as after from audit_log_entries
        where object_id = ? or state_after->>'idempotencyKey' = ?`,
      [id, id],
    );
    expect(audit.find((e) => e.action === 'return.settled')?.after).toMatchObject({ refundStatedMade: true });
    expect(audit.find((e) => e.action === 'payment.refund_stated_made')).toMatchObject({
      actor: expect.any(String),
      after: { idempotencyKey: id, state: 'issued' },
    });
    expect(JSON.stringify(audit)).not.toContain('re_panel');
  });

  it('settles a case an older version left with an unconfirmed refund on the same word', async () => {
    const { id, itemId } = await receivedGatewayCase();
    afterRefund = async () => {
      throw new Error('test: the process died');
    };
    await settle(id, itemId);
    await h.em().getConnection().execute(
      'update return_cases set settlement_decision = null, settlement_decided_at = null, filed_before_decisions = true where id = ?',
      [id],
    );
    calls.length = 0;
    const prefill = await prefillOf(id);
    expect(prefill).not.toHaveProperty('decision');
    expect(prefill.refundUnconfirmed).toMatchObject({ notMade: 'allowed' });
    const stated = await post(id, {
      resolutionType: 'refund',
      lines: [{ returnCaseItemId: itemId, approvedRefundAmount: 100 }],
      refundPaymentMethodId,
      refundMade: { reference: 're_old', date: '2026-01-15' },
    });
    expect(stated.statusCode, stated.body).toBe(200);
    expect(calls).toHaveLength(0);
    expect((await caseState(id)).refunds[0]).toMatchObject({ externalReference: 're_old' });
  });

  it('is refused while payments is off, on both axes, with nothing settled and nothing recorded', async () => {
    for (const axis of ['deactivated', 'platform-unavailable'] as const) {
      calls.length = 0;
      const { id, itemId } = await receivedGatewayCase();

      await withModuleOff('payments', axis, async () => {
        const res = await settle(id, itemId);
        expect(res.statusCode).toBe(503);
        const error = (res.json() as { error: { code: string; details?: unknown } }).error;
        expect(error.code).toBe('MODULE_DISABLED');
        expect(error.details).toEqual({ module: 'payments' });
      });

      expect(calls).toHaveLength(0);
      const state = await caseState(id);
      expect(state.statusCode).toBe('received');
      expect(state.refunds).toHaveLength(0);
      expect(await ledgerRows(id)).toBe(0);
    }
  });
});
