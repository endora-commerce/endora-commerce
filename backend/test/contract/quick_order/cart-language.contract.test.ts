import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { createMinimumProduct, minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';
import { quickOrderBuildResponseSchema, type QuickOrderBuildReportLine } from '@endora-commerce/contracts';
import { removeBasePriceSql } from '../../helpers/price-book-sql.js';

/**
 * Issue #1293 — a quick-order build to the basket judges its lines in the channel language the
 * request's `Accept-Language` asks for, as `POST /cart/items` does (issue #1011). Before,
 * `CartWritePort.addItems` carried no language, so every line was asked about at the channel's
 * default language whatever the buyer browsed in.
 *
 * The run's channel offers `en-US` (default) and `pl-PL`. The product is switched off at
 * (channel, `en-US`): available in Polish only, so a build naming it is added there and, elsewhere,
 * reported as an absent product is.
 *
 * Feature 194 (`specs/194-quick-order-partial-add/`, US1 #3) — a build no longer refuses the
 * batch with the absent product's 404: it answers 200, adds what it can and reports such a line
 * `product_not_found`, identical (apart from the echoed `productId`) to an unknown id's entry.
 * EVERYWHERE is on in both languages; POLISH_OFF is on at the channel's default language and
 * switched off at (channel, `pl-PL`).
 */
describe('Quick order build to the basket in the request language (issue #1293)', () => {
  let h: BackendServerHandle;
  const run = minimumFixtureRun();
  const channelId = randomUUID();
  const channelCode = `qo1293-${run}`.toLowerCase();
  const CUSTOMER = { b2b_session: 'stub-customer-session' };
  let productId = '';
  let everywhereId = '';
  let polishOffId = '';

  async function sql<T = unknown>(query: string, params: unknown[] = []): Promise<T> {
    return (await h.em().getConnection().execute(query, params)) as T;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency,
                                   active, created_at, updated_at)
       values (?, ?, ?::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelId, channelCode, JSON.stringify({ 'en-US': `Quick order basket language ${run}` })],
    );
    // Feature 154 — the signed-in buyer shops here only if its Organization is assigned.
    await sql(`insert into sales_channel_organizations (sales_channel_id, organization_id) values (?, ?)`, [
      channelId,
      TEST_ORGANIZATION_ID,
    ]);
    const product = await createMinimumProduct(h.em(), {
      manageStock: false,
      sku: `QO1293-${run}`,
      nameEn: `Quick order ${run}`,
      namePl: `Szybkie zamówienie ${run}`,
      channelIds: [channelId],
    });
    productId = product.id;
    await sql(
      `insert into product_channel_language_scopes (product_id, sales_channel_id, language_code, status, created_at, updated_at)
       values (?, ?, 'en-US', 'inactive', now(), now())`,
      [productId, channelId],
    );
    everywhereId = (
      await createMinimumProduct(h.em(), {
        manageStock: false,
        sku: `QO1293-ALL-${run}`,
        nameEn: `Everywhere ${run}`,
        namePl: `Wszędzie ${run}`,
        channelIds: [channelId],
      })
    ).id;
    polishOffId = (
      await createMinimumProduct(h.em(), {
        manageStock: false,
        sku: `QO1293-PLOFF-${run}`,
        nameEn: `English only ${run}`,
        namePl: `Tylko angielski ${run}`,
        channelIds: [channelId],
      })
    ).id;
    await sql(
      `insert into product_channel_language_scopes (product_id, sales_channel_id, language_code, status, created_at, updated_at)
       values (?, ?, 'pl-PL', 'inactive', now(), now())`,
      [polishOffId, channelId],
    );
  });

  afterAll(async () => {
    if (h) {
      await sql(`delete from carts where sales_channel_id = ?`, [channelId]);
      for (const id of [productId, everywhereId, polishOffId].filter(Boolean)) {
        await sql(`delete from product_channel_language_scopes where product_id = ?`, [id]);
        await sql(`delete from sales_channel_products where product_id = ?`, [id]);
        await removeBasePriceSql(h.em(), id);
        await sql(`delete from products where id = ?`, [id]);
      }
      await sql(`delete from sales_channel_organizations where sales_channel_id = ?`, [channelId]);
      await sql(`delete from sales_channels where id = ?`, [channelId]);
      await teardownBackendServer(h);
    }
  });

  interface BuildResult {
    status: number;
    body: string;
    addedCount?: number;
    rejected?: QuickOrderBuildReportLine[];
  }

  /** A build to the basket naming the products (the run's product by default), from no basket on the run's channel. */
  async function build(acceptLanguage?: string, productIds: readonly string[] = [productId]): Promise<BuildResult> {
    await sql(`delete from carts where sales_channel_id = ? and customer_account_id = ?`, [channelId, TEST_CUSTOMER_ID]);
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quick-order/build',
      headers: {
        'x-sales-channel': channelCode,
        ...(acceptLanguage === undefined ? {} : { 'accept-language': acceptLanguage }),
      },
      cookies: CUSTOMER,
      payload: { target: 'cart', items: productIds.map((id) => ({ productId: id, quantity: 1 })) },
    });
    if (res.statusCode !== 200) return { status: res.statusCode, body: res.body };
    const data = quickOrderBuildResponseSchema.parse((res.json() as { data: unknown }).data);
    return {
      status: res.statusCode,
      body: res.body,
      ...(data.addedCount !== undefined ? { addedCount: data.addedCount } : {}),
      ...(data.rejected ? { rejected: data.rejected } : {}),
    };
  }

  /** The quantity of a product (the run's product by default) in the buyer's basket on the run's channel. */
  async function inBasket(id: string = productId): Promise<number> {
    const rows = await sql<Array<{ quantity: number }>>(
      `select ci.quantity from cart_items ci join carts c on c.id = ci.cart_id
        where c.sales_channel_id = ? and c.customer_account_id = ? and ci.product_id = ?`,
      [channelId, TEST_CUSTOMER_ID, id],
    );
    return rows.reduce((sum, row) => sum + Number(row.quantity), 0);
  }

  const notFoundAt = (index: number, id: string): QuickOrderBuildReportLine => ({
    index,
    productId: id,
    variantId: null,
    quantity: 1,
    reason: 'product_not_found',
    message: expect.any(String) as string,
  });

  it('adds the product in a language it is on: `pl-PL`', async () => {
    const res = await build('pl-PL');
    expect(res.status, res.body).toBe(200);
    expect(await inBasket()).toBe(1);
  });

  it('honours the q-weights: `en;q=0.2, pl-PL;q=0.9` is Polish', async () => {
    const res = await build('en;q=0.2, pl-PL;q=0.9');
    expect(res.status, res.body).toBe(200);
    expect(await inBasket()).toBe(1);
  });

  it('reports it as unavailable in a language the channel does not offer: `de-DE` (feature 194: 200, not 404)', async () => {
    const res = await build('de-DE');
    expect(res.status, res.body).toBe(200);
    expect(res.addedCount).toBe(0);
    expect(res.rejected).toEqual([notFoundAt(0, productId)]);
    expect(await inBasket()).toBe(0);
  });

  it('without the header, asks in the channel default, as before (feature 194: reported, not 404)', async () => {
    const res = await build();
    expect(res.status, res.body).toBe(200);
    expect(res.rejected).toEqual([notFoundAt(0, productId)]);
    expect(await inBasket()).toBe(0);
  });

  it('US1 #3 — a product on at the channel default and off in the request language reads as an unknown id; the rest is added (feature 194)', async () => {
    const unknownId = randomUUID();
    const unknown = await build('pl-PL', [everywhereId, unknownId]);
    const off = await build('pl-PL', [everywhereId, polishOffId]);
    expect(off.status, off.body).toBe(200);
    expect(off.addedCount).toBe(1);
    expect(off.rejected).toEqual([notFoundAt(1, polishOffId)]);
    expect(await inBasket(everywhereId)).toBe(1);
    expect(await inBasket(polishOffId)).toBe(0);
    expect(unknown.rejected).toEqual([notFoundAt(1, unknownId)]);
    const strip = (line: QuickOrderBuildReportLine | undefined) => {
      const { productId: _id, ...rest } = line ?? ({} as QuickOrderBuildReportLine);
      return rest;
    };
    expect(strip(off.rejected?.[0])).toEqual(strip(unknown.rejected?.[0]));
    expect(off.body).not.toContain(`English only ${run}`);
    expect(off.body).not.toContain(`Tylko angielski ${run}`);
    // The same product is still added in the channel's default language.
    const english = await build('en-US', [polishOffId]);
    expect(english.status, english.body).toBe(200);
    expect(english.rejected).toEqual([]);
    expect(await inBasket(polishOffId)).toBe(1);
  });
});
