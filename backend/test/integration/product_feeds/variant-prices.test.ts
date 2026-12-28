import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { setupPricingFixture, type PricingFixture } from '../../helpers/pricing-fixture.js';
import { setChannelStorefrontUrl } from '../../helpers/seed-product-feeds.js';
import { FeedTemplate } from '../../helpers/package-entities.js';

/**
 * Issue #3571 — a feed with one item per variant published the price of the product on every one of
 * them. A merchant platform compares an item with the page it leads to, so an item's price is the one
 * the product page shows for that variant: on the feed's channel and in its currency, whether the feed
 * is priced as anyone on the channel or pinned to one price book.
 *
 * P5 *Screws 0500* costs 80; its variant P5r is 10 % dearer and P5b has no price of its own.
 */
describe('product feeds — the price of a variant [integration]', () => {
  let h: BackendServerHandle;
  let f: PricingFixture;
  let templateId: string;
  let sku: { red: string; blue: string };
  const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    f = await setupPricingFixture(h);
    await setChannelStorefrontUrl(h, f.channels.CH1.code);
    for (const product of [f.products.P1, f.products.P5]) {
      await sql(`insert into "sales_channel_products" ("sales_channel_id", "product_id") values (?, ?) on conflict do nothing`, [
        f.channels.CH1.id,
        product.id,
      ]);
    }
    const rows = await sql<{ id: string; sku: string }>(`select "id", "sku" from "product_variants" where "parent_product_id" = ?`, [
      f.products.P5.id,
    ]);
    const skuOf = (id: string) => rows.find((row) => row.id === id)!.sku;
    sku = { red: skuOf(f.variants.P5r), blue: skuOf(f.variants.P5b) };
    templateId = (await h.em().findOneOrFail(FeedTemplate, { systemCode: 'google_merchant_v1' })).id;
  }, 5 * 60_000);

  // A feed holds its book (`product_feeds_price_list_fk`): it goes before the book does.
  afterEach(async () => {
    await sql(`delete from "product_feeds" where "name" = 'Variant prices'`);
    await f.clearBooks();
    await f.resetBase();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** The price of every item of a generated file, by the item's id. */
  async function published(over: Record<string, unknown> = {}): Promise<Record<string, string>> {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/product-feeds',
      ...ADMIN,
      payload: {
        name: 'Variant prices',
        slug: `variant-prices-${Math.random().toString(36).slice(2, 10)}`,
        feedTemplateId: templateId,
        salesChannelId: f.channels.CH1.id,
        languageCode: 'pl-PL',
        currencyCode: 'PLN',
        pricePresentation: 'net',
        ...over,
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const feedId = (created.json() as { data: { feed: { id: string } } }).data.feed.id;
    const run = await h.productFeeds.generation.generateNow(feedId, { trigger: 'manual' });
    expect(run.artefactId, `${run.status} ${run.failureCode} ${run.failureDetail}`).not.toBeNull();
    const file = await h.app.inject({ method: 'GET', url: `/api/v1/admin/product-feeds/${feedId}/artefact`, ...ADMIN });
    expect(file.statusCode).toBe(200);
    return Object.fromEntries(
      [...file.body.matchAll(/<item>(.*?)<\/item>/gs)].map(([, item]) => [
        /<g:id>(.*?)<\/g:id>/.exec(item!)![1]!,
        /<g:price>(.*?)<\/g:price>/.exec(item!)![1]!,
      ]),
    );
  }

  /** What the product page asks for, and shows, when a visitor picks the variant. */
  async function onThePage(variantId: string): Promise<string> {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/storefront/products/${f.products.P5.id}/resolved-price?variantId=${variantId}&currency=PLN`,
      headers: { 'x-sales-channel': f.channels.CH1.code },
    });
    expect(res.statusCode, res.body).toBe(200);
    const { basePrice, salePrice } = (
      res.json() as { data: { resolvedPrice: { basePrice: { amount: string } | null; salePrice: { amount: string } | null } } }
    ).data.resolvedPrice;
    return `${Number((salePrice ?? basePrice)!.amount).toFixed(2)} PLN`;
  }

  const variantsOf = (items: Record<string, string>) => ({ red: items[sku.red], blue: items[sku.blue] });

  it('is the price the product page shows for it; a product without variants keeps its own', async () => {
    const items = await published();
    expect(variantsOf(items)).toEqual({ red: '88.00 PLN', blue: '80.00 PLN' });
    expect(variantsOf(items)).toEqual({ red: await onThePage(f.variants.P5r), blue: await onThePage(f.variants.P5b) });
    expect(items[f.products.P1.sku]).toBe('100.00 PLN');
  });

  it('follows a price of the variant’s own in a book of the channel', async () => {
    await f.book({ audience: 'everyone', rows: [{ product: f.products.P5, variant: f.variants.P5b, fixed: '61.50' }] });
    const items = await published();
    expect(variantsOf(items)).toEqual({ red: '88.00 PLN', blue: '61.50 PLN' });
    expect(items[sku.blue]).toBe(await onThePage(f.variants.P5b));
  });

  it('a variant without a price is left out, and one with a price is listed though its product has none', async () => {
    await f.setBase(f.products.P5, { product: [], variants: { [f.variants.P5r]: { type: 'fixed', tiers: [{ minQuantity: 1, maxQuantity: null, amount: '70' }] } } });
    const items = await published();
    expect(variantsOf(items)).toEqual({ red: '70.00 PLN', blue: undefined });
  });

  it('pinned to a book: the book’s row for the variant, else its rows for the product over the variant’s price', async () => {
    const book = await f.book({
      audience: 'everyone',
      rows: [
        { product: f.products.P5, percent: '-10' },
        { product: f.products.P5, variant: f.variants.P5b, fixed: '55' },
        { product: f.products.P1, fixed: '90' },
      ],
    });
    const items = await published({ priceListId: book.id });
    expect(variantsOf(items)).toEqual({ red: '79.20 PLN', blue: '55.00 PLN' });
    expect(items[f.products.P1.sku]).toBe('90.00 PLN');
  });

  it('pinned to a book that prices one variant: the other is not in the file', async () => {
    const book = await f.book({
      audience: 'everyone',
      rows: [
        { product: f.products.P5, variant: f.variants.P5b, fixed: '55' },
        { product: f.products.P1, fixed: '90' },
      ],
    });
    expect(variantsOf(await published({ priceListId: book.id }))).toEqual({ red: undefined, blue: '55.00 PLN' });
  });

  it('pinned to the base book: the base price of each variant', async () => {
    const [base] = await sql<{ id: string }>(`select "id" from "price_lists" where "is_system" = true and "currency_code" = 'PLN'`);
    expect(variantsOf(await published({ priceListId: base!.id }))).toEqual({ red: '88.00 PLN', blue: '80.00 PLN' });
  });
});
