import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { emptyCustomerBasket } from '../../helpers/customer-basket.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3654 — the order request names the total the buyer was shown. An order that costs more by
 * the time it is placed is refused, and names the total it costs now; one that costs less goes
 * through, and so does a request that names no total.
 */
describe('orders — an order is not placed at a higher total than the buyer was shown', () => {
  let h: BackendServerHandle;
  let channel: { id: string };
  let deliveryCost: string;
  let promotion: string;

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
    h.em().getConnection().execute(query, params) as Promise<T[]>;
  const call = (method: 'GET' | 'POST', url: string, payload?: object, language = 'en') =>
    h.app.inject({
      method,
      url,
      cookies: { b2b_session: 'stub-customer-session' },
      headers: { 'accept-language': language },
      ...(payload ? { payload } : {}),
    });
  const methods = { deliveryMethodId: SEED_DELIVERY_METHOD_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID };
  interface Total {
    amount: string;
    currency: string;
  }
  async function shown(): Promise<Total> {
    const res = await call('POST', '/api/v1/orders/preview-total', { ...methods, billingAddressId: SEED_ADDRESS_BILLING_ID });
    expect(res.statusCode, res.body).toBe(200);
    const { total, currency } = (res.json() as { data: { total: number; currency: string } }).data;
    return { amount: String(total), currency };
  }
  const place = (expectedTotal?: unknown, language?: string) =>
    call(
      'POST',
      '/api/v1/orders',
      {
        ...methods,
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        ...(expectedTotal === undefined ? {} : { expectedTotal }),
      },
      language,
    );
  const orderCount = async () => Number((await sql<{ n: string }>('select count(*) as "n" from "orders"'))[0]!.n);
  const deliveryCosts = (cost: string) => sql('update "delivery_methods" set "cost" = ? where "id" = ?', [cost, SEED_DELIVERY_METHOD_ID]);
  const endPromotion = () => sql(`update "promotions" set "valid_until" = '2020-01-01' where "id" = ?`, [promotion]);

  beforeAll(async () => {
    h = await setupBackendServer();
    channel = await h.salesChannels.resolver.getSystemDefault();
    deliveryCost = (await sql<{ cost: string }>('select "cost" from "delivery_methods" where "id" = ?', [SEED_DELIVERY_METHOD_ID]))[0]!.cost;
  }, 60_000);
  beforeEach(async () => {
    await sql('truncate table "promotions" cascade');
    await deliveryCosts('10.00');
    promotion = randomUUID();
    await sql(
      `insert into "promotions" ("id", "name", "action_type", "action_config", "is_active", "created_at", "updated_at")
       values (?, 'For everybody', 'percentage_off_cart', '{"percent": 10}', true, now(), now())`,
      [promotion],
    );
    await h.salesChannels.membershipService.addToChannel(channel.id, 'promotion', promotion);
    await emptyCustomerBasket(h, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channel.id });
    const added = await call('POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(added.statusCode, added.body).toBeLessThan(300);
  });
  afterAll(async () => {
    await sql('truncate table "promotions" cascade');
    await deliveryCosts(deliveryCost);
    await teardownBackendServer(h);
  });

  it.each([
    ['a promotion ended', () => endPromotion()],
    ['the delivery price rose', () => deliveryCosts('25.00')],
  ])('refuses once, and names the new total, when %s after the page was shown', async (_why, change) => {
    const before = await shown();
    await change();
    const now = await shown();
    expect(Number(now.amount)).toBeGreaterThan(Number(before.amount));
    const orders = await orderCount();

    const refused = await place(before);
    expect(refused.statusCode, refused.body).toBe(409);
    const { error } = refused.json() as { error: { code: string; message: string; details: { total: string } } };
    expect(error).toMatchObject({
      code: ERROR_CODES.ORDER_TOTAL_INCREASED,
      details: { expectedTotal: before.amount, expectedCurrency: 'PLN', currency: 'PLN', cartId: expect.any(String) as string },
    });
    expect(Number(error.details.total)).toBe(Number(now.amount));
    expect(error.message).toBe(
      `The order now costs ${error.details.total} PLN. You were shown ${before.amount} PLN, so it was not placed. You can place it again at the new price.`,
    );
    expect((await place(before, 'pl')).body).toContain('więc nie zostało złożone');
    expect(await orderCount()).toBe(orders);

    const again = await place({ amount: error.details.total, currency: 'PLN' });
    expect(again.statusCode, again.body).toBe(201);
    expect((again.json() as { data: { total: number } }).data.total).toBe(Number(now.amount));
  });

  it('places an order that costs less than the page showed', async () => {
    const before = await shown();
    await deliveryCosts('2.00');
    const placed = await place(before);
    expect(placed.statusCode, placed.body).toBe(201);
    expect((placed.json() as { data: { total: number } }).data.total).toBeLessThan(Number(before.amount));
  });

  it('refuses a total in another currency, however high', async () => {
    const refused = await place({ amount: '1000000', currency: 'EUR' });
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({ error: { code: ERROR_CODES.ORDER_TOTAL_INCREASED, details: { currency: 'PLN' } } });
  });

  it('compares nothing for a request that names no total', async () => {
    await endPromotion();
    expect((await place()).statusCode).toBe(201);
  });

  it.each([[{ amount: '-1', currency: 'PLN' }], [{ amount: 'ten', currency: 'PLN' }], [{ amount: '10.001', currency: 'PLN' }], [{ amount: '10' }]])(
    'refuses a total that is not an amount: %j',
    async (total) => {
      expect((await place(total)).statusCode).toBe(400);
    },
  );
});
