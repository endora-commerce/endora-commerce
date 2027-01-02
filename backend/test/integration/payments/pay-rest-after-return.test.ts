import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaymentAdapter, PaymentAdapterRegistryPort } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { withModuleOff } from '../../helpers/off-state.js';
import { Invoice, Order, Payment, PaymentMethod } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder, settleAsPreviewed } from '../returns/helpers.js';

/**
 * Issue #3886 — a return of an unpaid order lowers what is left to pay. The buyer pays that amount
 * online when the gateway's adapter declares that it takes what it is asked for.
 */
describe('paying online what a return left to pay (#3886)', () => {
  let h: BackendServerHandle;
  const takes = `gw_${randomUUID().slice(0, 8)}`;
  const ignores = `gw_${randomUUID().slice(0, 8)}`;
  const methodIds = new Map<string, string>();
  /** What the gateway was asked for, oldest first. */
  let asked: { paymentId: string; amount: number }[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    for (const adapterKey of [takes, ignores]) {
      const adapter: PaymentAdapter = {
        adapterKey,
        type: 'gateway',
        ...(adapterKey === takes ? { takesAmountDue: true as const } : {}),
        validateUseOnStorefront: async () => true,
        validateUseOnAdmin: async () => true,
        validateUseInApi: async () => true,
        onStorefrontOrderCreated: async ({ paymentId, amount }) => {
          asked.push({ paymentId, amount });
          return { kind: 'redirect', url: `https://psp.example/pay/${paymentId}` };
        },
        onReceivePayment: async () => ({ result: 'success' }),
      };
      h.container.resolve<PaymentAdapterRegistryPort>('paymentAdapterRegistry').register(adapter, 'payments');
      const em = h.em().fork();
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
      methodIds.set(adapterKey, method.id);
    }
  });
  beforeEach(() => {
    asked = [];
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const inScope = <T>(work: () => Promise<T>) => withSystemScope('test: the rest of an order', work);
  const call = (cookies: Record<string, string>) => (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  const admin = call(ADMIN_COOKIE);
  const buyer = call(CUSTOMER_COOKIE);

  async function lower(orderId: string, orderItemId: string, quantity: number): Promise<void> {
    const created = await buyer('POST', '/api/v1/returns', {
      orderId,
      kind: 'return',
      lines: [{ orderItemId, quantity, reasonId: await anyReasonId(h.em()) }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = (created.json() as { data: { id: string } }).data;
    expect((await admin('POST', `/api/v1/admin/returns/${id}/authorize`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${id}/transition`, { to: 'received' })).statusCode).toBe(200);
    const settled = await settleAsPreviewed(h, id, { lines: [], resolutionType: 'refund', paymentNotRecorded: 'amount_due_lowered' });
    expect(settled.statusCode, settled.body).toBe(200);
  }
  const change = (orderId: string, to: object) => inScope(() => h.em().fork().nativeUpdate(Order, { id: orderId }, to));

  /** An order of 300.00 — three units — whose first attempt of the full total is at the gateway or has failed. */
  async function order(opts: { adapter?: string; attempt?: 'awaiting_payment' | 'failed'; returned?: number } = {}) {
    const adapter = opts.adapter ?? takes;
    const status = opts.attempt ?? 'failed';
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), { paymentStatus: status, paymentMethodKind: 'gateway' });
    const paymentMethodId = methodIds.get(adapter)!;
    await change(orderId, { paymentMethodId, paymentMethodSnapshot: { code: adapter, name: 'Gateway', kind: 'gateway', adapter } });
    const first = await inScope(async () => {
      const em = h.em().fork();
      const payment = em.create(Payment, {
        orderId,
        paymentMethodId,
        status,
        amount: '300.00',
        currency: 'PLN',
        ...(status === 'awaiting_payment' ? { gatewayUrl: 'https://psp.example/pay/first' } : {}),
      } as never) as Payment;
      await em.flush();
      return payment.id;
    });
    if (opts.returned !== 0) await lower(orderId, itemIds[0]!, opts.returned ?? 1);
    return { orderId, orderItemId: itemIds[0]!, first };
  }

  const retry = (orderId: string, body?: object) => buyer('POST', `/api/v1/orders/${orderId}/payments/retry`, body);
  /** Settles one more return once the retry has read the order, just before it locks it. */
  const returnedBeforeTheLock = ({ orderId, orderItemId }: { orderId: string; orderItemId: string }) => {
    const port = h.container.resolve<{ lockPaymentRecorded: (...args: unknown[]) => Promise<boolean | null> }>('orderPaymentStatusLockPort');
    const real = port.lockPaymentRecorded.bind(port);
    vi.spyOn(port, 'lockPaymentRecorded').mockImplementationOnce(async (...args) => {
      await lower(orderId, orderItemId, 1);
      return real(...args);
    });
  };
  afterEach(() => {
    vi.restoreAllMocks();
  });
  const paid = async (orderId: string) => {
    const res = await retry(orderId);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { paymentId: string; attemptNo: number; opened: boolean; nextAction: object } }).data;
  };
  const refusal = async (res: Awaited<ReturnType<typeof retry>>) => {
    expect(res.statusCode, res.body).toBe(409);
    return (res.json() as { error: { code: string } }).error.code;
  };
  const report = async (paymentId: string, amount: number) => {
    const res = await admin('POST', '/api/v1/payments/receive', { paymentId, outcome: 'success', amount, currency: 'PLN' });
    expect(res.statusCode, res.body).toBe(200);
  };
  const attempts = (orderId: string) => inScope(() => h.em().fork().find(Payment, { orderId }, { orderBy: { attemptNo: 'asc' } }));
  const seen = async (orderId: string, by = buyer) =>
    (
      (await by('GET', `/api/v1/${by === admin ? 'admin/' : ''}orders/${orderId}`)).json() as {
        data: { status: string; paymentStatus: string; restPayableOnline?: boolean; amountDue?: { due: number; overpaid?: { paid: number; owed: number } } };
      }
    ).data;

  it('asks the gateway for what is left, and the order is paid with it', async () => {
    const { orderId } = await order();
    expect(await seen(orderId)).toMatchObject({ restPayableOnline: true, amountDue: { due: 200 } });
    const next = await paid(orderId);
    expect(next).toMatchObject({ opened: true, attemptNo: 2, nextAction: { kind: 'redirect' } });
    expect(asked).toEqual([{ paymentId: next.paymentId, amount: 200 }]);
    await report(next.paymentId, 200);
    const after = await seen(orderId, admin);
    expect(after).toMatchObject({ paymentStatus: 'paid', status: 'completed' });
    expect(after.amountDue?.overpaid).toBeUndefined();
  });

  it('leaves a completed order completed when the payment of the rest is declined', async () => {
    const { orderId } = await order();
    const { paymentId } = await paid(orderId);
    const res = await admin('POST', '/api/v1/payments/receive', { paymentId, outcome: 'failure', failureReason: 'declined' });
    expect(res.statusCode, res.body).toBe(200);
    expect(await seen(orderId)).toMatchObject({ status: 'completed', paymentStatus: 'failed', restPayableOnline: true });
    expect(await paid(orderId)).toMatchObject({ opened: true, attemptNo: 3 });
  });

  it('counts two returns', async () => {
    const { orderId, orderItemId } = await order();
    await lower(orderId, orderItemId, 1);
    await paid(orderId);
    expect(asked.map((a) => a.amount)).toEqual([100]);
  });

  it('ends an open attempt of another amount, audited as the buyer, and goes back to one of the right amount', async () => {
    const { orderId, first } = await order({ attempt: 'awaiting_payment' });
    const next = await paid(orderId);
    expect(next).toMatchObject({ opened: true, attemptNo: 2 });
    expect(await attempts(orderId)).toMatchObject([
      { id: first, status: 'failed', closedAt: expect.any(Date), gatewayUrl: undefined },
      { id: next.paymentId, status: 'awaiting_payment', amount: '200.00' },
    ]);
    const entry = await h.em().fork().findOneOrFail(AuditLogEntry, { objectType: 'order', objectId: orderId, action: 'order.payment_attempt.close' });
    expect(entry.actorAdminUserId ?? null).toBeNull();

    expect(await paid(orderId)).toMatchObject({ opened: false, paymentId: next.paymentId, nextAction: { kind: 'redirect' } });
    expect(asked).toHaveLength(1);
  });

  it('takes a payment made on the page of the ended attempt, and says what is owed', async () => {
    const { orderId, first } = await order({ attempt: 'awaiting_payment' });
    await paid(orderId);
    await report(first, 300);
    const after = await seen(orderId, admin);
    expect(after).toMatchObject({ paymentStatus: 'paid', amountDue: { overpaid: { paid: 300, owed: 100 } } });
    expect(await refusal(await retry(orderId))).toBe('PAYMENT_NOT_DUE');
  });

  it('takes an attempt for the amount it was opened with when a return lowers the order before it is paid', async () => {
    const { orderId, orderItemId } = await order();
    const { paymentId } = await paid(orderId);
    await lower(orderId, orderItemId, 1);
    await report(paymentId, 200);
    expect(await seen(orderId, admin)).toMatchObject({ paymentStatus: 'paid', amountDue: { due: 100, overpaid: { paid: 200, owed: 100 } } });
  });

  it('takes the amount of a return settled while the payment is being started', async () => {
    const one = await order();
    returnedBeforeTheLock(one);
    await paid(one.orderId);
    expect(asked.map((a) => a.amount)).toEqual([100]);
  });

  it('does not send the buyer back to an attempt such a return made outdated', async () => {
    const one = await order();
    await paid(one.orderId);
    returnedBeforeTheLock(one);
    expect(await refusal(await retry(one.orderId))).toBe('PAYMENT_AMOUNT_CHANGED');
    expect(asked.map((a) => a.amount)).toEqual([200]);
    expect(await paid(one.orderId)).toMatchObject({ opened: true, attemptNo: 3 });
    expect(asked.map((a) => a.amount)).toEqual([200, 100]);
  });

  it('starts nothing when such a return leaves nothing to pay', async () => {
    const last = await order({ returned: 2 });
    returnedBeforeTheLock(last);
    expect(await refusal(await retry(last.orderId))).toBe('PAYMENT_NOT_DUE');
    expect(asked).toEqual([]);
  });

  it('never asks for more than the button said', async () => {
    const { orderId } = await order();
    expect(await refusal(await retry(orderId, { shownAmount: 199.99 }))).toBe('PAYMENT_AMOUNT_CHANGED');
    expect(asked).toEqual([]);
    expect((await retry(orderId, { shownAmount: 200 })).statusCode).toBe(200);
    expect(await refusal(await retry(orderId, { shownAmount: 100 }))).toBe('PAYMENT_AMOUNT_CHANGED');
    expect(asked.map((a) => a.amount)).toEqual([200]);
  });

  it.each(['before', 'after'] as const)('leaves the right sum to pay on a VAT invoice issued %s the return', async (when) => {
    const { orderId, orderItemId } = await order({ returned: 0 });
    const issue = async () => {
      const res = await admin('POST', `/api/v1/admin/orders/${orderId}/invoices`, { kind: 'invoice' });
      expect(res.statusCode, res.body).toBe(201);
    };
    // What its two lines come to.
    await change(orderId, { subtotal: '350.00', total: '350.00' });
    if (when === 'before') await issue();
    await lower(orderId, orderItemId, 1);
    await report((await paid(orderId)).paymentId, 250);
    if (when === 'after') await issue();
    const documents = await inScope(() => h.em().fork().find(Invoice, { orderId }, { orderBy: { issuedAt: 'asc', kind: 'desc' } }));
    expect(documents.map((d) => [d.kind, Number(d.total), Number(d.paidTotal)])).toEqual([
      // Paid is what had come in on the day of issue. A correction's total is the amount it takes off.
      ['invoice', 350, when === 'before' ? 0 : 250],
      ['correction', 100, 0],
    ]);
  });

  it.each(['awaiting_payment', 'failed'] as const)('opens one attempt for presses at once, after one that is %s', async (attempt) => {
    const { orderId } = await order({ attempt });
    const all = await Promise.all([1, 2, 3, 4].map(() => retry(orderId)));
    expect(all.map((res) => res.statusCode), all.map((res) => res.body).join()).toEqual([200, 200, 200, 200]);
    expect((await attempts(orderId)).map((a) => a.status)).toEqual(['failed', 'awaiting_payment']);
    expect(asked).toHaveLength(1);
  });

  it('has nothing to take once everything came back', async () => {
    const { orderId } = await order({ returned: 3 });
    expect(await seen(orderId)).toMatchObject({ restPayableOnline: false, amountDue: { due: 0 } });
    expect(await refusal(await retry(orderId))).toBe('PAYMENT_NOT_DUE');
  });

  it('is refused, and not offered, while reported money is not booked', async () => {
    const { orderId, first } = await order({ attempt: 'awaiting_payment' });
    await report(first, 250);
    expect((await seen(orderId)).restPayableOnline).toBe(false);
    expect(await refusal(await retry(orderId))).toBe('PAYMENT_AMOUNT_LOWERED');
    expect((await attempts(orderId)).map((a) => a.status)).toEqual(['awaiting_payment']);
  });

  it('is refused, and not offered, by a gateway that does not declare it', async () => {
    const { orderId } = await order({ adapter: ignores, attempt: 'awaiting_payment' });
    expect((await seen(orderId)).restPayableOnline).toBe(false);
    expect(await refusal(await retry(orderId))).toBe('PAYMENT_AMOUNT_LOWERED');
    expect((await attempts(orderId)).map((a) => a.status)).toEqual(['awaiting_payment']);
  });

  it('is taken in a final status of the shop’s own, which it leaves as it is', async () => {
    const code = `collected_${randomUUID().slice(0, 8)}`;
    const created = await admin('POST', '/api/v1/admin/orders/statuses', { code, name: { en: 'Collected' }, defaultName: 'Collected', isTerminal: true });
    expect(created.statusCode, created.body).toBe(201);
    const { orderId } = await order();
    await change(orderId, { status: code });
    expect(await seen(orderId)).toMatchObject({ restPayableOnline: true, amountDue: { due: 200 } });
    const { paymentId } = await paid(orderId);
    await report(paymentId, 200);
    expect(await seen(orderId, admin)).toMatchObject({ paymentStatus: 'paid', status: code });
  });

  it('is refused, and not offered, in a status that has no definition', async () => {
    const { orderId } = await order();
    await change(orderId, { status: 'no_such_status' });
    expect((await seen(orderId)).restPayableOnline).toBe(false);
    expect(await refusal(await retry(orderId))).toBe('PAYMENT_ORDER_CLOSED');
  });

  it('is refused, and not offered, for a cancelled order', async () => {
    const { orderId } = await order();
    await change(orderId, { status: 'cancelled' });
    expect((await seen(orderId)).restPayableOnline).toBe(false);
    expect(await refusal(await retry(orderId))).toBe('PAYMENT_ORDER_CLOSED');
    expect(asked).toEqual([]);
  });

  it('is paid by the person who placed the order when another organization pays for it, as before the return', async () => {
    const whole = await order({ returned: 0 });
    await change(whole.orderId, { status: 'on_hold', payerOrganizationId: randomUUID() });
    expect(await paid(whole.orderId)).toMatchObject({ opened: true });
    const rest = await order();
    await change(rest.orderId, { payerOrganizationId: randomUUID() });
    expect((await seen(rest.orderId)).restPayableOnline).toBe(true);
    expect(await paid(rest.orderId)).toMatchObject({ opened: true });
    expect(asked.map((a) => a.amount)).toEqual([300, 200]);
  });

  it('opens the operator\'s attempt for the same amount, and never ends one by itself', async () => {
    const failed = await order();
    const opened = await admin('POST', `/api/v1/admin/orders/${failed.orderId}/payments/retry`);
    expect(opened.statusCode, opened.body).toBe(201);
    expect(await attempts(failed.orderId)).toMatchObject([{ amount: '300.00' }, { amount: '200.00' }]);

    const open = await order({ attempt: 'awaiting_payment' });
    const refused = await admin('POST', `/api/v1/admin/orders/${open.orderId}/payments/retry`);
    expect(await refusal(refused)).toBe('PAYMENT_AMOUNT_LOWERED');
    expect(refused.body).toContain('Close that attempt first');
    expect((await attempts(open.orderId)).map((a) => a.status)).toEqual(['awaiting_payment']);
  });

  it('keeps the lowered amount of the last attempt while returns is off', async () => {
    const { orderId } = await order();
    await paid(orderId);
    await inScope(() => h.em().fork().nativeUpdate(Payment, { orderId }, { status: 'failed' }));
    await withModuleOff('returns', 'deactivated', async () => {
      expect((await seen(orderId)).restPayableOnline).toBeUndefined();
      // Nothing says that goods came back, so a completed order takes no payment, as any other.
      expect(await refusal(await retry(orderId))).toBe('PAYMENT_ORDER_CLOSED');
      await change(orderId, { status: 'on_hold' });
      await paid(orderId);
    });
    expect(asked.map((a) => a.amount)).toEqual([200, 200]);
  });

  it('says nothing of it on an order nothing was returned of', async () => {
    const { orderId } = await order({ returned: 0 });
    await change(orderId, { status: 'on_hold' });
    expect((await seen(orderId)).restPayableOnline).toBeUndefined();
    await paid(orderId);
    expect(asked.map((a) => a.amount)).toEqual([300]);
  });
});
