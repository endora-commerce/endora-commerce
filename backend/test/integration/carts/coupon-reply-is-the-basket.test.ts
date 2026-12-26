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
 * Issue #3293 — applying or clearing a coupon answers the basket as its next
 * read shows it. The reply used to carry the code with a discount of 0, whatever
 * the basket was made from.
 */

const SESSION = { b2b_session: 'stub-empty-draft-customer-session' };

interface Basket {
  discount: { code: string | null; amount: number } | null;
  appliedPromotions: Array<{ promotionId: string; amount: number }>;
  subtotal: { amount: number };
  grandTotal: { amount: number };
  vat: { grandTotalGross: number } | null;
}

describe('#3293 — the coupon reply is the basket', () => {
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

  const promotion = async (code: string | null, percent: number) => {
    const created = await promotionServiceFor(h).upsert({
      ...(code ? { code } : {}),
      name: `${percent} off ${stamp}`,
      priority: 1_000_000,
      stopFurther: true,
      action: { type: 'percentage_off_cart', percent },
      rule: { kind: 'all' },
    });
    promotionIds.push(created.id);
    return created.id;
  };

  const call = async (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object): Promise<Basket> => {
    const res = await h.app.inject({ method, url, cookies: SESSION, ...(payload ? { payload } : {}) });
    expect(res.statusCode, res.body).toBe(200);
    const { discount, appliedPromotions, subtotal, grandTotal, vat } = (res.json() as { data: Basket }).data;
    return { discount, appliedPromotions, subtotal, grandTotal, vat };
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
});
