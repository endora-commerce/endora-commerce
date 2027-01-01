import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Feature 045 / US1 — the cart read path surfaces the real discount amount
 * and the per-promotion breakdown for an automatic action-based promotion.
 */
describe('cart promotion display', () => {
  let h: BackendServerHandle;
  const adminCookie = { b2b_session: 'stub-admin-session' };

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    await h.em().getConnection().execute('truncate table promotions cascade');
  });

  it('shows discount amount + appliedPromotions for an automatic 10% promotion', async () => {
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/promotions',
      cookies: adminCookie,
      payload: {
        name: 'auto 10% off',
        action: { type: 'percentage_off_cart', percent: 10 },
        rule: { kind: 'condition', field: { kind: 'builtin', key: 'cartTotal' }, op: 'gte', values: [1] },
      },
    });
    expect(create.statusCode).toBe(201);

    const anonToken = `anon-promo-${Date.now()}`;
    const add = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: '00000000-0000-4000-8000-000000000101', quantity: 2 },
      cookies: { b2b_cart_anon: anonToken },
    });
    expect(add.statusCode).toBe(200);

    const get = await h.app.inject({
      method: 'GET',
      url: '/api/v1/cart',
      cookies: { b2b_cart_anon: anonToken },
    });
    expect(get.statusCode).toBe(200);
    const body = get.json() as {
      data: {
        subtotal: { amount: number };
        discount: { amount: number } | null;
        appliedPromotions: Array<{ promotionId: string; amount: number }>;
        grandTotal: { amount: number };
      };
    };
    const subtotal = body.data.subtotal.amount;
    expect(subtotal).toBeGreaterThan(0);
    const expected = Math.round(subtotal * 0.1 * 100) / 100;
    expect(body.data.discount?.amount).toBe(expected);
    expect(body.data.appliedPromotions).toHaveLength(1);
    expect(body.data.appliedPromotions[0]!.amount).toBe(expected);
    expect(body.data.grandTotal.amount).toBe(Math.round((subtotal - expected) * 100) / 100);
  });

  it('says which promotion applied by the code, and names none to the buyer (#4015)', async () => {
    const auto = await create({ name: 'Winter sale', action: { type: 'percentage_off_cart', percent: 10 } });
    const legacy = await create({ name: 'Ten off', code: 'SAVE10', kind: 'amount_off', value: 1, currency: 'PLN' });
    const cookies = { b2b_cart_anon: `anon-promo-code-${Date.now()}` };
    const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
      h.app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
    expect((await call('POST', '/api/v1/cart/items', { productId: '00000000-0000-4000-8000-000000000101', quantity: 2 })).statusCode).toBe(200);
    const applied = async () =>
      (
        (await call('GET', '/api/v1/cart')).json() as {
          data: { appliedPromotions: Array<{ promotionId: string; code: string | null }> };
        }
      ).data.appliedPromotions
        .map(({ promotionId, code }) => ({ promotionId, code }))
        .sort((a, b) => (b.code ?? '').localeCompare(a.code ?? ''));
    const winter = { promotionId: auto, code: null };
    expect(await applied()).toEqual([winter]);

    expect((await call('POST', '/api/v1/cart/coupon', { code: 'SAVE10' })).statusCode).toBe(200);
    expect(await applied()).toEqual([{ promotionId: legacy, code: 'SAVE10' }, winter]);

    const couponed = await create({ name: 'Coupon table', action: { type: 'percentage_off_cart', percent: 5 } });
    const coupon = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/promotions/${couponed}/coupons`,
      cookies: adminCookie,
      payload: { code: 'FIVE' },
    });
    expect(coupon.statusCode, coupon.body).toBe(201);
    expect((await call('POST', '/api/v1/cart/coupon', { code: 'FIVE' })).statusCode).toBe(200);
    expect(await applied()).toEqual([{ promotionId: couponed, code: 'FIVE' }, winter]);
    expect((await call('GET', '/api/v1/cart')).body).not.toMatch(/Winter sale|Coupon table/);
  });

  async function create(payload: Record<string, unknown>): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/admin/promotions', cookies: adminCookie, payload });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }
});
