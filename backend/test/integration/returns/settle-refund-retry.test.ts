import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PaymentRefundInput, ReceivePaymentPort } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { Order, Payment, Refund, ReturnCase } from '../../helpers/package-entities.js';
import { gatewayRefundRegistryOf } from '../../helpers/package-singletons.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';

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
  const refundPaymentMethodId = randomUUID();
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
