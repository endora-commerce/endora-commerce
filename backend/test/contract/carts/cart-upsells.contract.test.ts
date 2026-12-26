import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRICING_SETTING_CODES, upsellsResponseSchema, type DisplayMode } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SalesChannel, Setting, SettingValue } from '@endora-commerce/platform/kernel';
import { PriceDisplayModeOverride, Product, ProductLink, Tax } from '../../helpers/package-entities.js';
import {
  SEED_PRODUCT_101_ID,
  SEED_PRODUCT_102_ID,
  SEED_PRODUCT_103_ID,
} from '../../helpers/seed-catalog.js';
import { emptyCustomerBasket } from '../../helpers/customer-basket.js';
import { seedPriceBookSql } from '../../helpers/price-book-sql.js';
import { CUSTOMER_COOKIES, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ADMIN, makeAddress, makeOrganization } from '../../integration/related_payers/fixtures.js';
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

  /** Issue #3195 — whose price it is and who may see it, through the route and the price engine. */
  describe('the price of an up-sell', () => {
    const BUYER = { b2b_session: 'stub-customer-session' };
    let channelId: string;

    beforeAll(async () => {
      channelId = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
    });

    async function reset(): Promise<void> {
      vi.restoreAllMocks();
      await h.em().nativeDelete(PriceDisplayModeOverride, { targetId: SEED_PRODUCT_103_ID });
      await setGuestMode(null);
      await emptyCustomerBasket(h, { ...CUSTOMER_COOKIES[BUYER.b2b_session]!, salesChannelId: channelId });
    }
    beforeEach(async () => {
      await reset();
      await seedUpsell(SEED_PRODUCT_101_ID, SEED_PRODUCT_103_ID);
    });
    afterEach(reset);

    async function setGuestMode(mode: DisplayMode | null): Promise<void> {
      const em = h.em().fork();
      const setting = await em.findOneOrFail(Setting, { code: PRICING_SETTING_CODES.UNAUTHENTICATED_DISPLAY_MODE });
      await em.nativeDelete(SettingValue, { setting: setting.id, salesChannel: channelId });
      if (mode !== null) em.create(SettingValue, { setting, salesChannel: em.getReference(SalesChannel, channelId), value: mode });
      await em.flush();
    }

    /** A basket holding product 101, whose up-sell is product 103. */
    async function basketWithUpsell(cookies: Record<string, string>): Promise<void> {
      const added = await h.app.inject({
        method: 'POST',
        url: '/api/v1/cart/items',
        payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        cookies,
      });
      expect(added.statusCode, added.body).toBe(200);
    }

    async function upsellPrice(cookies: Record<string, string>): Promise<{ amount: number; currency: string } | null> {
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/cart/upsells', cookies });
      expect(res.statusCode, res.body).toBe(200);
      const body = res.json() as { data: Array<{ productId: string; unitPrice: { amount: number; currency: string } | null }> };
      expect(disagreements(deepStrict(upsellsResponseSchema), body)).toEqual([]);
      const hit = body.data.find((d) => d.productId === SEED_PRODUCT_103_ID);
      expect(hit, 'the up-sell is offered').toBeDefined();
      return hit!.unitPrice;
    }

    it('is withheld from a guest where prices are hidden until sign-in, and shown to a buyer', async () => {
      const guest = { b2b_cart_anon: `anon-upsell-hidden-${Date.now()}` };
      await basketWithUpsell(guest);
      expect(await upsellPrice(guest)).not.toBeNull();
      await setGuestMode('none');
      expect(await upsellPrice(guest)).toBeNull();

      await basketWithUpsell(BUYER);
      expect(await upsellPrice(BUYER)).not.toBeNull();
    });

    it('is withheld from everyone for a product sold on request only', async () => {
      const guest = { b2b_cart_anon: `anon-upsell-request-${Date.now()}` };
      await basketWithUpsell(guest);
      await basketWithUpsell(BUYER);
      expect(await upsellPrice(BUYER)).not.toBeNull();
      const em = h.em().fork();
      em.create(PriceDisplayModeOverride, { scope: 'product', targetId: SEED_PRODUCT_103_ID, mode: 'none' });
      await em.flush();
      expect(await upsellPrice(guest)).toBeNull();
      expect(await upsellPrice(BUYER)).toBeNull();
    });

    it('is the payer\'s price in a basket bought on the payer\'s terms', async () => {
      const em = h.em();
      const enabled = await h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/settings/related_payers.enabled/value',
        cookies: ADMIN,
        payload: { scope: 'all', value: true },
      });
      expect(enabled.statusCode, enabled.body).toBe(200);
      const payer = await makeOrganization(em, 'Up-sell payer');
      await makeAddress(em, payer, 'billing');
      await seedPriceBookSql(em, {
        name: 'Up-sells — payer',
        audience: { organizations: [payer] },
        channelIds: [channelId],
        rows: [{ productId: SEED_PRODUCT_103_ID, fixed: '7.77' }],
      });
      const link = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/related-payers`,
        cookies: ADMIN,
        payload: { payerOrganizationId: payer, commercialTerms: 'payer' },
      });
      expect(link.statusCode, link.body).toBe(201);
      const linkId = (link.json() as { data: { id: string } }).data.id;
      const buyFor = (payerOrganizationId: string | null) =>
        h.app.inject({ method: 'PUT', url: '/api/v1/cart/buying-for', cookies: BUYER, payload: { payerOrganizationId } });
      try {
        await basketWithUpsell(BUYER);
        expect((await upsellPrice(BUYER))?.amount).not.toBe(7.77);
        const set = await buyFor(payer);
        expect(set.statusCode, set.body).toBe(200);
        expect((await upsellPrice(BUYER))?.amount).toBe(7.77);
      } finally {
        await buyFor(null);
        await h.app.inject({ method: 'POST', url: `/api/v1/admin/related-payers/links/${linkId}/revoke`, cookies: ADMIN, payload: {} });
      }
    });

    it('is null when the price engine fails, and the strip stays', async () => {
      const guest = { b2b_cart_anon: `anon-upsell-engine-${Date.now()}` };
      await basketWithUpsell(guest);
      const engine = vi.spyOn(h.pricingService, 'resolveListingPrices').mockRejectedValue(new Error('no connection'));
      expect(await upsellPrice(guest)).toBeNull();
      expect(engine).toHaveBeenCalled();
    });
  });
});
