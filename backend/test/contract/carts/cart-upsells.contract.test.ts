import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { upsellsResponseSchema } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Product, ProductLink, Tax } from '../../helpers/package-entities.js';
import {
  SEED_PRODUCT_101_ID,
  SEED_PRODUCT_102_ID,
  SEED_PRODUCT_103_ID,
} from '../../helpers/seed-catalog.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';

/**
 * T028 (feature 027 US1) — GET /api/v1/cart/upsells full coverage.
 *
 * Seeds `product_links` rows (kind = 'up_sell') and exercises:
 *   - empty cart → empty data
 *   - one source line → one target
 *   - two source lines pointing at the same target → matchCount=2
 *   - target already in the cart → excluded
 *   - limit=1 returns at most one
 */

describe('GET /api/v1/cart/upsells', () => {
  let h: BackendServerHandle;
  let createdLinkIds: string[] = [];

  // A rate no seed uses, so the answer can only come from this rule.
  const UPSELL_RATE = 0.07;
  const taxCode = `upsell-3164-${Date.now()}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const target = await em.findOneOrFail(Product, { id: SEED_PRODUCT_103_ID });
    em.create(Tax, { code: taxCode, name: taxCode, rate: '0.0700', productType: target.type, priority: 1000 });
    await em.flush();
  });

  afterAll(async () => {
    await h.em().nativeDelete(Tax, { code: taxCode });
    await teardownBackendServer(h);
  });

  beforeEach(() => {
    createdLinkIds = [];
  });

  afterEach(async () => {
    if (createdLinkIds.length > 0) {
      const em = h.em();
      await em.nativeDelete(ProductLink, { id: { $in: createdLinkIds } });
    }
  });

  async function seedUpsell(sourceId: string, targetId: string, kind: 'up_sell' | 'accessory' = 'up_sell'): Promise<void> {
    const em = h.em();
    const link = em.create(ProductLink, {
      sourceProductId: sourceId,
      targetProductId: targetId,
      kind,
    });
    await em.persist(link).flush();
    createdLinkIds.push(link.id);
  }

  it('returns an empty data array on an empty cart', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/cart/upsells' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: [] });
  });

  it('returns the up-sell target for a cart with one source line', async () => {
    await seedUpsell(SEED_PRODUCT_101_ID, SEED_PRODUCT_103_ID);

    const anonToken = `anon-upsell-${Date.now()}`;
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
      cookies: { b2b_cart_anon: anonToken },
    });

    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/cart/upsells',
      cookies: { b2b_cart_anon: anonToken },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: Array<{ productId: string; matchCount: number; vatRate?: number | null; unitPrice: { amount: number; currency: string } | null }> };
    expect(body.data.find((d) => d.productId === SEED_PRODUCT_103_ID)).toBeDefined();
    expect(body.data.find((d) => d.productId === SEED_PRODUCT_103_ID)?.matchCount).toBe(1);
    // Issue #3164 — the rate the basket is charged for this product's type.
    expect(body.data.find((d) => d.productId === SEED_PRODUCT_103_ID)?.vatRate).toBe(UPSELL_RATE);
    // Issue #3195 — the price the catalogue shows for it, which is what the basket would charge.
    const page = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/products/${SEED_PRODUCT_103_ID}` });
    const price = (page.json() as { data: { price: { amount: number; currency: string } | null } }).data.price;
    expect(price).not.toBeNull();
    expect(body.data.find((d) => d.productId === SEED_PRODUCT_103_ID)?.unitPrice).toEqual(price);
    // The reply is the published shape and nothing beside it (issue #599 §3).
    expect(disagreements(deepStrict(upsellsResponseSchema), body)).toEqual([]);
  });

  it('aggregates matchCount when two source lines point at the same target', async () => {
    await seedUpsell(SEED_PRODUCT_101_ID, SEED_PRODUCT_103_ID);
    await seedUpsell(SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID);

    const anonToken = `anon-upsell-agg-${Date.now()}`;
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
      cookies: { b2b_cart_anon: anonToken },
    });
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: SEED_PRODUCT_102_ID, quantity: 1 },
      cookies: { b2b_cart_anon: anonToken },
    });

    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/cart/upsells',
      cookies: { b2b_cart_anon: anonToken },
    });
    const body = res.json() as { data: Array<{ productId: string; matchCount: number }> };
    const hit = body.data.find((d) => d.productId === SEED_PRODUCT_103_ID);
    expect(hit).toBeDefined();
    expect(hit?.matchCount).toBe(2);
  });

  it('excludes a target product that is already in the cart', async () => {
    await seedUpsell(SEED_PRODUCT_101_ID, SEED_PRODUCT_103_ID);

    const anonToken = `anon-upsell-exclude-${Date.now()}`;
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
      cookies: { b2b_cart_anon: anonToken },
    });
    // Add the up-sell target to the cart too.
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: SEED_PRODUCT_103_ID, quantity: 1 },
      cookies: { b2b_cart_anon: anonToken },
    });

    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/cart/upsells',
      cookies: { b2b_cart_anon: anonToken },
    });
    const body = res.json() as { data: Array<{ productId: string }> };
    expect(body.data.find((d) => d.productId === SEED_PRODUCT_103_ID)).toBeUndefined();
  });

  // `specs/208-quote-line-editing/` (FR-035, review fix round 1 finding 6) — an `accessory` link is admin-only:
  // a product linked to a cart line only as an accessory is never offered as an up-sell.
  it('never returns a product linked to a cart line only as an accessory', async () => {
    await seedUpsell(SEED_PRODUCT_101_ID, SEED_PRODUCT_103_ID, 'accessory');
    await seedUpsell(SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID);

    const anonToken = `anon-upsell-accessory-${Date.now()}`;
    const added = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
      cookies: { b2b_cart_anon: anonToken },
    });
    expect(added.statusCode, added.body).toBeLessThan(300);

    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/cart/upsells',
      cookies: { b2b_cart_anon: anonToken },
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { data: Array<{ productId: string }> };
    // The positive control: the same source's up_sell link is offered, so the accessory's absence is the kind.
    expect(body.data.map((d) => d.productId)).toContain(SEED_PRODUCT_102_ID);
    expect(body.data.map((d) => d.productId)).not.toContain(SEED_PRODUCT_103_ID);
  });

  it('respects the limit query parameter', async () => {
    await seedUpsell(SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID);
    await seedUpsell(SEED_PRODUCT_101_ID, SEED_PRODUCT_103_ID);

    const anonToken = `anon-upsell-limit-${Date.now()}`;
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
      cookies: { b2b_cart_anon: anonToken },
    });

    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/cart/upsells?limit=1',
      cookies: { b2b_cart_anon: anonToken },
    });
    const body = res.json() as { data: unknown[] };
    expect(body.data).toHaveLength(1);
  });
});
