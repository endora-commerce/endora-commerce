import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CatalogGalleryPort } from '@endora-commerce/contracts';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/208-quote-line-editing/` T031 (R-7, `contracts/catalog.md` §2) — `CatalogGalleryPort.primaryImageUrls`,
 * the admin/listing thumbnail of a batch of products, against the real schema and through the container
 * registration a consumer resolves (`galleryService`).
 *
 * - Precedence: the `thumbnail` label, then `base_image`, then the first item by position, then the
 *   first legacy `product_assets` row.
 * - One entry per requested id, as `baseImageUrls`: `null` for a product without images and for an id
 *   that names nothing.
 * - A `null` channel answers the global gallery: an item hidden in a channel is hidden there only.
 */
describe('catalog — the primary image of a batch of products (spec 208 T031)', () => {
  let h: BackendServerHandle;
  let gallery: CatalogGalleryPort;

  beforeAll(async () => {
    h = await setupBackendServer();
    gallery = (h.container.cradle as unknown as { galleryService: CatalogGalleryPort }).galleryService;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const adminCookie = { b2b_session: 'stub-admin-session' };

  async function createProduct(suffix: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/products',
      payload: {
        sku: `GAL-PRIMARY-${suffix}-${randomUUID().slice(0, 8)}`,
        type: 'simple',
        name: `Gallery primary ${suffix}`,
        description: 'desc',
        categoryIds: [],
        attributeValues: {},
        visibility: 'public',
      },
      cookies: adminCookie,
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  async function seedAsset(name: string): Promise<{ id: string; url: string }> {
    const id = randomUUID();
    const url = `https://cdn.test/primary-${name}-${id.slice(0, 8)}.jpg`;
    await h.orm.em.getConnection().execute(
      `insert into assets (id, kind, filename, mime_type, size_bytes, storage_url, created_at, updated_at)
       values (?, 'image', 'test.jpg', 'image/jpeg', 1024, ?, now(), now())`,
      [id, url],
    );
    return { id, url };
  }

  async function attach(productId: string, assetId: string, labels: string[]): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/catalog/products/${productId}/gallery`,
      payload: { assetId, labels },
      cookies: adminCookie,
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  async function legacy(productId: string, assetId: string, position: number): Promise<void> {
    await h.orm.em
      .getConnection()
      .execute(`insert into product_assets (product_id, asset_id, position) values (?, ?, ?)`, [
        productId,
        assetId,
        position,
      ]);
  }

  it('the thumbnail label wins, then base_image, then the first by position, then legacy product_assets', async () => {
    const withThumbnail = await createProduct('THUMB');
    const withBase = await createProduct('BASE');
    const withItems = await createProduct('FIRST');
    const legacyOnly = await createProduct('LEGACY');

    const first = await seedAsset('first');
    const base = await seedAsset('base');
    const thumb = await seedAsset('thumb');
    await attach(withThumbnail, first.id, []);
    await attach(withThumbnail, base.id, ['base_image']);
    await attach(withThumbnail, thumb.id, ['thumbnail']);
    await legacy(withThumbnail, (await seedAsset('legacy-shadowed')).id, 0);

    const base2 = await seedAsset('base2');
    const first2 = await seedAsset('first2');
    await attach(withBase, first2.id, []);
    await attach(withBase, base2.id, ['base_image']);

    const one = await seedAsset('one');
    const two = await seedAsset('two');
    await attach(withItems, one.id, []);
    await attach(withItems, two.id, []);

    const legacySecond = await seedAsset('legacy-second');
    const legacyFirst = await seedAsset('legacy-first');
    await legacy(legacyOnly, legacySecond.id, 1);
    await legacy(legacyOnly, legacyFirst.id, 0);

    const urls = await gallery.primaryImageUrls([withThumbnail, withBase, withItems, legacyOnly], null);

    expect(urls.get(withThumbnail)).toBe(thumb.url);
    expect(urls.get(withBase)).toBe(base2.url);
    expect(urls.get(withItems)).toBe(one.url);
    expect(urls.get(legacyOnly)).toBe(legacyFirst.url);
  });

  it('holds one entry per requested id: null for a product without images and for an unknown id', async () => {
    const withImage = await createProduct('ONE-ENTRY');
    const withoutImage = await createProduct('NO-IMAGE');
    const asset = await seedAsset('one-entry');
    await attach(withImage, asset.id, []);
    const unknown = randomUUID();

    const urls = await gallery.primaryImageUrls([withImage, withoutImage, unknown], null);

    expect([...urls.keys()].sort()).toEqual([withImage, withoutImage, unknown].sort());
    expect(urls.get(withImage)).toBe(asset.url);
    expect(urls.get(withoutImage)).toBeNull();
    expect(urls.get(unknown)).toBeNull();
    expect((await gallery.primaryImageUrls([], null)).size).toBe(0);
  });

  it('a null channel answers the global gallery; a channel answers its own', async () => {
    const product = await createProduct('CHANNEL');
    const thumb = await seedAsset('channel-thumb');
    const other = await seedAsset('channel-other');
    const thumbItem = await attach(product, thumb.id, ['thumbnail']);
    await attach(product, other.id, []);

    const conn = h.orm.em.getConnection();
    const [channel] = (await conn.execute(
      `select id::text as id from sales_channels order by created_at limit 1`,
    )) as Array<{ id: string }>;
    await conn.execute(
      `insert into gallery_item_scope_overrides (id, gallery_item_id, product_id, sales_channel_id, language_code, field, value)
       values (?, ?, ?, ?, null, 'hidden', ?::jsonb)`,
      [randomUUID(), thumbItem, product, channel!.id, JSON.stringify({ v: true })],
    );

    expect((await gallery.primaryImageUrls([product], null)).get(product)).toBe(thumb.url);
    expect((await gallery.primaryImageUrls([product], channel!.id)).get(product)).toBe(other.url);
  });
});
