import { randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { paymentRetryResultSchema, type PaymentAdapter, type PaymentAdapterRegistryPort } from '@endora-commerce/contracts';
import type { EventBus } from '@endora-commerce/platform/events';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_ADDRESS_BILLING_ID, SEED_ADDRESS_DELIVERY_ID, SEED_DELIVERY_METHOD_ID } from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { Payment, PaymentMethod } from '../../helpers/package-entities.js';

/**
 * A buyer who left the gateway's page comes back to it with "pay again" while the attempt is open.
 * The address may let whoever holds it pay, so it is stored in one column, answered to the buyer
 * who may pay the order, and gone once the attempt is over.
 */
const BUYER = { cookies: { b2b_session: 'stub-customer-session' } };
const COLLEAGUE = { cookies: { b2b_session: 'stub-customer-session-rfq' } };
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

describe('the gateway page of an open payment attempt', () => {
  let h: BackendServerHandle;
  let adapterKey: string;
  let methodId: string;
  let page: string;
  let started: number;
  const emitted: string[] = [];
  const logged: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    await em.execute(`update "stock_levels" set "on_hand" = 1000 where "product_id" = ?`, [SEED_PRODUCT_101_ID]);
    adapterKey = `gw_${randomUUID().slice(0, 8)}`;
    const adapter: PaymentAdapter = {
      adapterKey,
      type: 'gateway',
      validateUseOnStorefront: async () => true,
      validateUseOnAdmin: async () => true,
      validateUseInApi: async () => true,
      onStorefrontOrderCreated: async () => {
        started += 1;
        return { kind: 'redirect', url: page };
      },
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
    const bus = h.container.resolve<EventBus>('eventBus');
    const emit = bus.emit.bind(bus);
    vi.spyOn(bus, 'emit').mockImplementation(((type: never, payload: never) => {
      emitted.push(JSON.stringify([type, payload]));
      return emit(type, payload);
    }) as typeof bus.emit);
    // Every logger of the app, a request's own included, writes to this one stream.
    const symbols = (o: object | null): symbol[] => (o ? [...Object.getOwnPropertySymbols(o), ...symbols(Object.getPrototypeOf(o) as object | null)] : []);
    const stream = (h.app.log as unknown as Record<symbol, { write(line: string): unknown }>)[
      symbols(h.app.log).find((symbol) => symbol.description === 'pino.stream')!
    ]!;
    const write = stream.write.bind(stream);
    vi.spyOn(stream, 'write').mockImplementation((line) => {
      logged.push(line);
      return write(line);
    });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await teardownBackendServer(h);
  });
  beforeEach(() => {
    page = `https://psp.example/pay/${randomUUID()}`;
    started = 0;
  });

  async function place(): Promise<string> {
    const add = await h.app.inject({
      method: 'POST', url: '/api/v1/cart/items', payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 }, ...BUYER,
    });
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
    expect(placed.body).toContain(page);
    return (placed.json() as { data: { id: string } }).data.id;
  }

  const payAgain = (orderId: string, who = BUYER) =>
    h.app.inject({ method: 'POST', url: `/api/v1/orders/${orderId}/payments/retry`, ...who });
  const answer = (res: Awaited<ReturnType<typeof payAgain>>) =>
    paymentRetryResultSchema.parse((res.json() as { data: unknown }).data);
  const attempts = (orderId: string) => h.em().fork().find(Payment, { orderId }, { orderBy: { attemptNo: 'asc' } });
  const report = async (paymentId: string, body: object) => {
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/payments/receive', payload: { paymentId, adapter: adapterKey, ...body }, ...ADMIN });
    expect(res.statusCode, res.body).toBe(200);
  };

  it('is answered again after the placement, and after a new attempt, without starting another', async () => {
    const orderId = await place();
    expect(answer(await payAgain(orderId))).toMatchObject({ opened: false, attemptNo: 1, nextAction: { kind: 'redirect', url: page } });
    expect(started).toBe(1);

    await report((await attempts(orderId))[0]!.id, { outcome: 'failure', failureReason: 'declined' });
    page = `https://psp.example/pay/${randomUUID()}`;
    expect(answer(await payAgain(orderId))).toMatchObject({ opened: true, attemptNo: 2, nextAction: { kind: 'redirect', url: page } });
    expect(answer(await payAgain(orderId))).toMatchObject({ opened: false, attemptNo: 2, nextAction: { kind: 'redirect', url: page } });
    expect(started).toBe(2);
    expect((await attempts(orderId)).map((a) => a.gatewayUrl ?? null)).toEqual([null, page]);
  });

  it('is forgotten once the attempt is paid', async () => {
    const orderId = await place();
    await report((await attempts(orderId))[0]!.id, { outcome: 'success' });
    expect((await attempts(orderId)).map((a) => [a.status, a.gatewayUrl ?? null])).toEqual([['paid', null]]);
  });

  it('is forgotten once the order is over', async () => {
    const orderId = await place();
    const cancelled = await h.app.inject({ method: 'POST', url: `/api/v1/orders/${orderId}/cancel`, ...BUYER });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    await vi.waitFor(async () => expect((await attempts(orderId))[0]!.gatewayUrl ?? null).toBeNull());
    const res = await payAgain(orderId);
    expect(res.statusCode).toBe(409);
    expect(res.body).not.toContain(page);
  });

  it('is none for an attempt whose address was never kept', async () => {
    const orderId = await place();
    await h.em().execute(`update "payments" set "gateway_url" = null where "order_id" = ?`, [orderId]);
    expect(answer(await payAgain(orderId))).toMatchObject({ opened: false, nextAction: { kind: 'none' } });
  });

  it('reaches nobody but the buyer: not a colleague, an admin answer, an event, the log or another table', async () => {
    emitted.length = 0;
    logged.length = 0;
    const orderId = await place();
    const refused = await payAgain(orderId, COLLEAGUE);
    expect(refused.statusCode).toBe(403);
    expect(refused.body).not.toContain(page);

    for (const url of [`/api/v1/admin/orders/${orderId}/payments`, `/api/v1/admin/orders/${orderId}`]) {
      const res = await h.app.inject({ method: 'GET', url, ...ADMIN });
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).not.toContain(page);
    }
    // The operator's own retry answers the open attempt, without its address.
    const byOperator = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/payments/retry`, ...ADMIN });
    expect(byOperator.statusCode).toBe(201);
    expect(byOperator.body).not.toContain(page);
    expect(JSON.stringify(await attempts(orderId))).not.toContain(page);

    expect(emitted.length).toBeGreaterThan(0);
    expect(emitted.join()).not.toContain(page);
    expect(logged.join()).toContain(`/api/v1/orders/${orderId}/payments/retry`);
    expect(logged.join()).not.toContain(page);

    const em = h.em();
    const tables = await em.execute<{ name: string }[]>(
      `select "table_name" as "name" from "information_schema"."tables" where "table_schema" = 'public' and "table_type" = 'BASE TABLE'`,
    );
    const holding: string[] = [];
    for (const { name } of tables) {
      const [found] = await em.execute<{ n: string }[]>(`select count(*) as "n" from "${name}" t where t::text like ?`, [`%${page}%`]);
      if (Number(found!.n) > 0) holding.push(name);
    }
    expect(holding).toEqual(['payments']);
  });
});
