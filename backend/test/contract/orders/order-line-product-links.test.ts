import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Order } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  seedCartForStubCustomer,
} from '../../helpers/seed-commerce.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

const CUSTOMER = { cookies: { b2b_session: 'stub-customer-session' } };

/**
 * The customer's order detail names each line's product page: `productSlug` is the key that opens
 * `/p/<key>` on the channel and in the language of the request, and `null` where that page answers
 * 404. The product page is asked for every key answered here, because a key that does not open it
 * is the fault this file exists for.
 */
describe('GET /api/v1/orders/:id — productSlug of a line', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let orderId: string;
  let a: string;
  let b: string;
  let seededProductId: string | undefined;
  const code = new Map<string, string>();

  const lines = async (channelId: string, language: string): Promise<Order['items']> => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/orders/${orderId}`,
      ...CUSTOMER,
      headers: { 'x-sales-channel': code.get(channelId)!, 'accept-language': language },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Order }).data.items;
  };
  /** What the product page is told about a key: `product`, `redirect`, or the refusal's status. */
  const opens = async (slug: string, channelId: string, language: string): Promise<unknown> => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/products/resolve/${encodeURIComponent(slug)}`,
      ...CUSTOMER,
      headers: { 'x-sales-channel': code.get(channelId)!, 'accept-language': language },
    });
    return res.statusCode === 200 ? (res.json() as { data: { kind: string } }).data.kind : res.statusCode;
  };
  /** The order's lines become one line per product given, in that order. */
  const orderOf = async (...productIds: string[]): Promise<void> => {
    const [line] = await fx.sql<{ id: string }>(`select id from order_items where order_id = ? order by position limit 1`, [orderId]);
    await fx.sql(`delete from order_items where order_id = ? and id <> ?`, [orderId, line!.id]);
    await fx.sql(`update order_items set product_id = ?, position = 0 where id = ?`, [productIds[0], line!.id]);
    for (const [index, productId] of productIds.slice(1).entries()) {
      await fx.sql(
        `insert into order_items
         select (jsonb_populate_record(i, jsonb_build_object('id', ?::text, 'product_id', ?::text, 'position', ?::int))).*
         from order_items i where i.id = ?`,
        [randomUUID(), productId, index + 1, line!.id],
      );
    }
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    a = await fx.channel(['pl-PL', 'en-US']);
    b = await fx.channel(['pl-PL']);
    for (const row of await fx.sql<{ id: string; code: string }>(`select id, code from sales_channels where id in (?, ?)`, [a, b])) {
      code.set(row.id, row.code);
      await fx.sql(`insert into sales_channel_organizations (sales_channel_id, organization_id) values (?, ?)`, [
        row.id,
        TEST_ORGANIZATION_ID,
      ]);
    }
    await seedCartForStubCustomer(h.em());
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      ...CUSTOMER,
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const placed = (res.json() as { data: Order }).data;
    orderId = placed.id;
    seededProductId = placed.items[0]!.productId;
  }, 60_000);

  afterAll(async () => {
    if (!h) return;
    if (seededProductId) await orderOf(seededProductId);
    await fx.sql(`delete from sales_channel_organizations where sales_channel_id in (?, ?)`, [a, b]);
    await fx.cleanup();
    await teardownBackendServer(h);
  });

  it('is the key of the channel and language the page is read on, and opens the product', async () => {
    const product = await fx.product({ channels: [a, b] });
    await fx.save(product, { channelId: a, languageCode: 'pl-PL' }, { urlKey: `line-a-${fx.run}` });
    await fx.save(product, { channelId: a, languageCode: 'en-US' }, { urlKey: `line-a-en-${fx.run}` });
    await fx.save(product, { channelId: b, languageCode: 'pl-PL' }, { urlKey: `line-b-${fx.run}` });
    await orderOf(product);
    for (const [channelId, language, key] of [
      [a, 'pl-PL', `line-a-${fx.run}`],
      [a, 'en-US', `line-a-en-${fx.run}`],
      [b, 'pl-PL', `line-b-${fx.run}`],
    ] as const) {
      expect((await lines(channelId, language)).map((l) => l.productSlug)).toEqual([key]);
      expect(await opens(key, channelId, language)).toBe('product');
    }
  });

  it('follows a renamed product, and keeps the name the order was placed with', async () => {
    const product = await fx.product({ channels: [a] });
    await orderOf(product);
    const [before] = await lines(a, 'pl-PL');
    await fx.save(product, {}, { urlKey: `renamed-${fx.run}`, name: 'Renamed' });
    const [after] = await lines(a, 'pl-PL');
    expect(after!.productSlug).toBe(`renamed-${fx.run}`);
    expect(before!.productSlug).not.toBe(after!.productSlug);
    expect(after!.productSnapshot).toEqual(before!.productSnapshot);
  });

  it('is null for a deleted product, one switched off and one the channel does not carry; the others keep theirs', async () => {
    const kept = await fx.product({ channels: [a] });
    const off = await fx.product({ channels: [a] });
    const elsewhere = await fx.product({ channels: [b] });
    await fx.save(off, { channelId: a }, { status: 'inactive' });
    await orderOf(kept, off, elsewhere, randomUUID());
    const answered = await lines(a, 'pl-PL');
    expect(answered.map((l) => l.productSlug !== null)).toEqual([true, false, false, false]);
    expect(answered[3]!.productSnapshot.name).toBeTruthy();
    expect(await opens(answered[0]!.productSlug!, a, 'pl-PL')).toBe('product');
    // The fault itself: the product page does not open by the product's id.
    expect(await opens(kept, a, 'pl-PL')).toBe(404);
  });

  it('answers two lines of one product the same key', async () => {
    const product = await fx.product({ channels: [a] });
    await orderOf(product, product);
    const [first, second] = await lines(a, 'pl-PL');
    expect(first!.productSlug).toBeTruthy();
    expect(second!.productSlug).toBe(first!.productSlug);
  });
});
