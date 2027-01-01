import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { setupPricingFixture, type PricingFixture } from '../../helpers/pricing-fixture.js';
import { setChannelStorefrontUrl } from '../../helpers/seed-product-feeds.js';
import { FeedTemplate } from '../../helpers/package-entities.js';

/**
 * Issue #3571 — a feed with one item per variant published the availability of the product on every
 * one of them, so a sold-out variant was listed as in stock while another one was available.
 *
 * P5 *Screws 0500* has the variants P5r and P5b, and is sold on CH1, which one warehouse serves.
 */
describe('product feeds — the availability of a variant [integration]', () => {
  let h: BackendServerHandle;
  let f: PricingFixture;
  let googleTemplateId: string;
  let sku: { red: string; blue: string };
  let served: string;
  let elsewhere: string;
  const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    f = await setupPricingFixture(h);
    await setChannelStorefrontUrl(h, f.channels.CH1.code);
    await sql(`insert into "sales_channel_products" ("sales_channel_id", "product_id") values (?, ?) on conflict do nothing`, [
      f.channels.CH1.id,
      f.products.P5.id,
    ]);
    const rows = await sql<{ id: string; sku: string }>(`select "id", "sku" from "product_variants" where "parent_product_id" = ?`, [
      f.products.P5.id,
    ]);
    const skuOf = (id: string) => rows.find((row) => row.id === id)!.sku;
    sku = { red: skuOf(f.variants.P5r), blue: skuOf(f.variants.P5b) };
    googleTemplateId = (await h.em().findOneOrFail(FeedTemplate, { systemCode: 'google_merchant_v1' })).id;
    served = await warehouse();
    elsewhere = await warehouse();
    await sql(`delete from "warehouse_channel_assignments" where "sales_channel_id" = ?`, [f.channels.CH1.id]);
    await sql(
      `insert into "warehouse_channel_assignments" ("id", "warehouse_id", "sales_channel_id", "is_default", "sort_order", "created_at")
       values (?, ?, ?, true, 0, now())`,
      [randomUUID(), served, f.channels.CH1.id],
    );
  }, 5 * 60_000);

  afterEach(async () => {
    await sql(`delete from "product_feeds" where "name" = 'Variant availability'`);
    await sql(`delete from "stock_levels" where "product_id" = ?`, [f.products.P5.id]);
    await sql(`delete from "inventory_per_variant_products" where "product_id" = ?`, [f.products.P5.id]);
    await sql(`update "products" set "manage_stock" = true where "id" = ?`, [f.products.P5.id]);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function warehouse(): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "warehouses" ("id", "name", "code", "active", "created_at", "updated_at") values (?, ?, ?, true, now(), now())`,
      [id, `Variant availability ${id.slice(0, 8)}`, `va-${id.slice(0, 8)}`],
    );
    return id;
  }

  async function stock(warehouseId: string, variantId: string | null, onHand: number): Promise<void> {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/inventory/levels',
      ...ADMIN,
      payload: { productId: f.products.P5.id, warehouseId, onHand, ...(variantId ? { variantId } : {}) },
    });
    expect(res.statusCode, res.body).toBeLessThan(300);
  }

  /** The availability of both variants' items in a file generated now. */
  async function published(templateId = googleTemplateId): Promise<{ red: string | undefined; blue: string | undefined }> {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/product-feeds',
      ...ADMIN,
      payload: {
        name: 'Variant availability',
        slug: `variant-availability-${randomUUID().slice(0, 8)}`,
        feedTemplateId: templateId,
        salesChannelId: f.channels.CH1.id,
        languageCode: 'pl-PL',
        currencyCode: 'PLN',
        pricePresentation: 'net',
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const feedId = (created.json() as { data: { feed: { id: string } } }).data.feed.id;
    const run = await h.productFeeds.generation.generateNow(feedId, { trigger: 'manual' });
    expect(run.artefactId, `${run.status} ${run.failureCode} ${run.failureDetail}`).not.toBeNull();
    const file = await h.app.inject({ method: 'GET', url: `/api/v1/admin/product-feeds/${feedId}/artefact`, ...ADMIN });
    expect(file.statusCode).toBe(200);
    const items = new Map(
      [...file.body.matchAll(/<item>(.*?)<\/item>/gs)].map(([, item]) => [
        /<g:id>(.*?)<\/g:id>/.exec(item!)![1]!,
        [
          /<g:availability>(.*?)<\/g:availability>/.exec(item!)![1]!,
          ...[...item!.matchAll(/<g:availability_date>(.*?)<\/g:availability_date>/g)].map(([, date]) => date),
        ].join(' '),
      ]),
    );
    return { red: items.get(sku.red), blue: items.get(sku.blue) };
  }

  it('is the product’s while the variants share its stock', async () => {
    await stock(served, null, 4);
    expect(await published()).toEqual({ red: 'in_stock', blue: 'in_stock' });
    await stock(served, null, 0);
    expect(await published()).toEqual({ red: 'out_of_stock', blue: 'out_of_stock' });
  });

  it('is the variant’s own once each has its own stock; one without a quantity is out of stock', async () => {
    await stock(served, null, 4);
    await stock(served, f.variants.P5r, 2);
    expect(await published()).toEqual({ red: 'in_stock', blue: 'out_of_stock' });
    await stock(served, f.variants.P5r, 0);
    await stock(served, f.variants.P5b, 1);
    expect(await published()).toEqual({ red: 'out_of_stock', blue: 'in_stock' });
  });

  it('counts the warehouses of the feed’s channel only', async () => {
    await stock(served, f.variants.P5r, 2);
    await stock(elsewhere, f.variants.P5b, 9);
    expect(await published()).toEqual({ red: 'in_stock', blue: 'out_of_stock' });
  });

  it('is in stock whatever is counted when the product’s stock is not tracked', async () => {
    await stock(served, f.variants.P5r, 0);
    await sql(`update "products" set "manage_stock" = false where "id" = ?`, [f.products.P5.id]);
    expect(await published()).toEqual({ red: 'in_stock', blue: 'in_stock' });
  });

  it('is `backorder` with a shipping date when nothing is left and the variant can be ordered below zero (#3884)', async () => {
    const ALLOW_NEGATIVE = 'inventory.allow_negative_stock';
    const allowNegative = async (allowed: boolean) => {
      await h.settings.adminService.setValueForAllChannels(ALLOW_NEGATIVE, allowed, null, { actorAdminUserId: null });
      await h.settings.cache.invalidate(ALLOW_NEGATIVE);
    };
    const ships = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
    const copy = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/feed-templates/${googleTemplateId}/duplicate`,
      ...ADMIN,
      payload: { name: `Shipping date ${randomUUID().slice(0, 8)}` },
    });
    expect(copy.statusCode, copy.body).toBe(201);
    const { id } = (copy.json() as { data: { id: string } }).data;
    await sql(
      `insert into "product_feed_template_fields" ("id", "feed_template_id", "sort_order", "output_name", "source_kind", "constant_value", "created_at", "updated_at")
       values (?, ?, 900, 'g:availability_date', 'constant', ?, now(), now())`,
      [randomUUID(), id, ships],
    );
    await stock(served, f.variants.P5r, 2);
    await stock(served, f.variants.P5b, 0);
    try {
      await allowNegative(true);
      expect(await published(id)).toEqual({ red: 'in_stock', blue: 'out_of_stock' });
      await sql(`update "products" set "backorder_enabled" = true where "id" = ?`, [f.products.P5.id]);
      expect(await published(id)).toEqual({ red: 'in_stock', blue: `backorder ${ships}` });
      // The shipped template gives no date.
      expect(await published()).toEqual({ red: 'in_stock', blue: 'out_of_stock' });
      await allowNegative(false);
      expect(await published(id)).toEqual({ red: 'in_stock', blue: 'out_of_stock' });
    } finally {
      await allowNegative(false);
      await sql(`update "products" set "backorder_enabled" = false where "id" = ?`, [f.products.P5.id]);
      await sql(`delete from "product_feeds" where "feed_template_id" = ?`, [id]);
      await sql(`delete from "product_feed_templates" where "id" = ?`, [id]);
    }
  });
});
