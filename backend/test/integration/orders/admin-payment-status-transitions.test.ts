import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { AdminUser, Order, Payment } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { SEED_DELIVERY_METHOD_ID, SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

/**
 * Issue #1574 — `POST /api/v1/admin/orders/:id/payment-status` enforces the
 * money axis's transition graph (`PAYMENT_STATUS_TRANSITIONS` in the contracts).
 *
 * It used to assign `to` from any current state, so a refunded order could be
 * marked paid again, an unpaid one refunded, and a repeated `paid` on a
 * credit-limit order recorded a second credit release. Now an edge of the graph
 * answers 200 and writes one audit entry; the status the order already has
 * answers 200 and writes nothing; anything else answers 409
 * `ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED` and writes nothing either.
 *
 * The sentences are written out rather than read from the bundle: a test that
 * loads the file it checks asserts only that JSON parses. The operator is
 * answered in their stored language (D-132).
 */

type PaymentStatus = 'awaiting_payment' | 'paid' | 'failed' | 'deferred' | 'refunded';
type Language = 'en' | 'pl';

interface ErrorBody {
  error: { code: string; message: string; details?: unknown };
}

const REFUNDED: Record<Language, string> = {
  en: 'The payment has been refunded, so its status can no longer be changed.',
  pl: 'Płatność została zwrócona, więc jej statusu nie można już zmienić.',
};
const NOT_PAID: Record<Language, string> = {
  en: 'Only a paid order can be marked as refunded.',
  pl: 'Tylko opłacone zamówienie można oznaczyć jako zwrócone.',
};

describe('admin payment-status transitions are enforced by the server (issue #1574)', () => {
  let h: BackendServerHandle;
  let languageBefore: string | null = null;
  const admin = { b2b_session: 'stub-admin-session' };
  const created: string[] = [];
  // `specs/215-product-reviews/` T035d — what `order.payment_status_changed.v1` announced.
  const announced: Array<Record<string, unknown>> = [];
  let stopListening: (() => void) | undefined;

  beforeAll(async () => {
    h = await setupBackendServer();
    languageBefore =
      (await h.em().findOneOrFail(AdminUser, { id: TEST_ADMIN_ID })).preferredLanguage ?? null;
    stopListening = h.eventBus.on('order.payment_status_changed.v1', (event: unknown) => {
      announced.push(event as Record<string, unknown>);
    });
  }, 60_000);

  afterAll(async () => {
    stopListening?.();
    if (h) {
      await setAdminLanguage(languageBefore);
      if (created.length > 0) {
        const ids = `{${created.join(',')}}`;
        const connection = h.em().getConnection();
        await connection.execute(`delete from "order_transition_effects" where "order_id" = any(?::uuid[])`, [ids]);
        await connection.execute(`delete from "payments" where "order_id" = any(?::uuid[])`, [ids]);
        await connection.execute(`delete from "orders" where "id" = any(?::uuid[])`, [ids]);
      }
    }
    await teardownBackendServer(h);
  });

  async function setAdminLanguage(value: string | null): Promise<void> {
    const em = h.em().fork();
    const user = await em.findOneOrFail(AdminUser, { id: TEST_ADMIN_ID });
    user.preferredLanguage = value;
    await em.flush();
  }

  async function sql<T>(statement: string, params: unknown[] = []): Promise<T[]> {
    return (await h.em().getConnection().execute(statement, params)) as T[];
  }

  async function seedOrder(paymentStatus: PaymentStatus, kind: 'bank_transfer' | 'credit_limit' = 'bank_transfer'): Promise<string> {
    const em = h.em().fork();
    const address = {
      recipientName: 'Issue 1574',
      street: 'ul. Płatności 1',
      city: 'Warszawa',
      postalCode: '00-100',
      country: 'PL',
    };
    const order = em.create(Order, {
      id: randomUUID(),
      organizationId: TEST_ORGANIZATION_ID,
      placedByCustomerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: '00000000-0000-4000-8000-0000000000c1',
      status: 'processing',
      paymentStatus,
      deliveryAddress: address,
      billingAddress: address,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      deliveryMethodSnapshot: { code: 'in_person_pickup', name: 'Pickup', cost: 0 },
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      // The follow-up rule reads the snapshot's `kind` alone.
      paymentMethodSnapshot:
        kind === 'credit_limit'
          ? { code: 'credit_limit', name: 'CL', kind: 'credit_limit' }
          : { code: 'bank_transfer', name: 'BT', kind: 'bank_transfer' },
      subtotal: '100.00',
      taxTotal: '23.00',
      deliveryTotal: '0.00',
      total: '123.00',
      currency: 'PLN',
      placedAt: new Date(),
    });
    await em.persist(order).flush();
    created.push(order.id);
    return order.id;
  }

  const change = (orderId: string, to: string) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/payment-status`,
      payload: { to },
      cookies: admin,
    });

  async function paymentStatusOf(orderId: string): Promise<string> {
    const [row] = await sql<{ payment_status: string }>(`select "payment_status" from "orders" where "id" = ?`, [orderId]);
    return row!.payment_status;
  }

  async function auditEntries(orderId: string) {
    return h.auditLogService.query({ action: 'order.payment_status_transition', objectId: orderId });
  }

  async function effectRows(orderId: string): Promise<number> {
    const [row] = await sql<{ n: number }>(
      `select count(*)::int as "n" from "order_transition_effects" where "order_id" = ?`,
      [orderId],
    );
    return Number(row?.n ?? 0);
  }

  const announcedFor = (orderId: string) => announced.filter((event) => event['orderId'] === orderId);

  function refusal(response: { statusCode: number; body: string }): ErrorBody['error'] {
    expect(response.statusCode, response.body).toBe(409);
    const error = (JSON.parse(response.body) as ErrorBody).error;
    expect(error.code).toBe('ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED');
    return error;
  }

  // --- I1 — the four operator edges --------------------------------------------

  it('is told beside the attempts, which it does not change (issue #3838)', async () => {
    const orderId = await seedOrder('awaiting_payment');
    const read = async (): Promise<{ paymentStatus: string; changedAt: string | null }> => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${orderId}/payments`, cookies: admin });
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { order: { paymentStatus: string; changedAt: string | null } }).order;
    };
    expect(await read()).toEqual({ paymentStatus: 'awaiting_payment', changedAt: null });
    const before = Date.now();
    expect((await change(orderId, 'paid')).statusCode).toBe(200);
    const after = await read();
    expect(after.paymentStatus).toBe('paid');
    expect(Date.parse(after.changedAt!)).toBeGreaterThanOrEqual(before - 1000);
  });

  it.each([
    ['awaiting_payment', 'paid'],
    ['failed', 'paid'],
    ['deferred', 'paid'],
    ['paid', 'refunded'],
  ] as const)('I1 — %s -> %s answers 200, moves the column and writes one code-only audit entry', async (from, to) => {
    const orderId = await seedOrder(from);

    const res = await change(orderId, to);

    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: { paymentStatus: string } }).data.paymentStatus).toBe(to);
    expect(await paymentStatusOf(orderId)).toBe(to);
    const entries = await auditEntries(orderId);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.stateBefore).toEqual({ paymentStatus: from });
    expect(entries[0]?.stateAfter).toEqual({ paymentStatus: to });
    // 215 T035d — announced once, after the commit, with the ids and both statuses.
    expect(announcedFor(orderId)).toEqual([
      expect.objectContaining({
        orderId,
        organizationId: TEST_ORGANIZATION_ID,
        salesChannelId: '00000000-0000-4000-8000-0000000000c1',
        from,
        to,
        actor: 'admin',
      }),
    ]);
  });

  // --- I2 / I3 — refusals write nothing ----------------------------------------

  it('I2 — refunded -> paid answers 409 payment_refunded and writes nothing', async () => {
    const orderId = await seedOrder('refunded', 'credit_limit');

    const error = refusal(await change(orderId, 'paid'));

    expect(error.details).toEqual({ code: 'payment_refunded', from: 'refunded', to: 'paid' });
    expect(await paymentStatusOf(orderId)).toBe('refunded');
    expect(await auditEntries(orderId)).toHaveLength(0);
    expect(await effectRows(orderId)).toBe(0);
    expect(announcedFor(orderId)).toEqual([]);
  });

  it.each(['awaiting_payment', 'failed', 'deferred'] as const)(
    'I3 — %s -> refunded answers 409 payment_not_paid and writes nothing',
    async (from) => {
      const orderId = await seedOrder(from);

      const error = refusal(await change(orderId, 'refunded'));

      expect(error.details).toEqual({ code: 'payment_not_paid', from, to: 'refunded' });
      expect(await paymentStatusOf(orderId)).toBe(from);
      expect(await auditEntries(orderId)).toHaveLength(0);
      expect(announcedFor(orderId)).toEqual([]);
    },
  );

  // --- I4 — the sentence is the operator's language ---------------------------

  describe.each(['en', 'pl'] as const)('I4 — for an operator working in %s', (language) => {
    beforeAll(async () => {
      await setAdminLanguage(language);
    });
    afterAll(async () => {
      await setAdminLanguage(languageBefore);
    });

    it('explains a refusal out of refunded', async () => {
      const res = await change(await seedOrder('refunded'), 'paid');
      const error = refusal(res);
      expect(error.message).toBe(REFUNDED[language]);
      expect(res.headers['content-language']).toBe(language);
    });

    it('explains a refund of an unpaid order', async () => {
      const res = await change(await seedOrder('awaiting_payment'), 'refunded');
      const error = refusal(res);
      expect(error.message).toBe(NOT_PAID[language]);
      expect(res.headers['content-language']).toBe(language);
    });
  });

  // --- I5 — the same status is a no-op -----------------------------------------

  it('I5 — paid -> paid on a credit-limit order answers 200 with no audit entry and no second credit release', async () => {
    const orderId = await seedOrder('deferred', 'credit_limit');
    expect((await change(orderId, 'paid')).statusCode).toBe(200);
    expect(await effectRows(orderId)).toBe(1);
    expect(await auditEntries(orderId)).toHaveLength(1);

    const again = await change(orderId, 'paid');

    expect(again.statusCode, again.body).toBe(200);
    expect((again.json() as { data: { paymentStatus: string } }).data.paymentStatus).toBe('paid');
    expect(await effectRows(orderId)).toBe(1);
    expect(await auditEntries(orderId)).toHaveLength(1);
    // 215 T035d — the first change was announced; the repeat, a no-op, was not.
    expect(announcedFor(orderId)).toEqual([expect.objectContaining({ from: 'deferred', to: 'paid' })]);
  });

  // --- I7 — the schema still refuses what an operator can never set -----------

  // The design named 422; the route's body schema has always answered a value
  // outside `paid | refunded` with 400 `VALIDATION_FAILED`, and that is unchanged.
  it('I7 — to: failed is still refused by the body schema, before the graph', async () => {
    const orderId = await seedOrder('awaiting_payment');
    const res = await change(orderId, 'failed');
    expect(res.statusCode, res.body).toBe(400);
    expect((res.json() as ErrorBody).error.code).toBe('VALIDATION_FAILED');
    expect(await paymentStatusOf(orderId)).toBe('awaiting_payment');
  });

  // --- I8 — off-state: the graph is orders', not payments' ---------------------

  it('I8 — with payments deactivated, awaiting_payment -> paid answers 200 and refunded -> paid 409', async () => {
    const unpaid = await seedOrder('awaiting_payment');
    const refunded = await seedOrder('refunded');

    await withModuleOff('payments', 'deactivated', async () => {
      expect((await change(unpaid, 'paid')).statusCode).toBe(200);
      refusal(await change(refunded, 'paid'));
    });

    expect(await paymentStatusOf(unpaid)).toBe('paid');
    expect(await paymentStatusOf(refunded)).toBe('refunded');
  });

  // --- I9 — the decision is taken on the locked row ---------------------------

  it('I9 — an order refunded between the pre-read and the lock is refused', async () => {
    const orderId = await seedOrder('awaiting_payment');

    const holder = h.em().fork();
    await holder.begin();
    let pending: ReturnType<typeof change> | undefined;
    try {
      await holder.execute(`select "id" from "orders" where "id" = ? for update`, [orderId]);
      pending = change(orderId, 'paid');
      const deadline = Date.now() + 10_000;
      for (;;) {
        const [row] = await sql<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock' and query ilike '%orders%'`,
        );
        if (Number(row?.n ?? 0) >= 1) break;
        if (Date.now() > deadline) throw new Error('the request never waited on the order row');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await holder.execute(`update "orders" set "payment_status" = 'refunded' where "id" = ?`, [orderId]);
      await holder.commit();
    } catch (error) {
      await holder.rollback().catch(() => undefined);
      throw error;
    }

    const error = refusal(await pending!);
    expect(error.details).toEqual({ code: 'payment_refunded', from: 'refunded', to: 'paid' });
    expect(await paymentStatusOf(orderId)).toBe('refunded');
    expect(await auditEntries(orderId)).toHaveLength(0);
  });

  // --- Issue #2904 — the mark an operator set by hand --------------------------

  describe('the refunded mark is read before it is set, and withdrawn (issue #2904)', () => {
    const figures = (orderId: string) =>
      h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${orderId}/refund-mark`, cookies: admin });
    const withdraw = (orderId: string) =>
      h.app.inject({ method: 'DELETE', url: `/api/v1/admin/orders/${orderId}/refund-mark`, cookies: admin });
    const withdrawals = (orderId: string) =>
      h.auditLogService.query({ action: 'order.refund_mark_withdraw', objectId: orderId });

    async function seedPayment(orderId: string, status: 'paid' | 'partially_refunded' | 'refunded', refundedAmount: string) {
      const em = h.em().fork();
      const payment = em.create(Payment, {
        orderId,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        status,
        amount: '123.00',
        refundedAmount,
        currency: 'PLN',
      });
      await em.persist(payment).flush();
    }

    it('answers the figures, and moves nothing', async () => {
      const orderId = await seedOrder('paid');
      await seedPayment(orderId, 'partially_refunded', '23.00');

      const res = await figures(orderId);

      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: unknown }).data).toEqual({
        currency: 'PLN',
        received: '123.00',
        refunded: '23.00',
        keptDamages: '0.00',
        keptFees: '0.00',
        markAdds: '100.00',
        goodsKept: false,
        withdrawable: false,
      });
      expect(await paymentStatusOf(orderId)).toBe('paid');
    });

    it('withdraws the mark: paid again, one audit entry, one announcement, no credit released', async () => {
      const orderId = await seedOrder('paid', 'credit_limit');
      expect((await change(orderId, 'refunded')).statusCode).toBe(200);
      expect(((await figures(orderId)).json() as { data: { withdrawable: boolean } }).data.withdrawable).toBe(true);

      const res = await withdraw(orderId);

      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: { paymentStatus: string } }).data.paymentStatus).toBe('paid');
      expect(await paymentStatusOf(orderId)).toBe('paid');
      const entries = await withdrawals(orderId);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ stateBefore: { paymentStatus: 'refunded' }, stateAfter: { paymentStatus: 'paid' } });
      expect(await effectRows(orderId)).toBe(0);
      expect(announcedFor(orderId).at(-1)).toMatchObject({ from: 'refunded', to: 'paid', actor: 'admin' });

      // Asked again, there is nothing left to withdraw and nothing is written.
      expect((await withdraw(orderId)).statusCode).toBe(200);
      expect(await withdrawals(orderId)).toHaveLength(1);
      expect(announcedFor(orderId)).toHaveLength(2);
      // And the mark may be set again.
      expect((await change(orderId, 'refunded')).statusCode).toBe(200);
    });

    it('refuses a refund a payment recorded: it is not an operator’s mark', async () => {
      const orderId = await seedOrder('refunded');
      await seedPayment(orderId, 'refunded', '123.00');

      const error = refusal(await withdraw(orderId));

      expect(error.details).toEqual({ code: 'payment_refund_recorded', from: 'refunded', to: 'paid' });
      expect(error.message).toBe('A payment of this order was refunded in full, so the refund cannot be withdrawn.');
      expect(await paymentStatusOf(orderId)).toBe('refunded');
      expect(await withdrawals(orderId)).toHaveLength(0);
      expect(((await figures(orderId)).json() as { data: { withdrawable: boolean } }).data.withdrawable).toBe(false);
    });

    it('refuses an order that carries no mark', async () => {
      const orderId = await seedOrder('awaiting_payment');
      expect(refusal(await withdraw(orderId)).details).toEqual({
        code: 'payment_not_refunded',
        from: 'awaiting_payment',
        to: 'paid',
      });
      expect(await paymentStatusOf(orderId)).toBe('awaiting_payment');
    });

    it('answers 404 for an order that does not exist, on both', async () => {
      for (const id of [randomUUID(), 'not-an-id']) {
        expect((await figures(id)).statusCode).toBe(404);
        expect((await withdraw(id)).statusCode).toBe(404);
      }
    });

    it.each(['payments', 'returns'] as const)('with %s switched off, both still answer', async (moduleId) => {
      const orderId = await seedOrder('refunded');
      await withModuleOff(moduleId, 'deactivated', async () => {
        const res = await figures(orderId);
        expect(res.statusCode, res.body).toBe(200);
        expect((res.json() as { data: unknown }).data).toMatchObject({ received: '123.00', refunded: '0.00', withdrawable: true });
        expect((await withdraw(orderId)).statusCode).toBe(200);
      });
      expect(await paymentStatusOf(orderId)).toBe('paid');
    });
  });
});
