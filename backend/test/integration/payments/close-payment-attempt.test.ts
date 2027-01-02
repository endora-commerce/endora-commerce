import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PaymentAdapter, PaymentAdapterRegistryPort, OrderAmountDueReadPort } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_ADDRESS_BILLING_ID, SEED_ADDRESS_DELIVERY_ID, SEED_DELIVERY_METHOD_ID } from '../../helpers/seed-commerce.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { Payment, PaymentMethod } from '../../helpers/package-entities.js';

/**
 * Issue #3807 — an operator closes a payment attempt the gateway never reported on. The buyer can
 * then start a new one, and money reported for the closed one is recorded: once for the order, and
 * never a second time without a word to the operators.
 */
const BUYER = { cookies: { b2b_session: 'stub-customer-session' } };
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

interface AttemptRow {
  id: string;
  status: string;
  attemptNo: number;
  closedAt: string | null;
  closable: boolean;
}

describe('closing an open payment attempt', () => {
  let h: BackendServerHandle;
  const adapterKey = `gw_${randomUUID().slice(0, 8)}`;
  let methodId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    await em.execute(`update "stock_levels" set "on_hand" = 1000 where "product_id" = ?`, [SEED_PRODUCT_101_ID]);
    const adapter: PaymentAdapter = {
      adapterKey,
      type: 'gateway',
      validateUseOnStorefront: async () => true,
      validateUseOnAdmin: async () => true,
      validateUseInApi: async () => true,
      onStorefrontOrderCreated: async () => ({ kind: 'redirect', url: `https://psp.example/pay/${randomUUID()}` }),
      onReceivePayment: async () => ({ result: 'success' }),
    };
    h.container.resolve<PaymentAdapterRegistryPort>('paymentAdapterRegistry').register(adapter, 'payments');
    const method = em.create(PaymentMethod, {
      code: adapterKey,
      name: { default: 'Gateway' },
      kind: 'gateway',
      adapter: adapterKey,
      status: 'active',
      statusOnPending: 'new',
      statusOnSuccess: 'paid',
      statusOnFailure: 'on_hold',
    });
    await em.persist(method).flush();
    methodId = method.id;
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function place(): Promise<string> {
    const add = await h.app.inject({ method: 'POST', url: '/api/v1/cart/items', payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 }, ...BUYER });
    expect(add.statusCode, add.body).toBe(200);
    const placed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: methodId,
      },
      ...BUYER,
    });
    expect(placed.statusCode, placed.body).toBe(201);
    return (placed.json() as { data: { id: string } }).data.id;
  }
  const list = async (orderId: string) => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${orderId}/payments`, ...ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { data: AttemptRow[]; order: { paymentStatus: string } };
  };
  const statuses = async (orderId: string) => (await list(orderId)).data.map((a) => a.status);
  const close = (orderId: string, paymentId: string, who: object = ADMIN) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/payments/${paymentId}/close`, ...who });
  const closeLatest = async (orderId: string): Promise<string> => {
    const { id } = (await list(orderId)).data.at(-1)!;
    const res = await close(orderId, id);
    expect(res.statusCode, res.body).toBe(200);
    return id;
  };
  const payAgain = async (orderId: string): Promise<{ paymentId: string; attemptNo: number; opened: boolean }> => {
    const res = await h.app.inject({ method: 'POST', url: `/api/v1/orders/${orderId}/payments/retry`, ...BUYER });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return (res.json() as { data: { paymentId: string; attemptNo: number; opened: boolean } }).data;
  };
  const report = async (paymentId: string, outcome: 'success' | 'failure' = 'success') => {
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/payments/receive', payload: { paymentId, adapter: adapterKey, outcome }, ...ADMIN });
    expect(res.statusCode, res.body).toBe(200);
  };
  const bells = (orderId: string) =>
    h.em().execute<{ title: string; required_permission: string; link_path: string }[]>(
      `select "title", "required_permission", "link_path" from "admin_notifications" where "kind" = 'payments.second_payment' and "subject_id" = ?`,
      [orderId],
    );
  const orderStatus = async (orderId: string) =>
    (await h.em().execute<{ status: string }[]>(`select "status" from "orders" where "id" = ?`, [orderId]))[0]!.status;

  it('ends the attempt, keeps the order waiting for its payment, and lets the buyer start a new one', async () => {
    const orderId = await place();
    const before = await orderStatus(orderId);
    expect((await list(orderId)).data).toMatchObject([{ status: 'awaiting_payment', closable: true, closedAt: null }]);
    const paymentId = await closeLatest(orderId);

    const after = await list(orderId);
    expect(after.data).toMatchObject([{ id: paymentId, status: 'failed', closable: false }]);
    expect(after.data[0]!.closedAt).not.toBeNull();
    expect(after.order.paymentStatus).toBe('awaiting_payment');
    expect(await orderStatus(orderId)).toBe(before);
    expect((await h.em().fork().findOneOrFail(Payment, { id: paymentId })).gatewayUrl ?? null).toBeNull();

    const entry = await h.em().fork().findOneOrFail(AuditLogEntry, { objectType: 'order', objectId: orderId, action: 'order.payment_attempt.close' });
    expect(entry.stateBefore).toEqual({ paymentId, attemptNo: 1, status: 'awaiting_payment' });
    expect(entry.stateAfter).toEqual({ paymentId, attemptNo: 1, status: 'failed' });
    expect(entry.actorAdminUserId).not.toBeNull();

    expect(await payAgain(orderId)).toMatchObject({ opened: true, attemptNo: 2 });
  });

  it('records a success reported after the close, with no newer attempt: the order is paid, and nobody is alarmed', async () => {
    const orderId = await place();
    const closed = await closeLatest(orderId);
    await report(closed);
    const after = await list(orderId);
    expect(after.data).toMatchObject([{ status: 'paid' }]);
    expect(after.order.paymentStatus).toBe('paid');
    expect(await bells(orderId)).toEqual([]);
  });

  it('records it with a newer attempt open: the order is paid, and tells of the newer one once it is paid too', async () => {
    const orderId = await place();
    const closed = await closeLatest(orderId);
    const newer = await payAgain(orderId);
    await report(closed);
    expect(await statuses(orderId)).toEqual(['paid', 'awaiting_payment']);
    expect((await list(orderId)).order.paymentStatus).toBe('paid');
    expect(await bells(orderId)).toEqual([]);
    const refused = await h.app.inject({ method: 'POST', url: `/api/v1/orders/${orderId}/payments/retry`, ...BUYER });
    expect(refused.json()).toMatchObject({ error: { code: 'PAYMENT_NOT_DUE' } });

    await report(newer.paymentId);
    expect(await bells(orderId)).toHaveLength(1);
  });

  it('records it with a newer attempt paid, and tells those who may record payments, once', async () => {
    const orderId = await place();
    const closed = await closeLatest(orderId);
    await report((await payAgain(orderId)).paymentId);
    expect(await bells(orderId)).toEqual([]);
    await report(closed);
    await report(closed);
    expect(await statuses(orderId)).toEqual(['paid', 'paid']);
    expect(await bells(orderId)).toEqual([
      { title: expect.stringContaining('another payment received') as string, required_permission: 'payments:write', link_path: `/orders/${orderId}` },
    ]);
  });

  /** An order paid by a closed attempt and by the one opened after it. */
  const paidTwice = async (): Promise<{ orderId: string; ids: string[]; total: number }> => {
    const orderId = await place();
    const closed = await closeLatest(orderId);
    const newer = (await payAgain(orderId)).paymentId;
    await report(newer);
    await report(closed);
    return { orderId, ids: [closed, newer], total: Number((await h.em().fork().findOneOrFail(Payment, { id: newer })).amount) };
  };
  const second = async (orderId: string) => ((await list(orderId)) as { secondPayment?: object }).secondPayment;
  const refundInFull = (paymentId: string, amount: number) =>
    h.container
      .resolve<{ reflectRefund(input: object): Promise<unknown> }>('receivePaymentHandler')
      .reflectRefund({ paymentId, refundedAmount: amount, currency: 'PLN', fullyRefunded: true });

  it('says what came in and what is owed, until the gateway gave one payment back; the order stays paid', async () => {
    const { orderId, ids, total } = await paidTwice();
    const before = await orderStatus(orderId);
    expect(await second(orderId)).toEqual({ paid: 2 * total, due: total, owed: total });

    await refundInFull(ids[0]!, total);
    expect(await second(orderId)).toBeUndefined();
    expect((await list(orderId)).order.paymentStatus).toBe('paid');
    expect(await orderStatus(orderId)).toBe(before);

    // The other payment goes back too: now the order is refunded, and held as ever.
    await refundInFull(ids[1]!, total);
    expect((await list(orderId)).order.paymentStatus).toBe('refunded');
    expect(await orderStatus(orderId)).toBe('on_hold');
  });

  it('marks the order refunded when both payments go back at the same moment', async () => {
    const { orderId, ids, total } = await paidTwice();
    await Promise.all(ids.map((id) => refundInFull(id, total)));
    expect((await list(orderId)).order.paymentStatus).toBe('refunded');
  });

  /** The two payments of an order as so many parts of its total. */
  const holding = async (...parts: [number, number]): Promise<{ orderId: string; ids: string[]; amounts: number[]; total: number }> => {
    const { orderId, ids, total } = await paidTwice();
    const amounts = parts.map((part) => Number((total * part).toFixed(2)));
    for (const [i, id] of ids.entries()) await h.em().execute(`update "payments" set "amount" = ? where "id" = ?`, [amounts[i], id]);
    return { orderId, ids, amounts, total };
  };

  it('leaves an order two part payments paid as a partial refund does, when one of them goes back', async () => {
    const { orderId, ids, amounts, total } = await holding(0.5, 0.5);
    const before = await orderStatus(orderId);
    expect(amounts[0]! + amounts[1]!).toBeCloseTo(total, 1);
    await refundInFull(ids[0]!, amounts[0]!);
    expect((await list(orderId)).order.paymentStatus).toBe('paid');
    expect(await orderStatus(orderId)).toBe(before);
    expect(await second(orderId)).toBeUndefined();
    await refundInFull(ids[1]!, amounts[1]!);
    expect((await list(orderId)).order.paymentStatus).toBe('refunded');
    expect(await orderStatus(orderId)).toBe('on_hold');
  });

  it.each([
    ['the smaller one goes back', 1],
    ['the full one goes back', 0],
  ])('owes only what a smaller second payment brought: %s', async (_name, goesBack) => {
    const { orderId, ids, amounts, total } = await holding(1, 0.25);
    expect(await second(orderId)).toEqual({ paid: Number((total + amounts[1]!).toFixed(2)), due: total, owed: amounts[1] });
    await refundInFull(ids[goesBack]!, amounts[goesBack]!);
    expect(await second(orderId)).toBeUndefined();
    expect((await list(orderId)).order.paymentStatus).toBe('paid');
  });

  /** What the payments module announced about an order while `act` ran. */
  const announced = async (orderId: string, act: () => Promise<unknown>): Promise<string[]> => {
    const names: string[] = [];
    const emit = vi.spyOn(h.eventBus, 'emit');
    await act();
    for (const [name, payload] of emit.mock.calls as unknown as [string, { orderId?: string } | undefined][]) {
      if (name.startsWith('payment.') && payload?.orderId === orderId) names.push(name);
    }
    emit.mockRestore();
    return names;
  };

  it('takes one success reported twice at once for one payment: no bell, one event', async () => {
    for (let round = 0; round < 5; round += 1) {
      const orderId = await place();
      const { id } = (await list(orderId)).data[0]!;
      const events = await announced(orderId, () => Promise.all([report(id), report(id), report(id)]));
      expect(events).toEqual(['payment.received.v1']);
      expect(await bells(orderId)).toEqual([]);
      expect((await list(orderId)).order.paymentStatus).toBe('paid');
    }
  });

  it('says that money is held when a payment arrives after the order was refunded, until it goes back', async () => {
    const orderId = await place();
    const closed = await closeLatest(orderId);
    const newer = (await payAgain(orderId)).paymentId;
    await report(newer);
    const total = Number((await h.em().fork().findOneOrFail(Payment, { id: newer })).amount);
    await refundInFull(newer, total);
    await report(closed);
    expect(await second(orderId)).toEqual({ paid: total, due: 0, owed: total, receivedAfter: 'refund' });
    expect(await bells(orderId)).toMatchObject([{ title: expect.stringContaining('paid after the refund') as string }]);
    expect((await list(orderId)).order.paymentStatus).toBe('refunded');

    const url = `/api/v1/admin/orders/${orderId}/overpayment-returns`;
    const recorded = await h.app.inject({ method: 'POST', url, payload: { amount: 1, returnedOn: '2026-12-01' }, ...ADMIN });
    expect(recorded.statusCode, recorded.body).toBe(200);
    expect(await second(orderId)).toMatchObject({ owed: Number((total - 1).toFixed(2)) });
    await refundInFull(closed, total);
    expect(await second(orderId)).toBeUndefined();
    // The success reported again changes nothing.
    await report(closed);
    expect(await statuses(orderId)).toEqual(['refunded', 'refunded']);
    expect(await bells(orderId)).toHaveLength(1);
  });

  it('rings for a payment that arrives after the cancellation, and after a mark by hand', async () => {
    const cancelled = await place();
    const closed = await closeLatest(cancelled);
    await h.em().execute(`update "orders" set "status" = 'cancelled' where "id" = ?`, [cancelled]);
    await report(closed);
    expect(await bells(cancelled)).toMatchObject([{ title: expect.stringContaining('paid after the cancellation') as string }]);
    const total = Number((await h.em().fork().findOneOrFail(Payment, { id: closed })).amount);
    expect(await second(cancelled)).toEqual({ paid: total, due: 0, owed: total, receivedAfter: 'cancellation' });
    await refundInFull(closed, total);
    expect(await second(cancelled)).toBeUndefined();

    const byHand = await place();
    const waiting = await closeLatest(byHand);
    await h.em().execute(`update "orders" set "payment_status" = 'paid' where "id" = ?`, [byHand]);
    await report(waiting);
    expect(await bells(byHand)).toMatchObject([{ title: expect.stringContaining('marked as paid by hand') as string }]);
  });

  it('acknowledges a decline reported after the payment was given back, and changes nothing by it', async () => {
    const orderId = await place();
    const { id } = (await list(orderId)).data[0]!;
    await report(id);
    const total = Number((await h.em().fork().findOneOrFail(Payment, { id })).amount);
    await refundInFull(id, total);
    const before = await h.em().fork().findOneOrFail(Payment, { id });
    const events = await announced(orderId, async () => {
      await report(id, 'failure');
      await report(id, 'failure');
    });
    const after = await h.em().fork().findOneOrFail(Payment, { id });
    expect(events).toEqual([]);
    expect([after.status, after.refundedAmount, after.failureReason]).toEqual(['refunded', before.refundedAmount, before.failureReason]);
    expect(after.providerDetails).toMatchObject({ ...before.providerDetails, declinedAfterRefund: {} });
    expect((await list(orderId)).order.paymentStatus).toBe('refunded');
  });

  it('keeps the order waiting when a decline crosses a close', async () => {
    for (let round = 0; round < 5; round += 1) {
      const orderId = await place();
      const { id } = (await list(orderId)).data[0]!;
      const [closing] = await Promise.all([close(orderId, id), report(id, 'failure')]);
      const { order, data } = await list(orderId);
      expect(data).toMatchObject([{ status: 'failed' }]);
      // The close came first: the decline moved nothing. Else the attempt had its result, and the close was refused.
      if (closing.statusCode === 200) expect(order.paymentStatus).toBe('awaiting_payment');
      else expect([closing.statusCode, order.paymentStatus]).toEqual([409, 'failed']);
    }
  });

  it('refuses to close an attempt of a method without a gateway', async () => {
    const orderId = await place();
    const { id } = (await list(orderId)).data[0]!;
    const transfer = await h.em().fork().findOneOrFail(PaymentMethod, { kind: 'bank_transfer' });
    await h.em().execute(`update "payments" set "payment_method_id" = ? where "id" = ?`, [transfer.id, id]);
    const res = await close(orderId, id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: 'PAYMENT_ATTEMPT_NOT_AT_GATEWAY', details: { orderId, paymentId: id } } });
    expect((await list(orderId)).data).toMatchObject([{ status: 'awaiting_payment', closable: false }]);
  });

  it('stops saying it once the return by hand is recorded, and says it again when the record is withdrawn', async () => {
    const { orderId, total } = await paidTwice();
    const url = `/api/v1/admin/orders/${orderId}/overpayment-returns`;
    const record = (amount: number) => h.app.inject({ method: 'POST', url, payload: { amount, returnedOn: '2026-12-01' }, ...ADMIN });
    const tooMuch = await record(total + 0.01);
    expect(tooMuch.json()).toMatchObject({ error: { code: 'ORDER_OVERPAYMENT_RETURN_REFUSED', details: { code: 'more_than_owed' } } });

    const recorded = await record(total);
    expect(recorded.statusCode, recorded.body).toBe(200);
    expect(await second(orderId)).toBeUndefined();
    const { secondPayment } = (recorded.json() as { data: { secondPayment: { returns: { id: string }[] } } }).data;
    expect(secondPayment).toMatchObject({ paid: 2 * total, due: total, returnedOutside: total });
    expect(await h.container.resolve<OrderAmountDueReadPort>('orderAmountDueReadPort').findSecondPayment(orderId)).toEqual(secondPayment);
    expect((await record(1)).json()).toMatchObject({ error: { details: { code: 'nothing_owed' } } });

    const withdrawn = await h.app.inject({ method: 'DELETE', url: `${url}/${secondPayment.returns[0]!.id}`, ...ADMIN });
    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
    expect(await second(orderId)).toEqual({ paid: 2 * total, due: total, owed: total });
  });

  it('keeps a decline reported after the close on the attempt only', async () => {
    const orderId = await place();
    const before = await orderStatus(orderId);
    const closed = await closeLatest(orderId);
    await payAgain(orderId);
    await report(closed, 'failure');
    expect(await statuses(orderId)).toEqual(['failed', 'awaiting_payment']);
    expect((await list(orderId)).order.paymentStatus).toBe('awaiting_payment');
    expect(await orderStatus(orderId)).toBe(before);
  });

  it('lets a success win over a close made at the same moment', async () => {
    const orderId = await place();
    const { id } = (await list(orderId)).data[0]!;
    const [closing] = await Promise.all([close(orderId, id), report(id)]);
    expect([200, 409]).toContain(closing.statusCode);
    expect((await list(orderId)).data).toMatchObject([{ status: 'paid' }]);
    expect((await list(orderId)).order.paymentStatus).toBe('paid');
  });

  it('refuses in words an attempt that has a result, in the reader’s language', async () => {
    const orderId = await place();
    const { id } = (await list(orderId)).data[0]!;
    await report(id);
    const em = h.em();
    const [before] = await em.execute<{ preferred_language: string | null }[]>(`select "preferred_language" from "admin_users" where "id" = ?`, [TEST_ADMIN_ID]);
    try {
      for (const [language, words] of [['en', 'already has a result'], ['pl', 'ma już wynik']] as const) {
        await em.execute(`update "admin_users" set "preferred_language" = ? where "id" = ?`, [language, TEST_ADMIN_ID]);
        const res = await close(orderId, id);
        expect(res.statusCode).toBe(409);
        const { error } = res.json() as { error: { code: string; message: string; details: unknown } };
        expect(error).toMatchObject({ code: 'PAYMENT_ATTEMPT_ENDED', details: { orderId, paymentId: id, status: 'paid' } });
        expect(error.message).toContain(words);
      }
    } finally {
      await em.execute(`update "admin_users" set "preferred_language" = ? where "id" = ?`, [before!.preferred_language, TEST_ADMIN_ID]);
    }
    expect(await statuses(orderId)).toEqual(['paid']);
  });

  it('finds no payment of another order, nor one that is not there, and is not for a buyer', async () => {
    const [orderId, other] = [await place(), await place()];
    const foreign = (await list(other)).data[0]!.id;
    for (const id of [foreign, randomUUID(), 'x']) expect((await close(orderId, id)).statusCode, id).toBe(404);
    expect((await close(randomUUID(), foreign)).statusCode).toBe(404);
    expect((await close(other, foreign, BUYER)).statusCode).toBeGreaterThanOrEqual(401);
    expect(await statuses(other)).toEqual(['awaiting_payment']);
  });
});
