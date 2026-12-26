import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Promotion } from '../../helpers/package-entities.js';
import { emptyCustomerBasket } from '../../helpers/customer-basket.js';
import { cartWritePortOf } from '../../helpers/orders-neighbour-ports.js';
import { promotionServiceFor } from '../../helpers/promotion-service.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { TEST_CUSTOMER_EMPTY_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { createTieredProduct } from '../../helpers/tiered-product-fixture.js';

/**
 * Issue #3293 — a write to the basket's coupon, and a changed or removed line, answer the basket as its
 * next read shows it. The reply used to carry the code with a discount of 0,
 * whatever the basket was made from.
 */

const SESSION = { b2b_session: 'stub-empty-draft-customer-session' };

interface Basket {
  discount: { code: string | null; amount: number } | null;
  appliedPromotions: Array<{ promotionId: string; amount: number }>;
  subtotal: { amount: number };
  grandTotal: { amount: number };
  vat: { grandTotalGross: number } | null;
  items: Array<{ id: string }>;
  couponDroppedThisRead: { code: string } | null;
}

describe('#3293 — the reply of a basket write is the basket', () => {
  let h: BackendServerHandle;
  let productId: string;
  let customer: { customerAccountId: string; organizationId: string; salesChannelId: string };
  const promotionIds: string[] = [];
  const stamp = randomUUID().slice(0, 6).toUpperCase();

  beforeAll(async () => {
    h = await setupBackendServer();
    productId = await createTieredProduct(h, `coupon-reply-${stamp}`);
    customer = {
      customerAccountId: TEST_CUSTOMER_EMPTY_ID,
      organizationId: TEST_ORGANIZATION_ID,
      salesChannelId: await systemDefaultSalesChannelId(h.em()),
    };
  });

  beforeEach(async () => {
    await h.em().nativeDelete(Promotion, { id: { $in: promotionIds.splice(0) } });
  });

  afterAll(async () => {
    await h.em().nativeDelete(Promotion, { id: { $in: promotionIds } });
    await emptyCustomerBasket(h, customer);
    await teardownBackendServer(h);
  });

  /** 10 pieces at 5.00; `quoted` makes the basket one from an accepted quote. */
  const fillBasket = (quoted: boolean) =>
    cartWritePortOf(h).replaceItemsForCustomer(
      customer,
      [{ productId, quantity: 10, unitPrice: '5.00', currency: 'PLN' }],
      quoted ? { sourceQuoteRequestId: randomUUID() } : undefined,
    );

  const promotion = async (code: string | null, percent: number, minCartSubtotal?: number) => {
    const created = await promotionServiceFor(h).upsert({
      ...(code ? { code } : {}),
      name: `${percent} off ${stamp}`,
      priority: 1_000_000,
      stopFurther: true,
      ...(minCartSubtotal === undefined ? {} : { minCartSubtotal }),
      action: { type: 'percentage_off_cart', percent },
      rule: { kind: 'all' },
    });
    promotionIds.push(created.id);
    return created.id;
  };

  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object): Promise<Basket> => {
    const res = await h.app.inject({ method, url, cookies: SESSION, ...(payload ? { payload } : {}) });
    expect(res.statusCode, res.body).toBe(200);
    const { discount, appliedPromotions, subtotal, grandTotal, vat, items, couponDroppedThisRead } = (res.json() as { data: Basket }).data;
    return { discount, appliedPromotions, subtotal, grandTotal, vat, items, couponDroppedThisRead };
  };

  it.each([
    ['a basket made from a quote', true],
    ['an ordinary basket', false],
  ])('answers the discount of %s', async (_name, quoted) => {
    await fillBasket(quoted);
    const code = `REPLY-${quoted ? 'Q' : 'B'}-${stamp}`;
    await promotion(code, 7);

    const reply = await call('POST', '/api/v1/cart/coupon', { code });
    expect(reply.discount?.code).toBe(code);
    expect(reply.discount?.amount).toBeGreaterThan(0);
    expect(reply).toEqual(await call('GET', '/api/v1/cart'));
  });

  it('clearing the code leaves the discount of an automatic promotion in the reply', async () => {
    await fillBasket(false);
    const automatic = await promotion(null, 5);

    for (const clear of [
      () => call('DELETE', '/api/v1/cart/coupon'),
      () => call('POST', '/api/v1/cart/coupon', { code: null }),
    ]) {
      const reply = await clear();
      expect(reply.discount).toMatchObject({ code: null });
      expect(reply.appliedPromotions.map((p) => p.promotionId)).toEqual([automatic]);
      expect(reply).toEqual(await call('GET', '/api/v1/cart'));
    }
  });

  it('changing and removing a line answer the discount', async () => {
    await fillBasket(false);
    const code = `REPLY-L-${stamp}`;
    await promotion(code, 7);
    await call('POST', '/api/v1/cart/coupon', { code });
    const other = await createTieredProduct(h, `coupon-reply-other-${randomUUID().slice(0, 6)}`);

    await call('POST', '/api/v1/cart/items', { productId: other, quantity: 10 });
    const added = await call('GET', '/api/v1/cart');
    expect(added.items).toHaveLength(2);

    const line = `/api/v1/cart/items/${added.items[1]!.id}`;
    const changed = await call('PATCH', line, { quantity: 20 });
    expect(changed.discount!.amount).toBeGreaterThan(added.discount!.amount);
    expect(changed).toEqual(await call('GET', '/api/v1/cart'));

    const removed = await call('DELETE', line);
    expect(removed.items).toHaveLength(1);
    expect(removed.discount?.amount).toBeGreaterThan(0);
    expect(removed).toEqual(await call('GET', '/api/v1/cart'));
  });

  it('leaves the notice of a dropped coupon to the next read', async () => {
    await fillBasket(false);
    const code = `REPLY-D-${stamp}`;
    await promotion(code, 7, 40);
    const [line] = (await call('POST', '/api/v1/cart/coupon', { code })).items;

    const changed = await call('PATCH', `/api/v1/cart/items/${line!.id}`, { quantity: 1 });
    expect([changed.couponDroppedThisRead, changed.discount?.amount ?? 0]).toEqual([null, 0]);
    expect((await call('GET', '/api/v1/cart')).couponDroppedThisRead?.code).toBe(code);
  });
});
