import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PaymentRefundInput, PaymentRefundPort, PaymentRefundResult } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Order, Payment, PaymentMethod } from '../../helpers/package-entities.js';
import { gatewayRefundRegistryOf } from '../../helpers/package-singletons.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { seedReturnableOrder } from '../returns/helpers.js';
import { PAYMENT_REFUND_AUDIT_KEYS } from '../../../../packages/modules/payments/src/backend/services/payment-refund-ledger.js';

/**
 * Issue #1630 — `paymentRefundPort` caps a gateway refund at what the order's
 * paid payment can still refund, and recognises a retry by its idempotency key.
 *
 * Against the real ledger table, through the composed port: the record of each
 * key is written in a short transaction that holds the payment row, the
 * handler is called outside it, and its outcome is stored afterwards.
 */
const ADAPTER = 'refund_ledger_integration';

interface RecordRow {
  idempotency_key: string;
  payment_id: string;
  amount: string;
  currency: string;
  state: string;
}

describe('payments — the per-key refund ledger (#1630)', () => {
  let h: BackendServerHandle;
  let port: PaymentRefundPort;
  /** What the handler answers next, and every input it was called with. */
  let answer: (input: PaymentRefundInput) => Promise<PaymentRefundResult>;
  const calls: PaymentRefundInput[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<PaymentRefundPort>('paymentRefundPort');
    gatewayRefundRegistryOf(h.container).register(
      {
        adapterKey: ADAPTER,
        refund: async (input) => {
          calls.push(input);
          return answer(input);
        },
      },
      'payments',
    );
  });

  afterAll(async () => {
    gatewayRefundRegistryOf(h.container).unregister(ADAPTER);
    await teardownBackendServer(h);
  });

  afterEach(() => {
    calls.length = 0;
  });

  const issued = async (input: PaymentRefundInput): Promise<PaymentRefundResult> => ({
    state: 'issued',
    externalReference: `re_${input.idempotencyKey.slice(0, 8)}`,
  });

  /** A gateway order with one payment of `amount`, paid, of which `refunded` was reported refunded. */
  async function paidGatewayOrder(
    amount: string,
    opts: { refunded?: string; status?: string; withPayment?: boolean } = {},
  ): Promise<{ orderId: string; paymentId: string | null }> {
    return withSystemScope('test: seed a paid gateway order', async () => {
      const em = h.em().fork();
      const { orderId } = await seedReturnableOrder(em);
      const order = await em.findOneOrFail(Order, { id: orderId });
      order.paymentMethodSnapshot = { code: ADAPTER, name: 'Ledger gateway', kind: 'gateway', adapter: ADAPTER };
      let paymentId: string | null = null;
      if (opts.withPayment !== false) {
        const payment = em.create(Payment, {
          orderId,
          paymentMethodId: order.paymentMethodId,
          status: (opts.status ?? 'paid') as Payment['status'],
          amount,
          refundedAmount: opts.refunded ?? '0.00',
          currency: 'PLN',
        });
        em.persist(payment);
        paymentId = payment.id;
      }
      await em.flush();
      return { orderId, paymentId };
    });
  }

  const refund = (orderId: string, amount: number, idempotencyKey: string = randomUUID()): Promise<PaymentRefundResult> =>
    withSystemScope('test: refund through the port', () =>
      port.refund({ orderId, amount, currency: 'PLN', idempotencyKey }),
    );

  const refusalOf = (promise: Promise<unknown>): Promise<{ statusCode?: number; code?: string; details?: unknown }> =>
    promise.then(
      () => {
        throw new Error('expected the refund to be refused');
      },
      (err: { statusCode?: number; code?: string; details?: unknown }) => err,
    );

  async function recordOf(idempotencyKey: string): Promise<RecordRow | null> {
    const rows = await h
      .em()
      .getConnection()
      .execute<RecordRow[]>(
        'select idempotency_key, payment_id, amount, currency, state from payment_refund_records where idempotency_key = ?',
        [idempotencyKey],
      );
    return rows[0] ?? null;
  }

  it('refunds within the remainder and records the outcome against the payment', async () => {
    answer = issued;
    const { orderId, paymentId } = await paidGatewayOrder('300.00');
    const key = randomUUID();

    const result = await refund(orderId, 200, key);

    expect(result.state).toBe('issued');
    expect(calls).toHaveLength(1);
    expect(await recordOf(key)).toMatchObject({ payment_id: paymentId, amount: '200.00', currency: 'PLN', state: 'issued' });
  });

  it('refunds against the historical payment and order after the live surcharge changes (#2467)', async () => {
    answer = issued;
    const { orderId, paymentId } = await paidGatewayOrder('302.50');
    const methodId = await withSystemScope('test: link the historical gateway method', async () => {
      const em = h.em().fork();
      const method = em.create(PaymentMethod, {
        code: `refund-history-${randomUUID().slice(0, 8)}`, name: { default: 'Historical gateway' },
        kind: 'gateway', adapter: ADAPTER, additionalPrice: '2.50', currency: 'PLN',
        status: 'active', statusOnPending: 'new', statusOnSuccess: 'paid', statusOnFailure: 'on_hold',
      });
      await em.persist(method).flush();
      const order = await em.findOneOrFail(Order, { id: orderId });
      const payment = await em.findOneOrFail(Payment, { id: paymentId! });
      order.paymentMethodId = method.id;
      order.paymentMethodSnapshot = { code: method.code, name: 'Historical gateway', kind: 'gateway', adapter: ADAPTER, additionalPrice: 2.5 };
      order.total = '302.50';
      payment.paymentMethodId = method.id;
      await em.flush();
      return method.id;
    });
    await h.em().getConnection().execute('update payment_methods set additional_price = ?, currency = ?, adapter = ? where id = ?',
      ['9.00', 'EUR', 'bank_transfer', methodId]);
    const key = randomUUID();
    expect((await refund(orderId, 200, key)).state).toBe('issued');
    expect(calls).toEqual([{ orderId, amount: 200, currency: 'PLN', idempotencyKey: key }]);
    expect(await recordOf(key)).toMatchObject({ payment_id: paymentId, amount: '200.00', currency: 'PLN', state: 'issued' });
    const refused = await refusalOf(refund(orderId, 103));
    expect(refused).toMatchObject({ code: 'PAYMENT_REFUND_EXCEEDS_REMAINING', details: { maximum: '102.50', currency: 'PLN' } });
    expect(calls).toHaveLength(1);
    const stored = await withSystemScope('test: read the historical refund basis', async () => {
      const em = h.em().fork();
      return { order: await em.findOneOrFail(Order, { id: orderId }), payment: await em.findOneOrFail(Payment, { id: paymentId! }) };
    });
    expect(stored.order).toMatchObject({ paymentMethodId: methodId, currency: 'PLN', paymentMethodSnapshot: { adapter: ADAPTER, additionalPrice: 2.5 } });
    expect(stored.payment).toMatchObject({ paymentMethodId: methodId, amount: '302.50', currency: 'PLN' });
  });

  it('refuses a refund above what the payment can still refund, before the gateway is called', async () => {
    answer = issued;
    const { orderId } = await paidGatewayOrder('300.00');
    await refund(orderId, 200);
    calls.length = 0;

    const key = randomUUID();
    const refused = await refusalOf(refund(orderId, 150, key));

    expect(refused.statusCode).toBe(422);
    expect(refused.code).toBe('PAYMENT_REFUND_EXCEEDS_REMAINING');
    expect(refused.details).toEqual({ requested: '150.00', maximum: '100.00', currency: 'PLN' });
    expect(calls, 'a refused refund must not reach the gateway').toHaveLength(0);
    expect(await recordOf(key), 'a refused refund leaves no record').toBeNull();

    // What is left can still be refunded.
    expect((await refund(orderId, 100)).state).toBe('issued');
  });

  it('caps against a refund the gateway reported that no settlement asked for', async () => {
    answer = issued;
    const { orderId } = await paidGatewayOrder('300.00', { refunded: '250.00', status: 'partially_refunded' });

    const refused = await refusalOf(refund(orderId, 100));

    expect(refused.code).toBe('PAYMENT_REFUND_EXCEEDS_REMAINING');
    expect(refused.details).toMatchObject({ maximum: '50.00' });
    expect(calls).toHaveLength(0);
  });

  it('replays an issued refund for the same key without calling the gateway again', async () => {
    answer = issued;
    const { orderId, paymentId } = await paidGatewayOrder('100.00');
    const key = randomUUID();
    const first = await refund(orderId, 100, key);

    // The webhook reports the refund: nothing is left to refund.
    await withSystemScope('test: the webhook reports the refund', async () => {
      const em = h.em().fork();
      const payment = await em.findOneOrFail(Payment, { id: paymentId! });
      payment.refundedAmount = '100.00';
      payment.status = 'refunded';
      await em.flush();
    });

    const again = await refund(orderId, 100, key);

    expect(again).toEqual(first);
    expect(calls, 'the retry is answered from the record').toHaveLength(1);
  });

  it('refuses the same key with a different amount', async () => {
    answer = issued;
    const { orderId } = await paidGatewayOrder('300.00');
    const key = randomUUID();
    await refund(orderId, 100, key);

    const refused = await refusalOf(refund(orderId, 90, key));

    expect(refused.statusCode).toBe(422);
    expect(refused.code).toBe('PAYMENT_REFUND_AMOUNT_CHANGED');
    expect(refused.details).toEqual({ requested: '90.00', recorded: '100.00', currency: 'PLN' });
    expect(calls).toHaveLength(1);
  });

  it('keeps a failed refund retryable, and caps the retry again', async () => {
    const { orderId } = await paidGatewayOrder('300.00');
    const key = randomUUID();
    answer = async () => ({ state: 'failed', failureReason: 'declined' });
    expect((await refund(orderId, 100, key)).state).toBe('failed');
    expect(await recordOf(key)).toMatchObject({ state: 'failed' });

    answer = issued;
    expect((await refund(orderId, 100, key)).state).toBe('issued');
    expect(calls).toHaveLength(2);
    expect(await recordOf(key)).toMatchObject({ state: 'issued' });
  });

  it('calls the gateway again for a pending refund of the same key, without capping it', async () => {
    const { orderId, paymentId } = await paidGatewayOrder('100.00');
    const key = randomUUID();
    answer = async () => {
      throw new Error('gateway timeout');
    };
    await expect(refund(orderId, 100, key)).rejects.toThrow('gateway timeout');
    expect(await recordOf(key), 'an unknown outcome stays pending').toMatchObject({ state: 'pending' });

    // The refund went through after all, and the webhook reported it.
    await withSystemScope('test: the webhook reports the refund', async () => {
      const em = h.em().fork();
      const payment = await em.findOneOrFail(Payment, { id: paymentId! });
      payment.refundedAmount = '100.00';
      await em.flush();
    });

    answer = issued;
    expect((await refund(orderId, 100, key)).state).toBe('issued');
    expect(calls.map((c) => c.idempotencyKey)).toEqual([key, key]);
  });

  it('serialises two refunds of one payment, so the second is capped by the first', async () => {
    const { orderId } = await paidGatewayOrder('100.00');
    // Slow handler: both claims are taken before either outcome is stored.
    answer = async (input) => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return issued(input);
    };

    const outcomes = await Promise.allSettled([refund(orderId, 60), refund(orderId, 60)]);

    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    const rejected = outcomes.filter((o): o is PromiseRejectedResult => o.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({
      statusCode: 422,
      code: 'PAYMENT_REFUND_EXCEEDS_REMAINING',
      details: { maximum: '40.00' },
    });
    expect(calls).toHaveLength(1);
  });

  it('dispatches as before, uncapped and unrecorded, when the order has no paid payment', async () => {
    answer = issued;
    const { orderId } = await paidGatewayOrder('100.00', { withPayment: false });
    const key = randomUUID();

    expect((await refund(orderId, 500, key)).state).toBe('issued');
    expect(calls).toHaveLength(1);
    expect(await recordOf(key)).toBeNull();
  });

  it('records the claim and the outcome in the audit log without an amount', async () => {
    answer = issued;
    const { orderId, paymentId } = await paidGatewayOrder('300.00');
    const key = randomUUID();
    await refund(orderId, 123.45, key);

    const entries = await h
      .em()
      .getConnection()
      .execute<Array<{ action: string; state_before: unknown; state_after: unknown }>>(
        `select action, state_before, state_after from audit_log_entries
          where object_type = 'payment' and object_id = ? order by acted_at`,
        [paymentId],
      );
    expect(entries.map((e) => e.action).sort()).toEqual(['payment.refund_claim', 'payment.refund_record']);
    for (const entry of entries) {
      for (const state of [entry.state_before, entry.state_after]) {
        if (state == null) continue;
        expect(PAYMENT_REFUND_AUDIT_KEYS).toEqual(expect.arrayContaining(Object.keys(state as object)));
      }
    }
    const recorded = JSON.stringify(entries);
    expect(recorded).toContain(key);
    expect(recorded).not.toContain('123.45');
  });
});
