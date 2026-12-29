import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cartViewLineSchema, type CatalogGalleryPort } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { clearProductScopes, setChannelStatus } from '../../helpers/product-scope-fixture.js';
import { createMinimumProduct, minimumFixtureRun, type MinimumProductFixture } from '../../helpers/order-minimum-fixture.js';

/**
 * Issue #3799 — the basket shows each product's picture, as a listing in the basket's channel does,
 * by one read for every line.
 */
const BUYER = { b2b_session: 'stub-customer-session' };
const CHANNEL = { 'x-sales-channel': 'pl_retail' };

describe('the pictures of the basket lines [integration]', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  let pictured: MinimumProductFixture;
  let second: MinimumProductFixture;
  let plain: MinimumProductFixture;
  let channelId: string;
  const urls = new Map<string, string>();

  const sql = (text: string, params: unknown[]) => h.em().getConnection().execute(text, params);
  const completeActiveBaskets = () =>
    sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);

  async function picture(productId: string): Promise<void> {
    const assetId = randomUUID();
    const url = `https://cdn.test/line-${assetId.slice(0, 8)}.jpg`;
    await sql(
      `insert into assets (id, kind, filename, mime_type, size_bytes, storage_url, created_at, updated_at)
       values (?, 'image', 'test.jpg', 'image/jpeg', 1024, ?, now(), now())`,
      [assetId, url],
    );
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/catalog/products/${productId}/gallery`,
      payload: { assetId, labels: ['thumbnail'] },
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(res.statusCode, res.body).toBe(201);
    urls.set(productId, url);
  }

  async function lines(): Promise<Map<string, unknown>> {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: BUYER, headers: CHANNEL });
    expect(res.statusCode, res.body).toBe(200);
    const items = (res.json() as { data: { items: unknown[] } }).data.items.map((item) => cartViewLineSchema.parse(item));
    return new Map(items.map((item) => [item.productId, item.productThumbnailUrl]));
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    channelId = (await em.findOneOrFail(SalesChannel, { code: 'pl_retail' })).id;
    const make = (code: string) => createMinimumProduct(em, { sku: `S3799-${code}-${RUN}`, nameEn: code, namePl: code, channelIds: [channelId] });
    [pictured, second, plain] = [await make('A'), await make('B'), await make('C')];
    await picture(pictured.id);
    await picture(second.id);
    await completeActiveBaskets();
    for (const { id } of [pictured, second, plain]) {
      const added = await h.app.inject({
        method: 'POST',
        url: '/api/v1/cart/items',
        cookies: BUYER,
        headers: CHANNEL,
        payload: { productId: id, quantity: 1 },
      });
      expect(added.statusCode, added.body).toBeLessThan(300);
    }
  });

  afterAll(async () => {
    if (!h) return;
    await completeActiveBaskets();
    await clearProductScopes(h.em(), [second.id]);
    await teardownBackendServer(h);
  });

  it('answers each product with its own picture, and none for a product without one, by one read', async () => {
    const gallery = (h.container.cradle as unknown as { galleryService: CatalogGalleryPort }).galleryService;
    const read = vi.spyOn(gallery, 'primaryImageUrls');
    expect(await lines()).toEqual(
      new Map([
        [pictured.id, urls.get(pictured.id)],
        [second.id, urls.get(second.id)],
        [plain.id, null],
      ]),
    );
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRestore();
  });

  it('answers none for a line whose product is no longer available here', async () => {
    await setChannelStatus(h.em(), second.id, [channelId], 'inactive');
    const shown = await lines();
    expect(shown.get(second.id)).toBeNull();
    expect(shown.get(pictured.id)).toBe(urls.get(pictured.id));
  });
});
